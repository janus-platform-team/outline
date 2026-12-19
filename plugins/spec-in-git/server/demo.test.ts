import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";
import { afterEach, beforeEach, expect, it } from "vitest";
import { newSpecDraft, proposalId, type Request } from "../shared/types";
import { executeDemo } from "./demo";
import frontmatter from "./frontmatter.json";
import { operation } from "./schema";

const branch = "feat/LSA-40-sample";
const path = "specs/mobile/check-in.md";
let dir: string;

function run(input: Request) {
  return executeDemo(
    dir,
    "Local editor",
    operation.parse({ branch, ...input })
  );
}

async function read(name = branch) {
  const result = await run({ action: "read", branch: name, path });
  if (!("content" in result) || !result.content || !result.sha) {
    throw new Error("Missing local specification");
  }
  return { content: result.content, sha: result.sha };
}

async function proposal(name = branch) {
  const result = await run({ action: "review", branch: name });
  if (!("pr" in result) || !result.pr) {
    throw new Error("Missing local review");
  }
  return result.pr;
}

const change = {
  title: "Earlier check-in",
  ticket: "LSA-40",
  impact: {
    requirements: ["MOBILE-REQ-001"],
    components: ["vertex-ui", "vertex-api"],
    semver: "minor",
    uiImpact: true,
    featureFlag: "extended_check_in",
    dependsOn: ["CP-43"],
  },
  body: "Give patients more time.",
};

async function createManaged(initial?: string) {
  const result = await executeDemo(
    dir,
    "Local editor",
    operation.parse({ action: "createProposal", ...change, path: initial }),
    "owner"
  );
  if (!("branch" in result) || !result.branch) {
    throw new Error("Missing proposal branch");
  }
  return result.branch;
}

async function list(userId = "owner") {
  const result = await executeDemo(
    dir,
    "Local editor",
    { action: "branches" },
    userId
  );
  if (!("proposals" in result) || !result.proposals) {
    throw new Error("Missing proposal list");
  }
  return result.proposals;
}

async function openManaged(name: string, text: string) {
  const original = await read(name);
  await run({
    action: "commit",
    branch: name,
    sha: original.sha,
    title: change.title,
    path,
    content: `${original.content}\n${text}\n`,
  });
  const { sha } = await read(name);
  await run({ action: "openPR", branch: name, sha, title: change.title });
  return { branch: name, sha, number: (await proposal(name)).number };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "spec-in-git-"));
  await run({ action: "branches" });
  await run({ action: "createBranch" });
});

afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

it("persists distinct, pinned snapshots and rejects a mismatched SHA", async () => {
  const result = await run({ action: "branches" });
  if (!("releases" in result) || !result.releases) {
    throw new Error("Missing versions");
  }
  const [latest, old] = result.releases;
  expect(result.releases.map((item) => item.tag)).toEqual(["v1.9.0", "v1.8.0"]);
  expect(latest.sha).not.toEqual(old.sha);
  const readTag = (release: typeof latest) =>
    run({ action: "read", branch: undefined, release, path });
  expect(await readTag(old)).toMatchObject({
    sha: old.sha,
    content: expect.not.stringContaining("venue time zone"),
  });
  expect(await readTag(latest)).toMatchObject({
    sha: latest.sha,
    content: expect.stringContaining("venue time zone"),
  });
  await expect(readTag({ ...old, sha: latest.sha })).rejects.toThrow(
    "version changed"
  );
});

it("imports only opted-in local Markdown into a separate fresh demo branch", async () => {
  const specs = join(dir, "onespace-sdd", "specs");
  const fresh = join(dir, "fresh.git");
  await mkdir(specs, { recursive: true });
  await writeFile(join(specs, "pilot.md"), "# Unshipped");
  await writeFile(join(specs, ".hidden.md"), "# Private");
  await symlink(join(specs, ".hidden.md"), join(specs, "link.md"));
  const init = () =>
    executeDemo(fresh, "Editor", { action: "branches" }, "editor", specs);
  await init();
  await writeFile(join(specs, "pilot.md"), "changed");
  await init();
  const pilot = "demo/pilot-proposal";
  expect(
    await executeDemo(fresh, "Editor", {
      action: "read",
      branch: pilot,
      path: "specs/pilot.md",
    })
  ).toMatchObject({ content: "# Unshipped" });
  expect(
    await executeDemo(fresh, "Editor", { action: "tree", branch: pilot })
  ).toMatchObject({
    paths: [path, "specs/pilot.md", "specs/scheduling/reminders.md"],
  });
  expect(
    await executeDemo(fresh, "Editor", { action: "tree", branch: "main" })
  ).toMatchObject({ paths: [path, "specs/scheduling/reminders.md"] });
});

