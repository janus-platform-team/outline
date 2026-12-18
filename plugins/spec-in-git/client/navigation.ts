import { makeAutoObservable, runInAction } from "mobx";
import type Collection from "~/models/Collection";
import type { Proposal, Release } from "../shared/types";
import {
  defaultSnapshot,
  request,
  type Workspace,
  type Selection,
} from "./api";

export interface Target {
  branch: string;
  release?: Release;
  production?: boolean;
  path?: string;
  create?: boolean;
}

/** The URL is sufficient to open a specific proposal, including names with slashes. */
export function specUrl(collection: Pick<Collection, "path">, target: Target) {
  const params = new URLSearchParams();
  if (target.release) {
    params.set("version", target.release.tag);
    params.set("sha", target.release.sha);
  } else if (target.production) {
    params.set("production", "1");
  } else if (target.branch.startsWith("spec-in-git/")) {
    params.set("change", target.branch.slice("spec-in-git/".length));
  } else if (target.branch !== "main") {
    params.set("branch", target.branch);
  }
  if (target.path) {
    params.set("path", target.path);
  }
  if (target.create) {
    params.set("new", "1");
  }
  return `${collection.path}/specs/view${params.toString() ? `?${params}` : ""}`;
}

/** Decode a link independently of the last branch used in another tab. */
export function specTarget(search: string): Target {
  const params = new URLSearchParams(search);
  const change = params.get("change");
  if (params.has("version") || params.has("sha")) {
    return {
      branch: "main",
      release: {
        tag: params.get("version") ?? "",
        sha: params.get("sha") ?? "",
      },
      path: params.get("path") || undefined,
    };
  }
  return {
    ...(params.has("production") && { production: true }),
    branch: change ? `spec-in-git/${change}` : params.get("branch") || "main",
    path: params.get("path") || undefined,
    create: params.get("new") === "1",
  };
}

/** Closed changes stay available in history, never in review or editing queues. */
export function isActive(proposal: Proposal) {
  return proposal.status !== "published" && proposal.status !== "abandoned";
}

/** A proposal without any files yet should reopen the creation form. */
export function proposalTarget({ branch, paths }: Proposal): Target {
  return { branch, path: paths[0], create: !paths.length };
}

// Only the published tree belongs in the shared collection sidebar. An open
// change has a separate file picker and must never replace that tree.
class Navigation {
  path = "";
  paths: string[] = [];
  release?: Release;
  account?: Workspace;
  status: "idle" | "loading" | "ready" | "unlinked" | "error" = "idle";
  private version = 0;

  constructor() {
    makeAutoObservable(this);
  }

  select(
    account: Workspace,
    file: Pick<Selection, "branch" | "path" | "paths" | "release">
  ) {
    this.account = account;
    const baseline = defaultSnapshot(account);
    if (
      file.branch !== "main" ||
      file.release?.tag !== baseline?.tag ||
      file.release?.sha !== baseline?.sha
    ) {
      return;
    }
    this.version++;
    this.release = baseline;
    this.paths = file.paths;
    this.path = file.path;
    this.status = "ready";
  }

  clear(status: "unlinked" | "error") {
    this.version++;
    this.paths = [];
    this.release = undefined;
    this.path = "";
    this.account = undefined;
    this.status = status;
  }

  async load() {
    if (this.status === "loading") {
      return;
    }
    const version = ++this.version;
    const previous = this.account;
    this.status = "loading";
    try {
      const account = await request<Workspace | null>({ action: "branches" });
      if (version !== this.version) {
        return;
      }
      if (!account) {
        this.clear("unlinked");
        return;
      }
      const release = defaultSnapshot(account);
      const { paths } =
        release || account.branches.includes("main")
          ? await request<{ paths: string[] }>({
              action: "tree",
              ...(release ? { release } : { branch: "main" }),
            })
          : { paths: [] };
      runInAction(() => {
        if (version === this.version) {
          this.select(
            this.account !== previous && this.account ? this.account : account,
            {
              branch: "main",
              release,
              paths,
              path: paths.includes(this.path) ? this.path : (paths[0] ?? ""),
            }
          );
        }
      });
    } catch {
      if (version === this.version) {
        this.clear("error");
      }
    }
  }
}

const views = new WeakMap<Collection, Navigation>();

/** Keep navigation scoped to the current Outline collection model and login. */
export function navigation(collection: Collection) {
  let view = views.get(collection);
  if (!view) {
    view = new Navigation();
    views.set(collection, view);
  }
  return view;
}
