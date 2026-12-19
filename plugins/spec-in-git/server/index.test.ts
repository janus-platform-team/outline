// @vitest-isolate true
import { randomUUID } from "node:crypto";
import Router from "@koa/router";
import Koa from "koa";
import bodyParser from "koa-body";
import { http, HttpResponse } from "msw";
import { Octokit } from "octokit";
import { Op, Transaction } from "sequelize";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { CollectionPermission, UserRole } from "@shared/types";
import { Collection, Team, User, UserMembership } from "@server/models";
import presentCollection from "@server/presenters/collection";
import { sequelize } from "@server/storage/database";
import TestServer from "@server/test/TestServer";
import { server as github } from "@server/test/msw";
import * as auth from "./auth";
import { router } from "./index";

const prefix = new Router().use("/api/", router.routes());
const server = new TestServer(new Koa().use(bodyParser()).use(prefix.routes()));
const repository =
  "https://api.github.com/repos/janus-platform-team/onespace-sdd";
const api = "/api/spec-in-git.request";
const info = "/api/spec-in-git.collection";
const bind = "/api/spec-in-git.bind";
const empty = { body: {} };
const branches = { body: { action: "branches" } };
const sync = {
  body: {
    branch: "feat/LSA-40-proposal",
    sha: "a".repeat(40),
    path: "specs/mobile.md",
    update: "AAA=",
    vector: "AA==",
  },
};
let user: User;
let collection: Collection;
let lookups: ReturnType<typeof mockLookups>;

function mockLookups() {
  return {
    collections: vi
      .spyOn(Collection, "findAll")
      .mockResolvedValue([collection]),
    team: vi.spyOn(Team, "findByPk").mockResolvedValue(user.team),
  };
}

function linkedAccount() {
  return {
    grantId: randomUUID(),
    client: new Octokit({
      retry: { enabled: false },
      throttle: { enabled: false },
    }),
  };
}

beforeEach(() => {
  user = User.build({
    id: randomUUID(),
    teamId: randomUUID(),
    jwtSecret: randomUUID(),
    role: UserRole.Member,
  });
  vi.spyOn(user, "updateActiveAt").mockResolvedValue(user);
  user.team = Team.build({ id: user.teamId });
  vi.spyOn(user.team, "updateActiveAt").mockResolvedValue(user.team);
  collection = Collection.build({
    teamId: user.teamId,
    name: "Renamed",
    permission: CollectionPermission.ReadWrite,
  });
  collection.sourceMetadata = {
    specInGit: { teamId: user.teamId, collectionId: collection.id },
  };
  collection.memberships = [];
  collection.groupMemberships = [];
  vi.spyOn(Collection, "scope").mockReturnValue(Collection);
  lookups = mockLookups();
  vi.spyOn(sequelize, "transaction").mockImplementation(
    async (callback: unknown) => {
      if (typeof callback !== "function") {
        throw new Error("Expected a managed transaction");
      }
      return callback({ LOCK: Transaction.LOCK });
    }
  );
  vi.spyOn(User, "findByPk").mockResolvedValue(user);
  vi.spyOn(auth, "getClient").mockResolvedValue(linkedAccount());
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => server.close());

it.each(["specInGit", "specgit"])(
  "discovers a %s binding, excluding copies and public shares",
  async (key) => {
    collection.sourceMetadata = {
      [key]: { teamId: user.teamId, collectionId: collection.id },
    };
    const copy = Collection.build({
      teamId: user.teamId,
      sourceMetadata: {
        ...collection.sourceMetadata,
        originalCollectionId: collection.id,
      },
    });
    lookups.collections.mockResolvedValue([copy, collection]);
    expect(await (await server.post(info, user, empty)).json()).toEqual({
      data: { collectionId: collection.id, canBind: false },
    });
    expect(lookups.collections).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          teamId: user.teamId,
          [Op.or]: expect.arrayContaining([
            { [`sourceMetadata.${key}.teamId`]: user.teamId },
          ]),
        },
      })
    );
    const present = (model: Collection, isPublic = false) =>
      presentCollection(undefined, model, { includeData: false, isPublic });
    expect((await present(collection)).specInGit).toBe(true);
    expect((await present(copy)).specInGit).toBe(false);
    expect(await present(collection, true)).not.toHaveProperty("specInGit");
  }
);

