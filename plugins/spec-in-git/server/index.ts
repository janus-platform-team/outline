import { existsSync } from "node:fs";
import { resolve } from "node:path";
import Router from "@koa/router";
import { z } from "zod";
import { Environment } from "@server/env";
import { AuthorizationError, ValidationError } from "@server/errors";
import auth from "@server/middlewares/authentication";
import { rateLimiter } from "@server/middlewares/rateLimiter";
import { transaction } from "@server/middlewares/transaction";
import validate from "@server/middlewares/validate";
import type { User } from "@server/models";
import { BaseSchema } from "@server/routes/api/schema";
import Redis from "@server/storage/redis";
import { AuthenticationType, type APIContext } from "@server/types";
import { Hook, PluginManager } from "@server/utils/PluginManager";
import { RateLimiterStrategy } from "@server/utils/RateLimiter";
import { Public } from "@server/utils/decorators/Public";
import environment from "@server/utils/environment";
import config from "../plugin.json";
import { authRouter, getClient } from "./auth";
import { synchronize } from "./collaboration";
import {
  bindCollection,
  collectionInfo,
  requireCollection,
} from "./collection";
import { executeDemo } from "./demo";
import { execute, releaseRepository as repo } from "./operations";
import { operation, room } from "./schema";

class SpecEnvironment extends Environment {
  @Public
  public SPEC_IN_GIT_DEMO =
    this.isDevelopment &&
    (environment.SPEC_IN_GIT_DEMO ?? environment.SPECGIT_DEMO) === "true";

  @Public
  public SPEC_IN_GIT_ENABLED =
    this.SPEC_IN_GIT_DEMO ||
    Boolean(
      environment.SPEC_IN_GIT_CLIENT_ID && environment.SPEC_IN_GIT_CLIENT_SECRET
    );
}

const settings = new SpecEnvironment();
const pilot =
  environment.SPEC_IN_GIT_DEMO_PILOT ?? environment.SPECGIT_DEMO_PILOT;

// Reuse an existing demo without moving or reseeding its Git history.
function demoRepository(teamId: string) {
  const suffix = pilot ? "pilot" : "demo";
  const current = resolve("data", `spec-in-git-${suffix}`, `${teamId}.git`);
  const legacy = resolve("data", `specgit-${suffix}`, `${teamId}.git`);
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

const owner = "janus-platform-team";
export const router = new Router();
const request = BaseSchema.extend({ body: operation });
const draft = BaseSchema.extend({ body: room });
const binding = BaseSchema.extend({
  body: z.strictObject({ collectionId: z.uuid().optional() }),
});
const app = auth({ type: AuthenticationType.APP });

router.post(
  "spec-in-git.collection",
  app,
  rateLimiter(RateLimiterStrategy.OneHundredPerMinute),
  validate(BaseSchema.extend({ body: z.strictObject({}) })),
  async (ctx: APIContext) => {
    ctx.body = { data: await collectionInfo(ctx.state.auth.user) };
  }
);

router.post(
  "spec-in-git.bind",
  app,
  rateLimiter(RateLimiterStrategy.TwentyFivePerMinute),
  validate(binding),
  transaction(),
  async (ctx: APIContext<z.infer<typeof binding>>) => {
    const collectionId = await bindCollection(ctx, ctx.input.body.collectionId);
    ctx.body = { data: { collectionId } };
  }
);

router.post(
  "spec-in-git.request",
  app,
  rateLimiter(RateLimiterStrategy.OneHundredPerMinute),
  validate(request),
  async (ctx: APIContext<z.infer<typeof request>>) => {
    const { user } = ctx.state.auth;
    const input = ctx.input.body;
    const canWrite = await requireCollection(
      user,
      !["branches", "tree", "read", "review"].includes(input.action)
    );
    if (settings.SPEC_IN_GIT_DEMO) {
      // Opting into the pilot must not overwrite an existing local demo.
      const dir = demoRepository(user.teamId);
      try {
        const data = await executeDemo(dir, user.name, input, user.id, pilot);
        ctx.body = {
          data:
            input.action === "branches" && typeof data === "object"
              ? { ...data, canWrite }
              : data,
        };
      } catch (error) {
        if (error instanceof Error && "expose" in error && error.expose) {
          throw error;
        }
        throw ValidationError(
          "Local Git operation failed. Check Git and the data directory, then refresh."
        );
      }
      return;
    }
    const grant = await getClient(user);
    if (!grant) {
      if (input.action === "branches") {
        ctx.body = { data: null };
        return;
      }
      throw ValidationError("Reconnect your GitHub account.");
    }
    const { client } = grant;
    try {
      if (input.action === "branches") {
        const [result, repository] = await Promise.all([
          execute(client, input, owner, repo, user.teamId),
          client.rest.repos.get({ owner, repo }),
        ]);
        ctx.body = {
          data: {
            ...(typeof result === "object" ? result : {}),
            canWrite: canWrite && !!repository.data.permissions?.push,
          },
        };
        return;
      }
      ctx.body = {
        data: await execute(client, input, owner, repo, user.teamId),
      };
    } catch (error) {
      if (error instanceof Error && "expose" in error && error.expose) {
        throw error;
      }
      const status =
        error instanceof Error && "status" in error ? error.status : undefined;
      if (status === 401) {
        throw ValidationError("Reconnect your GitHub account.");
      }
      if (status === 403 || status === 404) {
        throw ValidationError(
          "Check GitHub access and whether the branch and file still exist."
        );
      }
      throw ValidationError(
        "GitHub declined the operation. Refresh the branch and check permissions and review status."
      );
    }
  }
);

async function requireWriteAccess(user: User) {
  const grant = await getClient(user);
  if (!grant) {
    throw ValidationError("Reconnect your GitHub account.");
  }
  const redis = Redis.defaultClient;
  const access = `spec-in-git:write:${user.teamId}:${user.id}:${grant.grantId}:${owner}/${repo}`;
  if (!(await redis.get(access))) {
    const result = await grant.client.rest.repos
      .get({ owner, repo })
      .catch(() => undefined);
    if (!result?.data.permissions?.push) {
      throw AuthorizationError(
        "GitHub write access is required to join a shared draft."
      );
    }
    await redis.set(access, "1", "EX", 30);
  }
}

router.post(
  "spec-in-git.sync",
  app,
  rateLimiter({ requests: 480 }),
  validate(draft),
  async (ctx: APIContext<z.infer<typeof draft>>) => {
    const { user } = ctx.state.auth;
    await requireCollection(user, true);
    if (!settings.SPEC_IN_GIT_DEMO) {
      await requireWriteAccess(user);
    }
    const { branch, path, sha } = ctx.input.body;
    try {
      ctx.body = {
        data: await synchronize(
          Redis.defaultClient,
          [
            user.teamId,
            settings.SPEC_IN_GIT_DEMO ? "local-demo" : owner,
            repo,
            branch,
            path,
            sha,
          ],
          ctx.input.body
        ),
      };
    } catch {
      throw ValidationError(
        "Shared draft could not sync. Keep this page open and retry."
      );
    }
  }
);

if (settings.SPEC_IN_GIT_ENABLED) {
  if (!settings.SPEC_IN_GIT_DEMO) {
    PluginManager.add({ ...config, type: Hook.API, value: authRouter });
  }
  PluginManager.add({ ...config, type: Hook.API, value: router });
}
