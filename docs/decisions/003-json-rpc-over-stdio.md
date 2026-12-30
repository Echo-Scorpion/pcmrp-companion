# ADR 003 — JSON-RPC over standard streams

**Status** · Accepted for the original desktop sidecar.

## Decision

The Rust parent writes one JSON request per line to the child’s standard input. The Python sidecar returns a UTF-8 JSON response on a single line and flushes standard output. Standard error carries diagnostics.

The parent already owns these streams. This design avoids an additional local web server, port selection and connection lifecycle. A lock protects the exchange so simultaneous callers cannot consume each other’s replies.

## Consequences

A slow request holds up later work on the same channel. A stray print on standard output can corrupt the next reply. Losing a response during a restart leaves the result uncertain, especially for a command that may already have written state.

When changing the protocol, compare [native dispatch](../../apps/aerial-book-builder/src-tauri/src/lib.rs) with [the Python handler](../../python/book_builder/main.py). Exercise the [IPC tests](../../python/tests/test_ipc.py) and preserve correlation between requests and responses.

The [service transport](../../apps/aerial-book-builder/src/service/transport.ts) has its own request and response contract.
