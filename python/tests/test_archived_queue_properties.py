"""Pinned, offline examples for the work-order, packet identity and report fixes."""

import sqlite3
from contextlib import closing
from types import SimpleNamespace
from uuid import uuid4

import pytest

from tests.retired_function import retired_functions, retired_model

REPORTS = "787b61121763eb5c42b76cacde74df4255ea0514"
QUEUE = "e3472bb522c7e11dde4138495bf96cd50cb505f3"
PACKET = "0663ad77308e8383be5618e33dac37f81546ab40"


@pytest.fixture
def memory():
    # The retired adapters close every connection. Hold the in-memory database
    # alive for this test while they exercise their real commit boundaries.
    uri = f"file:archived-{uuid4().hex}?mode=memory&cache=shared"

    def connect(name):
        assert name == "example"
        return sqlite3.connect(uri, uri=True)

    with closing(connect("example")):
        yield SimpleNamespace(connect=connect, Row=sqlite3.Row, Connection=sqlite3.Connection)


def test_a_disabled_schedule_cannot_append_a_run_and_a_bad_destination_cannot_create_one(memory):
    reports = retired_model(REPORTS, "report_scheduling", imports={"sqlite3": memory})
    sample = {"template_ref": "inventory_report", "frequency": "weekly", "owner": "Example"}
    for dest in (None, "none", {}, {"target": "local"}, {"type": "example"}):
        failure = reports.create_report_schedule(dict(sample, destinations=[dest]), "example")
        assert failure["code"] == "VALIDATION_ERROR"
    valid = dict(sample, destinations=[{"type": "example", "target": "local"}])
    created = reports.create_report_schedule(valid, "example")
    key = {"schedule_id": created["schedule_id"]}
    # Synthetic report metadata only. No mail, file or printing transport.
    first = reports.execute_report_run(dict(key, simulate_failure="offline"), "example")
    assert first["outcome"] == "failed"
    second = reports.execute_report_run(key, "example")
    assert second["outcome"] == "success"
    assert reports.deactivate_report_schedule(key, "example")["deactivated"]
    for _ in range(2):
        refused = reports.execute_report_run(key, "example")
        assert refused["outcome"] == "failed" and "deactivated" in refused["error"]
    history = reports.get_report_run_history(key, "example")
    assert len(history["runs"]) == 2
    assert {r["run_id"] for r in history["runs"]} == {first["run_id"], second["run_id"]}


def _queue(memory):
    ledger = retired_model(QUEUE, "work_order_db", imports={"sqlite3": memory})
    api = retired_model(QUEUE, "work_order_queue", imports={"sqlite3": memory, "book_builder.work_order_db": ledger})
    return ledger, api


def test_old_work_order_edits_reject_overruns_without_changing_the_queue_or_logging_duplicates(memory):
    ledger, api = _queue(memory)
    request = {"action": "add_item", "items": []}
    assert "error" in api.update_work_order_queue(request, "example")
    for maximum in (0, 1, 9):
        number = f"order-{maximum}"
        line = {"work_order_id": number, "qty_requested": maximum}
        request["items"] = [line, line]
        assert api.update_work_order_queue(request, "example")["added"] == [number]
        assert not api.update_work_order_queue(request, "example")["added"]
        total = 1
        for target in (-1, 0, maximum, maximum + 1, 2 * maximum + 2):
            before = api.get_work_order_queue("example")
            update = {"action": "update_qty", "work_order_id": number, "qty_queued": target}
            outcome = api.update_work_order_queue(update, "example")
            after = api.get_work_order_queue("example")
            if 0 <= target <= maximum:
                assert "error" not in outcome
                (matched,) = [r for r in after["items"] if r["work_order_id"] == number]
                assert matched["qty_queued"] == target
                total += 1
            else:
                assert "error" in outcome and after == before
            assert len(ledger.get_audit_events("example", work_order_id=number)) == total


def test_the_old_overrun_guard_covered_edits_but_not_initial_entry(memory):
    _, api = _queue(memory)
    item = {"work_order_id": "A", "qty_queued": 3, "qty_requested": 2}
    api.update_work_order_queue({"action": "add_item", "items": [item]}, "example")
    (added,) = api.get_work_order_queue("example")["items"]
    assert added["qty_queued"] > added["qty_requested"]
    assert "error" in api.update_work_order_queue(dict(item, action="update_qty"), "example")


def test_an_explicit_empty_packet_index_never_reads_the_global_copy():
    # Select only the lookup. The old assembly writer never runs.
    identity = retired_functions(
        PACKET, "python/book_builder/packet_assembly.py", "get_packet_identity"
    ).get_packet_identity
    identity.__globals__["_identity_store"] = {"P": {"version": 1}}
    assert identity({})["code"] == "VALIDATION_ERROR"
    request = {"packet_id": "P"}
    assert identity(request) == {"version": 1}
    for local in ({}, {"Q": {"version": 3}}):
        assert identity(request, identity_store=local)["code"] == "NOT_FOUND"
    scoped = {"P": {"version": 2}}
    item = identity(request, identity_store=scoped)
    item["version"] = 9
    assert identity(request, identity_store=scoped) == {"version": 2}
    assert identity(request) == {"version": 1}
