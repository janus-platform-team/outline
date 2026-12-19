import type { Endpoints } from "@octokit/types";
import type { Octokit } from "octokit";
import { ValidationError } from "@server/errors";
import Redis from "@server/storage/redis";
import environment from "@server/utils/environment";
import {
  isProposalBranch,
  type PullRequest,
  type Request,
} from "../shared/types";
import {
  currentStatus,
  hasApproval,
  invalidatesApproval,
  listProposals,
  type ManagedProposal,
  openProposal,
  withProposal,
} from "./githubProposals";
import { proposalBranch, proposalTrailers } from "./proposals";
import { listReleases, productionRelease, releaseCommit } from "./releases";
import { branch as branchName, specPath } from "./schema";

type Repository = { owner: string; repo: string };
type Branch =
  Endpoints["GET /repos/{owner}/{repo}/branches"]["response"]["data"][number];
type Tree =
  Endpoints["GET /repos/{owner}/{repo}/git/trees/{tree_sha}"]["response"];
type Comparison =
  Endpoints["GET /repos/{owner}/{repo}/compare/{basehead}"]["response"];
const main = "main";
export const releaseRepository = "onespace-sdd";
const managedPublication =
  "Only release automation can publish verified specifications.";

async function head(client: Octokit, repository: Repository, branch: string) {
  const result = await client.graphql<{
    repository: { ref: { id: string; target: { oid: string } } | null };
  }>(
    `query($owner: String!, $repo: String!, $ref: String!) {
      repository(owner: $owner, name: $repo) {
        ref(qualifiedName: $ref) { id target { oid } }
      }
    }`,
    { ...repository, ref: `refs/heads/${branch}` }
  );
  const ref = result.repository.ref;
  if (!ref) {
    throw new Error("Branch not found");
  }
  return { id: ref.id, sha: ref.target.oid };
}

async function specTree(client: Octokit, repository: Repository, sha: string) {
  const { getTree } = client.rest.git;
  const root: Tree = await getTree({ ...repository, tree_sha: sha });
  if (root.data.truncated) {
    throw new Error("Incomplete repository tree");
  }
  const specs = root.data.tree.find((entry) => entry.path === "specs");
  if (!specs) {
    return [];
  }
  if (specs.type !== "tree" || !specs.sha) {
    throw ValidationError("Expected a specs/ directory");
  }
  const { data }: Tree = await getTree({
    ...repository,
    tree_sha: specs.sha,
    recursive: "1",
  });
  if (data.truncated) {
    throw new Error("Incomplete specification tree");
  }
  return data.tree;
}

async function paths(client: Octokit, repository: Repository, sha: string) {
  return (await specTree(client, repository, sha))
    .filter(
      (entry) =>
        entry.type === "blob" &&
        entry.mode !== "120000" &&
        specPath.safeParse(`specs/${entry.path}`).success
    )
    .map((entry) => `specs/${entry.path}`);
}

/** Anchor deleted lines to the old file and additions to the new one. */
export function changedLines(patch = "") {
  const lines: PullRequest["files"][number]["changes"] = [];
  let left = 0;
  let right = 0;
  for (const row of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) {
      left = Number(hunk[1]);
      right = Number(hunk[2]);
    } else if (right && row.startsWith("+")) {
      lines.push({ side: "RIGHT", line: right++, text: row.slice(1) });
    } else if (left && row.startsWith("-")) {
      lines.push({ side: "LEFT", line: left++, text: row.slice(1) });
    } else if (row.startsWith(" ")) {
      left++;
      right++;
    }
  }
  return lines;
}

type Page<T> = { nodes: T[]; totalCount: number };

function complete<T>(page: Page<T>) {
  if (page.nodes.length !== page.totalCount) {
    throw new Error("Incomplete pull request data; review on GitHub");
  }
  return page.nodes;
}

