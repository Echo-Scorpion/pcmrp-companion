"""An idle Book process accepts exactly one real native preparation."""

import json
import os
import sys
import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_individual_document_inputs import retained  # noqa: F401

from book_builder.service.book_queries import BookSections
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.report_work import PrepareBook, ReportAttempt


@pytest.mark.skipif(os.name != "nt" or not HOST.is_file(), reason="Built Windows document host required")
@pytest.mark.parametrize("ready", [True, False], ids=["prestarted", "cold-fallback"])
def test_one_preparation_with_verified_originals_and_no_idle_job_receipt(retained, ready, monkeypatch):  # noqa: F811
    _, source, policy, library, workspace = retained
    command = PrepareBook(
        command_id=uuid4(),
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=date(2026, 11, 5),
        library={"resource_id": library.resource.resource_id, "generation_id": library.generation_id},
        sales_order=("SO1",),
        forced_work_order_part_numbers=("COMP",),
        sections=BookSections(checklist=False),
    )
    owner = DocumentExecution(HOST, Path(sys.executable), workspace, source_entry=ENTRY)
    owner.enable_document_standby()
    standby = owner._standby
    try:
        if ready:
            deadline = time.monotonic() + 45
            while not standby.ready():
                assert standby.process.poll() is None and time.monotonic() < deadline
                time.sleep(0.02)
            monkeypatch.setattr(owner, "launch_cold", lambda *_: pytest.fail("Started a second worker"))
        else:
            monkeypatch.setattr(standby, "ready", lambda: False)
        assert not list(workspace.rglob("process.json"))
        attempt = ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), datetime.now(UTC) + timedelta(seconds=120), command)
        result = owner.execute(attempt, source, policy, policy_revision=1, library=library)
        assert result["view"]["preparation_id"] == attempt.job_id.hex
        assert owner.cleanup_verified(attempt)
        assert list((owner.directory(attempt) / "capture/drawing_resources").glob("*.pdf"))
        proof = json.loads((owner.directory(attempt) / "process.json").read_bytes())
        assert proof["job_empty"] and proof["worker_resumed"] and not proof["forced_stop"]
        assert standby.process.poll() is not None and not standby.slot.exists()
        assert owner._standby is not standby
    finally:
        owner.close()
    assert not (workspace / ".standby").exists()
