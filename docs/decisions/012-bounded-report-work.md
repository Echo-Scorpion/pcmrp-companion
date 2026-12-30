# ADR 012 — Bounded report and document work

**Status** · Accepted for the service-backed report runtime.

## Decision

Report table calculation, document preparation and PDF generation share a queue with eight occupied slots and one active owned attempt. Each operation has a distinct request and result. The [work definitions](../../python/book_builder/service/report_work.py) and [job store](../../python/book_builder/service/report_jobs.py) share admission, claims, deadlines and reconciliation.

Separate queues would multiply the amount of work admitted. When a worker’s outcome is uncertain, keep its claim until reconciliation. A new request must not repeat the original operation just because a reply was lost.

## Preserve what the operator chose

A report calculation uses the source generation, policy and business date recorded at admission. A selection lists the canonical rows explicitly. An empty selection remains empty. Preparation retains the chosen content and warnings, and generation uses those inputs and the required acknowledgements.

A **Print Submission** has its own evidence. Generating a PDF, finishing a worker or receiving a submission acknowledgement each answers a different question. A print acknowledgement alone cannot establish physical output.

## Production books and idle workers

A book preparation may reuse an idle Inventory view when the request slot and matching view are immediately available. Otherwise it uses its dedicated calculation path. Both paths must agree on source, policy, date, allocation and selection. Report calculation stays separate from Inventory.

The [document standby worker](../../python/book_builder/service/document_standby.py) can accept one supported report operation or book preparation. Before work is assigned, an unavailable standby can be closed and replaced by an on-demand worker. After dispatch, an uncertain result belongs to that same attempt. The worker is single use. Book generation and individual work orders use on-demand workers.

Check [report jobs](../../python/pilot_tests/test_service_report_jobs.py), [standby behavior](../../python/pilot_tests/test_document_standby.py) and [lost-response replay](../../python/tests/test_report_preparation_replay.py). Preserve evidence of cleanup and completion across both execution paths.
