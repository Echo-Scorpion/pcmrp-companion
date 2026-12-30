# Working on PCMRP Companion

Read [the project overview](README.md), [architecture](docs/open-source/architecture.md), [contribution guide](CONTRIBUTING.md) and the relevant [decisions](docs/decisions/010-pcmrp-coexistence-and-write-boundaries.md). Use [CONTEXT.md](CONTEXT.md) for manufacturing language. Track engineering changes in [this repository](https://github.com/Echo-Scorpion/pcmrp-companion/issues).

## Before editing

- Confirm the checkout, branch and commit. Preserve local changes. Compare the requested change with current behavior and the smallest example that demonstrates it.
- Keep tests isolated. Use synthetic data or the reviewed example files. Keep operational records, local deployment configuration, credentials, recordings, private tools and build artifacts outside source control. Do not use live DBF, database, printer, machine or update services.
- Inspect the affected data path from React through Tauri to the service or Python sidecar. Keep frontend calls in the established bridge and update contracts alongside their consumers. Retain the read-only boundary for snapshots, planning and previews. Do not run write-back adapters as part of development.
- Keep changes narrow. Use tests and independent code review for engineering checks. Mark operator observations, equipment qualification and business decisions separately.

## Validation

Start with the [portable checks](docs/open-source/getting-started.md) and a regression covering the change. Follow [Testing](docs/open-source/testing.md) for broader suites. Report failures, skipped checks and platform limits separately. Use existing Prettier, TypeScript and Python conventions.

For an employee-visible change run `npm run changelog:add -- "Area" "Plain-language change"` in `apps/aerial-book-builder`. See [Maintaining What’s new](docs/agents/changelog.md). Use a short Conventional Commit subject.

## Handoff

Development can run in an isolated cloud task. Return the branch, exact tested and merged commits, issue and pull request, changed contracts, migration and recovery notes, test results and outstanding Windows checks. Keep installation, signing, physical-device checks and deployment with an authorized local operator. A merged change or source release never authorizes deployment.

## Trials and promotion

Read the [trial and promotion procedure](docs/open-source/releases.md#trials-and-promotion) when preparing or resuming a release. On the operator's Windows checkout, also read `AGENTS.local.md` if present. Keep that file private.

- **A trial means a complete release candidate by default.** Freeze the desktop and matching service together, even when the service stays at its existing version. Put later fixes in a separate candidate.
- Only an explicit request for a **laptop-only preview** permits an isolated experiment without the complete pair. It cannot go straight to production.
- State the mode, exact revision, evidence, open checks and next owner at handoff. Stop on a failed or unverified upgrade or recovery step. Obtain separate production approval for the verified artifacts and destination.
