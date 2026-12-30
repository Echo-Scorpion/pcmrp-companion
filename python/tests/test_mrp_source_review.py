"""Check the SO1 pilot plan and the PO guard without a database service or a writer."""

import json
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from tests.test_source_check import APP, observation
from tests.test_source_generation import INSTANCE, make_plan, prepare, source_files, write_table

from book_builder.service.purchase_dispatch import require_current_source
from book_builder.service.purchase_values import PurchaseConflict
from book_builder.service.source_check import read_source_check
from pcmrp.source_capture import CaptureError


def so1_balance(generation):
    """Rebuild the shared SO1 example from a fresh read-only lease."""
    manifest = generation.metadata()
    assert manifest["receipt"]["purchaseSourcePresent"]
    assert manifest["purchases"]["open"] == 1
    with generation.open_reader() as (reader, supply):
        assert reader.get_snapshot_time() == generation.captured_at
        (line,) = supply
        assert (line.part_number, line.quantity_received) == ("COMP", 2)
        component = make_plan(reader, supply).inventory().part("COMP")
        return component["open_purchase_supply"], component["to_make"]


def test_so1_reopens_with_purchase_supply_after_an_incomplete_refresh(tmp_path):
    inputs = source_files(tmp_path / "company")
    complete = prepare(tmp_path / "complete", inputs)
    # Demand of ten plus a deficit of two, less five still open on the PO.
    assert so1_balance(complete) == (5, 7)
    replacement = tmp_path / "replacement"
    next_inputs = source_files(replacement, ordered=11, aggregate_on_order=9)
    # Four files alone do not establish completeness. PURCHASE must be one of them.
    write_table(replacement, "INVOICE", "SONO C(20)", [])
    next_inputs["INVOICE.DBF"] = (replacement / "INVOICE.DBF").read_bytes()
    missing = {name: data for name, data in next_inputs.items() if name != "PURCHASE.DBF"}
    with pytest.raises(CaptureError, match="Required table"):
        prepare(tmp_path / "incomplete", missing, capture="b" * 32)
    assert so1_balance(complete) == (5, 7)
    retry = prepare(tmp_path / "retry", next_inputs, capture="c" * 32)
    assert so1_balance(retry) == (9, 3)
    assert so1_balance(complete) == (5, 7)
    assert {path.name: path.read_bytes() for path in (tmp_path / "company").iterdir()} == inputs


def test_a_failed_check_holds_only_new_commitments_until_the_same_source_is_verified(tmp_path):
    complete = prepare(tmp_path / "complete", source_files(tmp_path / "company"))
    source = UUID(INSTANCE)
    state = {"instance_id": APP, "source_instance_id": source, "active_generation": complete.generation_id, "cursor": 8}
    path = tmp_path / "source-check-status.json"
    now = datetime.now(UTC)
    record = observation() | {"sourceInstanceId": INSTANCE}
    success = record["lastSuccess"]
    success["generationId"] = complete.generation_id

    def check(minutes, *, failed=False):
        success["checkedAtUtc"] = (now - timedelta(minutes=minutes)).isoformat().replace("+00:00", "Z")
        record["failedAtUtc"] = now.isoformat().replace("+00:00", "Z") if failed else None
        path.write_text(json.dumps(record), encoding="utf-8")
        return read_source_check(path, APP, source, complete.generation_id, "8", now)

    def guard(action, operation):
        require_current_source(path, state, {"action": action, "intent": {"operation": operation}})

    def held():
        for operation in ("issue_po", "amend_po"):
            with pytest.raises(PurchaseConflict, match="source_unverified"):
                guard("issue", operation)
        guard("verify", "issue_po")
        guard("approve_issue", "cancel_po")
        guard("receive_po", "receive_po")

    held()  # No receipt yet.
    assert check(61).overdue
    held()
    failed = check(5, failed=True)
    assert failed.outcome == "failed" and failed.last_success_at == success["checkedAtUtc"]
    held()
    success["generationId"] = "0" * 64
    assert check(1).outcome == "unverified"
    held()
    success["generationId"] = complete.generation_id
    recovered = check(0)
    assert recovered.outcome == "unchanged" and not recovered.overdue
    guard("approve_issue", "issue_po")
    guard("issue", "amend_po")
