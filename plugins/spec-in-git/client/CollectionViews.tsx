import { observer } from "mobx-react";
import { DocumentIcon, PlusIcon } from "outline-icons";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useHistory } from "react-router-dom";
import styled from "styled-components";
import { s } from "@shared/styles";
import Button from "~/components/Button";
import SidebarLink from "~/components/Sidebar/components/SidebarLink";
import env from "~/env";
import useCurrentUser from "~/hooks/useCurrentUser";
import usePolicy from "~/hooks/usePolicy";
import useStores from "~/hooks/useStores";
import type Collection from "~/models/Collection";
import { proposalId, type Proposal } from "../shared/types";
import { Stage, Ticket } from "./Proposals";
import { fileLabel, folders, type Folder, Tree } from "./Tree";
import {
  isActive,
  navigation,
  proposalTarget,
  specTarget,
  specUrl,
} from "./navigation";

interface Props {
  collection: Collection;
}

/** Show setup in Collections only until an administrator has bound a collection. */
export const SetupLink = observer(function SetupLink() {
  const { collections } = useStores();
  const user = useCurrentUser();
  const { t } = useTranslation();
  if (!user.isAdmin || collections.all.some((item) => item.specInGit)) {
    return null;
  }
  return (
    <SidebarLink
      to="/specs"
      icon={<PlusIcon />}
      depth={1.5}
      label={t("Set up specifications")}
    />
  );
});

function useNavigation(collection: Collection) {
  const view = navigation(collection);
  useEffect(() => {
    void view.load();
  }, [view]);
  return view;
}

function useQueues(proposals: Proposal[] = []) {
  const { t } = useTranslation();
  const active = proposals.filter(isActive);
  return [
    { name: t("My changes"), items: active.filter((item) => item.mine) },
    {
      name: t("Needs my review"),
      items: active.filter((item) => item.needsReview),
    },
    { name: t("All active changes"), items: active },
    { name: t("History"), items: proposals.filter((item) => !isActive(item)) },
  ];
}

function Queue({
  collection,
  depth,
  name,
  items,
}: Props & {
  depth: number;
  name: string;
  items: Proposal[];
}) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((value) => !value);
  return (
    <>
      <SidebarLink
        depth={depth}
        expanded={items.length ? open : undefined}
        label={`${name} (${items.length})`}
        onDisclosureClick={toggle}
        onClick={toggle}
        disabled={!items.length}
      />
      {open &&
        items.map((item) => (
          <SidebarLink
            key={item.branch}
            to={specUrl(collection, proposalTarget(item))}
            isActive={(match, location) =>
              !!match && specTarget(location.search).branch === item.branch
            }
            depth={depth + 1}
            icon={<DocumentIcon />}
            title={`${item.ticket} · ${item.title} · ${item.author}`}
            label={`${item.ticket} · ${item.title}`}
          />
        ))}
    </>
  );
}

interface EntriesProps extends Props {
  folder: Folder;
  depth: number;
}

function Entries({ collection, folder, depth }: EntriesProps) {
  return (
    <>
      {Array.from(folder.folders, ([name, child]) => (
        <FolderEntry
          key={name}
          name={name}
          collection={collection}
          folder={child}
          depth={depth}
        />
      ))}
      {folder.files.map((path) => (
        <SidebarLink
          key={path}
          to={specUrl(collection, {
            branch: "main",
            path,
            release: navigation(collection).release,
          })}
          isActive={(match, location) => {
            if (!match) {
              return false;
            }
            const target = specTarget(location.search);
            return (
              target.branch === "main" &&
              (target.production ||
                target.release?.sha === navigation(collection).release?.sha) &&
              (target.path ?? navigation(collection).path) === path &&
              !target.create
            );
          }}
          depth={depth}
          icon={<DocumentIcon />}
          label={fileLabel(path)}
          title={path}
        />
      ))}
    </>
  );
}

function FolderEntry({ name, ...props }: EntriesProps & { name: string }) {
  const [open, setOpen] = useState(true);
  const toggle = () => setOpen((value) => !value);
  return (
    <>
      <SidebarLink
        depth={props.depth}
        label={fileLabel(name)}
        expanded={open}
        onDisclosureClick={toggle}
        onClick={toggle}
      />
      {open && <Entries {...props} depth={props.depth + 1} />}
    </>
  );
}

/** Native sidebar children sit alongside, never inside, the draggable Outline tree. */
export const SpecChildren = observer(function SpecChildren({
  collection,
  depth,
}: Props & { depth: number }) {
  const view = useNavigation(collection);
  const root = useMemo(() => folders(view.paths), [view.paths]);
  const queues = useQueues(view.account?.proposals);
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const toggle = () => setOpen((value) => !value);
  if (!view.account) {
    return (
      <SidebarLink
        depth={depth}
        to={specUrl(collection, { branch: "main", production: true })}
        label={
          view.status === "loading"
            ? t("Loading specifications…")
            : t("Open specifications")
        }
      />
    );
  }
  return (
    <>
      <SidebarLink
        depth={depth}
        expanded={open}
        onDisclosureClick={toggle}
        onClick={toggle}
        label={
          view.release
            ? `${view.account.production ? "Production" : "Latest tag"} · ${view.release.tag}`
            : env.SPEC_IN_GIT_DEMO
              ? t("Demo specifications")
              : t("Main specifications")
        }
      />
      {open && (
        <Entries collection={collection} folder={root} depth={depth + 1} />
      )}
      {queues.slice(0, 3).map((queue) => (
        <Queue
          key={queue.name}
          {...queue}
          collection={collection}
          depth={depth}
        />
      ))}
    </>
  );
});

