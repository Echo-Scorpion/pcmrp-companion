# Native Windows HTTP fixtures

This probe exercises the Windows HTTP client against local test endpoints. The [test harness](test_probe.py) uses synthetic messages and runs on Windows. The [Rust manifest](Cargo.toml) describes the native probe.

## Expected behavior

- An echo preserves the JSON bytes and content type.
- A stream can deliver incremental events while another request completes.
- A redirect or authentication challenge stops the original request without forwarding credentials or starting an unexpected second request.
- An oversized response or stalled read ends with an explicit error.

Timeouts on individual operations and a total elapsed-time budget answer different questions. Preserve the observed result and elapsed time for the whole attempt when changing either limit.

Keep the fixtures on an isolated local test host. No company endpoint, enrollment or credentials are needed for the synthetic checks. An installed HTTPS client and a real service have separate compatibility checks.

See the [Windows identity fixtures](../windows-auth/README.md) and [service bridge fixtures](../service-bridge/README.md) for the adjacent boundaries.
