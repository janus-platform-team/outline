import { diffLines } from "diff";

interface Edit {
  start: number;
  end: number;
  value: string;
}

/**
 * Replay disjoint line edits against the original Markdown. Never guess which
 * change wins when two editors modified the same lines or insertion point.
 *
 * @param base the version originally loaded by the editor.
 * @param local the current draft.
 * @param remote the latest version on GitHub.
 * @returns the merged text, or undefined for a manual decision.
 */
export function mergeDraft(
  base: string,
  local: string,
  remote: string
): string | undefined {
  if (local === remote || local === base) {
    return remote;
  }
  if (remote === base) {
    return local;
  }
  const sorted = [...edits(base, local), ...edits(base, remote)].sort(
    (a, b) => a.start - b.start || a.end - b.end
  );
  let merged = "";
  let offset = 0;
  let last: Edit | undefined;
  for (const edit of sorted) {
    if (
      last &&
      last.start === edit.start &&
      last.end === edit.end &&
      last.value === edit.value
    ) {
      continue;
    }
    if (edit.start < offset || last?.start === edit.start) {
      return undefined;
    }
    merged += base.slice(offset, edit.start) + edit.value;
    offset = edit.end;
    last = edit;
  }
  return merged + base.slice(offset);
}

function edits(base: string, text: string) {
  const result: Edit[] = [];
  let offset = 0;
  for (const change of diffLines(base, text)) {
    if (change.added || change.removed) {
      let edit = result.at(-1);
      if (!edit || edit.end !== offset) {
        edit = { start: offset, end: offset, value: "" };
        result.push(edit);
      }
      if (change.added) {
        edit.value += change.value;
      } else {
        edit.end += change.value.length;
      }
    }
    if (!change.added) {
      offset += change.value.length;
    }
  }
  return result;
}
