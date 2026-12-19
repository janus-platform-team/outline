import { randomUUID } from "node:crypto";
import { Octokit } from "octokit";
import Redis from "@server/storage/redis";
import { proposalId, type Request } from "../shared/types";
import { execute } from "./operations";

const branch = "proposal/one";
const sha = "a".repeat(40);
const path = "specs/design/new.md";
const ref = {
  data: { repository: { ref: { id: "ref1", target: { oid: sha } } } },
};
const proposal = { number: 7, sha };
const file = {
  filename: path,
  status: "modified",
  additions: 3,
  deletions: 2,
  patch: "@@ -1,3 +1,4 @@\n text\n-old\n+new\n+line\n end\n@@ -8 +9 @@\n-x\n+y",
};

// Exercise the real SDK, including REST routes and GraphQL variable encoding.
function setup(...responses: unknown[]) {
  const requests: { url: string; method: string; body: unknown }[] = [];
  const client = new Octokit({
    retry: { enabled: false },
    throttle: { enabled: false },
    request: {
      fetch: async (url: string, options: RequestInit) => {
        const body =
          typeof options.body === "string"
            ? JSON.parse(options.body)
            : undefined;
        requests.push({ url, method: options.method!, body });
        const response = responses.shift();
        return response instanceof Response
          ? response
          : Response.json(response);
      },
    },
  });
  return {
    client,
    requests,
    responses,
    run: (input: Request, teamId?: string) =>
      execute(client, { branch, ...input }, "org", "repo", teamId),
  };
}

function page<T>(...nodes: T[]) {
  return { nodes, totalCount: nodes.length };
}

function review(overrides = {}) {
  const pr = {
    number: 7,
    title: "Proposal",
    url: "https://github.com/org/repo/pull/7",
    headRefName: branch,
    headRefOid: sha,
    headRepository: { id: "repo" },
    baseRefName: "main",
    baseRefOid: "base",
    baseRef: {
      branchProtectionRule: {
        isAdminEnforced: true,
        bypassPullRequestAllowances: { totalCount: 0 },
        requiresApprovingReviews: true,
        dismissesStaleReviews: true,
        requiredApprovingReviewCount: 1,
        requiresCodeOwnerReviews: true,
        requiresConversationResolution: true,
        requiresStatusChecks: true,
        requiredStatusCheckContexts: ["ci"],
      },
    },
    headRef: {
      target: {
        oid: sha,
        statusCheckRollup: {
          state: "SUCCESS",
          contexts: page(
            { name: "ci", status: "COMPLETED", conclusion: "SUCCESS" },
            { name: "approvals", status: "COMPLETED", conclusion: "SUCCESS" }
          ),
        },
      },
    },
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "APPROVED",
    changedFiles: 1,
    reviewThreads: page({
      id: "thread",
      path,
      line: 2,
      resolved: true,
      outdated: false,
      comments: page({
        fullDatabaseId: "34",
        author: { login: "user" },
        body: "ok",
      }),
    }),
    ...overrides,
  };
  return { data: { repository: { id: "repo", pullRequests: page(pr) } } };
}

