<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./public/logos/outline-logo-dark.png" height="29">
    <source media="(prefers-color-scheme: light)" srcset="./public/logos/outline-logo-light.png" height="29">
    <img src="./public/logos/outline-logo-light.png" height="29" alt="Outline" />
  </picture>
</p>
<p align="center">
  <i>A fast, collaborative, knowledge base for your team built using React and Node.js.<br/>Try out Outline using our hosted version at <a href="https://www.getoutline.com">www.getoutline.com</a>.</i>
  <br/>
  <img width="1640" alt="screenshot" src="https://user-images.githubusercontent.com/380914/110356468-26374600-7fef-11eb-9f6a-f2cc2c8c6590.png">
</p>
<p align="center">
  <a href="http://www.typescriptlang.org" rel="nofollow"><img src="https://img.shields.io/badge/%3C%2F%3E-TypeScript-%230074c1.svg" alt="TypeScript"></a>
  <a href="https://github.com/styled-components/styled-components"><img src="https://img.shields.io/badge/style-%F0%9F%92%85%20styled--components-orange.svg" alt="Styled Components"></a>
  <a href="https://translate.getoutline.com/project/outline" alt="Localized"><img src="https://badges.crowdin.net/outline/localized.svg"></a>
</p>

This is the source code that runs [**Outline**](https://www.getoutline.com) and all the associated services. If you want to use Outline then you don't need to run this code, A hosted version of the app is offered at [getoutline.com](https://www.getoutline.com). You can also find documentation on using Outline in [our guide](https://docs.getoutline.com/s/guide).

If you'd like to run your own copy of Outline or contribute to development then this is the place for you.

# Installation

Please see the [documentation](https://docs.getoutline.com/s/hosting/) for running your own copy of Outline in a production configuration.

Available container images:
* [![Container Image Release](https://img.shields.io/docker/v/outlinewiki/outline?sort=semver&label=Latest%20release)](https://hub.docker.com/r/outlinewiki/outline)
* [![Container Image Nightly](https://img.shields.io/docker/v/outlinewiki/outline?sort=date&label=Latest%20development%20version)](https://hub.docker.com/r/outlinewiki/outline)

If you have questions or improvements for the docs please create a thread in [GitHub discussions](https://github.com/outline/outline/discussions).

## spec-in-git pilot (Janus fork)

**Collection setup:** enable one of the modes below. As a workspace admin, open **Collections → Set up specifications** (or `/specs`). Create `onespace-specifications` or connect an existing collection. The binding survives renames. The collection’s **+** offers **Document** and **Specification**. Regular Outline documents keep their current storage, permissions, comments and history. Git files use the Outline editor and PR conversations; native document search, sharing, export and drag-and-drop apply to regular documents only.

**Production and history:** point `SPEC_IN_GIT_PRODUCTION_RECORD` to a trusted, read-only JSON file mounted by release automation with `environment: "prod"`, `verified: true`, `version: "vX.Y.Z"`, and full `envCommit` and `specCommit` hashes. `/specs` and the collection use that tag even after rollback. A mismatch fails closed. Without that record the newest system tag is labelled **Latest tag**, not production. With no system tags, `main` is unverified. **Release history** opens read-only snapshots by tag and full SHA; tooling tags and previews are excluded. Protect release tags on GitHub. Outline checks the spec tag against the record; it does not independently verify deployment evidence or tenant availability.

**Change proposals:** **Open main → Propose changes**. Enter the outcome, reason, Linear key(s) or Janus issue URL, requirement IDs, components, SemVer impact and optional feature flag and CP dependencies. Separate lists with commas. These fields are fixed at creation. Each save writes `Change-Proposal: CP-<branch UUID suffix>`, `Linear-Issue`, `Requirement`, `Semver`, `Component`, optional `Feature-Flag` and `Depends-On` Git trailers; lists repeat the key. Legacy proposals retain their original metadata and are not release-ready. No Linear writes. Use the proposal file picker or **New specification** to edit related files. Save before navigating. Search **Proposed changes** by CP, ticket, requirement, component, title, author or path. **Needs my review** shows direct user requests; team-only requests remain under **All active changes**. **History** lists closed changes. Existing unmanaged branches are under **Advanced · Git** on main.

**UI/UX impact:** Explicitly choose Yes (requires Design approval) or No when creating a proposal. On **Request review**, Outline applies `ui-impact` or `no-ui-impact` to the GitHub PR, removes the opposite label and preserves unrelated labels. Legacy proposals without an answer are left unclassified. If labelling fails, correct permissions or missing labels and retry the review request. Outline reuses the open PR on the same branch and revision. The review panel shows outstanding roles from the `approvals` check’s `Missing approval: design, engineering` annotations when available. Follow the check link for full CI details. GitHub review decisions and role checks are separate.

**Delivery:** **Save to proposal → Request review → Approve → Start development → Mark implemented**. Approval applies to one revision; edits require reapproval. **Abandon** closes a change without publishing. Only the local demo allows **Publish**. The bound GitHub repository rejects direct merges from Outline, including unmanaged branches. Release automation and GitHub rules must enforce publication and verify externally authored commits.

**New specifications:** choose Product or Engineering on a proposal with declared components and requirements. The editor creates proposed metadata with the selected layer, owner and components. Define each new requirement once in Product and reference it in Engineering; edit the existing Product page when changing a rule. Both modes check the document before saving. The server uses a snapshot of `onespace-sdd/schema/frontmatter.json` in `plugins/spec-in-git/server/`; run the demo tests with `SDD_INTEGRATION_SPECS` set to the sibling proposal's absolute `specs/` path to check parity.

**Local demo without GitHub:** set `SPEC_IN_GIT_DEMO=true` in `.env.local` and run `yarn dev:watch` with Git installed. In a fresh workspace open **Demo specifications → Mobile → Check in**. Compare `v1.8.0` and `v1.9.0` (venue time zone), return to **Main**, propose a change to `MOBILE-REQ-001` for `vertex-ui`, save and request review. You can approve your own changes in this demo. The simulated check validates metadata, duplicate IDs and references across the snapshot. Existing demos are not reseeded: use a fresh workspace if old documents lack layer metadata. If another proposal has advanced `main`, start a new proposal from the latest version.

Optional: set `SPEC_IN_GIT_DEMO_PILOT=/absolute/path/to/onespace-sdd/specs`. Open **Proposed changes → LearningSpace Debrief** to review the Product and Engineering pages as one draft. Only the approved foundation docs join the sample baseline. A generic seed without the Debrief product file falls back to **Pilot proposal · unshipped**. The pilot uses a separate `data/spec-in-git-pilot/<team-id>.git` repository; unset the variable and restart to return to the original demo. Only use trusted Markdown: the seed is visible to demo workspace readers. Hidden files and symlinks are skipped. Limits: 100 files, 512 KiB per file, 8 MiB total. Existing demo repositories are never reseeded.

Demo mode only runs in development. Each workspace shares its own persistent bare Git repository under `data/spec-in-git-demo/<team-id>.git`. Branches and commits are real; simulated reviews live in separate Git refs. Publishing fast-forwards only the local `main`. No GitHub access or tokens are used. Remove the flag and restart to return to GitHub mode.

**GitHub mode**

`/specs` opens `janus-platform-team/onespace-sdd` without importing documents into Outline. GitHub is authoritative. Only Markdown under `specs/` appears in the file browser. The `main` view is read-only. A proposal is a branch; **Save to proposal** commits the shared draft under the connected GitHub user.

GitHub mode stores proposal metadata and delivery steps in workspace-scoped Redis hashes without expiration. Use persistent Redis and backups: losing this metadata makes managed refs unavailable in Outline. Delivery actions are manual. Abandoning a proposal in Outline does not delete its branch or close an existing GitHub pull request.

1. Seed `main` with a Markdown spec, `.github/CODEOWNERS` covering `/specs/` and the spec validation workflow. Use a classic branch protection rule on `main`: enforce for admins, no bypass actors, at least one approval, dismissal of stale approvals, required code owner review, conversation resolution and required status checks. A ruleset alone is not sufficient for this pilot's protection check. Keep repository permissions and branch protection enforced on GitHub: hiding paths in Outline is not a GitHub access policy.
2. Install a dedicated GitHub App only on that repository. Give it Contents and Pull requests read/write, Checks (including annotations), Commit statuses and Administration read. Pre-create both impact labels and require the `approvals` check. Run it again on label changes because PR creation and labelling are separate requests. GitHub’s issue-label endpoints accept Pull requests write or Issues write for PRs; the existing Pull requests write permission suffices. The connected user also needs permission to apply and remove labels. Use user authorization, with callback `<Outline URL>/api/spec-in-git.callback`. Set `SPEC_IN_GIT_CLIENT_ID` and `SPEC_IN_GIT_CLIENT_SECRET` on the server and restart. The existing GitHub preview app is independent. Editors need their own GitHub repository access. No database migration is required.
3. Open the connected collection, connect GitHub, create a proposal, edit a requirement and save. Inspect the diff for unchanged YAML and requirement IDs. Open a PR. From a second account, comment on a changed line, reply, resolve and review. Check additions and deletions across all changed files. Mixed-scope PRs and incomplete diffs require GitHub review. Verify Publish remains unavailable even after implementation.
4. Test a concurrent external commit before saving. Non-overlapping edits should combine in the preview; conflicting edits require an explicit decision. A changed head at commit or merge time must reject the write. Shared Yjs drafts are scoped by workspace, branch, file and base revision and expire after 24 hours of inactivity. Commit before leaving; drafts are not durable Git history.

**Spike recommendation:** pilot with the LearningSpace Debrief proposal, but hold wider rollout until the above steps pass against GitHub with two users. Run `yarn test --pool=threads plugins/spec-in-git app/test/spec-in-git.test.tsx` for the local checks. These use simulated GitHub responses, not a live approval or merge. The pilot uses polling, has no offline draft recovery or live collaborator cursors, and limits reviews to 100 threads, 100 comments per thread, 100 checks and 300 changed files. Test Markdown fidelity on actual documents, especially custom syntax.

**Cost:** allow roughly 6–10 engineer-weeks for production readiness pending pilot results, including load testing, recovery and repository ruleset support. At the spike's quoted $8/editor/month, 20 seats cost $1,920/year. At an illustrative $80/hour that buys just two engineering hours per month for OAuth, editor upgrades and GitHub API maintenance, before hosting or initial development. Proceed for self-hosting and workflow control, not seat savings alone.

# Contributing

> **Note:** Please do not submit AI-generated pull requests. We receive a high volume of mass, low-quality PRs generated by AI tools like Claude, ChatGPT, and Copilot from contributors who are unfamiliar with the codebase. These PRs are almost never mergeable and waste maintainer time reviewing them. If you’d like to contribute, please take the time to understand the codebase and write your changes thoughtfully.

Before submitting a pull request _you must_ discuss with the core team by creating or commenting in an issue on [GitHub](https://www.github.com/outline/outline/issues) – we’d also love to hear from you in the [discussions](https://www.github.com/outline/outline/discussions). This way we can ensure that an approach is agreed on before code is written and that you have read these instructions. This will result in a much higher likelihood of your code being accepted.

If you’re looking for ways to get started, here’s a list of ways to help us improve Outline:

- [Translation](docs/TRANSLATION.md) into other languages
- Issues with [`good first issue`](https://github.com/outline/outline/labels/good%20first%20issue) label
- Performance improvements, both on server and frontend
- Developer happiness and documentation
- Bugs, quality fixes, and other issues listed on GitHub

# Development

There is a short guide for [setting up a development environment](https://docs.getoutline.com/s/hosting/doc/local-development-5hEhFRXow7) if you wish to contribute changes, fixes, and improvements to Outline.

## Architecture

If you're interested in contributing or learning more about the Outline codebase
please refer to the [architecture document](docs/ARCHITECTURE.md) first for a high level overview of how the application is put together.

## Debugging

In development Outline outputs simple logging to the console, prefixed by categories. In production it outputs JSON logs, these can be easily parsed by your preferred log ingestion pipeline.

HTTP logging is disabled by default, but can be enabled by setting the `DEBUG=http` environment variable. logging
can be enabled for all categories by setting `DEBUG=*` or for specific categories such as `DEBUG=database` and `LOG_LEVEL=debug`, or `LOG_LEVEL=silly` for very verbose logging.

## Tests

We aim to have sufficient test coverage for critical parts of the application and aren't aiming for 100% unit test coverage. All API endpoints and anything authentication related should be thoroughly tested.

To add new tests, write your tests with [Vitest](https://vitest.dev/) and add a file with `.test.ts` extension next to the tested code.

```shell
# To run all tests
make test

# To run backend tests in watch mode
make watch
```

Once the test database is created with `make test` you may individually run
frontend and backend tests directly with vitest:

```shell
# To run backend tests
yarn test:server

# To run a specific backend test in watch mode
yarn test path/to/file.test.ts --watch

# To run frontend tests
yarn test:app
```

## Migrations

Sequelize is used to create and run migrations, for example:

```shell
yarn db:create-migration --name my-migration
yarn db:migrate
yarn db:rollback
```

Or, to run migrations on test database:

```shell
yarn db:migrate --env test
```

# Activity

![Alt](https://repobeats.axiom.co/api/embed/ff2e4e6918afff1acf9deb72d1ba6b071d586178.svg "Repobeats analytics image")

# License

Outline is [BSL 1.1 licensed](LICENSE).
