import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { ValidationError } from "@server/errors";
import { specPath } from "./schema";

/** Server-configured development fixture, never a client-selected filesystem path. */
export async function demoPilot(directory: string) {
  const root = resolve(directory);
  if (
    !isAbsolute(directory) ||
    basename(root) !== "specs" ||
    basename(dirname(root)) !== "onespace-sdd" ||
    (await realpath(root)) !== root
  ) {
    throw ValidationError(
      "Set SPEC_IN_GIT_DEMO_PILOT to an absolute, non-linked onespace-sdd/specs directory."
    );
  }
  const files: Record<string, string> = {};
  let total = 0;
  async function visit(folder: string, prefix: string) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) {
        continue;
      }
      const source = join(folder, entry.name);
      const path = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await visit(source, path);
      } else if (entry.isFile() && specPath.safeParse(path).success) {
        const stat = await lstat(source);
        total += stat.size;
        if (
          !stat.isFile() ||
          stat.size > 512 * 1024 ||
          total > 8 * 1024 * 1024 ||
          Object.keys(files).length >= 100
        ) {
          throw ValidationError("Pilot seed exceeds demo limits.");
        }
        files[path] = await readFile(source, "utf8");
      }
    }
  }
  await visit(root, "specs");
  if (!Object.keys(files).length) {
    throw ValidationError("No pilot specifications found.");
  }
  return files;
}
