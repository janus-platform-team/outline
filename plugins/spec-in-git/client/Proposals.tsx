import { useState } from "react";
import { useTranslation } from "react-i18next";
import styled from "styled-components";
import { s } from "@shared/styles";
import Button from "~/components/Button";
import Input from "~/components/Input";
import { impactSchema } from "../shared/impact";
import {
  impacts,
  issueKey,
  linearKey,
  linearUrl,
  proposalId,
  type Impact,
  type Proposal,
} from "../shared/types";

/** Product-facing names for delivery stages, independent of Git review states. */
export function Stage({ proposal }: { proposal: Proposal }) {
  const { t } = useTranslation();
  const labels = {
    draft: t("Draft"),
    review: t("In review"),
    approved: t("Approved"),
    development: t("In development"),
    implemented: t("Implemented"),
    published: t("Published"),
    abandoned: t("Abandoned"),
  };
  return <Badge>{labels[proposal.status]}</Badge>;
}

/** Link to the ticket without changing its Linear status. */
export function Ticket({ ticket }: { ticket: string }) {
  return (
    <a href={linearUrl(ticket)} rel="noopener noreferrer" target="_blank">
      {ticket}
    </a>
  );
}

/** Show the same metadata reviewers will find on each Git revision. */
export function ProposalImpact({ proposal }: { proposal: Proposal }) {
  const { impact, branch, sha } = proposal;
  return (
    <div>
      <code>
        {proposalId(branch)} @ {sha}
      </code>
      {impact ? (
        <p>
          {impact.additionalIssues?.map((key) => (
            <Ticket key={key} ticket={key} />
          ))}{" "}
          Requirements: {impact.requirements.join(", ")} · {impact.semver} ·
          Components: {impact.components.join(", ")}
          {" · UI/UX impact: "}
          {impact.uiImpact === undefined
            ? "not recorded"
            : impact.uiImpact
              ? "Yes (Design approval required)"
              : "No"}
          {impact.featureFlag && ` · Flag: ${impact.featureFlag}`}
          {impact.dependsOn && ` · Depends on: ${impact.dependsOn.join(", ")}`}
        </p>
      ) : (
        <p>Legacy proposal · release impact not recorded</p>
      )}
    </div>
  );
}

interface ProposalFormProps {
  busy: boolean;
  onCancel?: () => void;
  onCreate: (
    title: string,
    ticket: string,
    body: string,
    impact: Impact
  ) => void;
}

function tokens(value: string) {
  return value.split(/[,\s]+/).filter(Boolean);
}

