import { describe, expect, it } from "vitest";
import { operation, room } from "./schema";
import { proposalBranch } from "./proposals";

const edit = {
  action: "commit",
  path: "specs/domains/mobile/overview.md",
  branch: "feat/LSA-40-proposal",
  sha: "a".repeat(40),
  title: "Describe mobile sync",
  content:
    "---\nid: MOBILE\ndomain: mobile\nlayer: product\nstatus: proposed\nowners: [product]\nimpacts: [vertex-ui]\n---\n\n### MOB-REQ-001\n",
};

describe("spec operations", () => {
  const impact = {
    requirements: ["MOBILE-REQ-001"],
    components: ["vertex-ui"],
    semver: "minor",
    uiImpact: true,
    featureFlag: "early_check_in",
    dependsOn: ["CP-43"],
  };

  it("accepts only immutable system versions on tree and read", () => {
    const release = { tag: "v1.10.0", sha: edit.sha };
    const read = { action: "read", path: edit.path, release };
    expect(operation.parse(read)).toEqual(read);
    expect(operation.parse({ action: "tree", release }).release).toEqual(
      release
    );
    for (const tag of [
      "agentic-v1.0.0",
      "v1.2",
      "1.0.0",
      "v1.01.0",
      "v1.0.0-beta",
      "v1.0.0+1",
    ]) {
      expect(
        operation.safeParse({ ...read, release: { ...release, tag } }).success
      ).toBe(false);
    }
    for (const fields of [
      { branch: "main" },
      { ...edit },
      { action: "review" },
      { release: { ...release, sha: "abc" } },
    ]) {
      expect(operation.safeParse({ ...read, ...fields }).success).toBe(false);
    }
    expect(
      room.safeParse({ ...edit, release, vector: "AA==", update: "AAA=" })
        .success
    ).toBe(false);
  });

  it("rejects injected or ambiguous trailer values", () => {
    const create = {
      action: "createProposal",
      title: "Change",
      ticket: "LSA-39",
      body: "Reason",
    };
    expect(operation.safeParse(create).success).toBe(false);
    for (const fields of [
      { uiImpact: undefined },
      { uiImpact: "false" },
      { requirements: [] },
      { requirements: ["MOB-001\nSemver: major"] },
      { components: ["vertex-ui\rComponent: bad"] },
      { components: ["vertex-ui", "vertex-ui"] },
      { semver: "breaking" },
      { featureFlag: "test\nDepends-On: CP-1" },
      { dependsOn: ["LSA-1"] },
      { additionalIssues: ["LSA-39"] },
      { id: "CP-1" },
    ]) {
      expect(
        operation.safeParse({ ...create, impact: { ...impact, ...fields } })
          .success
      ).toBe(false);
    }
    for (const fields of [
      { title: "Change\n\nSemver: major" },
      { title: "Change-Proposal: CP-2" },
      { body: "Component: other" },
      { impact },
    ]) {
      expect(
        operation.safeParse({
          ...edit,
          branch: "spec-in-git/LSA-39-test",
          ...fields,
        }).success
      ).toBe(false);
    }
  });

  it("creates named changes only from the published version", () => {
    const change = {
      action: "createProposal",
      title: "Árvíz & edits",
      ticket: "lsa-40",
      impact,
      body: "Explain the change",
      path: edit.path,
    };
    expect(operation.parse(change).ticket).toBe("LSA-40");
    expect(
      operation.parse({ ...change, impact: { ...impact, uiImpact: false } })
        .impact?.uiImpact
    ).toBe(false);
    for (const fields of [
      { ticket: "bad" },
      { body: " " },
      { title: "" },
      { branch: "other" },
      { base: "other" },
    ]) {
      expect(operation.safeParse({ ...change, ...fields }).success).toBe(false);
    }
    const ref = proposalBranch("LSA-40", change.title);
    expect(ref).toMatch(/^spec-in-git\/LSA-40-arviz-edits-/);
    expect(ref).not.toEqual(proposalBranch("LSA-40", change.title));
    expect(
      operation.safeParse({ action: "createBranch", branch: ref }).success
    ).toBe(false);
  });

  it("binds delivery steps to a specific revision, never a client-supplied approval", () => {
    const change = {
      action: "transition",
      branch: "spec-in-git/LSA-40-change",
      sha: edit.sha,
      status: "development",
    };
    expect(operation.parse(change)).toEqual(change);
    for (const fields of [
      { status: "approved" },
      { status: "published" },
      { sha: undefined },
      { branch: "main" },
      { branch: edit.branch },
    ]) {
      expect(operation.safeParse({ ...change, ...fields }).success).toBe(false);
    }
  });

  it("accepts proposal commits without normalizing the source", () => {
    expect(operation.parse(edit)).toEqual(edit);
  });

  it.each([
    ["status: proposed", "status: draft"],
    ["status: proposed", "status: approved"],
    ["[vertex-ui]", "[]"],
    ["[product]", "[engineering]"],
    ["id: MOBILE", "id: MOBILE\nid: OTHER"],
    ["### MOB-REQ-001", "### MOB-REQ-001\n## MOB-REQ-001"],
    ["### MOB-REQ-001", "[Other](other.md)"],
  ])(
    "rejects invalid new documents before saving: %s → %s",
    (before, after) => {
      expect(
        operation.safeParse({
          ...edit,
          create: true,
          content: edit.content.replace(before, after),
        }).success
      ).toBe(false);
    }
  );

  it("keeps create-only commits bound to a proposal, spec path and head", () => {
    const create = { ...edit, create: true };
    expect(operation.parse(create)).toEqual(create);
    for (const change of [
      { branch: "main" },
      { path: "specs/../other.md" },
      { sha: undefined },
      { create: "true" },
      { action: "read" },
    ]) {
      expect(operation.safeParse({ ...create, ...change }).success).toBe(false);
    }
  });

  it.each([
    "agentic/a.md",
    "specs/../agentic/a.md",
    "specs//a.md",
    "specs/%2e%2e/a.md",
    "specs/file.yaml",
    "specs/abc\\a.md",
  ])("rejects %s", (path) => {
    expect(operation.safeParse({ ...edit, path }).success).toBe(false);
  });

  it.each([
    "main",
    "feature..bad",
    "feat/",
    "feat/a.lock",
    "foo:bar",
    "refs/../heads/main",
  ])("rejects commits to %s", (branch) => {
    expect(operation.safeParse({ ...edit, branch }).success).toBe(false);
  });

  it("keeps main readable but disallows collaborative editing there", () => {
    const main = { ...edit, branch: "main" };
    expect(operation.safeParse({ ...main, action: "read" }).success).toBe(true);
    expect(
      room.safeParse({ ...main, vector: "AA==", update: "AAA=" }).success
    ).toBe(false);
  });

  it("binds destructive actions and comments to the reviewed revision", () => {
    expect(operation.safeParse({ ...edit, sha: undefined }).success).toBe(
      false
    );
    expect(
      operation.safeParse({
        ...edit,
        action: "merge",
        number: 1,
        sha: undefined,
      }).success
    ).toBe(false);
    expect(
      operation.safeParse({
        ...edit,
        action: "comment",
        number: 1,
        body: "Why?",
      }).success
    ).toBe(false);
    expect(
      operation.safeParse({
        ...edit,
        action: "comment",
        number: 1,
        body: "Why?",
        line: 4,
      }).success
    ).toBe(true);
  });
});
