import type { Octokit } from "octokit";
import { ValidationError } from "@server/errors";
import Redis from "@server/storage/redis";
import { MutexLock } from "@server/utils/MutexLock";
import type { Proposal } from "../shared/types";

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
  baseRef: {
    branchProtectionRule: { dismissesStaleReviews: boolean } | null;
  } | null;
};

/** An APPROVED decision can otherwise survive a push to a different head. */
export function hasApproval(pr: Approval) {
  return (
    pr.isDraft === false &&
    pr.reviewDecision === "APPROVED" &&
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
