# ADR 002 — Python sidecar for the original desktop

**Status** · Accepted for the original book and inventory workflows.

## Decision

Have the Tauri shell own a Python child process. Use the existing Python DBF reader, planning models and document libraries in that process. Rust owns startup, shutdown and communication with the child.

In development, the desktop expects a Python environment prepared for this checkout. The [packaging specification](../../python/sidecar.spec) describes how the original installer obtains a standalone executable. The source preview excludes that binary.

## Consequences

A child failure can leave the caller uncertain whether an operation finished. The host may reconnect, but a retryable operation must first establish what was recorded. The child’s diagnostics must stay separate from protocol messages.

The shared service and practice worker have different lifetimes and transports. Follow [runtime selection](../open-source/architecture.md) before assuming a request reaches [the sidecar](../../python/book_builder/main.py).

See also [ADR 003](003-json-rpc-over-stdio.md) and [recovery examples](../../python/tests/failure_modes/README.md).