/** Ask for intent, never a Git ref. Keep the form open when creation fails. */
export function ProposalForm({ busy, onCreate, onCancel }: ProposalFormProps) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [key, setKey] = useState("");
  const [body, setBody] = useState("");
  const [requirements, setRequirements] = useState("");
  const [components, setComponents] = useState("");
  const [semver, setSemver] = useState<Impact["semver"]>("minor");
  const [uiImpact, setUiImpact] = useState<boolean>();
  const [featureFlag, setFeatureFlag] = useState("");
  const [dependsOn, setDependsOn] = useState("");
  const [ticket, ...additionalIssues] = tokens(key).map(linearKey);
  const valid =
    !!ticket && issueKey.test(ticket) && !additionalIssues.includes(ticket);
  const result = impactSchema.safeParse({
    requirements: tokens(requirements.toUpperCase()),
    components: tokens(components),
    semver,
    uiImpact,
    featureFlag: featureFlag.trim() || undefined,
    dependsOn: dependsOn.trim() ? tokens(dependsOn.toUpperCase()) : undefined,
    additionalIssues: additionalIssues.length ? additionalIssues : undefined,
  });
  const ready =
    valid && result.success && !!title.trim() && !!body.trim() && !busy;
  return (
    <Form
      onSubmit={(ev) => {
        ev.preventDefault();
        if (ready) {
          onCreate(title.trim(), ticket, body.trim(), result.data);
        }
      }}
    >
      <strong>{t("New change proposal")}</strong>
      <Input
        label={t("Change title")}
        aria-label={t("Change title")}
        placeholder={t("Allow earlier check-in")}
        value={title}
        onChange={(ev) => setTitle(ev.target.value)}
        maxLength={240}
        margin={0}
        disabled={busy}
        required
        autoFocus
      />
      <Input
        label={t("Linear issue")}
        aria-label={t("Linear issue")}
        placeholder={t("BUILD-123 or a Linear issue URL")}
        value={key}
        onChange={(ev) => setKey(ev.target.value)}
        margin={0}
        disabled={busy}
        required
      />
      {ticket && !valid && (
        <span role="alert">
          {t("Enter distinct issue keys such as BUILD-123.")}
        </span>
      )}
      <small>
        Separate multiple issues, requirement IDs, components or dependencies
        with commas.
      </small>
      <Input
        label="Requirement IDs"
        aria-label="Requirement IDs"
        placeholder="MOBILE-REQ-001"
        value={requirements}
        onChange={(ev) => setRequirements(ev.target.value)}
        disabled={busy}
        margin={0}
        required
      />
      <Input
        label="Components"
        aria-label="Components"
        placeholder="vertex-ui, vertex-api"
        value={components}
        onChange={(ev) => setComponents(ev.target.value)}
        disabled={busy}
        margin={0}
        required
      />
      <fieldset disabled={busy}>
        <legend>{t("Does this change affect UI/UX?")}</legend>
        <label>
          <input
            type="radio"
            name="uiImpact"
            checked={uiImpact === true}
            onChange={() => setUiImpact(true)}
            required
          />
          {t("Yes, Design approval is required")}
        </label>{" "}
        <label>
          <input
            type="radio"
            name="uiImpact"
            checked={uiImpact === false}
            onChange={() => setUiImpact(false)}
            required
          />
          {t("No")}
        </label>
      </fieldset>
      <label>
        Version impact{" "}
        <select
          aria-label="Version impact"
          value={semver}
          onChange={(ev) => setSemver(ev.target.value as Impact["semver"])}
          disabled={busy}
        >
          {impacts.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
      <Input
        label="Feature flag (optional)"
        aria-label="Feature flag"
        placeholder="extended_check_in"
        value={featureFlag}
        onChange={(ev) => setFeatureFlag(ev.target.value)}
        disabled={busy}
        margin={0}
      />
      <Input
        label="Depends on (optional)"
        aria-label="Depends on"
        placeholder="CP-43"
        value={dependsOn}
        onChange={(ev) => setDependsOn(ev.target.value)}
        disabled={busy}
        margin={0}
      />
      {requirements && components && !result.success && (
        <span role="alert">{result.error.issues[0].message}</span>
      )}
      <Input
        type="textarea"
        label={t("Why is this needed?")}
        aria-label={t("Reason for change")}
        value={body}
        onChange={(ev) => setBody(ev.target.value)}
        rows={3}
        maxLength={4000}
        margin={0}
        disabled={busy}
        required
      />
      <div>
        <Button type="submit" disabled={!ready}>
          {t("Create proposal")}
        </Button>
        {onCancel && (
          <Button type="button" neutral disabled={busy} onClick={onCancel}>
            {t("Cancel")}
          </Button>
        )}
      </div>
    </Form>
  );
}

const Badge = styled.span`
  display: inline-block;
  background: ${s("backgroundSecondary")};
  color: ${s("textSecondary")};
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
`;

const Form = styled.form`
  display: grid;
  max-width: 580px;
  gap: 12px;
  margin: 16px 0;
  padding: 16px;
  border: 1px solid ${s("inputBorder")};
  border-radius: 10px;
  font-size: 14px;
  > div:last-child {
    display: flex;
    gap: 10px;
  }
`;
