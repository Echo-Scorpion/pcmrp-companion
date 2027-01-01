# Maintaining a release

[Project overview](../../README.md) · [Testing](testing.md) · [Contributing](../../CONTRIBUTING.md)

Track three facts separately. A source revision identifies the code. A packaged desktop version identifies a build. Installation in a particular environment has its own record. A release note or Git tag alone cannot establish that an installation took place.

## Prepare a source preview

1. Review [Unreleased](../../CHANGELOG.md#unreleased) against the commits since the previous public tag. Record user impact, compatibility, migration needs and any change to the distributed examples or license notices.
2. Follow [Source checks](source-checks.md) on the candidate revision. From a clean checkout, run the documented first command and compare the output. Also check the standalone examples from a source archive, where a Git index is unavailable.
3. For the release commit, move the reviewed entry under its exact source tag and date, then start a fresh Unreleased section. Identify the resulting commit in the release notes. Preserve published tags.
4. GitHub can draft a pull request list using the [release categories](../../.github/release.yml). Review the labels and fill in the user impact and evidence below. The configuration neither tags a commit nor publishes a release.

A change confined to guides, examples, tests and repository tooling needs no desktop version increment. For a trial, follow [Trials and promotion](#trials-and-promotion) before distributing a desktop candidate.

## Trials and promotion

Treat a request for a **trial** as a request for a **complete release candidate**. Use a **laptop-only preview** only when explicitly requested. Label that experiment in the handoff and keep it isolated. To promote it later, first qualify a complete candidate, including the service.

1. **Freeze the scope in development.** Record the issue, PR, branch, full tested and merged commits, included changes and deferred fixes. Verify the merge result if it differs. Return portable checks and skips, affected workflows, client and service compatibility, contract and schema changes, recovery instructions and remaining Windows checks. Keep later development separate.
2. **Check the upgrade before offering a trial.** The Windows operator verifies the retained signed stable record and compares the service manifests, dependency locks and file lists. For an unchanged service, pin its version and digest, prove compatibility and leave it in place. For replacements, verify that the supported updater accepts the exact changes. New or removed files, changed dependencies or unsupported replacements need a reviewed upgrade and rollback procedure. Never edit a manifest to force acceptance.
3. **Prepare the pair once.** Follow [desktop preparation](#prepare-a-desktop-candidate). Verify the four SHA-256 values in the private signed candidate record against the installer, desktop executable, service archive and independently reviewed service manifest. Retain publisher verification and separate helper and offline resource checks. A different payload requires a new candidate and renewed checks.
4. **Rehearse on an approved isolated Windows target.** Run the [single-computer checks](#single-computer-checks) with disposable data. For a staged upgrade, record which checks require the real gateway during authorized activation. A missing rehearsal or an unverified recovery blocks promotion.
5. **Request a separate production decision.** The operator presents the exact tested pair, evidence, intended destination, window, recovery owner and stop conditions. After approval, verify the backup and check the signed stable feed and installed service manifest against the rehearsed baseline. Stop on drift. Apply any rehearsed service change first and verify health and existing clients before publishing the workstation update. Verify the signed feed, downloaded installer, shared setup and a workstation. Keep payload hashes identical across channels even when the signed channel records differ.

Keep operational records private. At each handoff, state the mode, pinned revision, service upgrade route, evidence, remaining checks and next owner. If a check fails, hold distribution and return a minimal fictional example to development. Passing source checks or approving a trial never grants production access.

## Single-computer checks

One Windows computer can test both versions in sequence. Keep the server's separate-client enrollment rule. Select the trial explicitly and keep the pin while other versions arrive. A rehearsal cannot authorize deployment.

- **Source and packages.** Test the merged revision. Review signatures, startup helpers, gateway changes, dependency locks and the exact service replacement. Reuse evidence only for unchanged inputs and scope.
- **Desktop.** Check first use on isolated data, direct upgrade from stable, deferred installation with open windows, offline handling, retry, enrollment, saved work and preferences. Confirm affected workflows, access and any relevant equipment.
- **Compatibility.** Run the previous and proposed clients against the appropriate packaged services on fictional records. Check sign-in, permissions, save, exit and reopen on the upgraded and restored states. Identify any simulated transport. These checks cannot establish native Windows gateway access.
- **Recovery.** Interrupt and retry migration. Time recovery on both sides of the first business write. Follow the [matched recovery procedure](../../scripts/service/README.md#recover-the-service-and-data-together). Record an independent review of results, limits and outstanding operator checks.

A staged route requires explicit support in **both** release tools. Earlier procedures keep their original requirements. During separately approved activation, hold distribution until the actual service and gateway are healthy and both signed desktop versions have independently demonstrated native access and saved-work continuity. A missing or stale result keeps the update on hold. Only a verified handoff to an independently running operator can make it safe to disconnect. Recheck the published feed, installer and workstation after delivery.

## Describe the change while it is fresh

For a visible change, write one sentence explaining what the person at the screen can now do or what was fixed. Name the screen and the outcome. Omit internal references, company details and raw commit messages.

Use the [Companion changelog helper](../../apps/aerial-book-builder/scripts/companion-changelog.mjs) from `apps/aerial-book-builder` with Node 24 and the locked npm dependencies installed. The following example **edits the pending history**. Replace both arguments with the actual change before running it.

```sh
npm run changelog:add -- "Planning" "See the receipt date beside each late component."
```

Review the change to `src/service/changeHistory.json` with the implementation. The app reads released entries. Pending notes are drafts for the next version.

To validate a draft and exercise the changelog helper, run these from the same directory.

```sh
node scripts/companion-changelog.mjs validate
npm run changelog:test
```

## Prepare a desktop candidate

1. Review the pending entries for omissions and duplicate descriptions. Keep the text useful to someone who has never seen the pull request.
2. Choose a higher three-part desktop version and a short headline. Use `npm run changelog:release -- <version> "<headline>"` once, replacing both placeholders. This edits the history and `src-tauri/tauri.companion.conf.json`. Review and commit the two changes together. The original desktop, npm and Python package versions have separate purposes.
3. Run `npm run changelog:test` and `npm run changelog:check`. The packaging check rejects pending entries or a mismatch between the expected version and the newest history entry. A pending note during development is expected.
4. Record the exact candidate commit. Run the [checks relevant to the change](testing.md). For a service or data format change, record which client and service versions were tested together and how existing records were checked.
5. For a desktop package, verify the actual artifact in an isolated Windows environment. Record the build version, platform, file digest, signature result where applicable, and results from a clean launch and upgrade. Keep site settings and signing materials outside the public repository.

An entry in the in-app history may describe a preview or trial. Preserve that distinction when describing availability.

## Write useful public release notes

Start with the task that improved and who benefits. Include only artifacts and checks that exist for this revision. A source-only release can point to the reproducible examples. A binary release needs to identify the exact files people can download.

| Section | Include |
| --- | --- |
| What changed | The affected workflow, previous difficulty and new behavior. |
| Compatibility | Supported artifact type, tested platform and any required client, service or data changes. |
| How to check it | A fictional input, the expected result and a link to the relevant test or walkthrough. |
| Evidence | Source revision, successful checks, omitted checks and any known limits. |
| Downloads | Filename, platform and SHA-256 for each distributed package. Omit this section when only source is available. |
| Upgrade notes | User-visible steps, known incompatibilities and recovery limitations, without deployment credentials or site instructions. |

Before publishing, inspect the exact files being offered. Remove local paths, real business records, private screenshots and build logs. Check that the documentation links, license, notices and included third-party terms match that package.

## After publication

If a released change needs correction, describe the fix under a new version. Preserve the relationship between each published version, its source commit and its downloadable files.

Deployment to a test or production environment is a separate operator action. Keep its environment-specific approvals, recovery instructions and operational logs in the appropriate private workspace.
