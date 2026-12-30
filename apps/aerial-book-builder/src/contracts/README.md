# Frontend contracts

Choose the boundary by runtime. [Startup](../main.tsx) selects the workspace before it mounts the domain components.

- **Original desktop** — Use [sidecarCall](../hooks/useSidecar.ts) for the native IPC boundary. Match the Python handler’s method name and `snake_case` payload keys.
- **Companion service** — Use the [service client](../service/client.ts) and [transport](../service/transport.ts). Compare the generated request and response types with the [service contract](../../../../contracts/service/openapi.json).
- **Pilot** — Keep the [pilot contract](../../../../contracts/pilot/openapi.json) and retained earlier consumer separate from the service contract.

Where a response includes `trust_state`, `action_outcome` and `workflow_status`, preserve each value. A result can be available while the underlying workflow still needs review.

See the [API compatibility guide](../../../../contracts/README.md), [contract test guidance](../../../../python/tests/contracts/README.md) and the [scheduling client tests](../service/scheduleClient.test.ts).
