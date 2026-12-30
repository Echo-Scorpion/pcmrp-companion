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

## Identify the desktop build

The two desktop products share [one Rust crate](src-tauri/Cargo.toml). Check the selected Tauri configuration before comparing version strings or diagnosing a missing resource.

| Configuration | What it selects | What to check |
| --- | --- | --- |
| [Original desktop](src-tauri/tauri.conf.json) | Aerial Book Builder with the original `npm run build` frontend and a bundled `resources/sidecar.exe` | The executable is a build input. The source checkout omits compiled sidecars. |
| [Companion](src-tauri/tauri.companion.conf.json) | The `companion-service-release` feature, Companion version, `build:companion` hook and per-user NSIS configuration | The [build script](src-tauri/build.rs) takes the product version from Tauri. The crate and npm versions can legitimately differ. |

For example, the [first source preview](../../CHANGELOG.md) contains a Companion desktop version of `0.1.61` alongside the original package version of `0.1.3`. Use the configuration from the revision under review. An app version alone cannot identify a deployed environment.

Native desktop work needs a Windows development environment with the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), including the Visual C++ build tools, Rust and WebView2. Start with the [portable client checks](../../crates/pilot-client/README.md) or [offline service checks](../../scripts/service/README.md) when possible. Packaging also requires prepared resources and separate release checks.

## Find the right code

| Change | Start here |
| --- | --- |
| Which workspace opens | [Startup](src/main.tsx) and [runtime selection](src/pilot/runtime.ts) |
| Shared inventory, purchasing and planning screens | [Service workspace](src/service/ServiceApp.tsx) |
| Original book, work order and drawing screens | [Original desktop routes](src/App.tsx) |
| Request and response shapes | [Interface contracts](src/contracts/README.md) |
| Platform integration | [Native host](src-tauri/src/lib.rs) |

`npm run lint` checks the frontend. `npm run build` type-checks and bundles it. A browser preview has no native data bridge. The [release guide](../../docs/open-source/releases.md) distinguishes a frontend build from an installed Windows application.