describe("spec-in-git operations", () => {
  it("pins annotated tag reads to the commit and rejects moved tags", async () => {
    const release = { tag: "v1.9.0", sha };
    const commit = { object: { type: "commit", sha } };
    const { client, requests } = setup(
      { object: { type: "tag", sha: "tag-object" } },
      commit,
      { tree: [] },
      commit,
      {
        data: {
          repository: { object: { text: "Snapshot", isTruncated: false } },
        },
      },
      { object: { type: "commit", sha: "b".repeat(40) } }
    );
    const read = (action: "tree" | "read") =>
      execute(client, { action, path, release }, "org", "onespace-sdd");
    expect(await read("tree")).toEqual({ paths: [], sha });
    expect(decodeURIComponent(requests[0].url)).toContain(
      "/git/ref/tags/v1.9.0"
    );
    expect(requests[2].url).toContain(`/git/trees/${sha}`);
    expect(await read("read")).toEqual({ content: "Snapshot", sha });
    expect(requests[4].body).toMatchObject({
      variables: { expression: `${sha}:${path}` },
    });
    await expect(read("read")).rejects.toThrow("version changed");
    expect(requests).toHaveLength(6);
  });

  it("disables direct publishing even for otherwise mergeable specs on the release repository", async () => {
    const { client, requests } = setup(review(), { files: [file] });
    const run = (action: "review" | "merge") =>
      execute(client, { action, branch, ...proposal }, "org", "onespace-sdd");
    expect(await run("review")).toMatchObject({
      pr: { canMerge: false, releaseManaged: true },
    });
    await expect(run("merge")).rejects.toThrow("release automation");
    expect(requests).toHaveLength(2);
  });

  it("paginates branches and identifies the authenticated user", async () => {
    const next = "https://api.github.com/repos/org/repo/branches?page=2";
    const { run } = setup(
      Response.json([{ name: "main" }], {
        headers: { link: `<${next}>; rel="next"` },
      }),
      { login: "user" },
      [{ name: branch }]
    );
    expect(await run({ action: "branches" })).toEqual({
      branches: ["main", branch],
      login: "user",
    });
  });

  it("lists only Markdown blobs under the pinned specs subtree", async () => {
    const { run, requests } = setup(
      ref,
      { tree: [{ path: "specs", type: "tree", sha: "tree" }] },
      {
        tree: [
          { path: "design/new.md", type: "blob" },
          { path: "dir.md", type: "tree" },
          { path: "link.md", type: "blob", mode: "120000" },
          { path: "asset.png", type: "blob" },
        ],
      }
    );
    expect(await run({ action: "tree" })).toEqual({ paths: [path], sha });
    expect(requests[1].url).toContain(`/git/trees/${sha}`);
    expect(requests[2].url).toContain("/git/trees/tree?recursive=1");
  });

  it("pins reads to the branch head, including an empty file", async () => {
    const { run, requests } = setup(ref, {
      data: { repository: { object: { text: "", isTruncated: false } } },
    });
    expect(await run({ action: "read", path })).toEqual({ content: "", sha });
    expect(requests[1].body).toMatchObject({
      variables: { expression: `${sha}:${path}` },
    });
  });

  it("creates a branch from main and targets main for the PR", async () => {
    const { run, requests } = setup(ref, {}, { number: 7 });
    expect(await run({ action: "createBranch" })).toEqual({ branch });
    expect(requests[0].body).toMatchObject({
      variables: { ref: "refs/heads/main" },
    });
    expect(requests[1].body).toEqual({ ref: `refs/heads/${branch}`, sha });
    expect(await run({ action: "openPR", title: "Review" })).toEqual({
      number: 7,
    });
    expect(requests[2].body).toEqual({
      base: "main",
      head: branch,
      title: "Review",
    });
  });

  it("adds files with atomic compare-and-swap against the caller's head", async () => {
    const { run, requests } = setup(ref, {
      data: { createCommitOnBranch: { commit: { oid: "new" } } },
    });
    const input = {
      action: "commit",
      path,
      title: "Add",
      content: "é",
      sha,
    } as const;
    expect(await run(input)).toEqual({ sha: "new" });
    expect(requests[1].body).toMatchObject({
      query: expect.stringContaining("createCommitOnBranch"),
      variables: {
        input: {
          branch: { id: "ref1" },
          expectedHeadOid: sha,
          fileChanges: { additions: [{ path, contents: "w6k=" }] },
        },
      },
    });
    const stale = setup(ref);
    await expect(stale.run({ ...input, sha: "old" })).rejects.toThrow(
      "changed"
    );
    await expect(stale.run({ ...input, branch: "main" })).rejects.toThrow(
      "read-only"
    );
    expect(stale.requests).toHaveLength(1);
  });

  describe("create-only commit", () => {
    const input = {
      action: "commit",
      create: true,
      title: "New",
      path,
      sha,
      content: "draft",
    } as const;
    const root = { tree: [{ path: "specs", type: "tree", sha: "spec-tree" }] };

    it("checks availability at the same head as the atomic commit", async () => {
      const { run, requests } = setup(
        ref,
        root,
        { tree: [] },
        {
          data: { createCommitOnBranch: { commit: { oid: "new" } } },
        }
      );
      expect(await run(input)).toEqual({ sha: "new" });
      expect(requests[1].url).toContain(`/git/trees/${sha}`);
      expect(requests[3].body).toMatchObject({
        variables: {
          input: {
            expectedHeadOid: sha,
            fileChanges: { additions: [{ path }] },
          },
        },
      });
    });

    it.each([
      { path: "design/new.md", type: "blob" },
      { path: "design/new.md", type: "tree" },
      { path: "design/new.md", type: "blob", mode: "120000" },
      { path: "design", type: "commit" },
    ])("rejects occupied paths including hidden entries: %o", async (entry) => {
      const { run, requests } = setup(ref, root, { tree: [entry] });
      await expect(run(input)).rejects.toThrow("already exists");
      expect(requests).toHaveLength(3);
    });

    it("fails closed on incomplete trees and stale heads", async () => {
      const { run, requests } = setup(ref, ref, root, {
        truncated: true,
        tree: [],
      });
      await expect(run({ ...input, sha: "old" })).rejects.toThrow("changed");
      await expect(run(input)).rejects.toThrow("Incomplete");
      expect(requests).toHaveLength(4);
    });
  });

  it("returns null when no PR is open against main", async () => {
    const { run } = setup({
      data: { repository: { id: "repo", pullRequests: page() } },
    });
    expect(await run({ action: "review" })).toEqual({ pr: null });
  });

  it("shows only missing roles from the approvals check, with CI details when available", async () => {
    const detailsUrl = "https://github.com/org/repo/actions/runs/12";
    const check = {
      name: "approvals",
      conclusion: "FAILURE",
      status: "COMPLETED",
      detailsUrl,
      annotations: page(
        { message: "Missing approval: design, engineering" },
        { message: "Missing approval: engineering" },
        { message: "Process completed with exit code 1." }
      ),
    };
    const { run, requests } = setup(
      review({
        headRef: {
          target: {
            oid: sha,
            statusCheckRollup: {
              state: "FAILURE",
              contexts: page<unknown>(
                check,
                { ...check, name: "ci", detailsUrl: "javascript:void(0)" },
                { ...check, conclusion: "SUCCESS" },
                {
                  context: "spec / approvals",
                  state: "FAILURE",
                  description: "Missing approval: product",
                }
              ),
            },
          },
        },
      }),
      { files: [file] }
    );
    expect(await run({ action: "review" })).toMatchObject({
      pr: {
        canMerge: false,
        checks: [
          {
            name: "approvals",
            status: "FAILURE",
            detailsUrl,
            missingApprovals: ["design", "engineering"],
          },
          { name: "ci", status: "FAILURE" },
          { name: "approvals", status: "SUCCESS", detailsUrl },
          { name: "spec / approvals", missingApprovals: ["product"] },
        ],
      },
    });
    expect(requests[0].body).toMatchObject({
      query: expect.stringContaining("annotations(first: 10)"),
    });
  });

  it("maps review threads and both sides of the diff across multiple hunks", async () => {
    const { run, requests } = setup(review(), { files: [file] });
    expect(await run({ action: "review" })).toMatchObject({
      pr: {
        ...proposal,
        decision: "APPROVED",
        canMerge: true,
        checks: [
          { name: "ci", status: "SUCCESS" },
          { name: "approvals", status: "SUCCESS" },
        ],
        requiresCodeOwners: true,
        files: [
          {
            path,
            incomplete: false,
            changes: [
              { side: "LEFT", line: 2, text: "old" },
              { side: "RIGHT", line: 2, text: "new" },
              { side: "RIGHT", line: 3, text: "line" },
              { side: "LEFT", line: 8, text: "x" },
              { side: "RIGHT", line: 9, text: "y" },
            ],
          },
        ],
        threads: [{ comments: [{ id: 34, author: "user", body: "ok" }] }],
      },
    });
    expect(requests[1].url).toContain(`/compare/base...${sha}`);
  });

  it.each([
    { action: "comment", path, line: 1, body: "context" },
    { action: "comment", path, side: "LEFT", line: 3, body: "wrong side" },
    { action: "comment", commentId: 999, body: "foreign" },
    { action: "resolveThread", threadId: "foreign", resolved: true },
    { action: "submitReview", sha: "stale", event: "APPROVE" },
    { action: "merge", number: 88 },
    { action: "merge", sha: "old" },
  ] satisfies Request[])(
    "rejects mismatched review targets: %o",
    async (input) => {
      const { run, requests } = setup(review(), { files: [file] });
      await expect(run({ ...proposal, ...input })).rejects.toThrow();
      expect(requests).toHaveLength(2);
    }
  );

  it("rejects a fork with a matching branch name", async () => {
    const { run, requests } = setup(review({ headRepository: { id: "fork" } }));
    await expect(run({ action: "merge", ...proposal })).rejects.toThrow(
      "changed"
    );
    expect(requests).toHaveLength(1);
  });

  it("pins inline comments and review decisions, replies and resolves by ID", async () => {
    const fixture = () => setup(review(), { files: [file] }, { data: {} });
    const inline = fixture();
    await inline.run({
      action: "comment",
      ...proposal,
      path,
      line: 2,
      body: "why?",
    });
    expect(inline.requests[2].body).toMatchObject({
      side: "RIGHT",
      commit_id: sha,
      line: 2,
    });
    const deleted = fixture();
    await deleted.run({
      action: "comment",
      ...proposal,
      path,
      side: "LEFT",
      line: 8,
      body: "Still needed?",
    });
    expect(deleted.requests[2].body).toMatchObject({
      side: "LEFT",
      commit_id: sha,
      line: 8,
    });
    const reply = fixture();
    await reply.run({
      action: "comment",
      ...proposal,
      commentId: 34,
      body: "ok",
    });
    expect(reply.requests[2].url).toContain("/pulls/7/comments/34/replies");
    const approve = fixture();
    await approve.run({
      action: "submitReview",
      ...proposal,
      event: "APPROVE",
    });
    expect(approve.requests[2].body).toEqual({
      commit_id: sha,
      event: "APPROVE",
    });
    const resolve = fixture();
    await resolve.run({
      action: "resolveThread",
      ...proposal,
      threadId: "thread",
      resolved: true,
    });
    expect(resolve.requests[2].body).toMatchObject({
      query: expect.stringContaining("resolveReviewThread"),
      variables: { id: "thread" },
    });
  });

  it.each([
    { isDraft: true },
    { changedFiles: 2 },
    { mergeStateStatus: "BLOCKED" },
    { reviewDecision: "CHANGES_REQUESTED" },
    { baseRef: null },
    { headRef: { target: { oid: sha, statusCheckRollup: null } } },
    { reviewThreads: { nodes: [], totalCount: 101 } },
    {
      reviewThreads: page({
        resolved: false,
        outdated: true,
        comments: page(),
      }),
    },
  ])("fails closed when not mergeable: %o", async (changes) => {
    const { run, requests } = setup(review(changes), { files: [file] });
    await expect(run({ action: "merge", ...proposal })).rejects.toThrow();
    expect(requests.length).toBeLessThanOrEqual(2);
  });

  it.each([
    { isAdminEnforced: false },
    { dismissesStaleReviews: false },
    { bypassPullRequestAllowances: { totalCount: 1 } },
    { requiresCodeOwnerReviews: false },
    { requiredStatusCheckContexts: ["missing"] },
  ])("rejects bypasses and missing required checks: %o", async (changes) => {
    const data = review();
    Object.assign(
      data.data.repository.pullRequests.nodes[0].baseRef.branchProtectionRule,
      changes
    );
    const { run, requests } = setup(data, { files: [file] });
    await expect(run({ action: "merge", ...proposal })).rejects.toThrow();
    expect(requests).toHaveLength(2);
  });

  it.each([
    { filename: "src/index.ts" },
    { filename: "specs/releases/manifest.yaml" },
    { filename: path, previous_filename: "README.md", status: "renamed" },
  ])("rejects changes outside specs/: %o", async (change) => {
    const { run, requests } = setup(review(), { files: [change] });
    await expect(run({ action: "merge", ...proposal })).rejects.toThrow(
      "specs/"
    );
    expect(requests).toHaveLength(2);
  });

  it("does not expose old review comments from outside the specs tree", async () => {
    const data = review();
    data.data.repository.pullRequests.nodes[0].reviewThreads.nodes[0].path =
      "agentic/AGENTS.md";
    const { run } = setup(data, { files: [file] });
    expect(await run({ action: "review" })).toMatchObject({
      pr: { threads: [] },
    });
  });

  it.each([
    { action: "submitReview", event: "APPROVE" },
    { action: "merge" },
  ] as const)("blocks acceptance of a truncated patch: %o", async (action) => {
    const { run, requests } = setup(review(), {
      files: [{ ...file, patch: undefined }],
    });
    await expect(run({ ...action, ...proposal })).rejects.toThrow("diff");
    expect(requests).toHaveLength(2);
  });

  it("rejects skipped required CI even when the aggregate is green", async () => {
    const data = review();
    const { contexts } =
      data.data.repository.pullRequests.nodes[0].headRef.target
        .statusCheckRollup;
    contexts.nodes[0].conclusion = "SKIPPED";
    const { run, requests } = setup(data, { files: [file] });
    await expect(run({ action: "merge", ...proposal })).rejects.toThrow(
      "checks"
    );
    expect(requests).toHaveLength(2);
  });

  it("supplies the expected head to GitHub's merge endpoint", async () => {
    const { run, requests } = setup(
      review(),
      { files: [file] },
      { merged: true }
    );
    expect(await run({ action: "merge", ...proposal })).toEqual({});
    expect(requests[2]).toMatchObject({ method: "PUT", body: { sha } });
  });

  it("propagates a merge refused by GitHub after preflight", async () => {
    const { run } = setup(review(), { files: [file] }, { merged: false });
    await expect(run({ action: "merge", ...proposal })).rejects.toThrow(
      "did not merge"
    );
  });
});

