# Native client for the pilot and Companion

[Architecture](../../docs/open-source/architecture.md) · [HTTP contracts](../../contracts/README.md) · [Service fixtures](../../scripts/probes/service-bridge/README.md)

Despite its historical package name, this Rust library supports two enrolled runtimes. [Tauri routing](../../apps/aerial-book-builder/src-tauri/src/remote.rs) uses it on Windows. The [crate manifest](Cargo.toml) keeps the Windows implementation separate from the request rules that can run on other platforms.

## Run one portable check

Use a current stable Rust toolchain. Start in the repository root. The first run downloads locked dependencies and compiles the test target.

```sh
cargo test --locked --lib --manifest-path crates/pilot-client/Cargo.toml -- --exact tests::service_routes_have_distinct_read_and_command_bindings
```

Expect one passing test. It builds requests in memory. For example, `POST /inventory/query` is a Companion read. Treating it as a pilot request or attaching an unrelated command identifier would change the contract.

On Linux, [source CI](../../.github/workflows/checks.yml) runs all portable library cases by omitting the arguments after the manifest path. On Windows, additional modules and tests compile. Review their prerequisites and select an isolated case before running native integrations.

## Trace the boundary

| Question | Where to inspect |
| --- | --- |
| Which surface was enrolled? | [Enrollment and request types](src/lib.rs) distinguish `parse` and `parse_service`. A pilot enrollment cannot double as a Companion configuration. |
| Which fields are admitted? | In the same file, `Request::validate_for` checks the route against the selected surface. Compare it with [service admission](../../python/book_builder/service/admission.py) and the [generated client](../../apps/aerial-book-builder/src/service/generated/sdk.gen.ts). |
| What happens on Windows? | The [client](src/client.rs) validates against its enrollment. The [Windows transport](src/windows.rs) handles HTTP. The [WinHTTP fixture](../../scripts/probes/winhttp/README.md) describes independent transport checks. |
| What needs device evidence? | [Printing](src/printing.rs), [spooler observations](src/print_spooler.rs) and [document viewing](src/viewer.rs) have platform-specific behavior. Request validation cannot confirm physical output. |

Keep connection selection and user identity in the native boundary. For a route change, compare the corresponding [OpenAPI and client artifacts](../../contracts/README.md#check-a-change) and test both an allowed request and a request belonging to the wrong surface.
