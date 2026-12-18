import { createHash, randomBytes } from "node:crypto";
import Router from "@koa/router";
import { addSeconds } from "date-fns";
import { Octokit } from "octokit";
import { z } from "zod";
import { IntegrationService } from "@shared/types";
import { Minute } from "@shared/utils/time";
import env from "@server/env";
import {
  AuthorizationError,
  InvalidRequestError,
  OAuthStateMismatchError,
} from "@server/errors";
import auth from "@server/middlewares/authentication";
import validate from "@server/middlewares/validate";
import { IntegrationAuthentication, User } from "@server/models";
import { sequelize } from "@server/storage/database";
import Redis from "@server/storage/redis";
import { AuthenticationType, type APIContext } from "@server/types";
import { hash } from "@server/utils/crypto";
import environment from "@server/utils/environment";
import {
  generateOAuthStateNonce,
  verifyOAuthStateNonce,
} from "@server/utils/oauth";

export const authRouter = new Router();
const app = auth({ type: AuthenticationType.APP });
const nonceCookie = "specInGitOAuthNonce";
// Don't replay single-use grants or ambiguous writes, or queue requests from
// unrelated users behind a shared Octokit rate-limit bucket.
const options = { retry: { enabled: false }, throttle: { enabled: false } };
const oauth = new Octokit(options);
const callback = z.object({
  query: z.object({
    state: z.string().regex(/^[a-zA-Z0-9]{32}$/),
    code: z.string().min(1).optional(),
    error: z.string().optional(),
  }),
});
const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive().optional(),
});

function credentials() {
  const clientId = environment.SPEC_IN_GIT_CLIENT_ID;
  const clientSecret = environment.SPEC_IN_GIT_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw InvalidRequestError("spec-in-git is not configured");
  }
  return { clientId, clientSecret };
}

// The GitHub embed uses installation authentication without a clientId.
// Never look up a GitHub token by team or service alone.
function account(user: User) {
  return {
    service: IntegrationService.GitHub,
    clientId: credentials().clientId,
    teamId: user.teamId,
    userId: user.id,
  };
}

function callbackUrl() {
  return new URL("/api/spec-in-git.callback", env.URL).href;
}

function intentKey(ctx: APIContext, state: string) {
  const { user, token } = ctx.state.auth;
  return `spec-in-git:oauth:${user.teamId}:${user.id}:${hash(token)}:${state}`;
}

// The bundled Octokit web-flow helper doesn't forward the PKCE verifier.
async function exchange(params: Record<string, string>) {
  const { clientId, clientSecret } = credentials();
  try {
    const { data } = await oauth.request("POST /login/oauth/access_token", {
      baseUrl: "https://github.com",
      headers: { accept: "application/json" },
      request: { redirect: "error", signal: AbortSignal.timeout(10000) },
      client_id: clientId,
      client_secret: clientSecret,
      ...params,
    });
    return tokenResponse.parse(data);
  } catch {
    // Octokit request errors may contain the client secret and grant.
    throw InvalidRequestError("Could not authorize spec-in-git with GitHub");
  }
}

authRouter.get("spec-in-git.connect", app, async (ctx: APIContext) => {
  if (ctx.state.auth.user.isGuest) {
    throw AuthorizationError();
  }
  const { clientId } = credentials();
  const state = generateOAuthStateNonce(ctx, nonceCookie);
  const verifier = randomBytes(32).toString("base64url");
  await Redis.defaultClient.set(
    intentKey(ctx, state),
    verifier,
    "EX",
    10 * Minute.seconds
  );
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl(),
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  ctx.set("Cache-Control", "no-store");
  ctx.redirect(`https://github.com/login/oauth/authorize?${params}`);
});

authRouter.get(
  "spec-in-git.callback",
  app,
  validate(callback),
  async (ctx: APIContext<z.infer<typeof callback>>) => {
    const { state, code, error } = ctx.input.query;
    const { user } = ctx.state.auth;
    if (user.isGuest) {
      throw AuthorizationError();
    }
    ctx.set("Cache-Control", "no-store");
    ctx.set("Referrer-Policy", "no-referrer");
    verifyOAuthStateNonce(ctx, nonceCookie, state);
    const verifier = await Redis.defaultClient.getdel(intentKey(ctx, state));
    if (!verifier) {
      throw OAuthStateMismatchError();
    }
    if (error || !code) {
      return ctx.redirect("/specs");
    }

    const grant = await exchange({
      code,
      code_verifier: verifier,
      redirect_uri: callbackUrl(),
    });
    const where = account(user);
    await sequelize.transaction(async (transaction) => {
      // Serialize first-time connections too: no authentication row exists
      // to lock until the first successful callback commits.
      await User.findByPk(user.id, {
        attributes: ["id"],
        transaction,
        lock: transaction.LOCK.UPDATE,
        rejectOnEmpty: true,
      });
      await IntegrationAuthentication.destroy({ where, transaction });
      await IntegrationAuthentication.create(
        {
          ...where,
          scopes: [],
          token: grant.access_token,
          refreshToken: grant.refresh_token,
          expiresAt: grant.expires_in
            ? addSeconds(Date.now(), grant.expires_in)
            : null,
        },
        { transaction }
      );
    });
    ctx.redirect("/specs");
  }
);

authRouter.post("spec-in-git.disconnect", app, async (ctx: APIContext) => {
  const where = account(ctx.state.auth.user);
  const record = await IntegrationAuthentication.findOne({ where });
  if (record) {
    await record.destroy();
    // Revoke only this token, not the entire GitHub App authorization.
    // Local disconnection must work even if GitHub is unreachable.
    const { clientId, clientSecret } = credentials();
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    await oauth
      .request("DELETE /applications/{client_id}/token", {
        client_id: clientId,
        access_token: record.token,
        headers: { authorization: `Basic ${basic}` },
        request: { redirect: "error", signal: AbortSignal.timeout(5000) },
      })
      .catch(() => undefined);
  }
  ctx.body = { success: true };
});

/** Return the linked GitHub client and the grant that scopes its permissions. */
export async function getClient(user: User) {
  const record = await IntegrationAuthentication.findOne({
    where: account(user),
  });
  if (!record) {
    return;
  }
  const token = await record.refreshTokenIfNeeded(async (refreshToken) => {
    const grant = await exchange({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    if (!grant.expires_in || !grant.refresh_token) {
      throw InvalidRequestError("GitHub did not rotate the spec-in-git token");
    }
    return { ...grant, expires_in: grant.expires_in };
  });
  // Outline's refresh helper falls back to the previous token on failure.
  if (!token || record.isExpiringSoon(0)) {
    return;
  }
  return {
    client: new Octokit({ ...options, auth: token }),
    grantId: record.id,
  };
}
