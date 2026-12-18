import { createHash, randomUUID } from "node:crypto";
import Router from "@koa/router";
import Koa from "koa";
import { http, HttpResponse } from "msw";
import { Transaction } from "sequelize";
import { vi } from "vitest";
import { IntegrationService, UserRole } from "@shared/types";
import env from "@server/env";
import { IntegrationAuthentication, User } from "@server/models";
import { sequelize } from "@server/storage/database";
import TestServer from "@server/test/TestServer";
import { server as github } from "@server/test/msw";
import environment from "@server/utils/environment";
import { authRouter, getClient } from "./auth";

const router = new Router().use("/api/", authRouter.routes());
const server = new TestServer(new Koa().use(router.routes()));
const tokenUrl = "https://github.com/login/oauth/access_token";
const clientId = "spec-in-git-test";
const originalId = environment.SPEC_IN_GIT_CLIENT_ID;
const originalSecret = environment.SPEC_IN_GIT_CLIENT_SECRET;
let user: User;

beforeEach(() => {
  environment.SPEC_IN_GIT_CLIENT_ID = clientId;
  environment.SPEC_IN_GIT_CLIENT_SECRET = "spec-in-git-secret";
  user = User.build({
    id: randomUUID(),
    teamId: randomUUID(),
    jwtSecret: randomUUID(),
    role: UserRole.Member,
  });
  vi.spyOn(user, "updateActiveAt").mockResolvedValue(user);
  vi.spyOn(User, "findByPk").mockResolvedValue(user);
  // Exercise the real model's encryption and refresh behavior without Postgres.
  const db: {
    transaction(fn: (tx: Transaction) => Promise<void>): Promise<void>;
  } = sequelize;
  vi.spyOn(db, "transaction").mockImplementation((fn) =>
    fn(new Transaction(sequelize, {}))
  );
});

afterEach(() => {
  environment.SPEC_IN_GIT_CLIENT_ID = originalId;
  environment.SPEC_IN_GIT_CLIENT_SECRET = originalSecret;
  vi.restoreAllMocks();
});

afterAll(() => server.close());

async function connect() {
  const response = await server.get("/api/spec-in-git.connect", user, {
    redirect: "manual",
  });
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location")!);
  const state = location.searchParams.get("state");
  const cookie = `specInGitOAuthNonce=${state}`;
  expect(response.headers.get("set-cookie")).toContain(cookie);
  expect(response.headers.get("set-cookie")).toMatch(/httponly/i);
  return {
    location,
    callback: `/api/spec-in-git.callback?state=${state}`,
    options: { redirect: "manual" as const, headers: { Cookie: cookie } },
  };
}

it("requires an Outline session and excludes guests from linking", async () => {
  expect((await server.get("/api/spec-in-git.connect")).status).toBe(401);
  user.role = UserRole.Guest;
  expect((await server.get("/api/spec-in-git.connect", user)).status).toBe(403);
});

it("rejects a missing nonce, a different session, and a replay after denial", async () => {
  const { callback, options } = await connect();
  const path = `${callback}&error=access_denied`;
  expect((await server.get(path, user, { redirect: "manual" })).status).toBe(
    400
  );
  const other = {
    getSessionToken: () => user.getSessionToken(undefined, "other"),
  };
  expect((await server.get(path, other, options)).status).toBe(400);
  expect((await server.get(path, user, options)).status).toBe(302);
  expect((await server.get(path, user, options)).status).toBe(400);
});

it("leaves the previous connection intact when GitHub rejects the code", async () => {
  const { callback, options } = await connect();
  const destroy = vi.spyOn(IntegrationAuthentication, "destroy");
  github.use(
    http.post(tokenUrl, () =>
      HttpResponse.json({
        error: "bad_verification_code",
        error_description: "private details",
      })
    )
  );
  const response = await server.get(`${callback}&code=bad`, user, options);
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("private details");
  expect(destroy).not.toHaveBeenCalled();
});

