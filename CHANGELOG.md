# Source history

This history follows public source tags. The [desktop’s What’s new file](apps/aerial-book-builder/src/service/changeHistory.json) describes application versions, including trials. See the [release guide](docs/open-source/releases.md) for how the two histories relate.

## Unreleased

### Release recovery

- Keep a restored database paired with a compatible service so a declined BOM stays closed. Protect changes made after the backup and verify decisions before resuming work.
- Separate a single-computer rehearsal from the connected client checks required during an approved rollout.
- Keep suggestion pages readable during an upgrade and prevent older editors from replacing a newer review outcome.

### Companion 0.1.62 through 0.1.72

- Find BOM components, arrange Excel columns and trace shortages back to purchase history and lead times.
- Review several engineering changes together. Decline a pending change with a reason to remove the proposal from active work and keep the decision history.
- Search imported and local sales orders together. Add customer details without editing imported records or changing addresses on saved orders.
- File documents and procedures under suggested numbers, resume large video uploads and link an approved procedure revision to a BOM line.
- Manage shared tags, workstations and document types in Settings. Track suggestions and preview cut lines on Kanban labels.
- Explore a late receipt in the [production planning proposal](docs/analysis/2026-12-30-production-planning.md). The proposed planning screens remain under review.

### Compatibility and recovery

This source update covers the desktop, gateway and service. The service owner must apply schema updates for shared catalogs, document media, suggestion outcomes and customer records. The desktop uses [@noble/hashes 2.0.1](apps/aerial-book-builder/public/licenses/noble-hashes.txt) to verify file transfers.

Upgrade affected desktops before using new suggestion outcomes or storing originals in segments. A desktop that recognizes only Received, Reviewing and Resolved can reject a whole suggestion page containing In progress, Complete or Not doing. Earlier readers that omit the byte offset cannot retrieve a segmented original, even a small text file.

Before upgrading, [rehearse the direct upgrade and recovery](docs/open-source/releases.md#trials-and-promotion) from the installed version with disposable data. Verify a restorable backup and plan how to reconcile work saved after it. An earlier service that checks the old personal settings schema can reject the new schema even after its executable is restored. Rehearse restoring the matching pre-upgrade data and reopening saved work with the previous service and desktop.

Check which BOM revisions are active after recovery. In a rehearsal with fictional data, the 0.1.58 service reopened a draft that 0.1.72 had declined, even though the restored database still contained the decision. Keep engineering writes paused until the active revisions, decision history and work saved after backup agree.

### Source examples and maintenance

- Run [order 100](docs/open-source/getting-started.md) against the planning engine, vary the receipt date and compare the result with the [illustrated walkthrough](docs/open-source/planning.md).
- Browse the [documentation map](docs/README.md), build a local searchable handbook and trace a service request from its contract to its consumer.
- Check the [accounting example](docs/open-source/reconciliation.md) with four fictional documents and a replay.
- Review changes with [expanded source checks](docs/open-source/source-checks.md), issue forms and [contributor guidance](CONTRIBUTING.md).
- Preserve UTC receipt times when PowerShell reads a typed JSON date. The [offline queue check](scripts/service/ManagementBackupQueue.Tests.ps1) covers the local capture date and overdue delivery detection.

Validate the queue check in the intended Windows runtime before considering an operator-managed rollout.

## [v0.1.61-source.1](https://github.com/Echo-Scorpion/pcmrp-companion/tree/v0.1.61-source.1) · 2026-12-30

First public [source snapshot](https://github.com/Echo-Scorpion/pcmrp-companion/commit/93597c6159caf8d4e56f6a7de4d8c1a5dfcb80cf).

- Includes the React and Tauri desktop, Python service and sidecar, native integration code, published API descriptions and tests.
- Includes de-identified assembly examples, a planning walkthrough and portable checks.
- Distributed as source. Site configuration, operational records, signed packages and installation approvals remain separate.
