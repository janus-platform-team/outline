import { DocumentIcon } from "outline-icons";
import { useEffect, useState } from "react";
import { Link, Prompt } from "react-router-dom";
import styled from "styled-components";
import { s } from "@shared/styles";
import Button from "~/components/Button";
import Scene from "~/components/Scene";
import env from "~/env";
import type Collection from "~/models/Collection";
import { isProposalBranch } from "../shared/types";
import { Changes } from "./Changes";
import { ReviewPanel } from "./ReviewPanel";
import { SpecEditor } from "./SpecEditor";
import { fileLabel } from "./Tree";
import { isActive, navigation, specUrl, type Target } from "./navigation";
import { ProposalForm, ProposalImpact, Stage, Ticket } from "./Proposals";
import { NewSpec } from "./NewSpec";
import { useWorkspace } from "./useWorkspace";

/** Edit the proposal branch while keeping the published specification read-only. */
export function Specs({
  collection,
  target,
  onNavigate,
}: {
  collection?: Collection;
  target?: Target;
  onNavigate?: (target: Target) => void;
} = {}) {
  const state = useWorkspace(target, onNavigate);
  const { workspace, file, busy, draft, dirty, incoming, revision } = state;
  const release = file?.release;
  const versions = workspace?.releases ?? [];
  const adding = !!target?.create && !release;
  const [creating, setCreating] = useState(adding && target?.branch === "main");
  const [abandoning, setAbandoning] = useState(false);
  const [showReview, setShowReview] = useState(true);
  const main = file?.branch === "main";
  const proposals = workspace?.proposals ?? [];
  const proposal = proposals.find((item) => item.branch === file?.branch);
  const active = proposals.filter(isActive);
  const related = active.filter(
    (item) =>
      item !== proposal &&
      ((file?.path && item.paths.includes(file.path)) ||
        item.impact?.requirements.some((id) =>
          proposal?.impact?.requirements.includes(id)
        ))
  );
  const closed = proposal
    ? !isActive(proposal)
    : isProposalBranch(file?.branch);
  const missing = !!target?.path && !!file && !file.path;
  const readOnly = main || closed || !workspace?.canWrite;
  const stale =
    incoming ||
    (file?.pr && file.pr.sha !== file.sha) ||
    (proposal && proposal.sha !== file?.sha);
  const hasReview = !adding && !main && !closed && showReview;
  const demo = env.SPEC_IN_GIT_DEMO;
  const title = adding
    ? "New specification"
    : file?.path || target?.path
      ? fileLabel(file?.path || target?.path || "")
      : "Specifications";

  useEffect(() => {
    if (!collection) {
      return;
    }
    const view = navigation(collection);
    if (workspace && file) {
      view.select(workspace, file);
    } else if (!workspace && !busy) {
      view.clear("unlinked");
    }
  }, [collection, workspace, file, busy]);

  return (
    <Scene
      wide={hasReview}
      title={title}
      icon={<DocumentIcon />}
      left={collection && <Link to={collection.path}>{collection.name}</Link>}
    >
      <Prompt
        when={dirty}
        message="Leave without saving this draft to the proposal?"
      />
      <Bar>
        <div>
          <strong>{title}</strong>
          <small>
            {demo ? "Local Git demo" : "Specifications"} ·{" "}
            {release
              ? `System version ${release.tag}`
              : main
                ? "Main · proposal baseline"
                : proposal
                  ? "Change proposal"
                  : demo && file?.branch === "demo/pilot-proposal"
                    ? "Pilot proposal · unshipped"
                    : "Legacy change"}
          </small>
        </div>
        {workspace && (
          <>
            <small>{demo ? workspace.login : `@${workspace.login}`}</small>
            {!demo && (
              <Button neutral disabled={busy} onClick={state.disconnect}>
                Disconnect
              </Button>
            )}
          </>
        )}
        <Button neutral disabled={busy} onClick={state.refresh}>
          {busy ? "Working…" : "Refresh"}
        </Button>
      </Bar>
      {demo && !main && file && !adding && (
        <Message role="note">
          Reviews and CI are simulated. You can approve your own proposal.
          Publishing only updates the local demo.
        </Message>
      )}
      {state.error && (
        <Message role="alert">
          {state.error}{" "}
          {collection && <Link to={collection.path}>Back to collection</Link>}{" "}
          {!demo && !workspace && (
            <a href="/api/spec-in-git.connect">Reconnect GitHub</a>
          )}
        </Message>
      )}
      {state.notice && <Message role="status">{state.notice}</Message>}
      {!demo && !workspace && !busy && (
        <Welcome>
          <DocumentIcon size={42} />
          <h2>Work on a proposal</h2>
          <p>
            Connect GitHub to read the published specs and propose changes under
            your own name.
          </p>
          <Button as="a" href="/api/spec-in-git.connect">
            Connect GitHub
          </Button>
        </Welcome>
      )}
      {workspace && !workspace.branches.length && (
        <Message>
          The repository is empty. Add a main branch with a Markdown file under
          specs/ to get started.
        </Message>
      )}
      {workspace && file && (
        <>
          {!adding && (
            <Toolbar>
              <label>
                System version{" "}
                <select
                  aria-label="System version"
                  value={release?.tag ?? ""}
                  disabled={busy}
                  onChange={(event) => {
                    setCreating(false);
                    state.navigate(
                      "main",
                      file.path || target?.path,
                      versions.find((item) => item.tag === event.target.value)
                    );
                  }}
                >
                  {!main && (
                    <option value="" disabled>
                      Proposed change
                    </option>
                  )}
                  {main && <option value="">Main · proposal baseline</option>}
                  {versions.map(({ tag }, index) => (
                    <option key={tag} value={tag}>
                      {workspace.production?.tag === tag
                        ? "Production · "
                        : index === 0 && !workspace.production
                          ? `${demo ? "Demo production" : "Latest tag"} · `
                          : ""}
                      {tag}
                    </option>
                  ))}
                </select>
              </label>
              {release && (
                <>
                  <code>{release.sha}</code>
                  <select
                    aria-label="Specification in this version"
                    value={file.path}
                    disabled={busy}
                    onChange={(event) =>
                      state.navigate("main", event.target.value, release)
                    }
                  >
                    {!file.path && (
                      <option value="">Choose a specification</option>
                    )}
                    {file.paths.map((path) => (
                      <option key={path}>{path}</option>
                    ))}
                  </select>
                  <Button
                    neutral
                    disabled={busy}
                    onClick={() =>
                      state.navigate("main", file.path || target?.path)
                    }
                  >
                    Open main
                  </Button>
                </>
              )}
              {demo &&
                main &&
                workspace.branches.includes("demo/pilot-proposal") && (
                  <Button
                    neutral
                    disabled={busy}
                    onClick={() => state.navigate("demo/pilot-proposal")}
                  >
                    Pilot proposal · unshipped
                  </Button>
                )}
            </Toolbar>
          )}
          {release && (
            <Message role="note">
              {demo
                ? "Local example only."
                : workspace.production
                  ? `Last verified production: ${workspace.production.tag}.`
                  : "No verified production record. Tags show release history only."}{" "}
              Read-only snapshot. Open main to propose changes.
            </Message>
          )}
          {workspace.releaseManaged && !versions.length && (
            <Message>
              No system versions tagged yet. Main is not a verified release.
            </Message>
          )}
          {proposal && (
            <Message>
              <Ticket ticket={proposal.ticket} /> ·{" "}
              <strong>{proposal.title}</strong> · {proposal.author}{" "}
              <Stage proposal={proposal} />
              <ProposalImpact proposal={proposal} />
              <p>{proposal.body}</p>
              {proposal.paths.length > 0 && (
                <div>
                  In this change:{" "}
                  {proposal.paths.map((path) => (
                    <Button
                      key={path}
                      neutral
                      disabled={
                        busy ||
                        !file.paths.includes(path) ||
                        (!adding && path === file.path)
                      }
                      title={path}
                      onClick={() => state.navigate(file.branch, path)}
                    >
                      {fileLabel(path)}
                    </Button>
                  ))}
                </div>
              )}
            </Message>
          )}
          {!adding && !!related.length && (
            <Message role="note">
              <strong>
                Other active changes to this specification or its requirements (
                {related.length})
              </strong>
              {related.map((item) => (
                <Toolbar key={item.branch}>
                  <Ticket ticket={item.ticket} />
                  <Button
                    neutral
                    disabled={busy}
                    onClick={() =>
                      state.navigate(
                        item.branch,
                        item.paths.includes(file.path)
                          ? file.path
                          : item.paths[0]
                      )
                    }
                  >
                    {item.title}
                  </Button>
                  {item.author} <Stage proposal={item} />
                </Toolbar>
              ))}
              Coordinate with the authors before editing the same requirements.
            </Message>
          )}
          {closed && (
            <Message>
              This proposal is closed or unavailable. It is read-only.
            </Message>
          )}
          {!closed && proposal?.outdated && (
            <Message role="alert">
              The published version has changed since this proposal started.
              Compare both versions before delivery.
            </Message>
          )}
          {!closed && proposal?.approvalInvalidated && (
            <Message role="alert">
              The approved specification changed. Review the new revision before
              continuing development.
            </Message>
          )}
          <Toolbar>
            {main &&
              !release &&
              file.path &&
              workspace.canWrite &&
              !creating && (
                <Button disabled={busy} onClick={() => setCreating(true)}>
                  Propose changes
                </Button>
              )}
            {!main && (
              <>
                <Button
                  neutral
                  disabled={busy}
                  onClick={() =>
                    state.navigate("main", adding ? undefined : file.path)
                  }
                >
                  View main
                </Button>
                {!closed && !adding && (
                  <select
                    aria-label="Specification in this change"
                    disabled={busy}
                    value={file.path}
                    onChange={(event) =>
                      state.navigate(file.branch, event.target.value)
                    }
                  >
                    {!file.path && (
                      <option value="">Choose a specification</option>
                    )}
                    {file.paths.map((path) => (
                      <option key={path} value={path}>
                        {path
                          .slice(6, -3)
                          .split("/")
                          .map(fileLabel)
                          .join(" / ")}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
            {collection &&
              !release &&
              workspace.canWrite &&
              !closed &&
              !adding && (
                <Button
                  neutral
                  as={Link}
                  to={specUrl(collection, {
                    branch: file.branch,
                    create: true,
                  })}
                >
                  New specification
                </Button>
              )}
            {adding && collection && (
              <Button
                neutral
                as={Link}
                to={specUrl(collection, {
                  branch: file.branch,
                  path: file.path,
                })}
              >
                Back to specifications
              </Button>
            )}
            {proposal &&
              !closed &&
              workspace.canWrite &&
              (abandoning ? (
                <>
                  <Button
                    neutral
                    disabled={busy || dirty || !!stale}
                    onClick={() =>
                      void state
                        .run({ action: "transition", status: "abandoned" })
                        .catch(() => setAbandoning(false))
                    }
                  >
                    Confirm abandon
                  </Button>
                  <Button neutral onClick={() => setAbandoning(false)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  neutral
                  disabled={busy || dirty || !!stale || file.reviewUnavailable}
                  onClick={() => setAbandoning(true)}
                >
                  Abandon
                </Button>
              ))}
          </Toolbar>
          {main && !release && workspace.canWrite && creating && (
            <ProposalForm
              busy={busy}
              onCreate={state.propose}
              onCancel={adding ? undefined : () => setCreating(false)}
            />
          )}
          {adding &&
            main &&
            workspace.canWrite &&
            collection &&
            active.length > 0 && (
              <Message>
                Or add the specification to an existing change:
                {active.map((item) => (
                  <p key={item.branch}>
                    <Link
                      to={specUrl(collection, {
                        branch: item.branch,
                        create: true,
                      })}
                    >
                      {item.ticket} · {item.title}
                    </Link>
                  </p>
                ))}
              </Message>
            )}
          {adding ? (
            !workspace.canWrite || closed ? (
              <Message>
                You need write access to create a specification.
              </Message>
            ) : main ? null : (
              <>
                {stale && (
                  <Message role="alert">
                    This proposal changed.{" "}
                    <Button neutral disabled={busy} onClick={state.refresh}>
                      Reload
                    </Button>
                  </Message>
                )}
                {proposal?.impact ? (
                  <NewSpec
                    paths={file.paths}
                    impact={proposal.impact}
                    disabled={busy || !!stale}
                    onCreate={state.createSpec}
                  />
                ) : (
                  <Message role="alert">
                    Start a proposal with requirements and affected components
                    before creating a specification.
                  </Message>
                )}
              </>
            )
          ) : (
            <Layout $review={hasReview}>
              <section>
                <Bar>
                  <div>
                    <small>
                      {readOnly
                        ? "Read only"
                        : !state.ready
                          ? "Connecting…"
                          : dirty
                            ? "Shared draft · not saved"
                            : "Up to date"}
                    </small>
                  </div>
                  {!main && !closed && (
                    <Button neutral onClick={() => setShowReview(!showReview)}>
                      {showReview ? "Hide review" : "Review"}
                    </Button>
                  )}
                </Bar>
                {stale && (
                  <Message role="alert">
                    A newer version is available.{" "}
                    {dirty
                      ? "Check the combined changes below before saving."
                      : "Load the latest version to continue."}{" "}
                    <Button
                      neutral
                      disabled={busy}
                      onClick={() => state.navigate(file.branch, file.path)}
                    >
                      Reload
                    </Button>
                  </Message>
                )}
                {missing ? (
                  <Message>
                    {main && !release
                      ? "This specification has no published version."
                      : "This specification is not part of this version."}{" "}
                    {collection && (
                      <Link to={collection.path}>Back to collection</Link>
                    )}
                  </Message>
                ) : !file.path ? (
                  <p>No specifications yet.</p>
                ) : (
                  <div inert={busy}>
                    <SpecEditor
                      key={revision}
                      content={file.content}
                      readOnly={readOnly}
                      sync={state.sync}
                      onChange={state.onChange}
                      onReady={state.onReady}
                      onError={state.onError}
                    />
                    {dirty && !readOnly && (
                      <>
                        {proposal &&
                          ["approved", "development", "implemented"].includes(
                            proposal.status
                          ) && (
                            <Message role="alert">
                              Saving a new version will cancel approval and
                              return this proposal to review.
                            </Message>
                          )}
                        <Changes
                          key={incoming?.sha ?? file.sha}
                          file={file}
                          draft={draft}
                          incoming={incoming}
                          disabled={busy || !state.ready}
                          commit={state.commit}
                        />
                      </>
                    )}
                  </div>
                )}
              </section>
              {hasReview && (
                <aside>
                  <Label>
                    {workspace.releaseManaged
                      ? "Review & delivery"
                      : "Review & publish"}
                  </Label>
                  {workspace.releaseManaged && (
                    <Message>
                      Release automation publishes verified changes.
                      Implementation alone does not publish them.
                    </Message>
                  )}
                  {dirty && (
                    <Message>
                      Save changes before reviewing this proposal.
                    </Message>
                  )}
                  {file.reviewUnavailable ? (
                    <Message role="alert">
                      Review details are unavailable. Refresh to try again.
                    </Message>
                  ) : (
                    <ReviewPanel
                      key={file.branch}
                      branch={file.branch}
                      proposal={proposal}
                      path={file.path}
                      pr={file.pr}
                      disabled={busy || dirty || !!stale || !workspace.canWrite}
                      onSelect={(path) => state.navigate(file.branch, path)}
                      run={state.run}
                    />
                  )}
                </aside>
              )}
            </Layout>
          )}
          <details>
            <summary>Advanced · Git</summary>
            <Toolbar>
              <code>
                {release?.tag ?? file.branch} · {file.sha.slice(0, 7)} ·{" "}
                {file.path}
              </code>
              {!release && (
                <select
                  aria-label="Git branch"
                  value={file.branch}
                  disabled={busy}
                  onChange={(event) =>
                    state.navigate(event.target.value, file.path)
                  }
                >
                  {workspace.branches.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              )}
            </Toolbar>
          </details>
        </>
      )}
    </Scene>
  );
}

const Bar = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 14px 0;
  margin-bottom: 12px;
  border-bottom: 1px solid ${s("inputBorder")};
  > div {
    flex: 1;
    min-width: 130px;
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    color: ${s("textSecondary")};
    margin-top: 4px;
  }
`;

const Welcome = styled.div`
  margin: 12vh auto;
  max-width: 400px;
  text-align: center;
  p {
    color: ${s("textSecondary")};
  }
`;

const Label = styled.label`
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: ${s("textSecondary")};
`;

const Message = styled.div`
  overflow-wrap: anywhere;
  border-radius: 8px;
  background: ${s("backgroundSecondary")};
  padding: 12px;
  margin-bottom: 12px;
  font-size: 14px;
  &[role="alert"] {
    border-left: 3px solid ${s("danger")};
  }
  a {
    text-decoration: underline;
  }
`;

const Toolbar = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 16px 0;
  overflow-wrap: anywhere;
  label {
    max-width: 100%;
  }
  select,
  input {
    border: 1px solid ${s("inputBorder")};
    background: ${s("background")};
    color: ${s("text")};
    border-radius: 6px;
    padding: 8px;
    max-width: 100%;
  }
`;

const Layout = styled.div<{ $review: boolean }>`
  display: grid;
  grid-template-columns: minmax(
      0,
      1fr
    ) ${({ $review }) => ($review ? "minmax(290px, 350px)" : "")};
  gap: 28px;
  padding: 12px 0;
  > aside,
  > section {
    min-width: 0;
  }
  > section > ${Bar} {
    padding-top: 0;
    font-size: 14px;
  }
  @media (max-width: 1050px) {
    display: block;
    > aside {
      margin: 18px 0;
    }
  }
`;

export default Specs;
