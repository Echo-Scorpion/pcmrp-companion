# API contracts and compatibility

[Architecture](../docs/open-source/architecture.md) · [Frontend boundaries](../apps/aerial-book-builder/src/contracts/README.md) · [Python tests](../python/tests/contracts/README.md)

Two versioned APIs share the desktop. Identify the runtime before changing a model. You can compare both APIs locally with no running application, enrollment or database. For a searchable list of operations, build the [handbook](../docs/open-source/documentation.md) and open **Interfaces**.

| Runtime | Contract header | Published description | Consumer |
| --- | --- | --- | --- |
| Companion service | `X-PCMRP-Contract: companion-v1` | [Service OpenAPI](service/openapi.json) from [service models](../python/book_builder/service/api.py) | [Service SDK](../apps/aerial-book-builder/src/service/generated/sdk.gen.ts) |
| Isolated pilot | `X-PCMRP-Contract: pilot-v2` | [Pilot OpenAPI](pilot/openapi.json) from [pilot models](../python/book_builder/pilot/api.py) | [Pilot SDK](../apps/aerial-book-builder/src/pilot/generated/sdk.gen.ts) |

Several pilot operations also accept `pilot-v1`. Inspect the header schema on the individual operation. Inventory area requests require `pilot-v2`. The [original desktop](../docs/decisions/003-json-rpc-over-stdio.md) uses a separate JSON-RPC protocol.

## Trace a scheduling preview

The [schedule client](../apps/aerial-book-builder/src/service/scheduleClient.ts) sends a typed request through the [transport](../apps/aerial-book-builder/src/service/transport.ts), [Tauri](../apps/aerial-book-builder/src-tauri/src/remote.rs) and [native client](../crates/pilot-client/src/lib.rs). The service checks the [admitted routes](../python/book_builder/service/admission.py) and [schedule models](../python/book_builder/service/schedule_api.py). Keeping this path intact lets the host manage identity and connection details.

All five scheduling operations use HTTP POST. Only the command requires `X-PCMRP-Command-Id`.

| Path | Body | Successful response | Purpose |
| --- | --- | --- | --- |
| `/schedule/sources` | `ScheduleSources` | `ScheduleSourcePage` | Find eligible demand and its generation. |
| `/schedule/preview` | `SchedulePreview` | `SchedulePreviewResult` | Compare quantities and dates without saving. |
| `/schedule/list` | `ScheduleList` | `ScheduleListResult` | Find saved scenarios. |
| `/schedule/open` | `ScheduleOpen` | `ScheduleRecord` | Read one saved scenario. |
| `/schedule/command` | `ScheduleCommand` | `ScheduleChangeResult` | Request a separate, revision-aware decision. |

A preview includes `expected_context`, `generation_id`, `policy_revision` and `draft`. If the source or policy changes, compare again against the current state. A `409` response carries a `ScheduleProblem`. Preserve the reason. If a command's outcome is uncertain, check the saved record before issuing another change. Never reuse a command identifier for a different payload.

## Check a change

Start each block in the repository root. Use Python 3.13 with uv, Node.js 24 with npm and stable Rust for the native library. These commands compare local files and use isolated tests.

### Runtime models and admission

```sh
cd python
uv run --locked --extra pilot python ../scripts/probes/policy-service/export_contract.py --surface service --check
uv run --locked --extra pilot python ../scripts/probes/policy-service/export_contract.py --surface pilot --check
uv run --locked --extra pilot --extra dev --group dev python -m pytest -q pilot_tests/test_schedule_contract.py pilot_tests/test_inventory_api.py::test_published_schema_matches_runtime_and_requires_context pilot_tests/test_policy_api.py::test_openapi_comes_from_the_runtime_models
```

Both exports exit silently on a match. A difference means the published JSON and runtime disagree. Check which changed before regenerating.

### Generated clients

```sh
cd scripts/probes/policy-service/client
npm ci
npm run check
node service-types.mjs --check
```

The [pilot and service generators](../scripts/probes/policy-service/README.md) use their own npm lockfile. The checks generate temporary files for comparison. The application has its own dependency installation.

### Native request rules

Use the [single portable case](../crates/pilot-client/README.md#run-one-portable-check) to start. On Linux the following command runs the portable library suite. Windows builds include additional platform-specific tests.

```sh
cargo test --locked --lib --manifest-path crates/pilot-client/Cargo.toml
```

These library tests cover allowed routes, headers and request identity. Windows sign-in, network transport and installed-client behavior need separate checks.

## Regenerate deliberately

1. Change the source model and add a failing compatibility example. Review the effect on both readers and writers, including unknown fields, missing values and error responses.
2. Run the relevant export command **without** `--check`. Review the diff in that surface's `openapi.json`.
3. From `scripts/probes/policy-service/client`, run `npm run generate` for pilot or `node service-types.mjs` for service. Review generated changes and update the consumers. Keep hand-written logic outside the generated directories.
4. Repeat the checks above and the relevant [frontend tests](../docs/open-source/testing.md). Record any remaining compatibility or migration work in the pull request.

Preserve the [earlier pilot](pilot/previous-client/README.md) and [earlier inventory](service/previous-client/README.md) snapshots and their manifests during normal generation. A digest check and bundle establish that these fixtures are intact and buildable. Exercising a previous client against a current database requires its own isolated integration test.
