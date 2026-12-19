import { randomUUID } from "node:crypto";
import { cpKey, savedImpactSchema } from "../shared/impact";
import { issueKey, proposalId, type Proposal } from "../shared/types";

/** Generate a unique internal ref even for two changes on the same ticket. */
export function proposalBranch(ticket: string, title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 70)
    .replace(/^-|-$/g, "");
  return `spec-in-git/${ticket}-${slug || "change"}-${randomUUID().replace(/-/g, "")}`;
}

/** Generate the entire commit body from saved data, not the caller's commit request. */
export function proposalTrailers(
  branch: string,
  { ticket, impact }: Pick<Proposal, "ticket" | "impact">
) {
  const id = proposalId(branch);
  if (!cpKey.test(id) || !issueKey.test(ticket)) {
    throw new Error("Invalid proposal identity");
  }
  const lines = [`Change-Proposal: ${id}`, `Linear-Issue: ${ticket}`];
  // Preserve edit access to pre-pilot drafts, without inventing release impact.
  if (impact) {
    const data = savedImpactSchema.parse(impact);
    lines.push(
      ...(data.additionalIssues ?? []).map((key) => `Linear-Issue: ${key}`),
      ...data.requirements.map((key) => `Requirement: ${key}`),
      `Semver: ${data.semver}`,
      ...data.components.map((name) => `Component: ${name}`)
    );
    if (data.featureFlag) {
      lines.push(`Feature-Flag: ${data.featureFlag}`);
    }
    lines.push(...(data.dependsOn ?? []).map((key) => `Depends-On: ${key}`));
  }
  return lines.join("\n");
}