type Protection = {
  isAdminEnforced: boolean;
  bypassPullRequestAllowances: { totalCount: number } | null;
  requiresApprovingReviews: boolean;
  dismissesStaleReviews: boolean;
  requiredApprovingReviewCount: number | null;
  requiresCodeOwnerReviews: boolean;
  requiresConversationResolution: boolean;
  requiresStatusChecks: boolean;
  requiredStatusCheckContexts: string[] | null;
};

type Check =
  | {
      name: string;
      status: string;
      conclusion: string | null;
      detailsUrl: string | null;
      annotations: { nodes: { message: string }[] } | null;
    }
  | {
      context: string;
      state: string;
      description: string | null;
      targetUrl: string | null;
    };

function summarizeCheck(check: Check): PullRequest["checks"][number] {
  const name = "context" in check ? check.context : check.name;
  const status =
    "context" in check ? check.state : (check.conclusion ?? check.status);
  const url = "context" in check ? check.targetUrl : check.detailsUrl;
  const result: PullRequest["checks"][number] = { name, status };
  if (url?.startsWith("https://")) {
    result.detailsUrl = url;
  }
  if (status !== "SUCCESS" && /(?:^|\/\s*)approvals$/i.test(name)) {
    const messages =
      "context" in check
        ? [check.description]
        : (check.annotations?.nodes.map(({ message }) => message) ?? []);
    const roles = new Set<string>();
    for (const message of messages) {
      const match = /Missing approval:\s*([a-z]+(?:,\s*[a-z]+)*)/i.exec(
        message ?? ""
      );
      for (const role of match?.[1].toLowerCase().split(/,\s*/) ?? []) {
        if (["design", "engineering", "product"].includes(role)) {
          roles.add(role);
        }
      }
    }
    if (roles.size) {
      result.missingApprovals = [...roles];
    }
  }
  return result;
}

type Review = {
  number: number;
  url: string;
  title: string;
  headRefName: string;
  headRefOid: string;
  headRepository: { id: string } | null;
  baseRefName: string;
  baseRefOid: string;
  baseRef: { branchProtectionRule: Protection | null } | null;
  headRef: {
    target: {
      oid: string;
      statusCheckRollup: { state: string; contexts: Page<Check> } | null;
    };
  } | null;
  isDraft: boolean;
  mergeable: string;
  mergeStateStatus: string;
  reviewDecision: string | null;
  changedFiles: number;
  reviewThreads: Page<{
    id: string;
    path: string;
    line: number | null;
    resolved: boolean;
    outdated: boolean;
    comments: Page<{
      fullDatabaseId: string;
      author: { login: string } | null;
      body: string;
    }>;
  }>;
};

const reviewQuery = `query($owner: String!, $repo: String!, $branch: String!) {
  repository(owner: $owner, name: $repo) {
    id
    pullRequests(states: [OPEN], baseRefName: "main", headRefName: $branch, first: 1) {
      totalCount
      nodes {
        number url title headRefName headRefOid headRepository { id }
        baseRefName baseRefOid isDraft mergeable mergeStateStatus reviewDecision changedFiles
        baseRef {
          branchProtectionRule {
            isAdminEnforced bypassPullRequestAllowances(first: 1) { totalCount }
            requiresApprovingReviews requiredApprovingReviewCount requiresCodeOwnerReviews dismissesStaleReviews
            requiresConversationResolution requiresStatusChecks requiredStatusCheckContexts
          }
        }
        headRef {
          target {
            oid
            ... on Commit {
              statusCheckRollup {
                state
                contexts(first: 100) {
                  totalCount
                  nodes {
                    ... on CheckRun {
                      name status conclusion detailsUrl
                      annotations(first: 10) { nodes { message } }
                    }
                    ... on StatusContext { context state description targetUrl }
                  }
                }
              }
            }
          }
        }
        reviewThreads(first: 100) {
          totalCount
          nodes {
            id path line resolved: isResolved outdated: isOutdated
            comments(first: 100) {
              totalCount
              nodes { fullDatabaseId author { login } body }
            }
          }
        }
      }
    }
  }
}`;

