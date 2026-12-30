# Windows identity fixtures

These fixtures cover how a Windows request is represented at the application boundary. The code here is separate from the ordinary [planning example](../../../docs/open-source/getting-started.md).

## What to check

- [Handler tests](ProbeHandler.Tests.cs) check accepted and refused responses. An unsuccessful request must leave protected response content unavailable.
- [Client wire tests](test_client_wire.py) compare JSON media types and bytes using ASCII and Unicode examples. The tests require Windows PowerShell and WinHTTP COM.
- [Client checks](Client.Tests.ps1) and [setup checks](Setup.Tests.ps1) cover the Windows-specific assumptions of these fixtures.

Use generated test identities and a disposable environment. Keep test configuration, host information and transcripts outside source control. If the required Windows components are missing, record the check as unavailable.

A local encoding test verifies the representation of a request. A native sign-in, an installed service and an application’s permission checks each require separate evidence. Do not run installation helpers as part of the source preview.
