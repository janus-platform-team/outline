import type { Octokit } from "octokit";
import { ValidationError } from "@server/errors";
import Redis from "@server/storage/redis";
import { MutexLock } from "@server/utils/MutexLock";
import type { Proposal, Request } from "../shared/types";

export type ManagedProposal = Omit<
  Proposal,
  "mine" | "needsReview" | "outdated"
> & {
  base: string;
  pull?: { number: number; id: string };
};

function terminal({ status }: ManagedProposal) {
  return status === "published" || status === "abandoned";
}

/** PR creation and labelling are separate writes. Recover an unlinked PR after either a label or Redis failure. */
export async function openProposal(
  client: Octokit,
  repository: { owner: string; repo: string },
  proposal: ManagedProposal,
  input: Request,
  sha: string
) {
  const { branch, impact } = proposal;
  const { pulls, issues } = client.rest;
  const { data: existing } = await pulls.list({
    ...repository,
    state: "open",
    head: `${repository.owner}:${branch}`,
    base: "main",
    per_page: 2,
  });
  if (
    existing.length > 1 ||
    (input.number !== undefined && input.number !== existing[0]?.number)
  ) {
    throw ValidationError("Pull request changed. Refresh before retrying.");
  }
  const pr =
    existing[0] ??
    (
      await pulls.create({
        ...repository,
        head: branch,
        base: "main",
        title: input.title,
        body: input.body,
      })
    ).data;
  if (
    pr.head.ref !== branch ||
    pr.head.sha !== sha ||
    pr.head.repo?.id !== pr.base.repo.id ||
    pr.base.ref !== "main"
  ) {
    throw ValidationError("Pull request changed. Refresh before retrying.");
  }

  if (impact?.uiImpact !== undefined) {
    const desired = impact.uiImpact ? "ui-impact" : "no-ui-impact";
    const opposite = impact.uiImpact ? "no-ui-impact" : "ui-impact";
    const target = { ...repository, issue_number: pr.number };
    // Never replace the full label set: other reviewers may have added labels.
    const names = (labels: { name: string }[]) =>
      labels.map(({ name }) => name.toLowerCase());
    let labels = names(pr.labels);
    try {
      if (!labels.includes(desired)) {
        const { data } = await issues.addLabels({
          ...target,
          labels: [desired],
        });
        labels = names(data);
      }
      if (labels.includes(opposite)) {
        const { data } = await issues.removeLabel({
          ...target,
          name: opposite,
        });
        labels = names(data);
      }
      if (!labels.includes(desired) || labels.includes(opposite)) {
        throw new Error("Impact label not applied");
      }
    } catch {
      throw ValidationError(
        `PR #${pr.number} is open. Check GitHub label permissions and the ${desired} label, then retry requesting review.`
      );
    }
  }

  if (proposal.pull?.id !== pr.node_id || proposal.sha !== sha) {
    proposal.status = "review";
    proposal.sha = sha;
    proposal.pull = { number: pr.number, id: pr.node_id };
  }
  return { number: pr.number };
}

/** An external push resets delivery even if the new revision is already approved. */
export function currentStatus(
  proposal: ManagedProposal,
  sha: string,
  approved: boolean
): Proposal["status"] {
  if (!proposal.pull || terminal(proposal)) {
    return proposal.status;
  }
  if (!approved) {
    return "review";
  }
  return proposal.sha === sha && proposal.status !== "review"
    ? proposal.status
    : "approved";
}

/** Serialize GitHub writes and local delivery updates for the same ref across workers. */
export async function withProposal(
  key: string,
  branch: string,
  write: boolean,
  run: (proposal: ManagedProposal) => Promise<unknown>
) {
  async function load() {
    const raw = await Redis.defaultClient.hget(key, branch);
    if (!raw) {
      throw ValidationError(
        "Proposal metadata is missing. Refresh the workspace."
      );
    }
    return JSON.parse(raw) as ManagedProposal;
  }
  if (!write) {
    return run(await load());
  }
  return MutexLock.using(`${key}:${branch}`, 10000, async (signal) => {
    const proposal = await load();
    if (terminal(proposal)) {
      throw ValidationError("This proposal is closed and read-only.");
    }
    const previous = JSON.stringify(proposal);
    const result = await run(proposal);
    if (signal.aborted) {
      throw ValidationError("Proposal lock expired. Refresh the workspace.");
    }
    const next = JSON.stringify(proposal);
    if (previous !== next) {
      await Redis.defaultClient.hset(key, branch, next);
    }
    return result;
  });
}