function mergeBlocker(
  pr: Review,
  checks: PullRequest["checks"],
  threads: PullRequest["threads"]
) {
  const rule = pr.baseRef?.branchProtectionRule;
  if (pr.isDraft !== false) {
    return "Mark the pull request ready for review";
  }
  if (
    !rule?.isAdminEnforced ||
    rule.bypassPullRequestAllowances?.totalCount !== 0 ||
    !rule.requiresApprovingReviews ||
    (rule.requiredApprovingReviewCount ?? 0) < 1 ||
    !rule.requiresCodeOwnerReviews ||
    !rule.requiresConversationResolution ||
    !rule.requiresStatusChecks ||
    !rule.requiredStatusCheckContexts?.length
  ) {
    return "Cannot verify non-bypassable main protection, CODEOWNERS, conversation resolution and required CI";
  }
  if (pr.reviewDecision !== "APPROVED") {
    return "Required approval is missing";
  }
  if (!rule.dismissesStaleReviews) {
    return "Enable dismissal of stale approvals on main before publishing";
  }
  if (threads.some((thread) => !thread.resolved)) {
    return "Resolve all review threads";
  }
  if (
    pr.headRef?.target.statusCheckRollup?.state !== "SUCCESS" ||
    !rule.requiredStatusCheckContexts.every((name) => {
      const matches = checks.filter((check) => check.name === name);
      return (
        matches.length > 0 &&
        matches.every((check) => check.status === "SUCCESS")
      );
    })
  ) {
    return "Required checks have not succeeded";
  }
  if (pr.mergeable !== "MERGEABLE" || pr.mergeStateStatus !== "CLEAN") {
    return "GitHub has not confirmed this pull request is ready to merge";
  }
  return "";
}

async function review(
  client: Octokit,
  repository: Repository,
  branch: string,
  proposal?: ManagedProposal
): Promise<{ pr: PullRequest; approved: boolean } | null> {
  const result = await client.graphql<{
    repository: { id: string; pullRequests: Page<Review> };
  }>(reviewQuery, { ...repository, branch });
  const [pr] = complete<Review>(result.repository.pullRequests);
  if (!pr || pr.headRepository?.id !== result.repository.id) {
    return null;
  }
  if (
    pr.baseRefName !== main ||
    pr.headRefName !== branch ||
    pr.headRef?.target.oid !== pr.headRefOid
  ) {
    throw new Error("Pull request changed; refresh before continuing");
  }
  const rollup = pr.headRef.target.statusCheckRollup;
  const checks = rollup ? complete(rollup.contexts).map(summarizeCheck) : [];
  const threads = complete(pr.reviewThreads).map(({ comments, ...thread }) => ({
    ...thread,
    comments: complete(comments).map(({ fullDatabaseId, author, body }) => {
      const id = Number(fullDatabaseId);
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error("Invalid review comment ID");
      }
      return { id, author: author?.login ?? "ghost", body };
    }),
  }));

  // Pin both sides: listFiles by PR number could observe a different head.
  // GitHub Compare includes at most 300 files, all on the first page.
  const { data }: Comparison =
    await client.rest.repos.compareCommitsWithBasehead({
      ...repository,
      basehead: `${pr.baseRefOid}...${pr.headRefOid}`,
      per_page: 1,
    });
  if (!data.files?.length || data.files.length !== pr.changedFiles) {
    throw new Error("Incomplete pull request diff; review on GitHub");
  }
  const specsOnly = data.files.every(
    (file) =>
      specPath.safeParse(file.filename).success &&
      (!file.previous_filename ||
        specPath.safeParse(file.previous_filename).success) &&
      (file.status !== "renamed" || !!file.previous_filename)
  );
  if (!specsOnly) {
    throw ValidationError(
      "Only Markdown changes under specs/ can be reviewed here. Review this pull request on GitHub."
    );
  }
  const files = data.files.map((file) => {
    const changes = changedLines(file.patch);
    return {
      path: file.filename,
      previousPath: file.previous_filename,
      status: file.status,
      changes,
      incomplete: changes.length !== file.additions + file.deletions,
    };
  });
  let reason = files.some((file) => file.incomplete)
    ? "Incomplete diff. Review and publish on GitHub."
    : mergeBlocker(pr, checks, threads);
  if (
    !reason &&
    proposal &&
    (proposal.status !== "implemented" ||
      proposal.sha !== pr.headRefOid ||
      proposal.pull?.number !== pr.number)
  ) {
    reason = "Complete development and mark this revision implemented.";
  }
  const releaseManaged = repository.repo === releaseRepository;
  if (!reason && releaseManaged) {
    reason = managedPublication;
  }
  return {
    approved: hasApproval(pr),
    pr: {
      number: pr.number,
      url: pr.url,
      title: pr.title,
      sha: pr.headRefOid,
      checks,
      decision: pr.reviewDecision ?? "REVIEW_REQUIRED",
      requiresCodeOwners:
        !!pr.baseRef?.branchProtectionRule?.requiresCodeOwnerReviews,
      releaseManaged,
      canMerge: !reason,
      reason,
      threads: threads.filter(
        (thread) => specPath.safeParse(thread.path).success
      ),
      files,
    },
  };
}

