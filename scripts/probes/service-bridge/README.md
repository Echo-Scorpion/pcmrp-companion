# Service bridge fixtures

The bridge carries identity and requests between a Windows host and a Python service. These fixtures test the contract at several boundaries so a transport failure can be distinguished from an application rejection.

## Read the tests in layers

| Boundary | Evidence to look for |
| --- | --- |
| [Admission](test_admission.py) | The service uses the verified actor. Repeated assertions are rejected and a new process uses a fresh audience. |
| [Python service](test_backend.py) | A valid request retains its identity, event delivery can make progress and cancellation or timeout releases owned work. |
| [Transport](test_transport.py) | The host and test service agree on identity, request bytes, response limits and error handling. |
| [Packaged worker](test_worker.py) | Source and packaged workers return comparable receipts for the same fixture. |

The admission state is bounded within one process. A restart changes the audience. Keep this behavior separate from the durable business identity used to reconcile a purchase or engineering change.

## Scope of a check

Start with synthetic actors and the [fixture support](fixture_support.py) in a disposable test workspace. Keep each attempt’s inputs and results separate. Use the platform-specific transport tests only in an isolated environment with their test prerequisites.

The host and client packaging scripts are separate from these checks. They are unnecessary for the [source preview](../../../docs/open-source/getting-started.md). A fixture result does not establish that a deployed host, employee account or workstation is configured correctly.
