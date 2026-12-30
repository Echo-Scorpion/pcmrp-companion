# ADR 001 — Tauri desktop host

**Status** · Accepted for the Windows desktop.

## Decision

Use Tauri 2 to host the React interface in the Windows system WebView. Keep desktop process ownership, host resources and native commands in Rust. The original book workflow also needs a Python process for source-table access and document preparation.

## Why

The UI uses web technologies, but the desktop must coordinate local work, including opening files and communicating with a child process. Tauri can reuse a system WebView and provides a boundary where the Rust host can restrict native actions. A bundled Electron runtime was also considered. The choice avoids shipping a second browser engine with this application.

## Consequences

Test the frontend and the Windows host separately. WebView behavior, desktop focus, printing and process lifetime need Windows checks. Bundle size depends on the packaged helpers and assets. Measure the exact package before quoting a size or startup time.

See the [native host](../../apps/aerial-book-builder/src-tauri/src/lib.rs), [sidecar decision](002-python-sidecar-architecture.md) and [current application modes](../open-source/architecture.md).