/** Execute an authenticated, validated specification action against the bound repository. */
export async function execute(
  client: Octokit,
  input: Request,
  owner: string,
  repo: string,
  teamId = "test"
): Promise<unknown> {
  const repository = { owner, repo };
  const key = `spec-in-git:proposals:${teamId}:${owner}/${repo}`;
  const { action, branch, path, title, body, ticket } = input;
  const releaseManaged = repo === releaseRepository;
  if (releaseManaged && action === "merge") {
    throw ValidationError(managedPublication);
  }
  if (input.release) {
    if (branch || (action !== "tree" && action !== "read")) {
      throw ValidationError("System versions are read-only.");
    }
    return executeBranch(client, repository, input, main);
  }
  if (action === "branches") {
    const [branches, user, releases] = await Promise.all([
      client.paginate(client.rest.repos.listBranches, {
        ...repository,
        per_page: 100,
      }),
      client.rest.users.getAuthenticated(),
      releaseManaged ? listReleases(client, repository) : undefined,
    ]);
    const heads = new Map<string, string>(
      branches.map(({ name, commit }: Branch) => [name, commit?.sha])
    );
    const proposals = await listProposals(client, key, heads, user.data.login);
    const managed = new Set(proposals.map((p) => p.branch));
    const production = releases
      ? await productionRelease(
          releases,
          environment.SPEC_IN_GIT_PRODUCTION_RECORD
        )
      : undefined;
    return {
      branches: [...heads.keys()].filter(
        (name) =>
          branchName.safeParse(name).success &&
          (!isProposalBranch(name) || managed.has(name))
      ),
      login: user.data.login,
      ...(releaseManaged && { releases, releaseManaged }),
      ...(production && { production }),
      ...(proposals.length && { proposals }),
    };
  }
  if (action === "createProposal") {
    const name = proposalBranch(ticket!, title!);
    const [{ sha }, user] = await Promise.all([
      head(client, repository, main),
      client.rest.users.getAuthenticated(),
    ]);
    const proposal: ManagedProposal = {
      branch: name,
      title: title!,
      ticket: ticket!,
      impact: input.impact,
      body: body!,
      author: user.data.login,
      status: "draft",
      base: sha,
      sha,
      paths: path ? [path] : [],
    };
    await client.rest.git.createRef({
      ...repository,
      ref: `refs/heads/${name}`,
      sha,
    });
    if (
      !(await Redis.defaultClient.hsetnx(key, name, JSON.stringify(proposal)))
    ) {
      throw ValidationError("Proposal already exists. Refresh the workspace.");
    }
    return { branch: name };
  }
  if (!branch) {
    throw new Error("Choose a branch");
  }
  if (isProposalBranch(branch)) {
    const write = !["read", "tree", "review"].includes(action);
    return withProposal(key, branch, write, (proposal) =>
      executeBranch(client, repository, input, branch, proposal)
    );
  }
  return executeBranch(client, repository, input, branch);
}

