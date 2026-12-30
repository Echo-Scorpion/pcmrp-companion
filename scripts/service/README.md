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

## Prepare Windows fixtures

The [fixture project](../quality/native-fixtures.proj) includes the service, pilot and bridge project trees. The projects target .NET Framework 4.8.1. Use a Windows development machine with a compatible .NET SDK, MSBuild and the locked NuGet packages already available locally. Check the project paths carefully because two setup projects share a filename.

```powershell
python -B scripts/quality/serial_check.py native-fixtures
```

This [build preset](../quality/serial_check.py) uses Release mode, locked restore and an [offline NuGet configuration](../quality/native-offline.config). If a package is missing, prepare the normal approved cache. Keep the lockfiles and output layout intact. A successful compile only prepares the files for later tests.

Record the commit, Windows build, PowerShell edition, SDK, selected tests and any skipped cases. List sign-in, installed-worker behavior, recovery and equipment observations separately. Keep profiles, service identities, certificates, operational records and screenshots of site information outside the repository.
