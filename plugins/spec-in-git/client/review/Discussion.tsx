import { CommentIcon } from "outline-icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import styled from "styled-components";
import { s } from "@shared/styles";
import Button from "~/components/Button";
import Flex from "~/components/Flex";
import Input from "~/components/Input";
import Text from "~/components/Text";
import type { PullRequest } from "../../shared/types";
import type { ReviewActions } from "../ReviewPanel";

interface Props extends ReviewActions {
  pr: PullRequest;
  path: string;
  onSelect: (path: string) => void;
}

/** Render the proposal diff and its GitHub conversations, including deleted files. */
export function Discussion({ pr, path, onSelect, ...actions }: Props) {
  const { t } = useTranslation();
  return (
    <>
      <Text weight="xbold">
        {t("Changed files ({{ total }})", { total: pr.files.length })}
      </Text>
      {pr.files.map((file) => (
        <details key={`${pr.sha}:${file.path}`} open={file.path === path}>
          <summary>
            {file.previousPath && `${file.previousPath} → `}
            {file.path} · {file.status}
          </summary>
          {file.incomplete && (
            <Text type="secondary" size="xsmall">
              {t("Diff incomplete. Review the full change on GitHub.")}
            </Text>
          )}
          {!!file.changes.length && <ChangedLines file={file} {...actions} />}
        </details>
      ))}
      <Text weight="xbold">
        {t("Conversations ({{ total }})", { total: pr.threads.length })}
      </Text>
      {pr.threads.map((thread) => (
        <Thread
          key={thread.id}
          thread={thread}
          onSelect={onSelect}
          {...actions}
        />
      ))}
    </>
  );
}

function ChangedLines({
  file,
  disabled,
  submit,
}: ReviewActions & { file: PullRequest["files"][number] }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<(typeof file.changes)[number]>();

  return (
    <>
      <Diff>
        {file.changes.map((change) => (
          <Line
            key={`${change.side}:${change.line}`}
            $added={change.side === "RIGHT"}
            type="button"
            aria-label={t("Comment on {{ side }} line {{ line }}: {{ text }}", {
              side: change.side === "RIGHT" ? t("added") : t("deleted"),
              line: change.line,
              text: change.text,
            })}
            aria-pressed={
              selected?.line === change.line && selected.side === change.side
            }
            disabled={disabled || selected !== undefined}
            onClick={() => setSelected(change)}
          >
            <span>
              {change.side === "RIGHT" ? "+" : "−"}
              {change.line}
            </span>
            <span>{change.text}</span>
            <CommentIcon size={16} />
          </Line>
        ))}
      </Diff>
      {selected && (
        <CommentForm
          target={{ path: file.path, side: selected.side, line: selected.line }}
          disabled={disabled}
          submit={submit}
          close={() => setSelected(undefined)}
        />
      )}
    </>
  );
}

function Thread({
  thread,
  disabled,
  submit,
  onSelect,
}: ReviewActions & {
  thread: PullRequest["threads"][number];
  onSelect: (path: string) => void;
}) {
  const { t } = useTranslation();
  const [replying, setReplying] = useState(false);
  const root = thread.comments[0];

  return (
    <Conversation>
      <Location
        type="button"
        disabled={disabled}
        onClick={() => onSelect(thread.path)}
      >
        {thread.path}
        {thread.line !== null && `:${thread.line}`}
      </Location>
      <Text type="secondary" size="xsmall">
        {thread.resolved ? t("Resolved") : t("Open")}
        {thread.outdated && ` · ${t("Outdated")}`}
      </Text>
      {thread.comments.map((comment) => (
        <Message key={comment.id}>
          <Text weight="xbold" size="xsmall">
            {comment.author}
          </Text>
          <div>{comment.body}</div>
        </Message>
      ))}
      {replying && root ? (
        <CommentForm
          target={{ commentId: root.id }}
          disabled={disabled}
          submit={submit}
          close={() => setReplying(false)}
        />
      ) : (
        <Flex gap={6} wrap>
          <Button
            neutral
            disabled={disabled || !root}
            onClick={() => setReplying(true)}
          >
            {t("Reply")}
          </Button>
          <Button
            neutral
            disabled={disabled}
            onClick={() =>
              submit({
                action: "resolveThread",
                threadId: thread.id,
                resolved: !thread.resolved,
              })
            }
          >
            {thread.resolved ? t("Unresolve") : t("Resolve")}
          </Button>
        </Flex>
      )}
    </Conversation>
  );
}

function CommentForm({
  target,
  disabled,
  submit,
  close,
}: ReviewActions & {
  target:
    | { path: string; side: "LEFT" | "RIGHT"; line: number }
    | { commentId: number };
  close: () => void;
}) {
  const { t } = useTranslation();
  const [body, setBody] = useState("");
  const canSubmit = !disabled && !!body.trim();

  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault();
        if (canSubmit) {
          submit({ action: "comment", ...target, body }, close);
        }
      }}
    >
      <Input
        type="textarea"
        label={
          "line" in target
            ? t("Comment on line {{ line }}", { line: target.line })
            : t("Reply to thread")
        }
        value={body}
        onChange={(ev) => setBody(ev.target.value)}
        rows={3}
        margin="0 0 8px"
        maxLength={60000}
        disabled={disabled}
        autoFocus
        required
      />
      <Flex gap={6} justify="flex-end" wrap>
        <Button neutral onClick={close} disabled={disabled}>
          {t("Cancel")}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {"line" in target ? t("Add comment") : t("Send reply")}
        </Button>
      </Flex>
    </form>
  );
}

const Diff = styled.div`
  max-height: 240px;
  overflow-y: auto;
  border: 1px solid ${s("divider")};
  border-radius: 6px;
  background: ${s("codeBackground")};
`;

const Line = styled.button<{ $added: boolean }>`
  display: grid;
  grid-template-columns: minmax(3ch, auto) 1fr 16px;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  background: ${(props) => (props.$added ? "rgba(48, 183, 117, 0.12)" : "rgba(234, 76, 76, 0.12)")};
  color: ${s("code")};
  font: 12px/1.5 ${s("fontFamilyMono")};
  text-align: start;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  cursor: var(--pointer);

  span:first-child,
  svg {
    color: ${s("textSecondary")};
    text-align: end;
  }

  &:disabled {
    cursor: default;
  }

  &:enabled:hover,
  &[aria-pressed="true"] {
    background: ${s("tableSelectedBackground")};
    box-shadow: inset 3px 0 ${s("accent")};
  }
`;

const Conversation = styled.article`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid ${s("divider")};
`;

const Location = styled.button`
  text-align: start;
  padding: 0;
  border: 0;
  background: none;
  color: ${s("link")};
  font: 12px/1.5 ${s("fontFamilyMono")};
  cursor: var(--pointer);
  overflow-wrap: anywhere;

  &:enabled:hover {
    text-decoration: underline;
  }

  &:disabled {
    color: ${s("textSecondary")};
    cursor: default;
  }
`;

const Message = styled.div`
  padding: 6px 0;
  border-top: 1px solid ${s("divider")};
  white-space: pre-wrap;
  user-select: text;
`;
