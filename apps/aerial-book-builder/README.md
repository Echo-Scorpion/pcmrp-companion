# PCMRP Companion desktop

[Project overview](../../README.md) · [Developer setup](../../docs/open-source/getting-started.md) · [Architecture](../../docs/open-source/architecture.md) · [Source checks](../../docs/open-source/source-checks.md)

The folder name comes from the original production book workflow. It now contains the React and TypeScript workspaces, the Tauri host and tests for both the original desktop and service-backed Companion.

## First check

Use Node.js 24 and npm. From this directory in a fresh checkout, install the locked dependencies and run the scheduling tests with a single worker.

```sh
npm ci
npm run test:unit -- src/service/planningCapacity.test.ts --maxWorkers=1
```

[Follow the fictional order](../../docs/open-source/planning.md) to see why a covered purchase can still delay a build. The [test guide](../../docs/open-source/testing.md) includes the corresponding Python checks.

## See the built workspace

With the npm dependencies installed, [replay the walkthrough](../../docs/open-source/getting-started.md#replay-the-walkthrough) on a clean loopback server.

```sh
npx playwright install chromium
npm run build
npm run test:walkthrough
```

The [dedicated configuration](playwright.walkthrough.config.ts) selects a single synthetic case. It checks order 100, follows its receipt, adds a work center and captures four panels for review. Use [the Python example](../../python/README.md) to recompute the dates. A browser replay uses prepared responses.

## Find the right code

| Change | Start here |
| --- | --- |
| Which workspace opens | [Startup](src/main.tsx) and [runtime selection](src/pilot/runtime.ts) |
| Shared inventory, purchasing and planning screens | [Service workspace](src/service/ServiceApp.tsx) |
| Original book, work order and drawing screens | [Original desktop routes](src/App.tsx) |
| Request and response shapes | [Interface contracts](src/contracts/README.md) |
| Platform integration | [Native host](src-tauri/src/lib.rs) |

`npm run lint` checks the frontend. `npm run build` type-checks and bundles it. A browser preview has no native data bridge. The [release guide](../../docs/open-source/releases.md) distinguishes a frontend build from an installed Windows application.