it("only binds on an explicit admin request and serializes first creation", async () => {
  lookups.collections.mockResolvedValue([]);
  const save = vi
    .spyOn(Collection.prototype, "saveWithCtx")
    .mockResolvedValue(collection);
  expect((await server.post(bind, user, empty)).status).toBe(403);
  expect((await server.post(api, user, branches)).status).toBe(403);
  expect((await server.post("/api/spec-in-git.sync", user, sync)).status).toBe(
    403
  );
  user.role = UserRole.Admin;
  expect(await (await server.post(info, user, empty)).json()).toEqual({
    data: { collectionId: null, canBind: true },
  });
  expect(save).not.toHaveBeenCalled();
  const response = await server.post(bind, user, empty);
  expect(lookups.team).toHaveBeenCalledWith(
    user.teamId,
    expect.objectContaining({
      lock: Transaction.LOCK.UPDATE,
      transaction: expect.anything(),
    })
  );
  const created = save.mock.contexts[0] as Collection;
  expect(created.name).toBe("onespace-specifications");
  expect(created.sourceMetadata?.specInGit).toEqual({
    teamId: user.teamId,
    collectionId: created.id,
  });
  expect(await response.json()).toEqual({ data: { collectionId: created.id } });
  lookups.collections.mockResolvedValue([created]);
  expect(await (await server.post(bind, user, empty)).json()).toEqual({
    data: { collectionId: created.id },
  });
  expect(
    (await server.post(bind, user, { body: { collectionId: randomUUID() } }))
      .status
  ).toBe(400);
  expect(save).toHaveBeenCalledTimes(1);
});

it("attaches an existing collection in the current team without replacing metadata", async () => {
  user.role = UserRole.Admin;
  collection.sourceMetadata = { externalId: "import" };
  const save = vi
    .spyOn(collection, "saveWithCtx")
    .mockResolvedValue(collection);
  const lookup = vi.spyOn(Collection, "findOne").mockResolvedValue(collection);
  const body = { collectionId: collection.id };
  expect(await (await server.post(bind, user, { body })).json()).toEqual({
    data: body,
  });
  expect(lookup).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: collection.id, teamId: user.teamId },
    })
  );
  expect(collection.sourceMetadata).toEqual({
    externalId: "import",
    specInGit: { teamId: user.teamId, collectionId: collection.id },
  });
  expect(save).toHaveBeenCalledOnce();
});

it("rejects an attachment outside the administrator's team", async () => {
  user.role = UserRole.Admin;
  lookups.collections.mockResolvedValue([]);
  collection.teamId = randomUUID();
  vi.spyOn(Collection, "findOne").mockResolvedValue(collection);
  const save = vi
    .spyOn(collection, "saveWithCtx")
    .mockResolvedValue(collection);
  const body = { collectionId: collection.id };
  expect((await server.post(bind, user, { body })).status).toBe(403);
  expect(save).not.toHaveBeenCalled();
});

it("reserves archived bindings and denies private collections without document access", async () => {
  user.role = UserRole.Admin;
  collection.archivedAt = new Date();
  expect(await (await server.post(info, user, empty)).json()).toEqual({
    data: { collectionId: null, canBind: false },
  });
  expect((await server.post(bind, user, empty)).status).toBe(400);
  expect((await server.post(api, user, branches)).status).toBe(403);
  collection.archivedAt = null;
  collection.permission = null;
  expect((await server.post(api, user, branches)).status).toBe(403);
  expect(auth.getClient).not.toHaveBeenCalled();
});

