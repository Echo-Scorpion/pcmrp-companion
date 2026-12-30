# Contract checks

The active tests live beside the features they exercise. Start with the interface that changed.

- [Plan requests](../test_plan_contract.py) compare preview and review routes with the gateway contract.
- [Purchase requests](../test_purchase_contract.py) cover receipt actions, conflicts and recovery.
- [Schedule requests](../../pilot_tests/test_schedule_contract.py) check command identity and preview context without starting a database server.
- [Earlier inventory clients](../../pilot_tests/test_inventory_client.py) exercise a generated client and a disposable service database.

For each change, test a valid request, a rejected request and the response a caller must handle. Compare generated shapes with the [service schema](../../../contracts/service/openapi.json). Keep earlier client fixtures independent of current generation.
