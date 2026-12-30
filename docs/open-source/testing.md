# Choosing a test

[Project overview](../../README.md) · [Getting started](getting-started.md) · [Release checks](releases.md)

Start with a small case that would fail if the change were wrong. The [eight-frame order](planning.md) is a useful example. A correct answer must preserve the six seals allocated to the order **and** flag the three-day gap between need and receipt.

## Fast checks by change

Use the setup in [Getting started](getting-started.md). Run the following from `apps/aerial-book-builder` after `npm ci`. Each line is independent.

```sh
npm run test:unit -- src/service/planningCapacity.test.ts --maxWorkers=1
npm run test:unit -- src/service/productionPlanning.test.ts --maxWorkers=1
npm run test:unit -- src/service/scheduleClient.test.ts --maxWorkers=1
```

| File | What a pass establishes |
| --- | --- |
| [planningCapacity.test.ts](../../apps/aerial-book-builder/src/service/planningCapacity.test.ts) | Release sorting, valid dependency order, all 127 nonempty weekday combinations, explicit closures, separate selected and firm slots, and related controls. |
| [productionPlanning.test.ts](../../apps/aerial-book-builder/src/service/productionPlanning.test.ts) | Rendered scenario details and available actions reflect the supplied data, permissions and revision. |
| [scheduleClient.test.ts](../../apps/aerial-book-builder/src/service/scheduleClient.test.ts) | The client checks context and revision, handles uncertain responses and distinguishes identical retries from changed commands. Calls use test doubles. |

For the calculations, start at the repository root with Python 3.13 and `uv`.

```sh
cd python
uv run --locked --extra pilot --extra dev --group dev python -m pytest -q pilot_tests/test_schedule_materials.py pilot_tests/test_schedule_capacity.py
```

[Material tests](../../python/pilot_tests/test_schedule_materials.py) exercise synthetic orders, purchase receipts, component demand and lead-time choices. [Capacity tests](../../python/pilot_tests/test_schedule_capacity.py) exercise working days, shared machines, existing bookings and missing inputs. The Windows desktop requires separate checks.

## Extending a case

Suppose a proposed fix makes an undated purchase appear on time. Add the smallest example that would expose it.

1. Keep the same part, quantity and unit. Change only the receipt date to unknown.
2. Check the quantity and the timing independently. The existing material tests cover both undated and overdue receipts. A missing date can block a feasible finish while the receipt still covers quantity.
3. Check the UI for a visible explanation and a missing finish. A zero-day lead, a missing date and an empty receipt list represent different inputs.
4. Keep the original dated case. Run both so the fix preserves correct behavior for known receipts.

For changed calculations, include the evidence behind the answer. A final total alone can hide double allocation across two orders.

## Choose the right evidence

| Question | Reproducible check |
| --- | --- |
| Does the documented calculation still match? | Run the [Python tests](../../python/README.md#run-the-isolated-planning-tests). They check the default output against the README and exercise alternate receipt dates. |
| Does the built UI still show the evidence? | [Replay the browser walkthrough](getting-started.md#replay-the-walkthrough). It uses synthetic responses at the native boundary. Run the engine checks separately for calculation changes. |
| Will generated clients agree with the models? | Follow [API compatibility](../../contracts/README.md#check-a-change), including the portable native library check. |
| Are the links and examples current? | Run the [source checks](source-checks.md#reproduce-the-quick-source-checks) and [handbook build](documentation.md). |
| Can a retry recognize earlier work? | Check [receipt dates and recovery selection](../../scripts/service/README.md#test-receipt-dates-and-recovery-selection) with temporary files. Test both sides of local midnight. |

## Wider checks

Select the additional checks that match the affected boundary. Document which commands actually ran on the candidate revision.

| Boundary | Next check | What still needs its own evidence |
| --- | --- | --- |
| TypeScript or React | In the app directory, run `npm run lint` and `npm run build`. The build type-checks and bundles frontend assets. | Native IPC, startup and service integration. |
| Browser interaction | After the frontend build, use `npm run test:e2e -- --workers=1` with the Playwright browser installed in an isolated workspace. Check the [Playwright config](../../apps/aerial-book-builder/playwright.config.ts) first. It can reuse an existing local server. The documentation capture runs separately with `npm run test:walkthrough`. | Windows focus handling, hardware and printing. |
| API shape | Check [schedule contracts](../../python/pilot_tests/test_schedule_contract.py) alongside the generated TypeScript client and the [OpenAPI file](../../contracts/service/openapi.json). | A real service exchanging compatible responses. |
| Stored decisions | Review [service scheduling tests](../../python/pilot_tests/test_schedule_service.py) and run the relevant integration tests with their disposable PostgreSQL fixture. | Upgrade and rollback behavior of a packaged system. |
| Desktop or packaging | Use an isolated Windows environment and the exact candidate. Check launch, mode selection, affected workflows and any changed export or print output with fictional records. | Other platforms and equipment that were not exercised. |

Some integration suites start local database processes or native helpers. Inspect their prerequisites before running the entire suite. Leave live databases and shared services out of a test run.

## Reporting a result

Record the source revision, environment, command, result and any skipped checks. Keep the count of passed tests separate from the count selected. A run that collected zero matching tests needs investigation.

For a failure, include a minimal fictional input and the first differing value. For example, “Six seals are already allocated. The new result proposes buying six more.” Remove names, paths, screenshots and logs that expose site-specific information.