it("seeds Debrief as a managed draft and reviews linked layers together", async () => {
  const specs = join(dir, "onespace-sdd", "specs");
  const folder = join(specs, "domains", "learningspace", "debrief");
  const fresh = join(dir, "debrief.git");
  await mkdir(folder, { recursive: true });
  const impact = { ...change.impact, requirements: ["REQ-027"] };
  await writeFile(
    join(folder, "product.md"),
    newSpecDraft([], "Handoff", "debrief", "product", impact).content
  );
  await writeFile(
    join(folder, "engineering.md"),
    newSpecDraft([], "Contract", "debrief", "engineering", impact).content
  );
  await writeFile(join(folder, "notes.md"), "# Not part of the proposal");
  const workspace = await executeDemo(
    fresh,
    "Editor",
    { action: "branches" },
    "editor",
    process.env.SDD_INTEGRATION_SPECS || specs
  );
  if (!("proposals" in workspace) || !workspace.proposals?.[0]) {
    throw new Error("Missing Debrief proposal");
  }
  const draft = workspace.proposals[0];
  expect(draft.status).toBe("draft");
  expect(draft.impact?.requirements).toContain("REQ-027");
  expect([...draft.paths].sort()).toEqual([
    "specs/domains/learningspace/debrief/engineering.md",
    "specs/domains/learningspace/debrief/product.md",
  ]);
  const { branch, sha, title } = draft;
  await executeDemo(fresh, "Editor", { action: "openPR", branch, sha, title });
  const review = await executeDemo(fresh, "Editor", {
    action: "review",
    branch,
  });
  expect(review).toMatchObject({ pr: { checks: [{ status: "SUCCESS" }] } });
  const current = await executeDemo(fresh, "Editor", {
    action: "tree",
    branch: "main",
  });
  expect(current).not.toMatchObject({
    paths: expect.arrayContaining(draft.paths),
  });
  // Optional cross-check against the env checkout, using only simulated
  // approvals and image evidence. The spec commit and tags are real demo Git objects.
  const planner = process.env.SDD_INTEGRATION_PLANNER;
  if (planner) {
    const specCommit = execFileSync(
      "git",
      [`--git-dir=${fresh}`, "rev-parse", "refs/tags/v1.9.0"],
      {
        encoding: "utf8",
      }
    ).trim();
    const changes = { [proposalId(branch)]: sha };
    const components = {
      "vertex-ui": `sha256:${"a".repeat(64)}`,
      "learningspace-api": `sha256:${"b".repeat(64)}`,
    };
    const builds = Object.fromEntries(
      Object.entries(components).map(([component, digest]) => [
        component,
        {
          component,
          digest,
          environment: "prod",
          source: digest.slice(7, 47),
          changes,
        },
      ])
    );
    const request = join(dir, "rehearsal.json");
    await writeFile(
      request,
      JSON.stringify({
        environment: "prod",
        baseline: { version: "v1.9.0", specCommit, active: {} },
        approved: changes,
        components,
        builds,
        flags: {},
      })
    );
    const report = execFileSync("python3", ["-B", planner, fresh, request], {
      encoding: "utf8",
    });
    expect(JSON.parse(report)).toMatchObject({
      outcome: "candidate",
      version: "v1.10.0",
      activate: changes,
      specTree: execFileSync(
        "git",
        [`--git-dir=${fresh}`, "rev-parse", `${sha}:specs`],
        {
          encoding: "utf8",
        }
      ).trim(),
    });
  }
});

