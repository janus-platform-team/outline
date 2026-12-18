import { readFile } from "node:fs/promises";
import type { Endpoints } from "@octokit/types";
import type { Octokit } from "octokit";
import { ValidationError } from "@server/errors";
import type { Release } from "../shared/types";
import { releaseSchema } from "./schema";

/** A rollback may make an older release current. A tag alone is not deployment evidence. */
export function productionFromRecord(
  releases: Release[],
  record: {
    environment?: string;
    version?: string;
    verified?: boolean;
    envCommit?: string;
    specCommit?: string;
  }
) {
  const match = releases.find(
    (item) => item.tag === record?.version && item.sha === record?.specCommit
  );
  if (
    !match ||
    record.environment !== "prod" ||
    record.verified !== true ||
    !/^[a-f0-9]{40}$/.test(record.envCommit ?? "")
  ) {
    throw ValidationError(
      "The verified production record and system tags disagree."
    );
  }
  return match;
}

/** Only a server-mounted, trusted record can select production. */
export async function productionRelease(releases: Release[], path?: string) {
  if (!path) {
    return undefined;
  }
  const record = JSON.parse(await readFile(path, "utf8"));
  return productionFromRecord(releases, record);
}

type Repository = { owner: string; repo: string };
type Tags = Endpoints["GET /repos/{owner}/{repo}/tags"]["response"]["data"];

/** Only protected system tag names, never tooling tags, previews or branches. */
export function systemVersions(tags: Release[]) {
  return tags
    .filter((tag) => releaseSchema.safeParse(tag).success)
    .sort((a, b) => {
      const left = a.tag.slice(1).split(".");
      const right = b.tag.slice(1).split(".");
      for (let i = 0; i < 3; i++) {
        if (left[i] !== right[i]) {
          return (
            right[i].length - left[i].length || (left[i] < right[i] ? 1 : -1)
          );
        }
      }
      return 0;
    });
}

/** GitHub's tags endpoint reports commit IDs for both lightweight and annotated tags. */
export async function listReleases(client: Octokit, repository: Repository) {
  const tags: Tags = await client.paginate(client.rest.repos.listTags, {
    ...repository,
    per_page: 100,
  });
  return systemVersions(
    tags.map(({ name, commit }) => ({ tag: name, sha: commit.sha }))
  );
}

/** Never fall back to a new target if a previously selected tag moves. */
export function verifyRelease(release: Release, sha?: string) {
  if (!releaseSchema.safeParse(release).success || release.sha !== sha) {
    throw ValidationError(
      "This version changed or is unavailable. Reopen the version list."
    );
  }
  return release.sha;
}

export async function releaseCommit(
  client: Octokit,
  repository: Repository,
  release: Release
) {
  const { data } = await client.rest.git.getRef({
    ...repository,
    ref: `tags/${release.tag}`,
  });
  const target =
    data.object.type === "tag"
      ? (
          await client.rest.git.getTag({
            ...repository,
            tag_sha: data.object.sha,
          })
        ).data.object
      : data.object;
  return verifyRelease(
    release,
    target.type === "commit" ? target.sha : undefined
  );
}
