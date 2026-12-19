export const actions = [
  "branches",
  "tree",
  "createBranch",
  "createProposal",
  "transition",
  "read",
  "commit",
  "openPR",
  "review",
  "comment",
  "submitReview",
  "resolveThread",
  "merge",
] as const;

export type DeliveryStep = "development" | "implemented" | "abandoned";

export type Release = {
  tag: string;
  sha: string;
};

export const impacts = ["minor", "major", "patch"] as const;

export type Impact = {
  requirements: string[];
  components: string[];
  semver: (typeof impacts)[number];
  /** Only proposals saved before UI/UX classification may omit this. */
  uiImpact?: boolean;
  featureFlag?: string;
  dependsOn?: string[];
  additionalIssues?: string[];
};

/** Keep existing draft refs subject to the same checks as newly created ones. */
export function isProposalBranch(branch?: string) {
  return (
    !!branch &&
    (branch.startsWith("spec-in-git/") || branch.startsWith("specgit/"))
  );
}

/** The suffix is server-generated and stays the same across revisions. */
export function proposalId(branch: string) {
  return `CP-${branch.slice(branch.lastIndexOf("-") + 1).toUpperCase()}`;
}

export const issueKey = /^[A-Z][A-Z0-9]{0,19}-[1-9]\d{0,9}$/;

/** Normalize a pasted Janus Linear issue URL or a bare key. */
export function linearKey(input: string) {
  const value = input.trim();
  const match =
    /^https:\/\/linear\.app\/janus-platform\/issue\/([^/?#]+)(?:[/?#]|$)/i.exec(
      value
    );
  return (match?.[1] ?? value).toUpperCase();
}

/** Canonical issue link for a proposal or its review description. */
export function linearUrl(ticket: string) {
  return `https://linear.app/janus-platform/issue/${encodeURIComponent(ticket)}`;
}

/** A workspace change, identified internally by its immutable Git ref name. */
export interface Proposal {
  branch: string;
  /** Absent on legacy drafts created before release tracking. */
  impact?: Impact;
  title: string;
  ticket: string;
  body: string;
  author: string;
  mine: boolean;
  needsReview: boolean;
  status: "draft" | "review" | "approved" | DeliveryStep | "published";
  sha: string;
  paths: string[];
  outdated: boolean;
  approvalInvalidated?: boolean;
}

export interface Request {
  action: (typeof actions)[number];
  release?: Release;
  impact?: Impact;
  ticket?: string;
  status?: DeliveryStep;
  branch?: string;
  base?: string;
  path?: string;
  sha?: string;
  /** Reject an occupied path instead of replacing it at the expected head. */
  create?: boolean;
  content?: string;
  title?: string;
  body?: string;
  number?: number;
  line?: number;
  side?: "LEFT" | "RIGHT";
  commentId?: number;
  event?: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
  threadId?: string;
  resolved?: boolean;
}

export interface PullRequest {
  number: number;
  releaseManaged?: boolean;
  url?: string;
  demo?: { description?: string; notes: string[] };
  title: string;
  sha: string;
  checks: {
    name: string;
    status: string;
    missingApprovals?: string[];
    detailsUrl?: string;
  }[];
  decision: string;
  requiresCodeOwners: boolean;
  canMerge: boolean;
  reason: string;
  threads: {
    id: string;
    path: string;
    line: number | null;
    resolved: boolean;
    outdated: boolean;
    comments: { id: number; author: string; body: string }[];
  }[];
  files: {
    path: string;
    previousPath?: string;
    status: string;
    incomplete: boolean;
    changes: { side: "LEFT" | "RIGHT"; line: number; text: string }[];
  }[];
}

export interface FileSnapshot {
  content: string;
  sha: string;
}

export interface Sync {
  update: string;
  vector: string;
}

export type SpecLayer = "product" | "engineering";

/** The document ID is fixed at creation. Engineering references Product's IDs. */
export function newSpecDraft(
  paths: string[],
  title: string,
  folder: string,
  layer: SpecLayer,
  impact: Pick<Impact, "components" | "requirements">,
  filename?: string
) {
  const base = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 200)
    .replace(/^-|-$/g, "");
  const prefix = folder ? `specs/${folder}/` : "specs/";
  const taken = new Set(paths.map((path) => path.toLowerCase()));
  let slug = filename ?? base;
  if (filename === undefined && base) {
    for (let i = 2; taken.has(`${prefix}${slug}.md`); i++) {
      slug = `${base}-${i}`;
    }
  }
  const path = `${prefix}${slug}.md`;
  const key =
    `${folder ? `${folder.replace(/\//g, "-")}-` : ""}${slug}`.toUpperCase();
  const id = /^[A-Z]/.test(key) ? key : `SPEC-${key}`;
  const domain = folder.split("/").pop() || "general";
  const section =
    layer === "engineering"
      ? `## Technical refinement\n\n${impact.requirements.map((key) => `[[${key}]]`).join(", ")}`
      : impact.requirements
          .map(
            (key) =>
              `## ${key} · Expected behavior\n\nDescribe what must happen and how to verify it.`
          )
          .join("\n\n");
  const content = `---
id: ${JSON.stringify(id)}
domain: ${JSON.stringify(domain)}
layer: ${layer}
status: proposed
owners: [${layer}]
impacts: ${JSON.stringify(impact.components)}
---
# ${title.trim()}

## Overview

Describe the problem and who it affects.

${section}
`;
  return { slug, path, content, exists: taken.has(path.toLowerCase()) };
}
