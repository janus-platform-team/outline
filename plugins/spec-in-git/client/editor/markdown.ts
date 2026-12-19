import { diffArrays } from "diff";
import { Schema, type Node } from "prosemirror-model";
import ExtensionManager from "@shared/editor/lib/ExtensionManager";
import { withTrailingNode } from "@shared/editor/lib/trailingNode";
import { richExtensions } from "@shared/editor/nodes";
import mention from "@shared/editor/rules/mention";

const manager = new ExtensionManager(richExtensions);
const schema = new Schema({ nodes: manager.nodes, marks: manager.marks });
const parser = manager.parser({
  schema,
  // In a Git file @[label](url) is a link. Outline's mention importer
  // assigns random UUIDs, which would give peers different seed documents.
  plugins: manager.rulePlugins.filter((plugin) => plugin !== mention),
});
const serializer = manager.serializer();

function blocks(doc: Node) {
  const { markdown, blockMap } = serializer.serializeWithPositions(doc, {
    commonMark: true,
  });
  const values = blockMap.map(({ mdFrom, mdTo }) =>
    markdown.slice(mdFrom, mdTo).replace(/^\n+|\n+$/g, "")
  );
  // Outline adds a cursor landing pad after e.g. lists and code fences.
  if (doc.lastChild?.type.name === "paragraph" && !doc.lastChild.childCount) {
    values.pop();
  }
  return values;
}

/** Offsets into the original file, not the normalized Markdown export. */
function sourceRanges(body: string) {
  const starts = [0];
  for (const match of body.matchAll(/\n/g)) {
    starts.push(match.index + 1);
  }
  return parser.tokenizer.parse(body, {}).flatMap((token) => {
    if (token.level !== 0 || token.nesting < 0 || !token.map) {
      return [];
    }
    const start = starts[token.map[0]];
    let end = token.map[1];
    // List token ranges can include following blank lines.
    while (
      end > token.map[0] &&
      !body.slice(starts[end - 1], starts[end]).trim()
    ) {
      end--;
    }
    const text = body.slice(start, starts[end]).replace(/\r?\n$/, "");
    return [{ start, end: start + text.length, text }];
  });
}

/** Keep YAML, line endings and untouched source blocks out of the exporter. */
export function parseSpec(content: string) {
  const frontmatter =
    content.match(
      /^\uFEFF?---[ \t]*\r?\n(?:[^\n]*\n)*?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/
    )?.[0] ?? (content.startsWith("\uFEFF") ? "\uFEFF" : "");
  const body = content.slice(frontmatter.length);
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const doc = withTrailingNode(parser.parse(body));
  const original = blocks(doc);
  const ranges = sourceRanges(body);

  function serialize(current: Node) {
    const next = blocks(current);
    const sameLength = original.length === next.length;
    if (sameLength && original.every((value, i) => value === next[i])) {
      return content;
    }

    const prefix =
      frontmatter.length > 1 && !frontmatter.endsWith("\n")
        ? frontmatter + eol
        : frontmatter;
    if (!ranges.length || ranges.length !== original.length) {
      // Synthetic Outline tokens may have no source map. Never splice using
      // ambiguous offsets, or substitute one block's text for another.
      const suffix = body.endsWith("\n") ? eol : "";
      return prefix + next.join("\n\n").replace(/\n/g, eol) + suffix;
    }

    // Match by position for ordinary edits and realign after inserts/deletes.
    const positions: (number | undefined)[] = [];
    if (sameLength) {
      next.forEach((_, i) => positions.push(i));
    } else {
      let index = 0;
      for (const change of diffArrays(original, next)) {
        if (change.removed) {
          index += change.value.length;
        } else {
          change.value.forEach(() =>
            positions.push(change.added ? undefined : index++)
          );
        }
      }
    }

    let result = prefix + body.slice(0, ranges[0].start);
    next.forEach((value, i) => {
      const index = positions[i];
      const previous = positions[i - 1];
      if (i) {
        // A heading changed to a paragraph may now need a blank line.
        if (
          previous !== undefined &&
          index === previous + 1 &&
          doc.child(previous).type.name === current.child(i - 1).type.name &&
          doc.child(index).type.name === current.child(i).type.name
        ) {
          result += body.slice(ranges[previous].end, ranges[index].start);
        } else {
          result += eol + eol;
        }
      }
      result +=
        index !== undefined && original[index] === value
          ? ranges[index].text
          : value.replace(/\n/g, eol);
    });
    return result + body.slice(ranges[ranges.length - 1].end);
  }

  return { doc, serialize };
}
