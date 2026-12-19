import { OpenIcon, PublishIcon } from "outline-icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import styled from "styled-components";
import { s } from "@shared/styles";
import Button from "~/components/Button";
import Flex from "~/components/Flex";
import Input from "~/components/Input";
import { InputSelect } from "~/components/InputSelect";
import Text from "~/components/Text";
import {
  linearUrl,
  type Proposal,
  type PullRequest,
  type Request,
} from "../shared/types";
import { Discussion } from "./review/Discussion";

interface Props {
  pr: PullRequest | null;
  proposal?: Proposal;
  branch: string;
  path: string;
  disabled: boolean;
  onSelect: (path: string) => void;
  run: (input: Request) => Promise<void>;
}

export interface ReviewActions {
  disabled: boolean;
  submit: (input: Request, onSuccess?: () => void) => void;
}

/** Show the review and publish actions for the selected proposal. */
export function ReviewPanel({
  pr,
  proposal,
  branch,
  path,
  disabled,
  onSelect,
  run,
}: Props) {
  const { t } = useTranslation();
  const submit: ReviewActions["submit"] = async (input, onSuccess) => {
    if (disabled) {
      return;
    }
    try {
      await run(input);
    } catch {
      // The workspace reports failures; keep the form and its draft intact.
      return;
    }
    onSuccess?.();
  };
  const requestReview = (change: Proposal) =>
    submit({
      action: "openPR",
      title: `${change.ticket} · ${change.title}`.slice(0, 240),
      body: `${change.body}\n\n${[change.ticket, ...(change.impact?.additionalIssues ?? [])].map(linearUrl).join("\n")}`,
    });

  if (!pr) {
    if (proposal) {
      return (
        <Panel aria-label={t("Request review")}>
          <Section>
            <Text size="small">
              {t(
                "Save the changes to all affected specifications before requesting review."
              )}
            </Text>
            <Button
              fullwidth
              disabled={disabled}
              onClick={() => requestReview(proposal)}
            >
              {t("Request review")}
            </Button>
          </Section>
        </Panel>
      );
    }
    return (
      <Panel aria-label={t("Pull request")}>
        <OpenPullRequest
          key={branch}
          branch={branch}
          disabled={disabled || !branch}
          submit={submit}
        />
      </Panel>
    );
  }

  return (
    <Panel key={pr.number} aria-label={t("Pull request")}>
      <Section>
        {pr.demo ? (
          <>
            <strong>
              Demo #{pr.number} · {pr.title}
            </strong>
            {pr.demo.description && <span>{pr.demo.description}</span>}
            {pr.demo.notes.map((note, index) => (
              <Text key={index} size="small">
                {note}
              </Text>
            ))}
          </>
        ) : (
          <PullRequestLink
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span>
              #{pr.number} · {pr.title}
            </span>
            <OpenIcon size={18} />
          </PullRequestLink>
        )}
        {!pr.demo && proposal?.status === "draft" && (
          <Button disabled={disabled} onClick={() => requestReview(proposal)}>
            {t("Retry review request")}
          </Button>
        )}
        <Flex align="center" justify="space-between" gap={8} wrap>
          {pr.requiresCodeOwners
            ? t("Review status (CODEOWNERS required)")
            : t("Review status")}
          <Status value={pr.decision || t("No reviews")} />
        </Flex>
        {pr.checks.length ? (
          <details open>
            <summary>
              {t("CI checks ({{ total }})", { total: pr.checks.length })}
            </summary>
            {pr.checks.map((check, index) => (
              <div key={`${check.name}-${index}`}>
                <Check>
                  {check.detailsUrl ? (
                    <a
                      href={check.detailsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {check.name} <OpenIcon size={14} />
                    </a>
                  ) : (
                    <span>{check.name}</span>
                  )}
                  <Status value={check.status} />
                </Check>
                {!!check.missingApprovals?.length && (
                  <Text size="small" role="status">
                    {t("Missing approval: {{ roles }}", {
                      roles: check.missingApprovals.join(", "),
                    })}
                  </Text>
                )}
              </div>
            ))}
          </details>
        ) : (
          <Text type="secondary" size="xsmall">
            {t("No CI checks reported")}
          </Text>
        )}
      </Section>
      <Section>
        <Discussion
          pr={pr}
          path={path}
          onSelect={onSelect}
          disabled={disabled}
          submit={submit}
        />
      </Section>
      <Section>
        <ReviewForm
          disabled={disabled}
          incomplete={pr.files.some((file) => file.incomplete)}
          submit={submit}
        />
      </Section>
      <Section>
        {proposal &&
          (proposal.status === "approved" ||
            proposal.status === "development") && (
            <>
              <Text size="small" type="secondary">
                {t(
                  "Approval applies to this version only. Saving edits will require another review."
                )}
              </Text>
              <Button
                fullwidth
                disabled={
                  disabled ||
                  pr.decision !== "APPROVED" ||
                  proposal.sha !== pr.sha
                }
                onClick={() =>
                  submit({
                    action: "transition",
                    status:
                      proposal.status === "approved"
                        ? "development"
                        : "implemented",
                  })
                }
              >
                {proposal.status === "approved"
                  ? t("Start development")
                  : t("Mark implemented")}
              </Button>
            </>
          )}
        {pr.releaseManaged ? (
          <Text type="secondary" size="small" role="status">
            {pr.reason || t("Publication is managed by release automation.")}
          </Text>
        ) : pr.canMerge &&
          !disabled &&
          (!proposal || proposal.status === "implemented") ? (
          <Publish key={pr.sha} pr={pr} submit={submit} />
        ) : (
          <>
            {pr.reason && (
              <Text type="secondary" size="xsmall" role="status">
                {pr.reason}
              </Text>
            )}
            <Button fullwidth icon={<PublishIcon />} disabled>
              {t("Publish")}
            </Button>
          </>
        )}
      </Section>
    </Panel>
  );
}

function OpenPullRequest({
  branch,
  disabled,
  submit,
}: ReviewActions & { branch: string }) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault();
        if (title.trim() && !disabled) {
          submit({ action: "openPR", title: title.trim(), body });
        }
      }}
    >
      <Section>
        <Text weight="xbold">{t("New pull request")}</Text>
        <Text size="xsmall" type="secondary">
          {t("Request a review of all committed changes on {{ branch }}.", {
            branch,
          })}
        </Text>
        <Input
          label={t("Title")}
          value={title}
          maxLength={240}
          onChange={(ev) => setTitle(ev.target.value)}
          margin={0}
          disabled={disabled}
          required
        />
        <Input
          type="textarea"
          label={t("Description")}
          placeholder={t("What changed and why?")}
          rows={4}
          maxLength={60000}
          value={body}
          onChange={(ev) => setBody(ev.target.value)}
          margin={0}
          disabled={disabled}
        />
        <Button fullwidth type="submit" disabled={disabled || !title.trim()}>
          {t("Create pull request")}
        </Button>
      </Section>
    </form>
  );
}

