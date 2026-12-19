import { execFile } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { ValidationError } from "@server/errors";
import type { Proposal, PullRequest, Request } from "../shared/types";
import { demoPilot } from "./demoSeed";
import { changedLines } from "./operations";
import { proposalBranch, proposalTrailers } from "./proposals";
import { systemVersions, verifyRelease } from "./releases";
import { branch as branchName, specPath } from "./schema";
import { validateSnapshot } from "./specification";

const run = promisify(execFile);
const empty = "0".repeat(40);
const main = "refs/heads/main";
const proposalRefs = "refs/proposals/";
const seed = {
  "specs/mobile/check-in.md": `---
id: MOBILE
domain: mobile
layer: product
status: approved
owners: [product]
impacts: [scheduling]
---
# Mobile check-in

## MOBILE-REQ-001 · Arrival window

Patients can check in **15 minutes** before their appointment.

## MOBILE-REQ-002 · Confirmation

After check-in, show the appointment time and the waiting room number.
`,
  "specs/scheduling/reminders.md": `---
id: SCHED
domain: scheduling
layer: product
status: approved
owners: [product, scheduling]
impacts: [mobile]
---
# Appointment reminders

## SCHED-REQ-001 · Delivery

Send a reminder 24 hours before the appointment.
`,
};

interface Review {
  number: number;
  title: string;
  description?: string;
  sha: string;
  decision: string;
  threads: PullRequest["threads"];
  notes: string[];
  nextId: number;
}

interface ProposalState extends Pick<
  Proposal,
  | "title"
  | "ticket"
  | "body"
  | "author"
  | "status"
  | "approvalInvalidated"
  | "impact"
> {
  userId: string;
  base: string;
  path?: string;
}

function terminal({ status }: ProposalState) {
  return status === "published" || status === "abandoned";
}