it("persists the proposal's canonical trailers in real Git history", async () => {
  const name = await createManaged(path);
  const { sha } = await openManaged(name, "Earlier arrival");
  expect(
    execFileSync(
      "git",
      [`--git-dir=${dir}`, "show", "-s", "--format=%B", sha],
      { encoding: "utf8" }
    ).trim()
  ).toEqual(
    [
      change.title,
      "",
      `Change-Proposal: ${proposalId(name)}`,
      "Linear-Issue: LSA-40",
      "Requirement: MOBILE-REQ-001",
      "Semver: minor",
      "Component: vertex-ui",
      "Component: vertex-api",
      "Feature-Flag: extended_check_in",
      "Depends-On: CP-43",
    ].join("\n")
  );
});

it("keeps root and nested draft metadata consistent with the chosen file", async () => {
  const specs = process.env.SDD_INTEGRATION_SPECS;
  if (specs) {
    expect(
      JSON.parse(
        await readFile(join(specs, "../schema/frontmatter.json"), "utf8")
      )
    ).toEqual(frontmatter);
  }
  const root = newSpecDraft(
    [],
    "通知",
    "",
    "product",
    change.impact,
    "123-notifications"
  );
  expect(root.path).toBe("specs/123-notifications.md");
  expect(root.content).toContain("## MOBILE-REQ-001");
  expect(load(root.content.split("---")[1])).toMatchObject({
    id: "SPEC-123-NOTIFICATIONS",
    domain: "general",
  });
  const nested = newSpecDraft(
    ["specs/app/null/Plan.md"],
    "Plan",
    "app/null",
    "engineering",
    change.impact
  );
  expect(nested.content).toContain("[[MOBILE-REQ-001]]");
  expect(nested.path).toBe("specs/app/null/plan-2.md");
  expect(load(nested.content.split("---")[1])).toMatchObject({
    id: "APP-NULL-PLAN-2",
    domain: "null",
    owners: ["engineering"],
    layer: "engineering",
  });
});

it("creates a unique draft on the proposal without replacing a file", async () => {
  const title = "Chéck in!";
  const impact = { ...change.impact, requirements: ["MOBILE-REQ-003"] };
  const draft = newSpecDraft([path], title, "mobile", "product", impact);
  expect(draft.path).toBe("specs/mobile/check-in-2.md");
  expect(
    newSpecDraft([path], title, "mobile", "product", impact, "check-in").exists
  ).toBe(true);
  expect(load(draft.content.split("---")[1])).toEqual({
    id: "MOBILE-CHECK-IN-2",
    domain: "mobile",
    layer: "product",
    status: "proposed",
    owners: ["product"],
    impacts: impact.components,
  });
  expect(draft.content).toContain(`# ${title}\n`);
  expect(draft.content).toContain("## MOBILE-REQ-003");
  const original = await read();
  const create = {
    action: "commit",
    create: true,
    title,
    sha: original.sha,
    path: draft.path,
    content: draft.content,
  } as const;
  await expect(run({ ...create, path })).rejects.toThrow("already exists");
  await run(create);
  await expect(run(create)).rejects.toThrow("changed");
  const { sha } = await read();
  await expect(
    run({ ...create, sha, content: draft.content + "replacement" })
  ).rejects.toThrow("already exists");
  expect(await run({ action: "read", path: draft.path })).toEqual({
    sha,
    content: draft.content,
  });
  expect(await run({ action: "tree", branch: "main" })).toMatchObject({
    sha: original.sha,
  });
  await run({ action: "openPR", title, sha });
  expect(await proposal()).toMatchObject({
    checks: [{ status: "SUCCESS" }],
    files: [{ path: draft.path, status: "added" }],
  });
});