function ReviewForm({
  disabled,
  incomplete,
  submit,
}: ReviewActions & { incomplete: boolean }) {
  const { t } = useTranslation();
  const [event, setEvent] = useState<NonNullable<Request["event"]>>("COMMENT");
  const [body, setBody] = useState("");
  const canSubmit =
    !disabled && (event === "APPROVE" ? !incomplete : !!body.trim());

  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault();
        if (canSubmit) {
          submit({ action: "submitReview", event, body }, () => {
            setBody("");
            setEvent("COMMENT");
          });
        }
      }}
    >
      <InputSelect
        label={t("Review changes")}
        value={event}
        options={[
          { type: "item", value: "COMMENT", label: t("Comment") },
          { type: "item", value: "APPROVE", label: t("Approve") },
          {
            type: "item",
            value: "REQUEST_CHANGES",
            label: t("Request changes"),
          },
        ]}
        onChange={(value) => setEvent(value as typeof event)}
        disabled={disabled}
      />
      <Input
        type="textarea"
        label={t("Review summary")}
        labelHidden
        placeholder={
          event === "APPROVE"
            ? t("Leave an optional note…")
            : t("Describe your feedback…")
        }
        rows={3}
        maxLength={60000}
        value={body}
        onChange={(ev) => setBody(ev.target.value)}
        disabled={disabled}
        margin="0 0 8px"
        required={event !== "APPROVE"}
      />
      <Button type="submit" fullwidth neutral disabled={!canSubmit}>
        {t("Submit review")}
      </Button>
    </form>
  );
}

function Publish({
  pr,
  submit,
}: Pick<ReviewActions, "submit"> & { pr: PullRequest }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <Button
        fullwidth
        icon={<PublishIcon />}
        onClick={() => setConfirming(true)}
      >
        {t("Publish")}
      </Button>
    );
  }

  return (
    <>
      <Text weight="xbold" role="status">
        {t(
          "Has the implementation shipped? Publish all changes in “{{ title }}” as the current specifications?",
          { title: pr.title }
        )}
      </Text>
      <Flex gap={8} justify="flex-end" wrap>
        <Button neutral onClick={() => setConfirming(false)}>
          {t("Cancel")}
        </Button>
        <Button onClick={() => submit({ action: "merge" })}>
          {t("Confirm publish")}
        </Button>
      </Flex>
    </>
  );
}

function failed(value: string) {
  return /^(failure|failed|error|timed_out|cancelled|changes_requested|action_required)$/i.test(
    value
  );
}

function Status({ value }: { value: string }) {
  const passed = /^(approved|success|passed)$/i.test(value);
  return (
    <Badge
      $tone={passed ? "success" : failed(value) ? "danger" : "textTertiary"}
    >
      {value.replace(/_/g, " ").toLowerCase()}
    </Badge>
  );
}

const Panel = styled.aside`
  min-width: 0;
  color: ${s("text")};
  font-size: 14px;
  line-height: 1.45;
  overflow-wrap: anywhere;

  summary {
    cursor: var(--pointer);
    color: ${s("textSecondary")};
    font-size: 13px;
  }
`;

const Section = styled.section`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 16px 0;

  & + & {
    border-top: 1px solid ${s("divider")};
  }
`;

const PullRequestLink = styled.a`
  display: flex;
  align-items: flex-start;
  gap: 4px;
  color: ${s("link")};
  font-weight: 600;
  font-size: 16px;

  svg {
    flex-shrink: 0;
    margin-top: 2px;
  }
`;

const Check = styled(Flex).attrs({
  align: "center",
  justify: "space-between",
  gap: 8,
})`
  font-size: 13px;
  margin-top: 6px;
`;

const Badge = styled.span<{ $tone: "success" | "danger" | "textTertiary" }>`
  padding: 2px 8px;
  background: ${s("backgroundSecondary")};
  border-radius: 12px;
  font-size: 12px;
  white-space: nowrap;
  text-transform: capitalize;

  &::before {
    content: "";
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    margin-inline-end: 6px;
    background: ${(props) => props.theme[props.$tone]};
  }
`;
