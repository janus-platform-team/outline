import { describe, expect, it } from "vitest";
import { mergeDraft } from "./merge";

describe("merging external edits", () => {
  const base = "---\nstatus: approved\n---\n## REC-REQ-001\nFirst\nSecond\n";
  const local = base.replace("First", "Changed");

  it("preserves disjoint changes and unchanged formatting", () => {
    expect(mergeDraft(base, local, base.replace("approved", "released"))).toBe(
      local.replace("approved", "released")
    );
  });

  it("replays a deletion next to an edit without removing the edit", () => {
    expect(mergeDraft(base, local, base.replace("Second\n", ""))).toBe(
      local.replace("Second\n", "")
    );
  });

  it("accepts identical changes once, including CRLF and no trailing newline", () => {
    expect(mergeDraft("a\r\nb", "c\r\nb", "c\r\nb")).toBe("c\r\nb");
    expect(mergeDraft(base, local, `${local}Third`)).toBe(`${local}Third`);
    expect(mergeDraft(base, local, base)).toBe(local);
  });

  it("requires a manual decision for overlap and competing insertions", () => {
    expect(
      mergeDraft(base, local, base.replace("First", "Conflict"))
    ).toBeUndefined();
    expect(mergeDraft(base, `${base}x`, `${base}y`)).toBeUndefined();
    expect(mergeDraft(base, local, "")).toBeUndefined();
  });
});