it("persists real local edits and publishes only the approved, resolved proposal", async () => {
  expect(await run({ action: "branches" })).toMatchObject({
    branches: ["main", branch],
    canWrite: true,
  });
  expect(await run({ action: "tree" })).toMatchObject({
    paths: [path, "specs/scheduling/reminders.md"],
  });
  const old = await read("main");
  expect(await read()).toEqual(old);
  const content = old.content.replace("15 minutes", "30 minutes");
  const change = {
    action: "commit",
    sha: old.sha,
    title: "Extend window",
    content,
    path,
  } as const;
  await run(change);
  await expect(run(change)).rejects.toThrow("changed");
  const { sha } = await read();
  expect(sha).not.toEqual(old.sha);
  expect(await read("main")).toEqual(old);
  await run({
    action: "openPR",
    sha,
    title: "Check-in",
    body: "Allow earlier arrivals",
  });
  const pr = await proposal();
  const target = { sha, number: pr.number };
  expect(pr.demo?.description).toBe("Allow earlier arrivals");
  expect(pr.canMerge).toBe(false);
  const addition = pr.files[0].changes.find((line) => line.side === "RIGHT");
  expect(addition?.text).toContain("30 minutes");
  await run({
    ...target,
    action: "comment",
    path,
    line: addition?.line,
    body: "Confirmed?",
  });
  await run({ ...target, action: "comment", commentId: 1, body: "Yes" });
  await run({ ...target, action: "submitReview", event: "APPROVE" });
  await expect(run({ ...target, action: "merge" })).rejects.toThrow("Resolve");
  const [thread] = (await proposal()).threads;
  expect(thread.comments).toHaveLength(2);
  await run({
    ...target,
    action: "resolveThread",
    threadId: thread.id,
    resolved: true,
  });
  expect((await proposal()).canMerge).toBe(true);
  await run({ ...target, action: "merge" });
  expect(await read("main")).toEqual({ sha, content });
  expect(await run({ action: "review" })).toEqual({ pr: null });
});

it("blocks failed CI, resets stale approvals and refuses to overwrite newer main", async () => {
  const original = await read();
  const change = {
    action: "commit",
    path,
    sha: original.sha,
    title: "Change",
  } as const;
  await run({ action: "createBranch", branch: "other" });
  await run({ ...change, content: original.content + "\n[[UNKNOWN]]\n" });
  const bad = await read();
  await run({ action: "openPR", title: "Review", sha: bad.sha });
  const { number, checks } = await proposal();
  expect(checks[0].status).toBe("FAILURE");
  await run({ action: "submitReview", number, sha: bad.sha, event: "APPROVE" });
  await expect(run({ action: "merge", number, sha: bad.sha })).rejects.toThrow(
    "unknown reference"
  );
  await run({
    ...change,
    sha: bad.sha,
    content: original.content + "\nUpdated\n",
  });
  const { sha } = await read();
  expect((await proposal()).decision).toBe("REVIEW_REQUIRED");
  await run({ action: "submitReview", number, sha, event: "APPROVE" });
  await run({
    ...change,
    branch: "other",
    content: original.content + "\nOther\n",
  });
  const other = await read("other");
  await run({
    action: "openPR",
    branch: "other",
    sha: other.sha,
    title: "Other",
  });
  const result = await run({ action: "review", branch: "other" });
  if (!("pr" in result) || !result.pr) {
    throw new Error("Missing second PR");
  }
  const second = { branch: "other", number: result.pr.number, sha: other.sha };
  await run({ ...second, action: "submitReview", event: "APPROVE" });
  await run({ ...second, action: "merge" });
  await expect(run({ action: "merge", number, sha })).rejects.toThrow(
    "Main has moved"
  );
  expect(await read("main")).toEqual(other);
});

it("tracks real changes plus the initial spec, without exposing private identity or inventing proposals", async () => {
  expect(await list()).toEqual([]);
  await expect(createManaged("specs/missing.md")).rejects.toThrow("existing");
  const name = await createManaged(path);
  const original = await read("main");
  expect(await list()).toEqual([
    {
      ...change,
      author: "Local editor",
      branch: name,
      status: "draft",
      mine: true,
      needsReview: false,
      sha: original.sha,
      paths: [path],
      outdated: false,
    },
  ]);
  expect((await list("another-user"))[0].mine).toBe(false);
  const draft = newSpecDraft(
    [],
    "Arrival",
    "mobile",
    "engineering",
    change.impact
  );
  await run({
    action: "commit",
    branch: name,
    sha: original.sha,
    create: true,
    title: change.title,
    path: draft.path,
    content: draft.content,
  });
  expect((await list())[0].paths).toEqual([path, draft.path]);
  const target = await openManaged(name, "Arrive earlier");
  expect((await proposal(name)).files).toHaveLength(2);
  expect(await list()).toMatchObject([
    {
      paths: [path, draft.path],
      status: "review",
      needsReview: true,
      mine: true,
      sha: target.sha,
    },
  ]);
});

