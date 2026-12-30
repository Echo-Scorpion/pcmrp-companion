# Source history

This history follows public source tags. The [desktop’s What’s new file](apps/aerial-book-builder/src/service/changeHistory.json) describes application versions, including trials. See the [release guide](docs/open-source/releases.md) for how the two histories relate.

## Unreleased

- Run [order 100](docs/open-source/getting-started.md) against the planning engine, vary the receipt date and compare the result with the [illustrated walkthrough](docs/open-source/planning.md).
- Browse the [documentation map](docs/README.md), build a local searchable handbook and trace a service request from its contract to its consumer.
- Check the [accounting example](docs/open-source/reconciliation.md) with four fictional documents and a replay.
- Review changes with [expanded source checks](docs/open-source/source-checks.md), issue forms and [contributor guidance](CONTRIBUTING.md).
- Preserve UTC receipt times when PowerShell reads a typed JSON date. The [offline queue check](scripts/service/ManagementBackupQueue.Tests.ps1) covers the local capture date and overdue delivery detection.

These changes require no desktop upgrade, service migration or data conversion. Validate the queue check in the intended Windows runtime before considering an operator-managed rollout.

## [v0.1.61-source.1](https://github.com/Echo-Scorpion/pcmrp-companion/tree/v0.1.61-source.1) · 2026-12-30

First public [source snapshot](https://github.com/Echo-Scorpion/pcmrp-companion/commit/93597c6159caf8d4e56f6a7de4d8c1a5dfcb80cf).

- Includes the React and Tauri desktop, Python service and sidecar, native integration code, published API descriptions and tests.
- Includes de-identified assembly examples, a planning walkthrough and portable checks.
- Distributed as source. Site configuration, operational records, signed packages and installation approvals remain separate.
