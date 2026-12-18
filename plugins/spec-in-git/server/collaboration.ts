import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import type { Sync } from "../shared/types";

// Multiple API workers can receive edits for the same room at once.
const compareAndSet = `
  local current = redis.call("get", KEYS[1]) or ""
  if current ~= ARGV[1] then return 0 end
  if current == ARGV[2] then
    redis.call("expire", KEYS[1], 86400)
  else
    redis.call("set", KEYS[1], ARGV[2], "EX", 86400)
  end
  return 1
`;

/**
 * Sync a temporary draft scoped to one workspace, branch, file and revision.
 * Git commits are explicit; Redis is never the published copy.
 *
 * @param redis the shared draft store.
 * @param scope the server-authorized document identity.
 * @param input the requesting editor's incremental update and state vector.
 * @returns the missing changes and the persisted room vector.
 */
export async function synchronize(
  redis: Pick<Redis, "get" | "eval">,
  scope: string[],
  input: Sync
): Promise<Sync> {
  const key = `spec-in-git:room:${createHash("sha256").update(JSON.stringify(scope)).digest("hex")}`;
  const incoming = Buffer.from(input.update, "base64");
  const vector = Buffer.from(input.vector, "base64");
  for (let attempt = 0; attempt < 5; attempt++) {
    const previous = (await redis.get(key)) ?? "";
    const doc = new Y.Doc();
    try {
      if (previous) {
        Y.applyUpdate(doc, Buffer.from(previous, "base64"));
      }
      Y.applyUpdate(doc, incoming);
      const next = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
      if (next.length > 2 * 1024 * 1024) {
        throw new Error("Draft too large");
      }
      const update = Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString(
        "base64"
      );
      if (await redis.eval(compareAndSet, 1, key, previous, next)) {
        return {
          update,
          vector: Buffer.from(Y.encodeStateVector(doc)).toString("base64"),
        };
      }
    } finally {
      doc.destroy();
    }
  }
  throw new Error("Draft changed during synchronization");
}
