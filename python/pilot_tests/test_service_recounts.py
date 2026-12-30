"""Signed Companion reviews retain observations without affecting physical or planned stock."""

from datetime import date
from uuid import uuid4

import pytest
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_inventory_timeline import timeline_source
from pilot_tests.test_service_policy import ADMIN, OPERATOR, baseline, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pydantic import ValidationError

from book_builder.service.api import openapi
from book_builder.service.api_contract import ContextChanged
from book_builder.service.count_position import receipt_changes
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.recount_values import RecountCommand


def test_count_position_uses_real_captured_areas_and_narrow_receipt_totals(tmp_path):
    source = timeline_source(tmp_path, stores=-2, received=1)
    with LocalInventoryViews().open(source, baseline(), date(2026, 10, 8)) as view:
        current = view.read("count_position", {"part_number": "CLIP"})["result"]
    assert current["areas"]["STORES"] == "-2"
    assert current["areas"]["AREA7"] == "3"
    (line,) = current["receipts"]
    assert (line["po_number"], line["item_number"], line["unit"], line["ordered"], line["received"]) == (
        "000516", "0001", "EA", "2", "1",
    )
    assert current["history_complete"]
    updated = timeline_source(tmp_path, stores=0, received=2)
    with LocalInventoryViews().open(updated, baseline(), date(2026, 10, 8)) as view:
        after = view.read("count_position", {"part_number": "CLIP"})["result"]
        plan = view.read("detail", {"part_number": "CLIP"})["result"]
    assert receipt_changes(current, after) == (
        [{"po_number": "000516", "item_number": "0001", "unit": "EA", "change": "1"}],
        True,
    )
    assert after["areas"]["STORES"] == "0"
    assert plan["on_hand"] == 0 and plan["net_needed"] == 7


def test_receipt_quantities_require_same_unambiguous_line_and_units():
    line = {"po_number": "1", "item_number": "0001", "ordered": "8", "received": "0", "unit": "EA"}
    previous = {"history_complete": True, "receipts": [line]}
    for mismatch in (
        {"ordered": "5"},
        {"unit": "BOX"},
        {"item_number": "2"},
        {"supplier_id": "different vendor"},
        {"order_date": "2026-12-19"},
    ):
        current = {"history_complete": True, "receipts": [{**line, "received": "3", **mismatch}]}
        assert receipt_changes(previous, current) == ([], False)
    assert receipt_changes(previous, {"history_complete": False, "receipts": []}) == ([], False)


def test_recount_has_no_posting_or_negative_count_command():
    request = {
        "expected_context": {"actor_sid": OPERATOR.sid, "instance_id": str(uuid4())},
        "part_number": "CLIP",
        "generation_id": "a" * 64,
        "policy_revision": "1",
        "area": "STORES",
        "operation": "request",
        "reason": "possible_transfer",
    }
    RecountCommand(**request)
    observation = {**request, "operation": "observe", "reason": None, "quantity": "0", "case_id": "1"}
    for invalid in (
        {**request, "operation": "post"},
        {**request, "quantity": "1"},
        {**request, "area": "PAINT"},
        observation,
        {**observation, "expected_balance": "-2", "quantity": "-1"},
    ):
        with pytest.raises(ValidationError):
            RecountCommand(**invalid)
    RecountCommand(**observation, expected_balance="-2")


def test_only_recount_commands_require_a_durable_command_identity():
    paths = openapi()["paths"]
    for path, write in (("/inventory/recount", True), ("/inventory/count-reviews", False)):
        names = {field["name"] for field in paths[path]["post"]["parameters"]}
        assert ("X-PCMRP-Command-Id" in names) is write


def test_recount_requires_a_fresh_comparison_after_a_receipt_and_preserves_the_original(operations, signing_key, policies):  # noqa: F811
    _, sources, root, database = policies
    database.execute("UPDATE companion_service.principals SET purchasing=false WHERE sid=%s", (OPERATOR.sid,))
    before = call(operations, signing_key, "/inventory/query", {})[1]["generation_id"]
    first = timeline_source(root, stores=-2)
    sources.publish(first, expected_generation=before)
    owner = context(operations, sid=OPERATOR.sid)
    basis = {"expected_context": owner, "part_number": "CLIP", "generation_id": first.generation_id, "policy_revision": "1"}
    request = {**basis, "area": "STORES", "operation": "request", "reason": "unexpected_balance"}
    key = str(uuid4())

    def change(body, command_id):
        return call(operations, signing_key, "/inventory/recount", body, command_id=command_id, sid=OPERATOR.sid)

    status, opened = change(request, key)
    assert status == 200 and opened["status"] == "requested" and opened["context"] == owner
    assert change(request, key) == (status, opened)
    assert change({**request, "reason": "possible_transfer"}, key) == (409, {"error": "changed_command"})
    case = opened["case_id"]
    assert change(request, str(uuid4()))[0] == 409
    with pytest.raises(ContextChanged):
        call(operations, signing_key, "/inventory/recount", request, command_id=key)

    second = timeline_source(root, stores=0, received=2)
    sources.publish(second, expected_generation=first.generation_id)
    assert change(request, key) == (status, opened)
    count = {
        **basis,
        "area": "STORES",
        "operation": "observe",
        "quantity": "1.5",
        "case_id": case,
        "expected_balance": "-2",
    }
    assert change(count, str(uuid4())) == (409, {"error": "stale_inventory"})
    current = {**basis, "generation_id": second.generation_id}
    status, review = call(operations, signing_key, "/inventory/count-reviews", current, sid=OPERATOR.sid)
    assert status == 200 and review["context"] == owner
    item, = review["cases"]
    assert item["generation_id"] == first.generation_id and item["opening_balance"] == "-2"
    assert item["current_balance"] == "0" and item["case_id"] == case
    assert item["changed"] and item["observation"] is None
    assert {m["field"]: m["change"] for m in item["movements"]} == {"onhand": "2", "onorder": "-2"}
    assert not item["receipts"]  # This requester has no Purchasing grant.
    status, manager = call(operations, signing_key, "/inventory/count-reviews", {
        **current, "expected_context": context(operations, sid=ADMIN.sid),
    })
    assert status == 200
    receipt, = manager["cases"][0]["receipts"]
    assert (receipt["po_number"], receipt["item_number"], receipt["change"], receipt["unit"]) == (
        "000516", "0001", "2", "EA",
    )
    token = str(uuid4())
    assert change({**count, **current}, str(uuid4())) == (409, {"error": "stale_inventory"})
    revised = {**count, **current, "expected_balance": "0"}
    assert call(
        operations,
        signing_key,
        "/inventory/recount",
        {**revised, "expected_context": context(operations)},
        command_id=str(uuid4()),
    ) == (409, {"error": "count_unavailable"})
    status, counted = change(revised, token)
    assert status == 200 and counted["status"] == "observed" and counted["case_id"] == case
    assert change(revised, token) == (status, counted)
    assert change(revised, str(uuid4()))[0] == 409
    _, history = call(operations, signing_key, "/inventory/count-reviews", current, sid=OPERATOR.sid)
    record = history["cases"][0]["observation"]
    assert (record["quantity"], record["balance"], record["variance"]) == ("1.5", "0", "1.5")
    assert record["generation_id"] == second.generation_id
    _, after = call(operations, signing_key, "/inventory/detail", {"part_number": "CLIP"})
    assert after["generation_id"] == second.generation_id
    assert after["result"]["on_hand"] == 0 and after["result"]["net_needed"] == 7
