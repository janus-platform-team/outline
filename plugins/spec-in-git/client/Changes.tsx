import { diffLines } from "diff";
import { useMemo, useState } from "react";
import styled from "styled-components";
import { s } from "@shared/styles";
import Button from "~/components/Button";
import { mergeDraft } from "../shared/merge";
import type { Selection } from "./api";

interface Props {
  file: Selection;
  draft: string;
  incoming?: Selection;
  disabled: boolean;
  commit: (title: string, content: string, sha: string) => void;
}

/** Preview the actual Git diff and resolve external edits against their exact revision. */
export function Changes({ file, draft, incoming, disabled, commit }: Props) {
  const [title, setTitle] = useState("");
  const [resolution, setResolution] = useState<{
    draft: string;
    content: string;
  }>();
  const remote = incoming ?? file;
  const merged = useMemo(
    () => mergeDraft(file.content, draft, remote.content),
    [file.content, draft, remote.content]
  );
  const manual = resolution?.draft === draft ? resolution.content : undefined;
  const result = merged ?? manual;
  const changes = useMemo(
    () => diffLines(remote.content, result ?? draft),
    [remote.content, result, draft]
  );
  if (file.path !== remote.path) {
    return (
      <Box role="alert">
        The file was removed or renamed on this branch. Copy your draft before
        reloading.
        <textarea aria-label="Your draft" readOnly value={draft} />
      </Box>
    );
  }

  return (
    <Box
      onSubmit={(event) => {
        event.preventDefault();
        if (result !== undefined && title.trim() && result !== remote.content) {
          commit(title.trim(), result, remote.sha);
        }
      }}
    >
      {merged === undefined ? (
        <>
          <strong>Two edits overlap</strong>
          <p>
            Compare the latest proposal with the shared draft. Edit the result
            and confirm it before committing.
          </p>
          <label>
            Latest committed version
            <textarea readOnly value={remote.content} />
          </label>
          <label>
            Result
            <textarea
              value={manual ?? draft}
              onChange={(event) =>
                setResolution({ draft, content: event.target.value })
              }
            />
          </label>
          {manual === undefined && (
            <Button
              type="button"
              neutral
              onClick={() => setResolution({ draft, content: draft })}
            >
              Use shared draft as result
            </Button>
          )}
        </>
      ) : (
        incoming && (
          <p>
            Non-overlapping edits combined. Review the result against{" "}
            {remote.sha.slice(0, 7)} before saving.
          </p>
        )
      )}
      <details open={!!incoming}>
        <summary>Preview changes</summary>
        <pre>
          {changes.map((change, index) => (
            <span
              key={index}
              data-edit={
                change.added ? "add" : change.removed ? "delete" : undefined
              }
            >
              {change.value}
            </span>
          ))}
        </pre>
      </details>
      <footer>
        <input
          aria-label="Change summary"
          placeholder="What changed?"
          maxLength={240}
          required
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <Button
          type="submit"
          disabled={
            disabled || !title.trim() || !result || result === remote.content
          }
        >
          Save to proposal
        </Button>
      </footer>
    </Box>
  );
}

const Box = styled.form`
  margin-top: 24px;
  padding: 16px;
  font-size: 14px;
  border: 1px solid ${s("inputBorder")};
  border-radius: 10px;
  summary {
    cursor: pointer;
  }
  footer {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 12px;
  }
  input,
  textarea {
    padding: 8px;
    color: inherit;
    background: ${s("background")};
    border: 1px solid ${s("inputBorder")};
    border-radius: 6px;
    min-width: 0;
    flex: 1;
  }
  textarea,
  pre {
    display: block;
    width: 100%;
    min-height: 100px;
    max-height: 320px;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    margin: 8px 0;
    font: 13px/1.6 monospace;
  }
  textarea {
    min-height: 180px;
    resize: vertical;
  }
  [data-edit="delete"] {
    background: rgba(234, 76, 76, 0.16);
    text-decoration: line-through;
  }
  [data-edit="add"] {
    background: rgba(48, 183, 117, 0.2);
  }
`;
