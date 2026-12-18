import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import Redis from "@server/storage/redis";
import { synchronize } from "./collaboration";

const key = [
  "test-team",
  "owner",
  "repo",
  "proposal",
  "specs/mobile.md",
  "base",
];
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

async function exchange(doc: Y.Doc, scope = key) {
  const delta = await synchronize(Redis.defaultClient, scope, {
    vector: encode(Y.encodeStateVector(doc)),
    update: encode(Y.encodeStateAsUpdate(doc)),
  });
  Y.applyUpdate(doc, Buffer.from(delta.update, "base64"));
}

describe("shared proposal drafts", () => {
  it("merges concurrent edits, deduplicates retries and separates branch, revision and team", async () => {
    const first = new Y.Doc();
    const second = new Y.Doc();
    first.getText().insert(0, "a");
    second.getText().insert(0, "b");
    await Promise.all([exchange(first), exchange(second)]);
    await exchange(first);
    await exchange(second);
    expect(first.getText().toJSON()).toEqual(second.getText().toJSON());
    expect(first.getText().toJSON().split("").sort()).toEqual(["a", "b"]);

    for (const index of [0, 3, 4, 5]) {
      const other = new Y.Doc();
      await exchange(
        other,
        key.map((value, i) => (i === index ? "other" : value))
      );
      expect(other.getText().length).toBe(0);
    }
  });
});