describe("managed GitHub proposals", () => {
  const input = {
    action: "createProposal",
    branch: undefined,
    ticket: "BUILD-42",
    title: "Change check-in",
    body: "Allow earlier arrival",
    impact: {
      semver: "minor",
      uiImpact: true,
      requirements: ["MOBILE-REQ-001", "TIME-001"],
      components: ["vertex-ui", "vertex-api"],
      additionalIssues: ["LSA-39"],
      featureFlag: "extended_check_in",
      dependsOn: ["CP-43"],
    },
    path,
  } satisfies Request;
  const write = { permissions: { push: true } };
  const diff = { files: [file] };
  const start = { action: "transition", sha, status: "development" } as const;
  const finish = { ...start, status: "implemented" } as const;
  const publish = { action: "merge", ...proposal } as const;

  async function create(impact: Request["impact"] = input.impact) {
    const team = randomUUID();
    const api = setup(ref, { login: "Alice" }, {});
    const { branch: name } = (await api.run({ ...input, impact }, team)) as {
      branch: string;
    };
    const run = (request: Request, ...responses: unknown[]) => {
      api.responses.push(...responses);
      return api.run({ ...request, branch: name }, team);
    };
    const pr = (overrides = {}) => review({ headRefName: name, ...overrides });
    const list = (oid: string, login: string, ...responses: unknown[]) =>
      run(
        { action: "branches" },
        [
          { name: "main", commit: { sha } },
          { name, commit: { sha: oid } },
        ],
        { login },
        ...responses
      );
    const pull = {
      number: 7,
      head: { sha, ref: name, repo: { id: 1 } },
      base: { ref: "main", repo: { id: 1 } },
      node_id: "pr7",
      labels: [{ name: "keep" }],
    };
    return { api, team, name, run, pr, list, pull };
  }

  const requestReview = { action: "openPR", sha, title: input.title } as const;
  const yes = { name: "ui-impact" };
  const no = { name: "no-ui-impact" };

  async function open() {
    const draft = await create();
    await draft.run(requestReview, ref, [], draft.pull, [yes]);
    return draft;
  }

  it("recovers a PR after labelling fails without creating another or replacing unrelated labels", async () => {
    const { api, run, pull, list } = await create();
    await expect(
      run(requestReview, ref, [], pull, Response.json({}, { status: 403 }))
    ).rejects.toThrow("label permissions");
    expect(api.requests.at(-1)).toMatchObject({
      method: "POST",
      url: expect.stringContaining("/issues/7/labels"),
      body: { labels: ["ui-impact"] },
    });
    expect(await list(sha, "Alice")).toMatchObject({
      proposals: [{ status: "draft" }],
    });
    const labels = [...pull.labels, no];
    await run(
      { ...requestReview, number: 7 },
      ref,
      [{ ...pull, labels }],
      [...labels, yes],
      [...pull.labels, yes]
    );
    expect(api.requests.at(-1)).toMatchObject({
      method: "DELETE",
      url: expect.stringContaining("/issues/7/labels/no-ui-impact"),
    });
    expect(
      api.requests.filter(
        ({ url, method }) => method === "POST" && url.endsWith("/pulls")
      )
    ).toHaveLength(1);
    expect(await list(sha, "Alice", { data: { nodes: [null] } })).toMatchObject(
      {
        proposals: [{ status: "review" }],
      }
    );
  });

  it("syncs a negative choice once and preserves delivery progress on retry", async () => {
    const { api, run, pull, pr } = await create({
      ...input.impact,
      uiImpact: false,
    });
    await run(requestReview, ref, [], pull, [no]);
    expect(api.requests.at(-1)?.body).toEqual({ labels: ["no-ui-impact"] });
    await run(start, write, pr(), diff);
    await run(requestReview, ref, [{ ...pull, labels: [no] }]);
    expect(api.requests.at(-1)?.method).toBe("GET");
    await run(finish, write, pr(), diff);
  });

  it("does not classify legacy proposals or break their commit trailers", async () => {
    const { api, run, pull } = await create({
      ...input.impact,
      uiImpact: undefined,
    });
    await run(
      { action: "commit", sha, title: "Edit", content: "text", path },
      ref,
      {
        data: { createCommitOnBranch: { commit: { oid: sha } } },
      }
    );
    await run(requestReview, ref, [], pull);
    expect(api.requests.at(-1)?.url).toMatch(/\/pulls$/);
  });

  it("rejects a fork, stale head or different PR on retry before touching labels", async () => {
    const { api, run, pull } = await create();
    for (const candidate of [
      { ...pull, head: { ...pull.head, repo: { id: 2 } } },
      { ...pull, head: { ...pull.head, sha: "other" } },
      { ...pull, number: 8 },
    ]) {
      await expect(
        run({ ...requestReview, number: 7 }, ref, [candidate])
      ).rejects.toThrow("changed");
      expect(api.requests.at(-1)?.method).toBe("GET");
    }
  });

  it("uses the persisted proposal identity and metadata on each GitHub commit", async () => {
    const { run, api, name } = await create();
    expect(proposalId(name)).toMatch(/^CP-[A-F0-9]{32}$/);
    for (const title of ["Edit one", "Edit two"]) {
      await run({ action: "commit", sha, title, content: title, path }, ref, {
        data: { createCommitOnBranch: { commit: { oid: sha } } },
      });
      expect(api.requests.at(-1)?.body).toMatchObject({
        variables: {
          input: {
            message: {
              headline: title,
              body: [
                `Change-Proposal: ${proposalId(name)}`,
                "Linear-Issue: BUILD-42",
                "Linear-Issue: LSA-39",
                "Requirement: MOBILE-REQ-001",
                "Requirement: TIME-001",
                "Semver: minor",
                "Component: vertex-ui",
                "Component: vertex-api",
                "Feature-Flag: extended_check_in",
                "Depends-On: CP-43",
              ].join("\n"),
            },
          },
        },
      });
    }
  });

  it("creates a named draft from main and scopes durable metadata by team", async () => {
    const { api, name, team, list } = await create();
    expect(name).toMatch(/^spec-in-git\/BUILD-42-change-check-in-/);
    expect(api.requests[0].body).toMatchObject({
      variables: { ref: "refs/heads/main" },
    });
    expect(api.requests[2].body).toEqual({ ref: `refs/heads/${name}`, sha });
    expect(
      await Redis.defaultClient.ttl(`spec-in-git:proposals:${team}:org/repo`)
    ).toBe(-1);
    expect(await list(sha, "alice")).toMatchObject({
      proposals: [
        {
          branch: name,
          title: input.title,
          ticket: input.ticket,
          body: input.body,
          author: "Alice",
          status: "draft",
          paths: [path],
          mine: true,
          needsReview: false,
          outdated: false,
          sha,
        },
      ],
    });
    const other = setup([{ name }, { name: branch }], { login: "Alice" });
    expect(await other.run({ action: "branches" })).toEqual({
      branches: [branch],
      login: "Alice",
    });
    await expect(other.run({ ...publish, branch: name })).rejects.toThrow(
      "metadata"
    );
    expect(other.requests).toHaveLength(2);
  });

  it("requires current approval, sequential delivery and the existing merge checks", async () => {
    const { api, run, pr, list } = await open();
    expect(await run({ action: "review" }, pr(), diff)).toMatchObject({
      pr: { canMerge: false, reason: expect.stringContaining("implemented") },
    });
    await expect(run(publish, pr(), diff)).rejects.toThrow("implemented");
    await expect(run(finish, write, pr(), diff)).rejects.toThrow("transition");
    await expect(run(start, { permissions: { push: false } })).rejects.toThrow(
      "write access"
    );
    await expect(
      run({ ...start, sha: "old" }, write, pr(), diff)
    ).rejects.toThrow("approval");
    await expect(run(start, write, pr({ number: 8 }), diff)).rejects.toThrow(
      "approval"
    );
    const incomplete = pr();
    incomplete.data.repository.pullRequests.nodes[0].headRef.target.statusCheckRollup.contexts.nodes[1].conclusion =
      "FAILURE";
    await expect(run(start, write, incomplete, diff)).rejects.toThrow(
      "approval"
    );
    await run(start, write, pr(), diff);
    await expect(
      run(finish, write, pr({ reviewDecision: "CHANGES_REQUESTED" }), diff)
    ).rejects.toThrow("approval");
    await run(finish, write, pr(), diff);
    await expect(run(publish, pr({ baseRef: null }), diff)).rejects.toThrow(
      "protection"
    );
    await expect(run(publish, pr(), diff, { merged: false })).rejects.toThrow(
      "did not merge"
    );
    await run(publish, pr(), diff, { merged: true });
    expect(api.requests.at(-1)).toMatchObject({ method: "PUT", body: { sha } });
    expect(await list(sha, "Alice")).toMatchObject({
      proposals: [{ status: "published" }],
    });
    await expect(run(start)).rejects.toThrow("closed");
  });

  it("resets delivery and remembers affected paths when the head advances", async () => {
    const { run, pr, list } = await open();
    await run(start, write, pr(), diff);
    await run(finish, write, pr(), diff);
    const next = "b".repeat(40);
    const second = "specs/second.md";
    await run(
      { action: "commit", sha, title: "Update", path: second, content: "new" },
      ref,
      { data: { createCommitOnBranch: { commit: { oid: next } } } }
    );
    expect(await list(next, "Bob", { data: { nodes: [null] } })).toMatchObject({
      proposals: [
        {
          sha: next,
          paths: [path, second],
          status: "review",
          mine: false,
          needsReview: false,
          approvalInvalidated: true,
        },
      ],
    });
    const approved = pr({
      headRefOid: next,
      headRef: {
        target: {
          ...pr().data.repository.pullRequests.nodes[0].headRef.target,
          oid: next,
        },
      },
    });
    await expect(
      run({ ...publish, sha: next }, approved, diff)
    ).rejects.toThrow("implemented");
  });

  it("invalidates an approval made on GitHub before development starts", async () => {
    const { run, pr, list } = await open();
    const next = "b".repeat(40);
    const approved = {
      data: {
        nodes: [
          {
            ...pr().data.repository.pullRequests.nodes[0],
            state: "OPEN",
            id: "pr7",
          },
        ],
      },
    };
    expect(await list(sha, "Bob", approved)).toMatchObject({
      proposals: [{ status: "approved", needsReview: false }],
    });
    await run(
      { action: "commit", sha, title: "More changes", path, content: "new" },
      ref,
      approved,
      { data: { createCommitOnBranch: { commit: { oid: next } } } }
    );
    expect(await list(next, "Alice", approved)).toMatchObject({
      proposals: [
        {
          status: "review",
          approvalInvalidated: true,
          needsReview: false,
          paths: [path],
        },
      ],
    });
  });

  it("pins abandonment to the live head and rejects further mutations", async () => {
    const { run, list } = await create();
    const abandon = { ...start, status: "abandoned" } as const;
    await expect(run({ ...abandon, sha: "old" }, write, ref)).rejects.toThrow(
      "changed"
    );
    await run(abandon, write, ref);
    expect(await list(sha, "Alice")).toMatchObject({
      proposals: [{ status: "abandoned" }],
    });
    await expect(run({ action: "commit", sha })).rejects.toThrow("closed");
    await expect(
      run({ action: "submitReview", ...proposal, event: "APPROVE" })
    ).rejects.toThrow("closed");
    await expect(run(publish)).rejects.toThrow("closed");
  });
});
