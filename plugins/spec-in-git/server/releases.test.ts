import { expect, it } from "vitest";
import { productionFromRecord, systemVersions } from "./releases";

const tags = systemVersions([
  { tag: "v1.9.0", sha: "1".repeat(40) },
  { tag: "v1.10.0", sha: "2".repeat(40) },
  { tag: "agentic-v2.0.0", sha: "3".repeat(40) },
]);
const rollback = {
  environment: "prod",
  version: "v1.9.0",
  specCommit: "1".repeat(40),
  envCommit: "a".repeat(40),
  verified: true,
};

it("distinguishes the current deployment from the highest system tag", () => {
  expect(tags.map(({ tag }) => tag)).toEqual(["v1.10.0", "v1.9.0"]);
  expect(productionFromRecord(tags, rollback)).toEqual(tags[1]);
});

it.each([
  { specCommit: "2".repeat(40) },
  { envCommit: "short" },
  { verified: false },
  { environment: "beta" },
  { version: "agentic-v2.0.0" },
])("does not infer production from %o", (override) => {
  expect(() =>
    productionFromRecord(tags, { ...rollback, ...override })
  ).toThrow();
});