/** Keep the published tree and personal queues separate from normal documents. */
export const SpecOverview = observer(function SpecOverview({
  collection,
}: Props) {
  const view = useNavigation(collection);
  const history = useHistory();
  const can = usePolicy(collection);
  const { t } = useTranslation();
  const queues = useQueues(view.account?.proposals);
  const [selected, setSelected] = useState(2);
  const [filter, setFilter] = useState("");
  const results = queues[selected].items.filter((item) =>
    [
      item.title,
      item.ticket,
      item.author,
      proposalId(item.branch),
      ...item.paths,
      ...(item.impact?.additionalIssues ?? []),
      ...(item.impact?.requirements ?? []),
      ...(item.impact?.components ?? []),
    ].some((text) => text.toLowerCase().includes(filter.toLowerCase().trim()))
  );
  return (
    <Overview>
      <Controls>
        <strong>
          {view.release
            ? `${view.account?.production ? "Production" : "Latest tag"} · ${view.release.tag}`
            : env.SPEC_IN_GIT_DEMO
              ? t("Local Git demo")
              : t("Main specifications")}
        </strong>
        {!view.account && (
          <Link to={specUrl(collection, { branch: "main", production: true })}>
            {view.status === "loading"
              ? t("Loading specifications…")
              : t("Open specifications")}
          </Link>
        )}
        {!!view.account?.releases?.length && (
          <details>
            <summary>{t("Release history")}</summary>
            {view.account.releases.map((release) => (
              <p key={release.tag}>
                <Link to={specUrl(collection, { branch: "main", release })}>
                  {env.SPEC_IN_GIT_DEMO && "Demo · "}
                  {release.tag} · {release.sha.slice(0, 12)}
                </Link>
              </p>
            ))}
          </details>
        )}
        {view.release && (
          <Link to={specUrl(collection, { branch: "main" })}>
            {t("Open main")}
          </Link>
        )}
        {can.createDocument && view.account?.canWrite && (
          <Button
            as={Link}
            to={specUrl(collection, { branch: "main", create: true })}
            neutral
            icon={<PlusIcon />}
          >
            {t("New specification")}
          </Button>
        )}
      </Controls>
      <Tree
        paths={view.paths}
        selected=""
        onSelect={(path) =>
          history.push(
            specUrl(collection, { branch: "main", path, release: view.release })
          )
        }
      />
      {view.account && (
        <>
          <strong>{t("Proposed changes")}</strong>
          <Controls>
            {queues.map(({ name, items }, index) => (
              <button
                type="button"
                key={name}
                aria-pressed={selected === index}
                onClick={() => setSelected(index)}
              >
                {name} ({items.length})
              </button>
            ))}
            <input
              type="search"
              value={filter}
              aria-label={t("Find a change")}
              placeholder={t("Find a change or ticket…")}
              onChange={(event) => setFilter(event.target.value)}
            />
          </Controls>
          {!results.length && <p>{t("No matching changes")}</p>}
          {results.map((item) => (
            <Change key={item.branch}>
              <code>{proposalId(item.branch)}</code>
              <Ticket ticket={item.ticket} />
              {isActive(item) ? (
                <Link to={specUrl(collection, proposalTarget(item))}>
                  {item.title}
                </Link>
              ) : (
                <strong>{item.title}</strong>
              )}
              <span>{item.author}</span>
              <Stage proposal={item} />
              {isActive(item) && item.outdated && (
                <span>{t("Published version changed")}</span>
              )}
              <small>{item.paths.map(fileLabel).join(" · ")}</small>
            </Change>
          ))}
        </>
      )}
    </Overview>
  );
});

const Controls = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 6px 0;
  font-size: 14px;
  > button[aria-pressed],
  input {
    min-width: 0;
    max-width: 100%;
    padding: 5px 8px;
    font-size: 13px;
    background: transparent;
    color: ${s("textSecondary")};
    border: 1px solid ${s("inputBorder")};
    border-radius: 6px;
  }
  > button[aria-pressed="true"] {
    background: ${s("backgroundSecondary")};
    color: ${s("text")};
  }
  > button {
    cursor: var(--pointer);
  }
`;

const Change = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  align-items: center;
  border-top: 1px solid ${s("divider")};
  font-size: 14px;
  padding: 10px 0;
  overflow-wrap: anywhere;
  small {
    width: 100%;
    color: ${s("textSecondary")};
  }
`;

const Overview = styled.section`
  margin: 24px 0;
  padding-bottom: 8px;
  border-bottom: 1px solid ${s("divider")};
  > p {
    color: ${s("textSecondary")};
    font-size: 14px;
  }
`;