it("allows only one of a competing draft edit and abandonment to take effect", async () => {
  const name = await createManaged();
  const original = await read(name);
  const target = { branch: name, sha: original.sha };
  const content = original.content + "\nEarlier arrivals\n";
  const results = await Promise.allSettled([
    run({ ...target, action: "commit", title: change.title, path, content }),
    run({ ...target, action: "transition", status: "abandoned" }),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled")
  ).toHaveLength(1);
  const edited = results[0].status === "fulfilled";
  const snapshot = await read(name);
  expect(snapshot.content).toBe(edited ? content : original.content);
  expect(await list()).toMatchObject([
    {
      status: edited ? "draft" : "abandoned",
      paths: edited ? [path] : [],
      sha: snapshot.sha,
    },
  ]);
});

it("requires ordered delivery and renewed approval after a new revision", async () => {
  const name = await createManaged();
  const target = await openManaged(name, "First");
  const step = { action: "transition", branch: name, sha: target.sha } as const;
  await expect(run({ ...step, status: "development" })).rejects.toThrow(
    "transition"
  );
  await run({ ...target, action: "submitReview", event: "APPROVE" });
  expect(await list()).toMatchObject([
    { status: "approved", needsReview: false },
  ]);
  await expect(run({ ...step, status: "implemented" })).rejects.toThrow(
    "transition"
  );
  await expect(run({ ...target, action: "merge" })).rejects.toThrow(
    "implemented"
  );
  await run({ ...step, status: "development" });
  expect((await proposal(name)).canMerge).toBe(false);
  await run({ ...step, status: "implemented" });
  await run({ ...target, action: "submitReview", event: "APPROVE" });
  expect((await list())[0].status).toBe("implemented");
  expect((await proposal(name)).canMerge).toBe(true);
  const revision = {
    action: "commit",
    branch: name,
    path,
    title: "Revised",
    content: (await read(name)).content + "Second\n",
    sha: target.sha,
  } as const;
  await run(revision);
  await expect(run({ ...step, status: "abandoned" })).rejects.toThrow(
    "changed"
  );
  const { sha } = await read(name);
  expect(await list()).toMatchObject([
    {
      status: "review",
      needsReview: true,
      approvalInvalidated: true,
      sha,
    },
  ]);
  expect((await proposal(name)).decision).toBe("REVIEW_REQUIRED");
  await expect(run({ ...step, sha, status: "development" })).rejects.toThrow(
    "transition"
  );
  await run({ ...target, sha, action: "submitReview", event: "APPROVE" });
  expect((await list())[0].approvalInvalidated).toBeFalsy();
  await run({
    ...target,
    sha,
    action: "submitReview",
    event: "REQUEST_CHANGES",
    body: "Revise",
  });
  expect((await list())[0].status).toBe("review");
  await run({ ...step, sha, status: "abandoned" });
  expect(await list()).toMatchObject([
    { status: "abandoned", needsReview: false },
  ]);
  await expect(run({ ...revision, sha })).rejects.toThrow("read-only");
  await expect(
    run({ ...target, sha, action: "submitReview", event: "APPROVE" })
  ).rejects.toThrow("read-only");
  expect((await read(name)).content).toBe(revision.content);
});

it("keeps published proposals immutable and blocks stale proposals even after implementation", async () => {
  const first = await createManaged();
  const second = await createManaged();
  expect(first).not.toBe(second);
  const published = await openManaged(first, "First");
  const stale = await openManaged(second, "Second");
  for (const target of [published, stale]) {
    await run({ ...target, action: "submitReview", event: "APPROVE" });
    await run({ ...target, action: "transition", status: "development" });
    await run({ ...target, action: "transition", status: "implemented" });
  }
  await run({ ...published, action: "merge" });
  expect(await list()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        branch: first,
        paths: [path],
        status: "published",
        outdated: false,
      }),
      expect.objectContaining({
        branch: second,
        status: "implemented",
        outdated: true,
      }),
    ])
  );
  await expect(
    run({ ...published, action: "transition", status: "abandoned" })
  ).rejects.toThrow("read-only");
  await expect(run({ ...stale, action: "merge" })).rejects.toThrow(
    "Main has moved"
  );
  expect(await read("main")).toEqual(await read(first));
  expect((await read(second)).content).toContain("Second");
});
