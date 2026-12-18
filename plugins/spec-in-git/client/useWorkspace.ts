import { useCallback, useEffect, useRef, useState } from "react";
import { client } from "~/utils/ApiClient";
import type { Impact, Release, Request } from "../shared/types";
import type { Target } from "./navigation";
import {
  defaultSnapshot,
  request,
  review,
  select,
  syncDraft,
  type Selection,
  type Workspace,
} from "./api";

/** Manage one Git snapshot and a separate, potentially unsaved collaborative draft. */
export function useWorkspace(
  target: Target = { branch: "main", production: true },
  onNavigate?: (target: Target) => void
) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [file, setFile] = useState<Selection>();
  const [incoming, setIncoming] = useState<Selection>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(true);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const draftVersion = useRef(0);
  const dirty = !!file && file.content !== draft;

  const onChange = useCallback((markdown: string) => {
    draftVersion.current++;
    setDraft(markdown);
  }, []);

  const replace = useCallback((selection: Selection) => {
    setFile(selection);
    setDraft(selection.content);
    setIncoming(undefined);
    setReady(false);
    setRevision((rev) => rev + 1);
  }, []);

  const perform = useCallback(async (fn: () => Promise<void>) => {
    const id = ++generation.current;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (err) {
      if (generation.current === id) {
        setError(
          err instanceof Error
            ? err.message
            : "The request failed. Please try again."
        );
      }
      throw err;
    } finally {
      if (generation.current === id) {
        setBusy(false);
      }
    }
  }, []);

  const show = useCallback(
    ({ account, selection }: Awaited<ReturnType<typeof fetchWorkspace>>) => {
      setWorkspace(account ?? undefined);
      if (selection) {
        replace(selection);
      }
    },
    [replace]
  );

  async function load(
    branch: string,
    path?: string,
    create = false,
    release?: Release
  ) {
    if (
      onNavigate &&
      (branch !== target.branch ||
        release?.tag !== target.release?.tag ||
        release?.sha !== target.release?.sha ||
        !!target.production ||
        path !== target.path ||
        !!target.create !== create)
    ) {
      onNavigate({ branch, path, create, release });
      return;
    }
    const next = await fetchWorkspace({ branch, path, release });
    if (!next.account) {
      throw new Error("Reconnect GitHub before switching files.");
    }
    show(next);
  }

  const tag = target.release?.tag;
  const sha = target.release?.sha;
  useEffect(() => {
    let active = true;
    void fetchWorkspace({
      branch: target.branch,
      path: target.path,
      production: target.production,
      release:
        tag !== undefined && sha !== undefined ? { tag, sha } : undefined,
    })
      .then((result) => {
        if (active) {
          show(result);
        }
      })
      .catch((err: Error) => {
        if (active) {
          setError(err.message);
        }
      })
      .finally(() => {
        if (active) {
          setBusy(false);
        }
      });
    return () => {
      active = false;
    };
  }, [show, target.branch, target.path, target.production, tag, sha]);

  useEffect(() => {
    if (!dirty) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const check = useCallback(async () => {
    if (!file) {
      return;
    }
    const id = generation.current;
    const [account, latest] = await Promise.all([
      request<Workspace | null>({ action: "branches" }),
      select(file.branch, file.path || target.path, file.release),
    ]);
    if (id !== generation.current) {
      return;
    }
    if (!account) {
      throw new Error("Reconnect GitHub before refreshing.");
    }
    setWorkspace(account);
    if (latest.sha !== file.sha) {
      setIncoming(latest);
    } else {
      setIncoming(undefined);
      setFile(
        (prev) =>
          prev && {
            ...prev,
            pr: latest.pr,
            reviewUnavailable: latest.reviewUnavailable,
          }
      );
    }
  }, [file, target.path]);

  useEffect(() => {
    if (busy || !file || file.release) {
      return;
    }
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void check().catch(() =>
          setError("Unable to check for changes. Refresh before publishing.")
        );
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [busy, check, file]);

  function canLeave() {
    return (
      !busy &&
      (!dirty ||
        window.confirm("Leave without saving this draft to the proposal?"))
    );
  }

  function navigate(branch: string, path?: string, release?: Release) {
    if (
      onNavigate &&
      !busy &&
      (branch !== target.branch ||
        path !== target.path ||
        target.create ||
        target.production ||
        release?.tag !== target.release?.tag ||
        release?.sha !== target.release?.sha)
    ) {
      onNavigate({ branch, path, release });
      return;
    }
    if (!canLeave()) {
      return;
    }
    void perform(() => load(branch, path, false, release)).catch(
      ignoreReportedError
    );
  }

  function propose(
    title: string,
    ticket: string,
    body: string,
    impact: Impact
  ) {
    if (
      busy ||
      dirty ||
      !workspace?.canWrite ||
      file?.branch !== "main" ||
      file.release
    ) {
      return;
    }
    void perform(async () => {
      const path = target.create ? undefined : file.path || undefined;
      const { branch } = await request<{ branch: string }>({
        action: "createProposal",
        title,
        ticket,
        impact,
        body,
        path,
      });
      await load(branch, path, !!target.create);
      setNotice("Change proposal created.");
    }).catch(ignoreReportedError);
  }

  async function createSpec(path: string, content: string, title: string) {
    if (
      busy ||
      !workspace?.canWrite ||
      !file ||
      file.branch === "main" ||
      incoming ||
      dirty
    ) {
      throw new Error(
        "Select a writable proposal and save any pending changes first."
      );
    }
    const { branch, sha } = file;
    await perform(async () => {
      await request({
        action: "commit",
        branch,
        sha,
        path,
        content,
        title,
        create: true,
      });
      await load(branch, path);
      setNotice(`Created ${path}.`);
    });
  }

  function disconnect() {
    if (!canLeave()) {
      return;
    }
    void perform(async () => {
      await client.post("/spec-in-git.disconnect");
      setFile(undefined);
      setWorkspace(undefined);
      setDraft("");
      setIncoming(undefined);
    }).catch(ignoreReportedError);
  }

  function commit(title: string, content: string, sha: string) {
    if (busy || !file || file.release || !ready || !dirty) {
      return;
    }
    const { path, branch } = file;
    void perform(async () => {
      const version = draftVersion.current;
      try {
        const saved = await request<{ sha: string }>({
          action: "commit",
          path,
          branch,
          content,
          sha,
          title,
        });
        if (draftVersion.current !== version) {
          setIncoming({ ...file, content, sha: saved.sha, pr: null });
          setNotice(
            "Saved. More edits arrived while saving; review the remaining draft."
          );
          return;
        }
        replace({
          ...file,
          content,
          sha: saved.sha,
          pr: null,
          reviewUnavailable: true,
        });
        setNotice("Saved to proposal.");
      } catch (err) {
        await check().catch(ignoreReportedError);
        throw err;
      }
      await refreshReview(branch);
    }).catch(ignoreReportedError);
  }

  async function refreshReview(branch: string) {
    const [updated, account] = await Promise.all([
      review(branch).catch(() => undefined),
      request<Workspace | null>({ action: "branches" }),
    ]);
    if (!account) {
      throw new Error("Reconnect GitHub before refreshing.");
    }
    setWorkspace(account);
    setFile(
      (prev) =>
        prev && {
          ...prev,
          pr: updated ?? null,
          reviewUnavailable: updated === undefined,
        }
    );
  }

  const run = async (input: Request) => {
    if (
      !file ||
      file.release ||
      file.reviewUnavailable ||
      busy ||
      incoming ||
      dirty ||
      (file.pr && file.pr.sha !== file.sha)
    ) {
      throw new Error("Refresh the proposal before reviewing.");
    }
    const { branch, path, pr, sha } = file;
    await perform(async () => {
      await request({
        ...input,
        branch,
        number: pr?.number,
        sha,
      });
      if (input.action === "merge" || input.status === "abandoned") {
        await load("main", input.action === "merge" ? path : undefined);
        setNotice(
          input.action === "merge"
            ? "Changes published."
            : "Proposal abandoned."
        );
      } else {
        await refreshReview(branch);
        setNotice(
          input.action === "openPR"
            ? "Review requested."
            : input.action === "transition"
              ? "Delivery status updated."
              : "Review updated."
        );
      }
    });
  };

  const sync = useCallback(
    (update: string, vector: string) => {
      if (!file || file.release) {
        throw new Error("No active specification");
      }
      return syncDraft(file, update, vector);
    },
    [file]
  );

  const onReady = useCallback(() => setReady(true), []);
  const refresh = () => {
    void perform(async () => {
      if (!file || target.create) {
        return load(target.branch, target.path, target.create, target.release);
      }
      await check();
    }).catch(ignoreReportedError);
  };

  return {
    workspace,
    file,
    incoming,
    draft,
    busy,
    ready,
    dirty,
    error,
    notice,
    revision,
    onReady,
    onError: setError,
    onChange,
    navigate,
    propose,
    createSpec,
    disconnect,
    commit,
    run,
    sync,
    refresh,
  };
}

function ignoreReportedError() {
  // perform has already displayed the failure in the workspace.
}

async function fetchWorkspace({ branch, path, release, production }: Target) {
  const account = await request<Workspace | null>({ action: "branches" });
  if (!account?.branches.length) {
    return { account, selection: undefined };
  }
  const pin =
    release ??
    (production && branch === "main" ? defaultSnapshot(account) : undefined);
  if (!pin && !account.branches.includes(branch)) {
    throw new Error(
      "This change is no longer available. Open the published specifications instead."
    );
  }
  return { account, selection: await select(branch, path, pin) };
}