type Approval = {
  isDraft: boolean;
  reviewDecision: string | null;
  headRefOid: string;
  headRef: {
    target: {
      oid: string;
      statusCheckRollup: {
        contexts: {
          totalCount: number;
          nodes: (
            | { name: string; conclusion: string | null }
            | { context: string }
          )[];
        };
      } | null;
    };
  } | null;
  baseRef: {
    branchProtectionRule: { dismissesStaleReviews: boolean } | null;
  } | null;
};

/** GitHub's review decision alone does not cover the layer-specific policy. */
export function hasApproval(pr: Approval) {
  const target = pr.headRef?.target;
  const contexts = target?.statusCheckRollup?.contexts;
  if (
    !contexts ||
    target?.oid !== pr.headRefOid ||
    contexts.totalCount !== contexts.nodes.length
  ) {
    return false;
  }
  const gates = contexts.nodes.filter(
    (node) => "name" in node && node.name === "approvals"
  );
  return (
    pr.isDraft === false &&
    pr.reviewDecision === "APPROVED" &&
    gates.length > 0 &&
    gates.every(
      (gate) => "conclusion" in gate && gate.conclusion === "SUCCESS"
    ) &&
    pr.baseRef?.branchProtectionRule?.dismissesStaleReviews === true
  );
}

type Summary = Approval & {
  id: string;
  state: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  reviewRequests?: {
    nodes: { requestedReviewer: { login?: string } | null }[];
  };
};

/** Fetch only live decisions, not every PR's files, checks and discussions. */
async function openReviews(client: Octokit, proposals: ManagedProposal[]) {
  const ids = proposals.flatMap((p) =>
    p.pull && !terminal(p) ? [p.pull.id] : []
  );
  const reviews = new Map<string, Summary>();
  for (let i = 0; i < ids.length; i += 100) {
    const { nodes } = await client.graphql<{ nodes: (Summary | null)[] }>(
      `query($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on PullRequest {
            id state headRefName headRefOid baseRefName isDraft reviewDecision
            baseRef { branchProtectionRule { dismissesStaleReviews } }
            headRef { target {
              oid
              ... on Commit { statusCheckRollup { contexts(first: 100) {
                totalCount
                nodes { ... on CheckRun { name conclusion } ... on StatusContext { context } }
              } } }
            } }
            reviewRequests(first: 100) {
              nodes { requestedReviewer { ... on User { login } } }
            }
          }
        }
      }`,
      { ids: ids.slice(i, i + 100) }
    );
    for (const pr of nodes) {
      if (pr?.state === "OPEN" && pr.baseRefName === "main") {
        reviews.set(pr.id, pr);
      }
    }
  }
  return reviews;
}

/** Capture an approval made directly on GitHub before a commit dismisses it. */
export async function invalidatesApproval(
  client: Octokit,
  proposal: ManagedProposal,
  sha: string
) {
  if (!proposal.pull) {
    return false;
  }
  if (proposal.status !== "review" || proposal.approvalInvalidated) {
    return true;
  }
  const pr = (await openReviews(client, [proposal])).get(proposal.pull.id);
  return (
    pr?.headRefName === proposal.branch &&
    pr.headRefOid === sha &&
    hasApproval(pr)
  );
}

/** Project the saved delivery step onto the actual GitHub heads and current viewer. */
export async function listProposals(
  client: Octokit,
  key: string,
  heads: Map<string, string>,
  login: string
): Promise<Proposal[]> {
  const records = await Redis.defaultClient.hgetall(key);
  const proposals = Object.values(records)
    .map((raw) => JSON.parse(raw) as ManagedProposal)
    .filter((p) => terminal(p) || heads.has(p.branch));
  const reviews = await openReviews(client, proposals);
  return proposals.map((record) => {
    const { base, pull, ...proposal } = record;
    const mine = proposal.author.toLowerCase() === login.toLowerCase();
    const pr = pull && reviews.get(pull.id);
    if (!terminal(record)) {
      const sha = heads.get(proposal.branch)!;
      const hasCurrentApproval =
        pr?.headRefName === proposal.branch &&
        pr.headRefOid === sha &&
        hasApproval(pr);
      proposal.status = currentStatus(record, sha, hasCurrentApproval);
      if (hasCurrentApproval) {
        delete proposal.approvalInvalidated;
      } else if (pull && (record.status !== "review" || record.sha !== sha)) {
        proposal.approvalInvalidated = true;
      }
      proposal.sha = sha;
    }
    return {
      ...proposal,
      mine,
      needsReview:
        !mine &&
        proposal.status === "review" &&
        !!pr?.reviewRequests?.nodes.some(
          ({ requestedReviewer }) =>
            requestedReviewer?.login?.toLowerCase() === login.toLowerCase()
        ),
      outdated: !terminal(record) && base !== heads.get("main"),
    };
  });
}
