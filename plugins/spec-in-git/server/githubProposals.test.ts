import { Octokit } from "octokit";
import Redis from "@server/storage/redis";
import { listProposals, type ManagedProposal } from "./githubProposals";

describe("GitHub proposal summaries", () => {
  it("batches decisions, checks the live head and retains closed history without its ref", async () => {
    const key = "spec-in-git:test:batch";
    const heads = new Map([["main", "moved"]]);
    const records: Record<string, string> = {};
    for (let i = 0; i < 102; i++) {
      const branch = `spec-in-git/${i}`;
      if (i !== 101) {
        heads.set(branch, i === 1 ? "external" : "head");
      }
      records[branch] = JSON.stringify({
        branch,
        title: "Change",
        ticket: "BUILD-1",
        body: "Reason",
        author: "Alice",
        status: i === 101 ? "published" : i === 0 ? "review" : "implemented",
        paths: [],
        base: "original",
        sha: "head",
        pull: { id: `${i}`, number: i + 1 },
      } satisfies ManagedProposal);
    }
    await Redis.defaultClient.hset(key, records);
    const batches: number[] = [];
    const client = new Octokit({
      request: {
        fetch: async (_url: string, options: RequestInit) => {
          if (typeof options.body !== "string") {
            throw new Error("Expected a GraphQL request body");
          }
          const { ids }: { ids: string[] } = JSON.parse(options.body).variables;
          batches.push(ids.length);
          return Response.json({
            data: {
              nodes: ids.map((id) => ({
                id,
                headRefName: `spec-in-git/${id}`,
                headRefOid: "head",
                baseRefName: "main",
                state: "OPEN",
                isDraft: false,
                reviewDecision: "APPROVED",
                headRef: {
                  target: {
                    oid: "head",
                    statusCheckRollup: {
                      contexts: {
                        totalCount: 1,
                        nodes: [
                          {
                            name: "approvals",
                            conclusion: id === "3" ? "FAILURE" : "SUCCESS",
                          },
                        ],
                      },
                    },
                  },
                },
                reviewRequests: {
                  nodes: [
                    {
                      requestedReviewer: {
                        login: id === "1" ? "bob" : "Carol",
                      },
                    },
                  ],
                },
                baseRef: {
                  branchProtectionRule: { dismissesStaleReviews: id !== "2" },
                },
              })),
            },
          });
        },
      },
    });
    const proposals = await listProposals(client, key, heads, "Bob");
    const byBranch = new Map(proposals.map((p) => [p.branch, p]));
    expect(batches).toEqual([100, 1]);
    expect(byBranch.get("spec-in-git/0")).toMatchObject({
      status: "approved",
      outdated: true,
      needsReview: false,
    });
    expect(byBranch.get("spec-in-git/1")).toMatchObject({
      status: "review",
      sha: "external",
      approvalInvalidated: true,
      needsReview: true,
    });
    expect(byBranch.get("spec-in-git/2")).toMatchObject({
      status: "review",
      needsReview: false,
    });
    expect(byBranch.get("spec-in-git/3")?.status).toBe("review");
    expect(byBranch.get("spec-in-git/100")?.status).toBe("implemented");
    expect(byBranch.get("spec-in-git/101")).toMatchObject({
      status: "published",
      outdated: false,
      needsReview: false,
    });
  });
});
