# Earlier inventory client fixture

This [OpenAPI document](openapi.json) and generated SDK describe the inventory client before the later part type commands. The [manifest](manifest.json) hashes the retained files after normalizing CRLF to LF. Keep this fixture independent when regenerating the current service client.

The [compatibility builder](../../../scripts/probes/policy-service/client/build-inventory-client.mjs) checks the retained inputs and uses the current IPC transport with a synthetic native boundary. The [inventory client test](../../../python/pilot_tests/test_inventory_client.py) exercises earlier reads, commands, replay and events alongside newer part type operations.

The result describes the generated contract against the current backend. Windows credentials, installed clients and packaged upgrades have separate checks.
