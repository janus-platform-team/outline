import { client } from "~/utils/ApiClient";
import type {
  FileSnapshot,
  Proposal,
  PullRequest,
  Release,
  Request,
  Sync,
} from "../shared/types";

export interface Workspace {
  login: string;
  branches: string[];
  proposals?: Proposal[];
  releases?: Release[];
  production?: Release;
  releaseManaged?: boolean;
  canWrite: boolean;
}

export function defaultSnapshot(account: Workspace) {
  return account.releaseManaged
    ? (account.production ?? account.releases?.[0])
    : undefined;
}

export interface Selection extends FileSnapshot {
  release?: Release;
  paths: string[];
  branch: string;
  path: string;
  pr: PullRequest | null;
  reviewUnavailable?: boolean;
}

/**
 * Send a single user action. Stateful GitHub operations must not auto-retry.
 *
 * @param input the requested action.
 * @returns the server response without the Outline API envelope.
 */
export async function request<T>(input: Request) {
  const response = await client.post<{ data: T }>(
    "/spec-in-git.request",
    { ...input },
    { retry: false }
  );
  return response.data;
}

/**
 * Load a consistent file and tree before replacing the current editor.
 *
 * @param branch the selected branch.
 * @param preferred the preferred file path.
 * @param release immutable system tag and commit, instead of a branch.
 * @returns the snapshot with its review information.
 */
export async function select(
  branch: string,
  preferred?: string,
  release?: Release
): Promise<Selection> {
  const ref = release ? { release } : { branch };
  const { paths, sha } = await request<{ paths: string[]; sha: string }>({
    action: "tree",
    ...ref,
  });
  // A proposal may add a file which has no published counterpart. Never
  // silently display a different specification in its place.
  const path = preferred
    ? paths.includes(preferred)
      ? preferred
      : ""
    : (paths[0] ?? "");
  const [snapshot, pr] = await Promise.all([
    path
      ? request<FileSnapshot>({ action: "read", ...ref, path })
      : { content: "", sha },
    release ? null : review(branch).catch(() => undefined),
  ]);
  if (snapshot.sha !== sha || (release && sha !== release.sha)) {
    throw new Error(
      "This proposal changed while loading. Refresh to load the latest version."
    );
  }
  return {
    ...snapshot,
    release,
    branch,
    path,
    paths,
    pr: pr ?? null,
    reviewUnavailable: pr === undefined,
  };
}

/**
 * Find the open pull request for a proposal.
 *
 * @param branch the proposal name.
 * @returns the review details, if any.
 */
export async function review(branch: string) {
  if (branch === "main") {
    return null;
  }
  const { pr } = await request<{ pr: PullRequest | null }>({
    action: "review",
    branch,
  });
  return pr;
}

/**
 * Share Yjs changes only with users editing the exact same file revision.
 *
 * @param selection the active file.
 * @param update the local delta.
 * @param vector the editor state vector.
 * @returns the remote delta and server vector.
 */
export async function syncDraft(
  { branch, path, sha }: Selection,
  update: string,
  vector: string
) {
  const result = await client.post<{ data: Sync }>(
    "/spec-in-git.sync",
    { branch, path, sha, update, vector },
    { retry: false }
  );
  return result.data;
}