async function executeBranch(
  client: Octokit,
  repository: Repository,
  input: Request,
  branch: string,
  proposal?: ManagedProposal
) {
  const { action, path, title, body } = input;
  const { pulls } = client.rest;
  if (action === "tree" || action === "read") {
    const sha = input.release
      ? await releaseCommit(client, repository, input.release)
      : (await head(client, repository, branch)).sha;
    if (action === "tree") {
      return { paths: await paths(client, repository, sha), sha };
    }
    const result = await client.graphql<{
      repository: {
        object: { text: string | null; isTruncated: boolean } | null;
      };
    }>(
      `query($owner: String!, $repo: String!, $expression: String!) {
        repository(owner: $owner, name: $repo) {
          object(expression: $expression) { ... on Blob { text isTruncated } }
        }
      }`,
      { ...repository, expression: `${sha}:${path}` }
    );
    const file = result.repository.object;
    if (typeof file?.text !== "string" || file.isTruncated !== false) {
      throw new Error("Specification missing, binary or too large");
    }
    return { content: file.text, sha };
  }
  if (action === "review") {
    const result =
      branch === main
        ? null
        : await review(client, repository, branch, proposal);
    return { pr: result?.pr ?? null };
  }
  if (branch === main) {
    throw new Error("Main is read-only");
  }
  if (action === "createBranch") {
    if (proposal) {
      throw ValidationError("Use a change proposal for this namespace.");
    }
    const { sha } = await head(client, repository, input.base ?? main);
    await client.rest.git.createRef({
      ...repository,
      ref: `refs/heads/${branch}`,
      sha,
    });
    return { branch };
  }
  if (action === "transition") {
    if (!proposal) {
      throw ValidationError("Choose a managed proposal.");
    }
    // This is a local write: unlike a commit, GitHub won't enforce push access for us.
    const { data } = await client.rest.repos.get(repository);
    if (!data.permissions?.push) {
      throw ValidationError("GitHub write access is required.");
    }
    if (input.status === "abandoned") {
      const { sha } = await head(client, repository, branch);
      if (sha !== input.sha) {
        throw ValidationError("Proposal changed. Refresh before continuing.");
      }
      proposal.status = "abandoned";
      proposal.sha = sha;
      return {};
    }
    const result = await review(client, repository, branch, proposal);
    if (
      !result?.approved ||
      result.pr.sha !== input.sha ||
      result.pr.number !== proposal.pull?.number
    ) {
      throw ValidationError(
        "Current GitHub approval is required for this revision."
      );
    }
    const current = currentStatus(proposal, result.pr.sha, result.approved);
    if (
      !(input.status === "development" && current === "approved") &&
      !(input.status === "implemented" && current === "development")
    ) {
      throw ValidationError("Invalid proposal transition. Refresh and retry.");
    }
    proposal.status = input.status;
    proposal.sha = result.pr.sha;
    delete proposal.approvalInvalidated;
    return {};
  }
  if (action === "commit") {
    const ref = await head(client, repository, branch);
    if (ref.sha !== input.sha) {
      throw ValidationError("Branch changed; reload before saving");
    }
    if (input.create) {
      // The visible file list omits symlinks, submodules and directories.
      const entries = await specTree(client, repository, ref.sha);
      const target = path!.slice("specs/".length);
      if (
        entries.some(
          (entry) =>
            entry.path === target ||
            (entry.type !== "tree" && target.startsWith(`${entry.path}/`))
        )
      ) {
        throw ValidationError("This path already exists. Choose another name.");
      }
    }
    const invalidated =
      proposal && (await invalidatesApproval(client, proposal, ref.sha));
    const result = await client.graphql<{
      createCommitOnBranch: { commit: { oid: string } };
    }>(
      `mutation($input: CreateCommitOnBranchInput!) {
        createCommitOnBranch(input: $input) { commit { oid } }
      }`,
      {
        input: {
          branch: { id: ref.id },
          expectedHeadOid: input.sha,
          message: {
            headline: title,
            body: proposal ? proposalTrailers(branch, proposal) : body,
          },
          fileChanges: {
            additions: [
              {
                path,
                contents: Buffer.from(input.content!).toString("base64"),
              },
            ],
          },
        },
      }
    );
    const sha = result.createCommitOnBranch.commit.oid;
    if (proposal) {
      proposal.sha = sha;
      if (!proposal.paths.includes(path!)) {
        proposal.paths.push(path!);
      }
      if (invalidated) {
        proposal.status = "review";
        proposal.approvalInvalidated = true;
      }
    }
    return { sha };
  }
  if (action === "openPR") {
    if (proposal) {
      const { sha } = await head(client, repository, branch);
      if (sha !== (input.sha ?? proposal.sha)) {
        throw ValidationError(
          "Proposal changed. Refresh before requesting review."
        );
      }
      return openProposal(client, repository, proposal, input, sha);
    }
    const { data } = await pulls.create({
      ...repository,
      head: branch,
      base: main,
      title,
      body,
    });
    return { number: data.number };
  }

  const pr = (await review(client, repository, branch, proposal))?.pr;
  if (!pr || pr.number !== input.number || pr.sha !== input.sha) {
    throw ValidationError("Pull request changed; refresh before continuing");
  }
  const pull = { ...repository, pull_number: pr.number };
  switch (action) {
    case "comment":
      if (input.commentId) {
        const thread = pr.threads.find((item) =>
          item.comments.some(({ id }) => id === input.commentId)
        );
        if (!thread) {
          throw new Error("Comment not found on this pull request");
        }
        await pulls.createReplyForReviewComment({
          ...pull,
          comment_id: thread.comments[0].id,
          body: body!,
        });
      } else {
        const side = input.side ?? "RIGHT";
        const file = pr.files.find((item) => item.path === path);
        if (
          !path ||
          !input.line ||
          !file?.changes.some(
            (change) => change.side === side && change.line === input.line
          )
        ) {
          throw new Error("Choose a changed line in the current diff");
        }
        await pulls.createReviewComment({
          ...pull,
          commit_id: pr.sha,
          side,
          path,
          line: input.line,
          body: body!,
        });
      }
      break;
    case "submitReview":
      if (
        input.event === "APPROVE" &&
        pr.files.some((file) => file.incomplete)
      ) {
        throw ValidationError(
          "Review the complete diff on GitHub before approving."
        );
      }
      await pulls.createReview({
        ...pull,
        commit_id: pr.sha,
        event: input.event,
        body,
      });
      if (proposal && input.event === "REQUEST_CHANGES") {
        proposal.status = "review";
      }
      break;
    case "resolveThread":
      if (!pr.threads.some(({ id }) => id === input.threadId)) {
        throw new Error("Thread not found on this pull request");
      }
      await client.graphql(
        `mutation($id: ID!) {
          ${input.resolved ? "resolveReviewThread" : "unresolveReviewThread"}(
            input: { threadId: $id }
          ) { thread { isResolved } }
        }`,
        { id: input.threadId }
      );
      break;
    case "merge": {
      if (!pr.canMerge) {
        throw ValidationError(pr.reason);
      }
      const { data } = await pulls.merge({ ...pull, sha: pr.sha });
      if (!data.merged) {
        throw new Error("GitHub did not merge the pull request");
      }
      if (proposal) {
        proposal.status = "published";
      }
      break;
    }
    default:
      throw new Error("Unsupported action");
  }
  return {};
}
