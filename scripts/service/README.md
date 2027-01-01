# Windows service and offline checks

[Architecture](../../docs/open-source/architecture.md) · [Desktop configurations](../../apps/aerial-book-builder/README.md#identify-the-desktop-build) · [Bridge fixtures](../probes/service-bridge/README.md) · [Release checks](../../docs/open-source/releases.md)

Use this directory to trace which Windows process owns a request and how to verify a change with fictional data. The installation, enrollment, update and backup entry points are for configured machines. Leave them out of a source checkout test.

## Follow a request

The [service entry point](service/Program.cs) selects the Companion profile in the [shared Windows host](../probes/service-bridge/service/BridgeService.cs). The host and worker have separate responsibilities. For a request that reaches Python, follow the matching worker and its contract.

| Responsibility | Entry point | Follow through |
| --- | --- | --- |
| Manage the hosted service | [Service project](service/Pcmrp.CompanionService.csproj) | [Service definition](../probes/service-bridge/service/ServiceDefinition.cs) and [worker ownership](../probes/service-bridge/service/OwnedWorker.cs) |
| Handle service operations | [Python worker entry](worker_entry.py) | [Host worker](../../python/book_builder/service/host_worker.py) and [API contracts](../../contracts/README.md) |
| Prepare inventory views | [Inventory entry](inventory-worker/worker_entry.py) | [View worker](../../python/book_builder/service/view_worker.py) |
| Prepare library and document output | [Library entry](library-worker/worker_entry.py) and [document entry](document-worker/worker_entry.py) | [Library worker](../../python/book_builder/service/library_worker.py) and [document worker](../../python/book_builder/service/document_worker.py) |
| Run a local practice session | [Practice entry](practice_entry.py) | [Practice operator](../../python/book_builder/service/practice_operator.py) and [desktop launch](../../apps/aerial-book-builder/src-tauri/src/practice.rs) |

The Python application uses [its uv lockfile](../../python/uv.lock). The service packaging inputs have separate [runtime](requirements.lock) and [build](requirements-build.lock) locks. A passing test in the development environment does not establish that a frozen worker contains all required modules.

Use the [offline inventory check](GatewayContractInventory.Tests.ps1) with the reviewed Framework gateway DLL and its independent SHA-256. It checks each operation against the current API description and verifies that unsupported requests still fail. Its size limits apply to the complete offline description. They do not change request limits.

## Test receipt dates and recovery selection

Start in the repository root. The [queue test](ManagementBackupQueue.Tests.ps1) parses the selection functions and conditions from the scheduler. It supplies a simulated worker and temporary receipts. It checks pending order, completed receipts, the local capture day and the 15-minute delivery threshold.

In a PowerShell session, run the test file directly.

```powershell
./scripts/service/ManagementBackupQueue.Tests.ps1
```

Expect the [Windows test harness](test_backup_windows_recovery.py) success line about ordered publication, namespace isolation and base-only selection. The fixture also checks capture dates and overdue delivery.

A receipt can arrive after midnight for a capture made the day before. Use the capture's **local date** for the nightly decision. Compare elapsed delivery time using the **instant** stored in the receipt. PowerShell can return an ISO string or a typed date when reading JSON. Converting a UTC date back to text without its offset can shift both checks.

For recovery selection, use Python 3.13 and uv. The receipt-page tests also need `powershell.exe` or `pwsh` on the path. Without a shell those cases skip.

```sh
uv run --locked --project python --extra pilot --extra dev --group dev python -m pytest -q scripts/service/test_management_recovery.py scripts/service/test_management_receipt_pages.py
```

The [selection tests](test_management_recovery.py) use fictional backup metadata. They exercise coverage by write-ahead log segments and application layers, including duplicate or incomplete input. The [page tests](test_management_receipt_pages.py) read generated files in a temporary directory. Neither performs a backup, upload or restore. A restore rehearsal requires its own authorized environment and independently checked results.

## Recover the service and data together

An earlier reader can reopen a declined revision even when the backup restores every row. Never point an earlier service at an upgraded database to check whether it works.

1. Pause writes. Record the reviewed source and destination manifest hashes independently. Verify the matching backup, files, database, permissions and source generation before migration. Keep both original and restored copies private.
2. With the service stopped, use [read_image](recovery_pair.py) on dedicated connections to record the original and the verified migrated state. Check the expected schema changes and preserved business values independently before admitting work. Keep the fence in place until that comparison passes.
3. At recovery, stop writers again and capture the latest state. Restore into a separate isolated location, verify the physical backup, logs and external files, then capture the restored state before starting a reader.
4. Pass the four images to `select_reader`. Match its result to the actual, independently verified package before startup. An unchanged business state permits the original package with the matching original image. After later changes, use the compatible service with the verified later image. A missing observation, unexpected change or exception holds the switch. Keep the original data and every later write for reconciliation.
5. Reopen saved work on the selected version. Verify which revisions are active, the approval queue, declined decisions and reasons, command retries, access, settings and original document bytes. A mismatch keeps writes and distribution paused.

The selector compares application tables and identities. It cannot prove a stopped writer, validate a migration, read external files or grant authorization. The existing [backup selector](management_recovery.py) determines which archive chain can be replayed. Test the two decisions with `python -m pytest -q scripts/service/test_recovery_pair.py scripts/service/test_management_recovery.py`.

## Prepare Windows fixtures

The [fixture project](../quality/native-fixtures.proj) includes the service, pilot and bridge project trees. The projects target .NET Framework 4.8.1. Use a Windows development machine with a compatible .NET SDK, MSBuild and the locked NuGet packages already available locally. Check the project paths carefully because two setup projects share a filename.

```powershell
python -B scripts/quality/serial_check.py native-fixtures
```

This [build preset](../quality/serial_check.py) uses Release mode, locked restore and an [offline NuGet configuration](../quality/native-offline.config). If a package is missing, prepare the normal approved cache. Keep the lockfiles and output layout intact. A successful compile only prepares the files for later tests.

Record the commit, Windows build, PowerShell edition, SDK, selected tests and any skipped cases. List sign-in, installed-worker behavior, recovery and equipment observations separately. Keep profiles, service identities, certificates, operational records and screenshots of site information outside the repository.
