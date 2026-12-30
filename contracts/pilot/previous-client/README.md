# Earlier pilot client fixture

This directory preserves a generated consumer from before commands and responses gained optional service context. The retained [schema](openapi.json) already describes both pilot contract headers.

The [manifest](manifest.json) records SHA-256 digests for the schema and generated files after normalizing CRLF to LF. Keep the snapshot out of normal client regeneration and formatting. [transport.ts](transport.ts) is a test adapter outside that generated snapshot.

The [compatibility test](../../../python/pilot_tests/test_client_compatibility.py) checks the retained files and exercises this client with `pilot-v1` and the current generated client with `pilot-v2`. An adapter over standard input and output connects the clients to the current Python service and an isolated PostgreSQL instance.

A pass covers the tested requests and responses. An installed desktop, native transport and Windows sign-in require separate verification.
