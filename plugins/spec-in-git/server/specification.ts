import Ajv from "ajv";
import { load } from "js-yaml";
import schema from "./frontmatter.json";

// Snapshot of onespace-sdd/schema/frontmatter.json. The pilot integration
// test compares both copies so standalone Outline builds need no Git access.
const validate = new Ajv().compile<{ id: string; status: string }>(schema);

export function parseSpecification(content: string) {
  const text = content.replace(/\r\n/g, "\n");
  const end = text.indexOf("\n---\n", 4);
  if (!text.startsWith("---\n") || end === -1) {
    throw new Error("Missing specification metadata. Use New specification.");
  }
  let metadata: unknown;
  try {
    metadata = load(text.slice(4, end));
  } catch {
    throw new Error("Invalid or duplicate specification metadata.");
  }
  if (!validate(metadata)) {
    const error = validate.errors?.[0];
    throw new Error(
      `Invalid specification metadata ${error?.instancePath ?? ""}: ${error?.message ?? "check the document layer, owners and components"}.`
    );
  }
  const body = text.slice(end + 5);
  if (!body.trim()) {
    throw new Error("Add the specification text before saving.");
  }
  if (
    Array.from(body.matchAll(/\]\(([^)\s]+\.md)(?:#[^)]*)?\)/g)).some(
      ([, target]) => !target.includes("://")
    )
  ) {
    throw new Error("Use a stable [[ID]] instead of a Markdown file path.");
  }
  const ids = [metadata.id];
  for (const match of body.matchAll(/^#{2,6}\s+((?:[A-Z0-9]+-)*REQ-\d+)\b/gm)) {
    ids.push(match[1]);
  }
  if (new Set(ids).size !== ids.length) {
    throw new Error("Each requirement ID must be defined only once.");
  }
  return {
    ids,
    approved: metadata.status === "approved",
    references: Array.from(body.matchAll(/\[\[([^\]\n]+)\]\]/g), (m) => m[1]),
  };
}

/** Cross-document checks run at review time so related pages can be saved in any order. */
export function validateSnapshot(documents: Map<string, string>) {
  const definitions = new Map<string, boolean>();
  const references = [];
  for (const [name, content] of documents) {
    const doc = parseSpecification(content);
    for (const id of doc.ids) {
      if (definitions.has(id)) {
        throw new Error(`${name}: duplicate definition of ${id}.`);
      }
      definitions.set(id, doc.approved);
    }
    for (const id of doc.references) {
      references.push({ id, name, approved: doc.approved });
    }
  }
  for (const { id, name, approved } of references) {
    if (!definitions.has(id)) {
      throw new Error(`${name}: unknown reference ${id}.`);
    }
    if (approved && !definitions.get(id)) {
      throw new Error(`${name}: approved document references proposed ${id}.`);
    }
  }
}
