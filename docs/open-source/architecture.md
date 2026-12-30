# Architecture and platform boundaries

[Project overview](../../README.md) · [Planning example](planning.md) · [Testing](testing.md)

The repository contains several generations of a manufacturing application. The directory name `aerial-book-builder` survives from the original desktop workflow. For today's Planning workspace, start in the service UI.

## How the app starts

[main.tsx](../../apps/aerial-book-builder/src/main.tsx) asks for a [runtime context](../../apps/aerial-book-builder/src/pilot/runtime.ts) before mounting a workspace. The desktop runtime selects the mode. A browser-only Vite session follows the original app branch and lacks the native data bridge.

| Mode | UI and execution path | Platform boundary |
| --- | --- | --- |
| Service | [ServiceApp](../../apps/aerial-book-builder/src/service/ServiceApp.tsx) → generated TypeScript client → Tauri → Companion service | The Windows host handles connection details. The Python service owns shared state. |
| Practice | Service UI → Tauri → [practice worker](../../apps/aerial-book-builder/src-tauri/src/practice.rs) | A separately prepared local environment and signed helper are required. |
| Pilot | [PilotApp](../../apps/aerial-book-builder/src/pilot/PilotApp.tsx) → pilot client | Separate client and runtime context for pilot workflows. |
| Original desktop (`production` in the runtime enum) | [App](../../apps/aerial-book-builder/src/App.tsx) → [Tauri IPC](../../apps/aerial-book-builder/src/hooks/useSidecar.ts) → Rust → [Python sidecar](../../python/book_builder/main.py) | A local process exchanges JSON-RPC messages with the host over standard input and output. |

The runtime name `production` identifies a code path. Do not use that string to infer where a build is deployed. A failed service connection must stay in the selected mode. Falling back to another source would change the meaning of the records on screen.

## Follow one planning request

A planner selects a demand and asks when it can finish. The comparison and the decision to save it take separate paths.

[![The React workspace reaches Python through the Windows host. Planning reads a verified snapshot. A separate command records a decision in PostgreSQL.](../assets/service-path.svg)](../assets/service-path.svg)

The diagram follows the service runtime. The top row traces the preview request. The bottom left shows where the planning inputs come from. The return value travels back through the same native boundary. See the [contract guide](../../contracts/README.md#trace-a-scheduling-preview) for request and response types.

1. **Select the demand.** [ProductionPlanning.tsx](../../apps/aerial-book-builder/src/service/ProductionPlanning.tsx) manages the workspace. [scheduleClient.ts](../../apps/aerial-book-builder/src/service/scheduleClient.ts) sends the draft, expected context, source generation and policy revision for a preview. It checks the returned generation, policy and selected demands.
2. **Cross the desktop boundary.** The [service transport](../../apps/aerial-book-builder/src/service/transport.ts) connects the generated client to [native routing](../../apps/aerial-book-builder/src-tauri/src/remote.rs). The [OpenAPI description](../../contracts/service/openapi.json) and [Python scheduling API](../../python/book_builder/service/schedule_api.py) describe the request and response shapes.
3. **Allocate material.** [Production Planning](../../python/pcmrp/production_planning.py) works from a snapshot and records the stock and receipt allocations behind each requirement. This is where the five available frames in the example count against the order.
4. **Calculate dates.** [schedule_materials.py](../../python/book_builder/service/schedule_materials.py) uses those allocations to date the work. [schedule_capacity.py](../../python/book_builder/service/schedule_capacity.py) applies dependencies, working days, closures and capacity. Six late seals can cover the full quantity while delaying assembly.
5. **Explain the result.** [PlanningMaterials.tsx](../../apps/aerial-book-builder/src/service/PlanningMaterials.tsx) shows quantities and receipt evidence. [PlanningCenters.tsx](../../apps/aerial-book-builder/src/service/PlanningCenters.tsx) distinguishes selected work from firm reservations. The UI should preserve the service’s distinction between zero and unknown.
6. **Record a decision separately.** A save, review, firm or withdrawal uses a command with an expected revision. [schedule_repository.py](../../python/book_builder/service/schedule_repository.py) records decisions as new events. If the response is uncertain, confirm the saved revision before submitting a different change.

## Where the data lives

| Data | Owner | Important distinction |
| --- | --- | --- |
| External parts, assemblies and orders | The source system | Source capture reads the DBF tables. A planning comparison leaves the original records intact. |
| A consistent view of the source | [Generation preparation](../../python/pcmrp/source_generation.py) and [publication](../../python/book_builder/service/source_publication.py) | The service prepares and verifies a new generation before switching the published view. |
| Saved scenarios, reviews and reservations | Companion’s service database, backed by PostgreSQL | A saved decision has history and a revision. A preview alone makes no reservation. |
| Original desktop snapshot and preferences | The local desktop and sidecar | Local state is separate from service history. Copying a desktop cache cannot recreate a service deployment. |
| Example inputs | Test fixtures | The first-run checks use static TypeScript values and an in-memory Python test database. |

Planning is read-only. A separate engineering release can send a reviewed bill of materials to a configured native writer, then check the result with an independent read. None of the [starter checks](getting-started.md) invokes that workflow.

## Choosing a development environment

A source-only environment can work on the React components, planning rules and [portable request tests](../../crates/pilot-client/README.md) using fictional data. Before native work, identify the [desktop product](../../apps/aerial-book-builder/README.md#identify-the-desktop-build) and [service worker](../../scripts/service/README.md#follow-a-request). Windows-specific signing, printing, device integration and installation require their own checks on an appropriate machine.

Keep deployment configuration and real business records outside contributor workspaces. The service contract, test inputs and expected results give developers a way to collaborate without sharing a live environment.
