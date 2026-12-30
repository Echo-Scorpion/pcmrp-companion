# Policy service contract checks

These tools compare Python request and response models, OpenAPI descriptions and TypeScript clients. You can check a generated client from a source checkout without enrolling a desktop or contacting an application service.

## Compare the checked-in clients

Use Node.js 24 with npm in a fresh checkout. Start at the repository root.

```sh
cd scripts/probes/policy-service/client
npm ci
npm run check
node service-types.mjs --check
```

[The pilot check](client/check-generated.mjs) reads the [pilot schema](../../../contracts/pilot/openapi.json). [The service check](client/service-types.mjs) reads the [service schema](../../../contracts/service/openapi.json). Both generate comparison files under the repository’s temporary directory. The service command without `--check` writes the current client, so keep the flag for a review.

If a check reports a difference, identify whether the model, schema, generator version or generated output changed. The [contract exporter](export_contract.py) reads local Python models. Compare the intended schema change with affected callers before updating generated code. Leave the [earlier pilot](../../../contracts/pilot/previous-client/README.md) and [earlier inventory](../../../contracts/service/previous-client/README.md) consumers unchanged.

## Match the check to the claim

| Check | What it establishes |
| --- | --- |
| [Schedule contract](../../../python/pilot_tests/test_schedule_contract.py) | The accepted request shape, identity and selection context. |
| [Pilot compatibility](../../../python/pilot_tests/test_client_compatibility.py) | An earlier and current consumer can exercise the specified operations against the test service. |
| [Inventory client](../../../python/pilot_tests/test_inventory_client.py) | Inventory operations and events cross the generated client and the test transport. |
| [Policy behavior](../../../python/pilot_tests/test_service_policy.py) | Service rules for reading and changing a policy. |

## Environment boundaries

Integration tests use their own temporary PostgreSQL cluster and service state. Keep the fixture responsible for startup, shutdown and cleanup. If an attempt cannot confirm cleanup, retain its evidence and investigate before another run.

The host packaging and setup scripts in this directory target separate Windows environments. They are outside the source-only comparison above. Neither matching generated files nor a test database establishes that an installed release can be upgraded.

See [the test guide](../../../docs/open-source/testing.md).
