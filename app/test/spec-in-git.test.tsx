import { act, type PropsWithChildren } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route } from "react-router-dom";
import { ThemeProvider } from "styled-components";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLightTheme } from "@shared/styles/theme";
import {
  SpecChildren,
  SpecOverview,
} from "plugins/spec-in-git/client/CollectionViews";
import { Specs } from "plugins/spec-in-git/client/Specs";
import { SpecRoute } from "plugins/spec-in-git/client/SpecRoute";
import { specTarget, specUrl } from "plugins/spec-in-git/client/navigation";
import { operation } from "plugins/spec-in-git/server/schema";
import type {
  Proposal,
  PullRequest,
  Request,
} from "plugins/spec-in-git/shared/types";
import env from "~/env";
import type Collection from "~/models/Collection";
import { client } from "~/utils/ApiClient";

const stores = vi.hoisted(() => ({
  collections: { fetch: vi.fn(), get: vi.fn(), allActive: [] },
  ui: { setActiveCollection: vi.fn() },
}));
vi.mock("~/hooks/useStores", () => ({ default: () => stores }));
vi.mock("~/hooks/usePolicy", () => ({
  default: () => ({ createDocument: true }),
}));
vi.mock("~/components/Sidebar/components/SidebarLink", () => ({
  default: ({
    label,
    to,
    onClick,
  }: {
    label: string;
    to?: string;
    onClick?: () => void;
  }) =>
    to ? <a href={to}>{label}</a> : <button onClick={onClick}>{label}</button>,
}));
vi.mock("~/components/Scene", () => ({
  default: ({ children }: PropsWithChildren) => children,
}));
vi.mock("~/components/ActionButton", () => ({ default: "button" }));
vi.mock("~/components/InputSelect", () => ({ InputSelect: () => null }));
vi.mock("plugins/spec-in-git/client/SpecEditor", async () => {
  const { useEffect } = await import("react");
  return {
    SpecEditor: function TestEditor({
      content,
      readOnly,
      onReady,
      onChange,
    }: {
      content: string;
      readOnly: boolean;
      onReady: () => void;
      onChange: (content: string) => void;
    }) {
      useEffect(onReady, [onReady]);
      return (
        <textarea
          aria-label="Specification"
          defaultValue={content}
          readOnly={readOnly}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    },
  };
});

const branch = "spec-in-git/LSA-40-proposal";
const path = "specs/mobile.md";
const source =
  "---\nid: MOBILE\ndomain: mobile\nstatus: approved\nlayer: product\nowners: [product]\nimpacts: [vertex-ui]\n---\n### MOBILE-REQ-001\nOld text\n";
const base = "a".repeat(40);
const external = "b".repeat(40);
const saved = "c".repeat(40);
const change: Proposal = {
  title: "Earlier check-in",
  ticket: "LSA-40",
  impact: {
    requirements: ["MOBILE-REQ-001"],
    components: ["vertex-ui", "vertex-api"],
    semver: "minor",
    uiImpact: true,
    featureFlag: "extended_check_in",
    dependsOn: ["CP-43"],
  },
  body: "Reduce queues",
  author: "editor",
  mine: true,
  needsReview: false,
  branch,
  status: "draft",
  paths: [path],
  sha: base,
  outdated: false,
};

describe("Specs proposal scene", () => {
  const container = document.createElement("div");
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(env, "SPEC_IN_GIT_DEMO");
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    vi.restoreAllMocks();
  });

  function button(label: string) {
    const node = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === label
    );
    if (!node) {
      throw new Error(`Missing ${label} in ${container.textContent}`);
    }
    return node;
  }

  async function click(label: string) {
    await act(async () => button(label).click());
  }

  function type(selector: string, value: string) {
    const input = container.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >(selector);
    if (!input) {
      throw new Error(`Missing ${selector}`);
    }
    act(() => {
      Reflect.set(Object.getPrototypeOf(input), "value", value, input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("round-trips nested Git paths and branches without confusing them with collection tabs", () => {
    const target = {
      branch: "feat/LSA-40",
      path: "specs/mobile/A & B.md",
      create: false,
    };
    const url = new URL(
      specUrl({ path: "/collection/my-slug" }, target),
      "https://example.org"
    );
    expect(url.pathname).toBe("/collection/my-slug/specs/view");
    expect(specTarget(url.search)).toEqual(target);
  });

  async function propose() {
    type('[aria-label="Change title"]', change.title);
    type(
      '[aria-label="Linear issue"]',
      "https://linear.app/janus-platform/issue/LSA-40/demo"
    );
    type('[aria-label="Reason for change"]', change.body);
    expect(button("Create proposal").disabled).toBe(true);
    type('[aria-label="Requirement IDs"]', "MOBILE-REQ-001");
    type('[aria-label="Components"]', "vertex-ui, vertex-api");
    type('[aria-label="Feature flag"]', "extended_check_in");
    type('[aria-label="Depends on"]', "CP-43");
    expect(button("Create proposal").disabled).toBe(true);
    act(() =>
      container
        .querySelector<HTMLInputElement>('input[name="uiImpact"]')!
        .click()
    );
    await click("Create proposal");
  }

  it.each([false, true])(
    "opens read-only snapshots by SHA (verified rollback: %s)",
    async (rollback) => {
      const releases = [
        { tag: "v1.10.0", sha: saved },
        { tag: "v1.9.0", sha: base },
      ];
      const target = { branch: "main", release: releases[1], path };
      const url = new URL(
        specUrl({ path: "/collection/demo" }, target),
        "https://example.org"
      );
      expect(specTarget(url.search)).toEqual(target);
      const requests: Request[] = [];
      vi.mocked(client.post).mockImplementation(async (_, params) => {
        const input = operation.parse(params);
        requests.push(input);
        if (input.action === "branches") {
          return {
            data: {
              branches: ["main"],
              canWrite: true,
              releases,
              production: rollback ? releases[1] : undefined,
              releaseManaged: true,
            },
          };
        }
        const sha = input.release?.sha;
        return {
          data:
            input.action === "tree"
              ? { paths: [path, "specs/other.md"], sha }
              : { content: `${input.path}@${sha}`, sha },
        };
      });
      await act(async () => {
        root.render(
          <MemoryRouter>
            <ThemeProvider theme={buildLightTheme({})}>
              <Specs />
            </ThemeProvider>
          </MemoryRouter>
        );
      });
      const editor = () =>
        container.querySelector<HTMLTextAreaElement>(
          '[aria-label="Specification"]'
        );
      const initial = rollback ? releases[1] : releases[0];
      const other = rollback ? releases[0] : releases[1];
      expect(editor()?.value).toBe(`${path}@${initial.sha}`);
      expect(container.textContent).toContain(
        rollback ? "Production · v1.9.0" : "Latest tag · v1.10.0"
      );
      expect(container.textContent).not.toContain("Production · v1.10.0");
      const choose = async (label: string, value: string) => {
        const select = container.querySelector<HTMLSelectElement>(
          `[aria-label="${label}"]`
        )!;
        await act(async () => {
          select.value = value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        });
      };
      await choose("System version", other.tag);
      await choose("Specification in this version", "specs/other.md");
      expect(editor()?.value).toBe(`specs/other.md@${other.sha}`);
      expect(editor()?.readOnly).toBe(true);
      expect(container.textContent).not.toContain("Propose changes");
      expect(container.textContent).not.toContain("Request review");
      expect(requests.filter((input) => input.action !== "branches")).toEqual(
        [initial, other, other].flatMap((release) => [
          { action: "tree", release },
          { action: "read", release, path: expect.any(String) },
        ])
      );
    }
  );

  it("leaves release-managed publication to automation after implementation", async () => {
    vi.mocked(client.post).mockImplementation(async (_, params) => {
      const input = operation.parse(params);
      switch (input.action) {
        case "branches":
          return {
            data: {
              branches: ["main", branch],
              canWrite: true,
              releaseManaged: true,
              proposals: [{ ...change, status: "implemented" }],
            },
          };
        case "tree":
          return { data: { paths: [path], sha: base } };
        case "read":
          return { data: { content: source, sha: base } };
        case "review":
          return {
            data: {
              pr: {
                number: 7,
                title: "Review",
                sha: base,
                releaseManaged: true,
                canMerge: false,
                reason:
                  "Only release automation can publish verified specifications.",
                decision: "APPROVED",
                checks: [
                  {
                    name: "approvals",
                    status: "FAILURE",
                    missingApprovals: ["design", "engineering"],
                    detailsUrl: "https://github.com/org/repo/actions/runs/12",
                  },
                ],
                threads: [],
                files: [],
              },
            },
          };
        default:
          throw new Error("Unexpected action");
      }
    });
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ThemeProvider theme={buildLightTheme({})}>
            <Specs target={{ branch, path }} />
          </ThemeProvider>
        </MemoryRouter>
      );
    });
    expect(container.textContent).toContain("Only release automation");
    expect(container.textContent).toContain("UI/UX impact: Yes");
    expect(container.textContent).toContain(
      "Missing approval: design, engineering"
    );
    expect(
      container.querySelector('a[href$="/actions/runs/12"]')?.textContent
    ).toContain("approvals");
    expect(container.textContent).toContain("extended_check_in");
    expect(container.textContent).not.toContain("Publish");
  });

  it("keeps the published sidebar stable while browsing personal and review queues", async () => {
    const collection = {
      path: "/collection/onespace-specifications-abcdefghij",
    } as Collection;
    vi.mocked(client.post).mockImplementation(async (url, params) => {
      expect(url).toBe("/spec-in-git.request");
      const input = operation.parse(params);
      if (input.action === "branches") {
        return {
          data: {
            branches: ["main", branch],
            canWrite: true,
            proposals: [
              change,
              {
                ...change,
                title: "Review me",
                branch: "spec-in-git/other",
                mine: false,
                needsReview: true,
                status: "review",
              },
              { ...change, title: "Old", status: "abandoned" },
            ],
          },
        };
      }
      expect(input.action).toBe("tree");
      expect(input.branch).toBe("main");
      return { data: { paths: [path] } };
    });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/doc/notes"]}>
          <ThemeProvider theme={buildLightTheme({})}>
            <SpecChildren collection={collection} depth={2} />
            <Route exact path="/doc/notes">
              <input defaultValue="Meeting notes" />
            </Route>
          </ThemeProvider>
        </MemoryRouter>
      );
    });
    const note = container.querySelector("input");
    expect(note?.value).toBe("Meeting notes");
    expect(container.querySelector("a")?.textContent).toBe("Mobile");
    expect(container.querySelector("select")).toBeNull();
    await click("My changes (1)");
    expect(container.textContent).toContain("Earlier check-in");
    expect(container.textContent).not.toContain("Review me");
    await click("Needs my review (1)");
    expect(container.textContent).toContain("Review me");
    expect(container.textContent).toContain("All active changes (2)");
    expect(container.textContent).not.toContain("Old");
    expect(container.querySelector("a")?.textContent).toBe("Mobile");
    const link =
      container.querySelector<HTMLAnchorElement>('a[href*="change="]');
    expect(link?.getAttribute("href")).toBe(
      specUrl(collection, { branch, path })
    );
    expect(specTarget(link?.search ?? "").branch).toBe(branch);
    expect(container.querySelector("input")).toBe(note);
  });

  it("finds changes by Linear ticket and keeps closed changes in history", async () => {
    const collection = {
      path: "/collection/onespace-specifications-abcdefghij",
    } as Collection;
    vi.mocked(client.post).mockImplementation(async (_, params) => {
      const input = operation.parse(params);
      if (input.action === "branches") {
        return {
          data: {
            branches: ["main", branch],
            canWrite: true,
            proposals: [
              change,
              {
                ...change,
                ticket: "BUILD-535",
                branch: "spec-in-git/recent",
                title: "New reminder",
                outdated: true,
              },
              {
                ...change,
                ticket: "BUILD-540",
                branch: "spec-in-git/old",
                title: "Completed change",
                status: "published",
              },
            ],
          },
        };
      }
      return { data: { paths: [path] } };
    });
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ThemeProvider theme={buildLightTheme({})}>
            <SpecOverview collection={collection} />
          </ThemeProvider>
        </MemoryRouter>
      );
    });
    expect(container.textContent).toContain("Published version changed");
    expect(container.textContent).not.toContain("Completed change");
    type('input[type="search"]', "build-535");
    expect(container.textContent).not.toContain(change.title);
    expect(container.textContent).toContain("New reminder");
    expect(
      container.querySelector(
        'a[href="https://linear.app/janus-platform/issue/BUILD-535"]'
      )
    ).toBeTruthy();
    type('input[type="search"]', "");
    await click("History (1)");
    expect(container.textContent).toContain("Completed change");
    expect(container.querySelector('a[href*="change="]')).toBeNull();
  });

  it("never opens a different document when a proposal adds an unpublished spec", async () => {
    vi.mocked(client.post).mockImplementation(async (_, params) => {
      const input = operation.parse(params);
      if (input.action === "branches") {
        return {
          data: { branches: ["main"], canWrite: true, login: "editor" },
        };
      }
      expect(input.action).toBe("tree");
      return { data: { paths: [path], sha: base } };
    });
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ThemeProvider theme={buildLightTheme({})}>
            <Specs
              target={{ branch: "main", path: "specs/not-yet-published.md" }}
            />
          </ThemeProvider>
        </MemoryRouter>
      );
    });
    expect(container.textContent).toContain("no published version");
    expect(container.querySelector('[aria-label="Specification"]')).toBeNull();
  });

  it("binds a native collection, creates a spec in a proposal and keeps normal documents untouched", async () => {
    Reflect.set(env, "SPEC_IN_GIT_DEMO", true);
    const documents = Object.freeze([{ id: "note", title: "Meeting notes" }]);
    const collection = {
      id: "collection-id",
      urlId: "abcdefghij",
      name: "onespace-specifications",
      path: "/collection/onespace-specifications-abcdefghij",
      documents,
      specInGit: true,
      isActive: true,
    };
    stores.collections.fetch.mockResolvedValue(collection);
    stores.collections.get.mockReturnValue(collection);
    let bound = false;
    const branches = ["main"];
    const files = new Map([[path, source]]);
    const requests: Request[] = [];
    vi.mocked(client.post).mockImplementation(async (url, params) => {
      if (url === "/spec-in-git.collection") {
        return {
          data: { collectionId: bound ? collection.id : null, canBind: !bound },
        };
      }
      if (url === "/spec-in-git.bind") {
        bound = true;
        return { data: { collectionId: collection.id } };
      }
      expect(url).toBe("/spec-in-git.request");
      const input = operation.parse(params);
      requests.push(input);
      switch (input.action) {
        case "branches":
          return {
            data: {
              login: "editor",
              branches,
              canWrite: true,
              proposals: branches.includes(branch)
                ? [{ ...change, paths: [] }]
                : [],
            },
          };
        case "createProposal":
          branches.push(branch);
          return { data: { branch } };
        case "tree":
          return { data: { paths: [...files.keys()], sha: base } };
        case "read":
          return { data: { content: files.get(input.path ?? ""), sha: base } };
        case "review":
          return { data: { pr: null } };
        case "commit":
          files.set(input.path ?? "", input.content ?? "");
          break;
      }
      return { data: {} };
    });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/specs"]}>
          <ThemeProvider theme={buildLightTheme({})}>
            <Route
              exact
              path={["/specs", "/collection/:collectionSlug/specs/view"]}
              component={SpecRoute}
            />
          </ThemeProvider>
        </MemoryRouter>
      );
    });
    expect(bound).toBe(false);
    await click("Create collection");
    expect(stores.ui.setActiveCollection).toHaveBeenCalledWith(collection.id);
    const create =
      container.querySelector<HTMLAnchorElement>('a[href*="new=1"]');
    expect(create).toBeTruthy();
    await act(async () => create?.click());
    await propose();
    expect(requests).toContainEqual(
      expect.objectContaining({
        action: "createProposal",
        ticket: "LSA-40",
        path: undefined,
      })
    );
    type('input[placeholder="Appointment reminders"]', "New policy");
    await click("Create specification");
    expect(requests).toContainEqual(
      expect.objectContaining({
        action: "commit",
        create: true,
        branch,
        path: "specs/new-policy.md",
        content: expect.stringContaining(
          'layer: product\nstatus: proposed\nowners: [product]\nimpacts: ["vertex-ui","vertex-api"]'
        ),
        sha: base,
      })
    );
    expect(
      container.querySelector<HTMLTextAreaElement>(
        '[aria-label="Specification"]'
      )?.value
    ).toContain("MOBILE-REQ-001");
    expect(collection.documents).toEqual([
      { id: "note", title: "Meeting notes" },
    ]);
  });

  it.each([false, true])(
    "keeps main read-only, combines edits and publishes only the approved revision (demo: %s)",
    async (demo) => {
      Reflect.set(env, "SPEC_IN_GIT_DEMO", demo);
      const actions: Request[] = [];
      let sha = base;
      let content = source;
      let opened = false;
      let approved = false;
      let step: Proposal["status"] = "approved";
      const threads: PullRequest["threads"] = [];
      const branches = ["main"];
      const respond = (input: Request) => {
        actions.push(input);
        switch (input.action) {
          case "branches":
            return {
              login: "editor",
              branches: [...branches],
              canWrite: true,
              proposals: [
                {
                  ...change,
                  branch: "spec-in-git/other",
                  title: "Parallel change",
                  mine: false,
                },
                ...(branches.includes(branch)
                  ? [
                      {
                        ...change,
                        sha,
                        status: approved ? step : opened ? "review" : "draft",
                      },
                    ]
                  : []),
              ],
            };
          case "tree":
            return { paths: [path], sha };
          case "read":
            return { content, sha };
          case "createProposal":
            branches.push(branch);
            return { branch };
          case "transition":
            step = input.status ?? step;
            return {};
          case "commit":
            content = input.content ?? "";
            sha = saved;
            return { sha };
          case "openPR":
            opened = true;
            return { number: 14 };
          case "comment":
            if (!input.commentId) {
              threads.push({
                id: "thread",
                path,
                line: 6,
                resolved: false,
                outdated: false,
                comments: [],
              });
            }
            threads[0].comments.push({
              id: threads[0].comments.length + 1,
              author: "editor",
              body: input.body ?? "",
            });
            return {};
          case "resolveThread":
            threads[0].resolved = !!input.resolved;
            return {};
          case "review":
            return {
              pr: opened
                ? {
                    number: 14,
                    title: "Mobile",
                    ...(demo
                      ? { demo: { notes: ["Review note"] } }
                      : { url: "https://github.com/example/repo/pull/14" }),
                    sha,
                    checks: [{ name: "validate-specs", status: "SUCCESS" }],
                    canMerge: approved,
                    reason: approved ? "" : "Awaiting approval",
                    threads,
                    decision: approved ? "APPROVED" : "REVIEW_REQUIRED",
                    requiresCodeOwners: true,
                    files: [
                      {
                        path,
                        status: "modified",
                        incomplete: false,
                        changes: [
                          { side: "LEFT", line: 6, text: "Old text" },
                          { side: "RIGHT", line: 6, text: "New text" },
                        ],
                      },
                    ],
                  }
                : null,
            };
          default:
            return {};
        }
      };
      vi.mocked(client.post).mockImplementation(async (_, input) => ({
        data: respond(operation.parse(input)),
      }));

      await act(async () => {
        root.render(
          <MemoryRouter>
            <ThemeProvider theme={buildLightTheme({})}>
              <Specs />
            </ThemeProvider>
          </MemoryRouter>
        );
      });
      const editor = () =>
        container.querySelector<HTMLTextAreaElement>(
          '[aria-label="Specification"]'
        );
      expect(editor()?.readOnly).toBe(true);
      expect(container.textContent?.includes("Local Git demo")).toBe(demo);
      expect(container.textContent?.includes("Disconnect")).toBe(!demo);
      expect(container.textContent).toContain("Parallel change");
      expect(
        container.querySelector(
          'details:not([open]) select[aria-label="Git branch"]'
        )
      ).toBeTruthy();
      await click("Propose changes");
      await propose();
      expect(actions).toContainEqual({
        action: "createProposal",
        ticket: change.ticket,
        impact: change.impact,
        title: change.title,
        path,
        body: change.body,
      });
      expect(editor()?.readOnly).toBe(false);
      type('[aria-label="Specification"]', source.replace("Old", "New"));
      expect(button("Request review").disabled).toBe(true);
      sha = external;
      content = source.replace("status: approved", "status: proposed");
      await click("Refresh");
      expect(container.textContent).toContain("Non-overlapping edits combined");
      type('[aria-label="Change summary"]', "Update the mobile spec");
      await click("Save to proposal");
      expect(actions).toContainEqual(
        expect.objectContaining({
          action: "commit",
          branch,
          sha: external,
          path,
          content: source
            .replace("Old", "New")
            .replace("status: approved", "status: proposed"),
        })
      );
      await click("Request review");
      expect(actions).toContainEqual(
        expect.objectContaining({
          action: "openPR",
          title: "LSA-40 · Earlier check-in",
          body: "Reduce queues\n\nhttps://linear.app/janus-platform/issue/LSA-40",
        })
      );
      expect(container.textContent?.includes("Review note")).toBe(demo);
      expect(!!container.querySelector('a[href^="https://github.com/"]')).toBe(
        !demo
      );
      expect(button("Publish").disabled).toBe(true);
      await click("−6Old text");
      type("details textarea", "Why remove this?");
      await click("Add comment");
      expect(actions).toContainEqual(
        expect.objectContaining({
          action: "comment",
          path,
          number: 14,
          sha: saved,
          line: 6,
          side: "LEFT",
        })
      );
      await click("Reply");
      type("article textarea", "Replaced in the next line.");
      await click("Send reply");
      expect(container.textContent).toContain("Replaced in the next line.");
      await click("Resolve");
      expect(button("Unresolve").disabled).toBe(false);
      expect(button("Publish").disabled).toBe(true);
      approved = true;
      await click("Refresh");
      expect(button("Publish").disabled).toBe(true);
      await click("Start development");
      expect(button("Publish").disabled).toBe(true);
      await click("Mark implemented");
      expect(actions).toContainEqual(
        expect.objectContaining({
          action: "transition",
          status: "implemented",
          sha: saved,
        })
      );
      await click("Publish");
      expect(actions.some((input) => input.action === "merge")).toBe(false);
      await click("Confirm publish");
      expect(actions).toContainEqual(
        expect.objectContaining({ action: "merge", number: 14, sha: saved })
      );
      expect(editor()?.readOnly).toBe(true);
      expect(container.textContent).toContain("Changes published.");
    }
  );
});