it("exchanges a PKCE code once and stores encrypted grants for only this user and app", async () => {
  const { location, callback, options } = await connect();
  const params = location.searchParams;
  expect(location.origin + location.pathname).toBe(
    "https://github.com/login/oauth/authorize"
  );
  expect(params.get("client_id")).toBe(clientId);
  expect(params.get("redirect_uri")).toBe(
    `${env.URL}/api/spec-in-git.callback`
  );
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.has("client_secret")).toBe(false);
  const exchange = vi.fn();
  github.use(
    http.post(tokenUrl, async ({ request }) => {
      exchange(await request.json());
      return HttpResponse.json({
        access_token: "user-access",
        refresh_token: "user-refresh",
        expires_in: 28800,
      });
    })
  );
  const destroy = vi
    .spyOn(IntegrationAuthentication, "destroy")
    .mockResolvedValue(0);
  const create = vi
    .spyOn(IntegrationAuthentication, "create")
    .mockImplementation(async (values) =>
      IntegrationAuthentication.build(values)
    );
  const path = `${callback}&code=test-code`;
  const response = await server.get(path, user, options);
  expect(response.status).toBe(302);
  expect(
    new URL(response.headers.get("location")!, server.address).pathname
  ).toBe("/specs");
  expect((await server.get(path, user, options)).status).toBe(400);
  expect(exchange).toHaveBeenCalledTimes(1);
  expect(exchange).toHaveBeenCalledWith({
    client_id: clientId,
    client_secret: "spec-in-git-secret",
    redirect_uri: params.get("redirect_uri"),
    code: "test-code",
    code_verifier: expect.any(String),
  });
  const verifier = exchange.mock.calls[0][0].code_verifier;
  expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
    params.get("code_challenge")
  );
  const where = {
    service: IntegrationService.GitHub,
    teamId: user.teamId,
    userId: user.id,
    clientId,
  };
  expect(destroy).toHaveBeenCalledWith(expect.objectContaining({ where }));
  const record = await create.mock.results[0].value;
  expect(record).toMatchObject(where);
  expect(record.token).toBe("user-access");
  expect(record.refreshToken).toBe("user-refresh");
  expect(Buffer.isBuffer(record.getDataValue("token"))).toBe(true);
  expect(Buffer.isBuffer(record.getDataValue("refreshToken"))).toBe(true);
  const lookup = vi
    .spyOn(IntegrationAuthentication, "findOne")
    .mockResolvedValueOnce(record)
    .mockResolvedValue(null);
  const grant = await getClient(user);
  expect(lookup).toHaveBeenCalledWith({ where });
  expect(grant?.grantId).toBe(record.id);
  expect(await grant?.client.auth()).toMatchObject({ token: "user-access" });
  const teammate = User.build({ id: randomUUID(), teamId: user.teamId });
  expect(await getClient(teammate)).toBeUndefined();
  expect(lookup).toHaveBeenLastCalledWith({
    where: { ...where, userId: teammate.id },
  });
});

it("rotates expiring user tokens and never uses expired fallback credentials", async () => {
  const record = IntegrationAuthentication.build({
    token: "old",
    refreshToken: "rotate",
    expiresAt: new Date(0),
  });
  vi.spyOn(IntegrationAuthentication, "findOne").mockResolvedValue(record);
  vi.spyOn(IntegrationAuthentication, "findByPk").mockResolvedValue(record);
  vi.spyOn(record, "save").mockResolvedValue(record);
  github.use(
    http.post(tokenUrl, async ({ request }) => {
      const data = await request.json();
      if (
        data &&
        typeof data === "object" &&
        "refresh_token" in data &&
        data.refresh_token === "rotate"
      ) {
        return HttpResponse.json({
          access_token: "new",
          refresh_token: "next",
          expires_in: 28800,
        });
      }
      return HttpResponse.json({ error: "bad_refresh_token" });
    })
  );
  expect(await (await getClient(user))?.client.auth()).toMatchObject({
    token: "new",
  });
  expect(record.refreshToken).toBe("next");
  record.expiresAt = new Date(0);
  expect(await getClient(user)).toBeUndefined();
});

it("disconnects only this app's token and tolerates repeated disconnects", async () => {
  const record = IntegrationAuthentication.build({ token: "linked" });
  const destroy = vi.spyOn(record, "destroy").mockResolvedValue();
  const lookup = vi
    .spyOn(IntegrationAuthentication, "findOne")
    .mockResolvedValueOnce(record)
    .mockResolvedValue(null);
  const revoke = vi.fn();
  github.use(
    http.delete(
      `https://api.github.com/applications/${clientId}/token`,
      async ({ request }) => {
        revoke(await request.json());
        return new HttpResponse(null, { status: 204 });
      }
    )
  );
  expect((await server.post("/api/spec-in-git.disconnect", user)).status).toBe(
    200
  );
  expect(lookup).toHaveBeenCalledWith({
    where: {
      service: IntegrationService.GitHub,
      teamId: user.teamId,
      userId: user.id,
      clientId,
    },
  });
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith({ access_token: "linked" });
  expect((await server.post("/api/spec-in-git.disconnect", user)).status).toBe(
    200
  );
  expect(await getClient(user)).toBeUndefined();
});

it("removes the local grant even when GitHub cannot revoke it", async () => {
  const record = IntegrationAuthentication.build({ token: "linked" });
  const destroy = vi.spyOn(record, "destroy").mockResolvedValue();
  vi.spyOn(IntegrationAuthentication, "findOne").mockResolvedValue(record);
  github.use(
    http.delete(`https://api.github.com/applications/${clientId}/token`, () =>
      HttpResponse.error()
    )
  );
  expect((await server.post("/api/spec-in-git.disconnect", user)).status).toBe(
    200
  );
  expect(destroy).toHaveBeenCalledTimes(1);
});