/** Operate only on a workspace's bare demo repository, never Outline's checkout. */
export async function executeDemo(
  dir: string,
  author: string,
  input: Request,
  userId: string = author,
  pilotDirectory?: string
) {
  const { action, branch, path, title, body, ticket } = input;
  const identity = author.replace(/[\r\n<>]/g, "").trim() || "Demo editor";

  async function git(args: string[], stdin = "", index?: string) {
    const result = run("git", [`--git-dir=${dir}`, ...args], {
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: identity,
        GIT_COMMITTER_NAME: identity,
        GIT_AUTHOR_EMAIL: "editor@demo.invalid",
        GIT_COMMITTER_EMAIL: "editor@demo.invalid",
        GIT_INDEX_FILE: index,
      },
      timeout: 10000,
      maxBuffer: 8 * 1024 * 1024,
    });
    result.child.stdin
      ?.on("error", () => {
        // An early Git exit is reported by the process promise.
      })
      .end(stdin);
    return (await result).stdout;
  }

  const blob = async (text: string) =>
    (await git(["hash-object", "-w", "--stdin"], text)).trim();

  async function loadProposal(oid: string): Promise<ProposalState> {
    return JSON.parse(await git(["cat-file", "blob", oid]));
  }

  async function loadReview(oid: string, head: string): Promise<Review> {
    const review: Review = JSON.parse(await git(["cat-file", "blob", oid]));
    if (review.sha !== head) {
      review.sha = head;
      review.decision = "REVIEW_REQUIRED";
      review.threads.forEach((thread) => {
        thread.outdated = true;
      });
    }
    return review;
  }

  async function changedPaths(from: string, to: string) {
    return (await git(["diff", "--name-only", "--no-renames", "-z", from, to]))
      .split("\0")
      .filter(Boolean);
  }

  async function update(commands: string[]) {
    await git(["update-ref", "--stdin"], `${commands.join("\n")}\n`).catch(
      () => {
        throw ValidationError("The local proposal changed. Refresh and retry.");
      }
    );
  }

  async function commit(
    files: Record<string, string>,
    message: string,
    parent?: string
  ) {
    const index = join(dir, `index-${randomUUID()}`);
    try {
      if (parent) {
        await git(["read-tree", parent], "", index);
      }
      for (const [name, text] of Object.entries(files)) {
        await git(
          [
            "update-index",
            "--add",
            "--cacheinfo",
            "100644",
            await blob(text),
            name,
          ],
          "",
          index
        );
      }
      const tree = (await git(["write-tree"], "", index)).trim();
      return (
        await git(
          ["commit-tree", tree, ...(parent ? ["-p", parent] : [])],
          message
        )
      ).trim();
    } finally {
      await rm(index, { force: true });
    }
  }

  if (action === "branches") {
    await mkdir(dir, { recursive: true });
    await git(["init", "--bare", "--initial-branch=main", "--quiet", dir]);
  }
  async function readRefs() {
    const refs = new Map<string, string>();
    for (const line of (
      await git([
        "for-each-ref",
        "--format=%(refname) %(objectname)",
        "refs/heads",
        "refs/demo",
        "refs/tags",
        proposalRefs,
      ])
    ).split("\n")) {
      const [name, oid] = line.split(" ");
      if (oid) {
        refs.set(name, oid);
      }
    }
    return refs;
  }
  let refs = await readRefs();
  if (action === "branches") {
    if (!refs.size) {
      const pilot = pilotDirectory
        ? await demoPilot(pilotDirectory)
        : undefined;
      const mobile = "specs/mobile/check-in.md";
      const product = "specs/domains/learningspace/debrief/product.md";
      const foundation = Object.fromEntries(
        Object.entries(pilot?.[product] ? pilot : {}).filter(
          ([key, text]) =>
            /^specs\/(architecture|contracts)\//.test(key) &&
            /^status: approved$/m.test(text.split("\n---\n")[0])
        )
      );
      const first = await commit(
        { ...seed, ...foundation },
        "Demo: initial specifications"
      );
      const latest = await commit(
        {
          [mobile]: seed[mobile].replace(
            "appointment time",
            "appointment time with venue time zone"
          ),
        },
        "Demo: include the venue time zone",
        first
      );
      const commands = [
        `create ${main} ${latest}`,
        `create refs/tags/v1.8.0 ${first}`,
        `create refs/tags/v1.9.0 ${latest}`,
      ];
      if (pilot?.[product]) {
        // The pilot reviews the product and engineering pages as one change.
        const files = Object.fromEntries(
          Object.entries(pilot).filter(([key]) =>
            [
              product,
              "specs/domains/learningspace/debrief/engineering.md",
            ].includes(key)
          )
        );
        const requirements = Array.from(
          pilot[product].matchAll(/^#{2,6}\s+(REQ-\d+)\b/gm),
          (match) => match[1]
        );
        const state: ProposalState = {
          title: "LearningSpace Debrief",
          ticket: "LSA-39",
          author: identity,
          userId,
          base: latest,
          status: "draft",
          path: product,
          body: "Review the Debrief handoff, lifecycle and timeline before release.",
          impact: {
            requirements,
            components: ["vertex-ui", "learningspace-api"],
            semver: "minor",
            uiImpact: true,
          },
        };
        const name = proposalBranch(state.ticket, state.title);
        const draft = await commit(
          files,
          `${state.title}\n\n${proposalTrailers(name, state)}\n`,
          latest
        );
        commands.push(
          `create refs/heads/${name} ${draft}`,
          `create ${proposalRefs}${name} ${await blob(JSON.stringify(state))}`
        );
      } else if (pilot) {
        const draft = await commit(
          pilot,
          "Demo: unshipped pilot proposal",
          latest
        );
        commands.push(`create refs/heads/demo/pilot-proposal ${draft}`);
      }
      await update(commands).catch(async () => {
        // A second tab may have initialized the same workspace concurrently.
        await git(["rev-parse", "--verify", main]);
      });
      refs = await readRefs();
    }
    const branches = [...refs.keys()]
      .filter((name) => name.startsWith("refs/heads/") && name !== main)
      .map((name) => name.slice("refs/heads/".length))
      .filter((name) => branchName.safeParse(name).success);
    const proposals: Proposal[] = [];
    for (const name of branches) {
      const oid = refs.get(proposalRefs + name);
      const head = refs.get(`refs/heads/${name}`);
      if (!oid || !head) {
        continue;
      }
      const state = await loadProposal(oid);
      const { userId: owner, base, path: initial, ...details } = state;
      const paths = new Set(initial ? [initial] : []);
      for (const file of await changedPaths(base, head)) {
        paths.add(file);
      }
      proposals.push({
        ...details,
        branch: name,
        sha: head,
        paths: [...paths],
        mine: owner === userId,
        needsReview: state.status === "review",
        outdated: !terminal(state) && base !== refs.get(main),
      });
    }
    return {
      branches: ["main", ...branches],
      releases: systemVersions(
        [...refs].flatMap(([name, sha]) =>
          name.startsWith("refs/tags/")
            ? [{ tag: name.slice("refs/tags/".length), sha }]
            : []
        )
      ),
      proposals,
      login: identity,
      canWrite: true,
    };
  }

  const base = refs.get(main);
  if (!base) {
    throw ValidationError("Refresh the local workspace.");
  }
  if (input.release && (branch || (action !== "tree" && action !== "read"))) {
    throw ValidationError("System versions are read-only.");
  }
  if (action === "createProposal") {
    if (!ticket || !title || !body?.trim() || branch || input.base) {
      throw ValidationError(
        "Include a change title, Linear ticket and reason."
      );
    }
    if (
      path &&
      !(
        await git(["--literal-pathspecs", "ls-tree", "-z", base, "--", path])
      ).startsWith("100644 blob ")
    ) {
      throw ValidationError("Choose an existing specification on main.");
    }
    const name = proposalBranch(ticket, title);
    const state: ProposalState = {
      title,
      ticket,
      impact: input.impact,
      body,
      author: identity,
      userId,
      base,
      path,
      status: "draft",
    };
    await update([
      `verify ${main} ${base}`,
      `create refs/heads/${name} ${base}`,
      `create ${proposalRefs}${name} ${await blob(JSON.stringify(state))}`,
    ]);
    return { branch: name };
  }
  if (!branch && !input.release) {
    throw ValidationError("Refresh the local workspace.");
  }
  const ref = `refs/heads/${branch}`;
  if (action === "createBranch") {
    await git(["update-ref", ref, base, empty]).catch(() => {
      throw ValidationError("Choose a new, valid proposal name.");
    });
    return { branch };
  }
  const sha = input.release
    ? verifyRelease(input.release, refs.get(`refs/tags/${input.release.tag}`))
    : refs.get(ref);
  if (!sha) {
    throw ValidationError("Proposal not found. Refresh the branch list.");
  }
  if (action === "tree") {
    const paths = (
      await git(["ls-tree", "-rz", "--name-only", sha, "--", "specs/"])
    )
      .split("\0")
      .filter((name) => specPath.safeParse(name).success);
    return { paths, sha };
  }
  if (action === "read") {
    return { content: await git(["cat-file", "blob", `${sha}:${path}`]), sha };
  }
  if (!branch || branch === "main") {
    throw ValidationError("Main is read-only.");
  }
  if (action !== "review" && sha !== input.sha) {
    throw ValidationError("Proposal changed. Refresh before continuing.");
  }

  const proposalRef = proposalRefs + branch;
  const proposalOid = refs.get(proposalRef);
  const proposal = proposalOid ? await loadProposal(proposalOid) : undefined;
  if (proposal && terminal(proposal) && action !== "review") {
    throw ValidationError("This proposal is closed and read-only.");
  }
  const reviewRef = `refs/demo/${branch}`;
  const previous = refs.get(reviewRef);

  // A single Git transaction protects the head, delivery state, and review.
  // In particular, a concurrent approval cannot survive a new commit.
  async function save({
    head,
    review,
    publish,
  }: {
    head?: string;
    review?: Review;
    publish?: boolean;
  }) {
    const commands = [
      head ? `update ${ref} ${head} ${sha}` : `verify ${ref} ${sha}`,
      publish ? `update ${main} ${sha} ${base}` : `verify ${main} ${base}`,
    ];
    if (proposal) {
      const oid = await blob(JSON.stringify(proposal));
      commands.push(`update ${proposalRef} ${oid} ${proposalOid}`);
    }
    if (review) {
      const oid = await blob(JSON.stringify(review));
      commands.push(`update ${reviewRef} ${oid} ${previous ?? empty}`);
    } else if (publish && !proposal) {
      commands.push(`delete ${reviewRef} ${previous}`);
    } else {
      commands.push(`verify ${reviewRef} ${previous ?? empty}`);
    }
    await update(commands);
  }
  if (action === "transition") {
    const { status } = input;
    if (
      !proposal ||
      !(
        status === "abandoned" ||
        (status === "development" && proposal.status === "approved") ||
        (status === "implemented" && proposal.status === "development")
      )
    ) {
      throw ValidationError("Invalid proposal transition. Refresh and retry.");
    }
    proposal.status = status;
    await save({});
    return {};
  }
  if (action === "commit" && path && input.content !== undefined && title) {
    if (
      input.create &&
      (await git(["--literal-pathspecs", "ls-tree", "-z", sha, "--", path]))
    ) {
      throw ValidationError("This path already exists. Choose another name.");
    }
    const message = proposal
      ? `${title}\n\n${proposalTrailers(branch, proposal)}\n`
      : title;
    const next = await commit({ [path]: input.content }, message, sha);
    if (
      proposal &&
      proposal.status !== "draft" &&
      proposal.status !== "review"
    ) {
      proposal.approvalInvalidated = true;
      proposal.status = "review";
    }
    await save({
      head: next,
      review: previous ? await loadReview(previous, next) : undefined,
    });
    return { sha: next };
  }
  if (!previous && action === "review") {
    return { pr: null };
  }
  // Retain the original comparison after publication, even as main advances.
  const ancestor =
    proposal?.base ?? (await git(["merge-base", base, sha])).trim();
  const names = await changedPaths(ancestor, sha);
  if (
    !names.length ||
    names.some((name) => !specPath.safeParse(name).success)
  ) {
    throw ValidationError(
      "Save a change under specs/ before opening a review."
    );
  }
  if (action === "openPR" && !previous && title) {
    const number = randomInt(1, 100000);
    if (proposal) {
      proposal.status = "review";
    }
    await save({
      review: {
        number,
        title,
        description: body,
        sha,
        decision: "REVIEW_REQUIRED",
        threads: [],
        notes: [],
        nextId: 1,
      },
    });
    return { number };
  }
  if (!previous || action === "openPR") {
    throw ValidationError("Review changed. Refresh the proposal.");
  }
  const review = await loadReview(previous, sha);
  const files: PullRequest["files"] = [];
  const documents = new Map<string, string>();
  const paths = await git([
    "ls-tree",
    "-rz",
    "--name-only",
    sha,
    "--",
    "specs/",
  ]);
  for (const name of paths.split("\0").filter((item) => item.endsWith(".md"))) {
    documents.set(name, await git(["cat-file", "blob", `${sha}:${name}`]));
  }
  let validationError: string | undefined;
  try {
    validateSnapshot(documents);
  } catch (error) {
    validationError =
      error instanceof Error ? error.message : "Invalid specifications.";
  }
  for (const name of names) {
    const patch = await git([
      "diff",
      "--no-renames",
      "--no-color",
      ancestor,
      sha,
      "--",
      name,
    ]);
    files.push({
      path: name,
      status: patch.includes("\nnew file mode ") ? "added" : "modified",
      changes: changedLines(patch),
      incomplete: false,
    });
  }
  let reason = "";
  if (proposal && terminal(proposal)) {
    reason = "This proposal is closed and read-only.";
  } else if (ancestor !== base) {
    reason = "Main has moved. Create a new proposal from main.";
  } else if (validationError) {
    reason = validationError;
  } else if (review.threads.some((thread) => !thread.resolved)) {
    reason = "Resolve all conversations.";
  } else if (review.decision !== "APPROVED") {
    reason = "Select Approve and submit your demo review.";
  } else if (proposal && proposal.status !== "implemented") {
    reason = "Complete development and mark the proposal implemented.";
  }
  if (action === "review") {
    const pr: PullRequest = {
      number: review.number,
      title: review.title,
      sha,
      decision: review.decision,
      threads: review.threads,
      files,
      requiresCodeOwners: false,
      canMerge: !reason,
      reason,
      checks: [
        {
          name: "Demo · validate-specs",
          status: validationError ? "FAILURE" : "SUCCESS",
        },
      ],
      demo: { description: review.description, notes: review.notes },
    };
    return { pr };
  }
  if (review.number !== input.number) {
    throw ValidationError("Refresh the review before continuing.");
  }
  if (action === "merge") {
    if (reason) {
      throw ValidationError(reason);
    }
    if (proposal) {
      proposal.status = "published";
    }
    await save({ publish: true });
    return {};
  }
  if (action === "submitReview" && input.event) {
    if (input.event !== "COMMENT") {
      review.decision =
        input.event === "APPROVE" ? "APPROVED" : "CHANGES_REQUESTED";
      if (proposal) {
        if (input.event === "APPROVE") {
          if (proposal.status === "review") {
            proposal.status = "approved";
          }
          delete proposal.approvalInvalidated;
        } else {
          proposal.status = "review";
        }
      }
    }
    if (body) {
      review.notes.push(`${identity}: ${body}`);
    }
  } else if (action === "resolveThread") {
    const thread = review.threads.find((item) => item.id === input.threadId);
    if (!thread) {
      throw ValidationError("Conversation not found.");
    }
    thread.resolved = !!input.resolved;
  } else if (action === "comment" && body) {
    const comment = { id: review.nextId++, author: identity, body };
    if (input.commentId) {
      const thread = review.threads.find((item) =>
        item.comments.some((c) => c.id === input.commentId)
      );
      if (!thread) {
        throw ValidationError("Conversation not found.");
      }
      thread.comments.push(comment);
    } else {
      const file = files.find((item) => item.path === path);
      if (
        !file ||
        !input.line ||
        !file.changes.some(
          (c) => c.line === input.line && c.side === (input.side ?? "RIGHT")
        )
      ) {
        throw ValidationError("Choose a changed line.");
      }
      review.threads.push({
        id: randomUUID(),
        path: file.path,
        line: input.line,
        resolved: false,
        outdated: false,
        comments: [comment],
      });
    }
  } else {
    throw ValidationError("Invalid demo action.");
  }
  await save({ review });
  return {};
}