it("denies mutations to readers and viewers even with explicit viewer membership", async () => {
  collection.permission = CollectionPermission.Read;
  for (const role of [UserRole.Member, UserRole.Viewer]) {
    user.role = role;
    if (user.isViewer) {
      collection.memberships = [
        UserMembership.build({ permission: CollectionPermission.Admin }),
      ];
    }
    for (const body of [
      { action: "createBranch", branch: "proposal" },
      {
        action: "createProposal",
        title: "Allow earlier check-in",
        ticket: "LSA-40",
        impact: {
          requirements: ["MOBILE-REQ-001"],
          components: ["vertex-ui"],
          semver: "minor",
          uiImpact: true,
        },
        body: "Reduce queueing.",
      },
      {
        action: "transition",
        branch: "spec-in-git/LSA-40-change",
        sha: sync.body.sha,
        status: "implemented",
      },
    ]) {
      expect((await server.post(api, user, { body })).status).toBe(403);
    }
    expect(
      (await server.post("/api/spec-in-git.sync", user, sync)).status
    ).toBe(403);
  }
  expect(auth.getClient).not.toHaveBeenCalled();
});

it("requires a workspace member and offers onboarding only to unlinked members", async () => {
  expect((await server.post(api, branches)).status).toBe(401);
  user.role = UserRole.Guest;
  expect((await server.post(api, user, branches)).status).toBe(403);
  expect(auth.getClient).not.toHaveBeenCalled();
  user.role = UserRole.Member;
  vi.mocked(auth.getClient).mockResolvedValue(undefined);
  expect(await (await server.post(api, user, branches)).json()).toEqual({
    data: null,
  });
  expect((await server.post("/api/spec-in-git.sync", user, sync)).status).toBe(
    400
  );
});

it("uses the server's repository and reports the authenticated user's write capability", async () => {
  github.use(
    http.get(repository, () =>
      HttpResponse.json({ permissions: { push: true } })
    ),
    http.get(`${repository}/branches`, () =>
      HttpResponse.json([{ name: "main" }])
    ),
    http.get(`${repository}/tags`, () =>
      HttpResponse.json(
        ["v1.9.0", "agentic-v2.0.0", "v1.10.0", "v1.10.1-rc"].map((name) => ({
          name,
          commit: { sha: sync.body.sha },
        }))
      )
    ),
    http.get("https://api.github.com/user", () =>
      HttpResponse.json({ login: "pilot" })
    )
  );
  const response = await server.post(api, user, {
    body: { ...branches.body, repo: "other" },
  });
  expect(await response.json()).toEqual({
    data: {
      branches: ["main"],
      login: "pilot",
      canWrite: true,
      releaseManaged: true,
      releases: [
        { tag: "v1.10.0", sha: sync.body.sha },
        { tag: "v1.9.0", sha: sync.body.sha },
      ],
    },
  });
  user.role = UserRole.Viewer;
  expect(await (await server.post(api, user, branches)).json()).toMatchObject({
    data: { canWrite: false },
  });
});

it("rejects protected writes and non-spec paths before contacting GitHub", async () => {
  for (const body of [
    {
      action: "commit",
      ...sync.body,
      branch: "main",
      title: "Edit",
      content: "text",
    },
    { action: "read", branch: "main", path: "agentic/AGENTS.md" },
  ]) {
    expect((await server.post(api, user, { body })).status).toBe(400);
  }
  expect(auth.getClient).not.toHaveBeenCalled();
});

it("rechecks draft access immediately after switching GitHub accounts", async () => {
  let push = true;
  github.use(
    http.get(repository, () => HttpResponse.json({ permissions: { push } }))
  );
  const join = async () =>
    (await server.post("/api/spec-in-git.sync", user, sync)).status;
  expect(await join()).toBe(200);
  push = false;
  expect(await join()).toBe(200);
  vi.mocked(auth.getClient).mockResolvedValue(linkedAccount());
  expect(await join()).toBe(403);
});

it("enforces repository access before exchanging draft data", async () => {
  github.use(
    http.get(repository, () =>
      HttpResponse.json({ permissions: { push: false } })
    )
  );
  expect((await server.post("/api/spec-in-git.sync", user, sync)).status).toBe(
    403
  );
  github.use(
    http.get(repository, () =>
      HttpResponse.json({ permissions: { push: true } })
    )
  );
  const response = await server.post("/api/spec-in-git.sync", user, sync);
  expect(await response.json()).toEqual({
    data: { update: "AAA=", vector: "AA==" },
  });
});
