"""Public, signed Companion requests. Every record belongs to an owned synthetic database."""

import base64
import io
from uuid import uuid4

import pytest
from PIL import Image

from book_builder.bridge_assertions import Rejected
from book_builder.service.lean_values import scan_grid
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import CARD, lean, publish  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import orders  # noqa: F401
from pilot_tests.test_purchase_split_promises import acknowledge, issued_ten, promise, receive  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401

KEY = {"key": CARD["card_id"], "version": "1"}
BUY = {
    "email": "supply@example.invalid",
    "cc": ["desk@example.invalid"],
    "bcc": ["manager@example.invalid"],
    "links": ["https://vendor.invalid/clip", "https://backup.invalid/clip"],
    "price": "12.50",
    "carriage": "2.00",
    "currency": "USD",
}


def change(version="0", **values):
    return {"card": CARD | values, "expected_version": version}


def photo():
    raw = io.BytesIO()
    Image.new("RGB", (72, 52), "#d58121").save(raw, "JPEG")
    return {"mime": "image/jpeg", "data": base64.b64encode(raw.getvalue()).decode(), "alt": "Orange test clip"}


def test_card_designer_print_codes_and_supplier_terms_stay_with_their_version(lean):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    enable("procedures")
    publish(call)
    design = {
        "tags": ["Assembly", "Bay 4"],
        "template": "write_on",
        "color": "blue",
        "barcode": "CLIP-24",
        "item_code": "S-52",
        "qr_target": "supplier",
        "headings": {"trigger": "Pull at", "refill": "Bring"},
    }
    row = change(design=design, supplier=BUY, photo=photo(), procedure_id="INS-10")
    with pytest.raises(Forbidden):
        call("save-cards", OTHER, rows=[row])
    assert call("save-cards", rows=[row], note="Install station 4")[0] == 200
    (item,) = call("cards", tag="BAY 4", search="S-52")[1]["items"]
    assert item["card"]["photo"] == photo()
    assert item["card"]["supplier"]["bcc"] == BUY["bcc"]
    assert item["grid"] == list(scan_grid("KB/BIN-A/1"))
    assert item["procedure_grid"] == list(scan_grid("KB/BIN-A/1/SOP"))
    assert item["supplier_grid"] == list(scan_grid("KB/BIN-A/1/SUPPLIER"))
    assert not call("cards", tag="bay")[1]["items"]
    for sid in [OTHER, OPERATOR.sid]:
        public = call("cards", sid, card_ids=["BIN-A"])[1]
        assert public["items"][0]["has_supplier"]
        assert "example.invalid" not in str(public) and "12.50" not in str(public)
        assert "vendor.invalid" not in str(public)
    with pytest.raises(Forbidden):
        call("save-cards", OTHER, rows=[change("1")])
    assert call("save-cards", rows=[change("1", bin="New shelf")], note="Moved")[0] == 200
    history = call("kanban-desk", view="history", card_id="BIN-A")[1]["versions"]
    assert [entry["version"] for entry in history] == ["2", "1"]
    assert history[1]["author_name"] == "River" and history[1]["note"] == "Install station 4"
    assert history[1]["card"]["supplier"]["price"] == "12.50"
    assert history[1]["card"]["photo"] == photo()
    assert "vendor.invalid" not in str(call("kanban-desk", OTHER, view="history", card_id="BIN-A"))
    with pytest.raises(Forbidden):
        call("kanban-desk", OPERATOR.sid, view="history", card_id="BIN-A")
    for invalid in [
        change(supplier=BUY | {"links": ["file:///private"]}),
        change(supplier=BUY | {"links": ["https://login@other.invalid"]}),
        change(supplier=BUY | {"email": "bad@address.invalid\r\nBcc:evil@host.invalid"}),
        change(supplier=BUY | {"cc": ["not email"]}),
        change(supplier=BUY, source_kind="move"),
        change(design={"qr_target": "procedure"}),
        change(design={"qr_target": "supplier"}),
        change(design={"tags": ["Bay", "bay"]}),
        change(design={"barcode": "UNREADABLE*"}),
        change(supplier=BUY | {"price": "-1"}),
    ]:
        with pytest.raises(Rejected):
            call("save-cards", rows=[invalid])


def test_optional_independent_review_keeps_the_floor_on_the_last_release(lean):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    assert call("save-cards", rows=[change()])[0] == 200
    policy = {"expected_revision": "0", "policy": {"approval_required": True}}
    with pytest.raises(Forbidden):
        call("kanban-settings", OTHER, **policy)
    assert call("kanban-settings", **policy)[1]["revision"] == "1"
    assert call("kanban-settings", **policy)[0] == 409
    rows = [change("1", refill="60")]
    assert call("save-cards", rows=rows)[0] == 409
    key = str(uuid4())
    proposal = dict(rows=rows, note="Use a full case", expected_policy="1", command=key)
    result = call("save-cards", OTHER, **proposal)
    assert result[1]["outcome"] == "kanban_submitted"
    assert call("save-cards", OTHER, **proposal) == result
    assert call("save-cards", OTHER, **(proposal | {"command": None}))[0] == 409
    assert call("cards", OPERATOR.sid)[1]["items"][0]["card"]["refill"] == "40"
    with pytest.raises(Forbidden):
        call("kanban-desk", OPERATOR.sid, view="pending")
    (entry,) = call("kanban-desk", view="pending")[1]["submissions"]
    assert entry["card"]["refill"] == "60" and entry["previous"]["refill"] == "40"
    review = {"submission": entry["submission"], "decision": "approve", "note": "Counted pack"}
    assert call("kanban-review", OTHER, **review)[0] == 409
    with pytest.raises(Forbidden):
        call("kanban-review", OPERATOR.sid, **review)
    request = dict(card_id="BIN-A", version="1", action="request", expected_event="0")
    assert call("refill", OPERATOR.sid, **request)[0] == 200
    assert call("kanban-review", **review) == (409, {"error": "lean_open_pull"})
    assert call("refill", **(request | {"action": "cancel", "expected_event": "1", "reason": "Wrong bin"}))[0] == 200
    assert call("kanban-review", **review)[1]["outcome"] == "kanban_approved"
    assert call("kanban-review", **review)[0] == 409
    assert not call("kanban-desk", view="pending")[1]["submissions"]
    assert call("refill", **request)[0] == 409
    record = call("kanban-desk", view="history", card_id="BIN-A")[1]["versions"][0]
    assert record["author"] == OTHER and record["reviewer"] == ADMIN.sid
    assert record["author_name"] == "Employee" and record["reviewer_name"] == "River"
    assert record["review_note"] == "Counted pack" and record["note"] == "Use a full case"
    assert call("cards", OPERATOR.sid)[1]["items"][0]["version"] == "2"
    for decision in ("return", "withdraw"):
        assert call("save-cards", OTHER, rows=[change(card_id="C")], note="New", expected_policy="1")[0] == 200
        assert call("cards", OPERATOR.sid, card_ids=["C"])[1]["items"] == []
        (entry,) = call("kanban-desk", view="pending")[1]["submissions"]
        action = {"submission": entry["submission"], "decision": decision, "note": "Wrong supplier"}
        assert call("kanban-review", ADMIN.sid if decision == "return" else OTHER, **action)[0] == 200
        assert not call("kanban-desk", view="pending")[1]["submissions"]
    events = call("kanban-desk", view="reviewed")[1]["submissions"]
    assert [e["decision"] for e in events] == ["withdraw", "return", "approve"]


def test_card_tags_and_worker_rights_apply_to_scans_commands_and_retries(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    assert call("save-cards", rows=[change(design={"tags": ["Bay 4"]}), change(card_id="FREE")])[0] == 200
    request = dict(card_id="BIN-A", version="1", action="request", expected_event="0", command=str(uuid4()))
    assert call("refill", OPERATOR.sid, **request)[0] == 200
    policy = dict(private_tags=["BAY 4"], operator_actions="view", headings={"trigger": "At", "refill": "Fill"})
    call("kanban-settings", expected_revision="0", policy=policy)
    visible = call("cards", OPERATOR.sid)[1]
    assert not visible["access"]["can_request"] and not visible["access"]["can_confirm"]
    assert "BIN-A" not in str(visible) and "Bay 4" not in str(visible)
    assert not call("cards", OPERATOR.sid, card_ids=["BIN-A"])[1]["items"]
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, **request)
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, **(request | {"card_id": "FREE"}))
    call("kanban-settings", expected_revision="1", policy={"operator_actions": "request"})
    assert call("refill", OPERATOR.sid, **request)[0] == 200
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, card_id="BIN-A", version="1", action="refill", expected_event="1")
    assert call("refill", card_id="BIN-A", version="1", action="refill", expected_event="1")[0] == 200


def test_versioned_print_queue_records_reprints_without_claiming_a_dialog_printed(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    call("save-cards", rows=[change(), change(card_id="B")])
    cards = [KEY, KEY | {"key": "B"}]
    with pytest.raises(Forbidden):
        call("confirm-labels", OPERATOR.sid, cards=cards, action="queue")
    assert call("confirm-labels", cards=cards, action="queue")[1]["outcome"] == "kanban_queued"
    assert len(call("cards", label_status="queued")[1]["items"]) == 2
    assert call("confirm-labels", cards=[KEY], action="printed", size="a6", layout="both")[0] == 200
    assert call("cards", label_status="printed")[1]["items"][0]["needs_label"]
    assert call("confirm-labels", cards=[KEY])[1]["outcome"] == "labels_confirmed"
    assert not call("cards", card_ids=["BIN-A"])[1]["items"][0]["needs_label"]
    assert call("confirm-labels", cards=[KEY], action="queue")[0] == 200
    assert len(call("cards", show="reprint")[1]["items"]) == 2
    assert call("confirm-labels", cards=[KEY], action="unqueue")[0] == 200
    assert not call("cards", card_ids=["BIN-A"])[1]["items"][0]["needs_label"]
    assert call("save-cards", rows=[change("1", area="Bay 8")])[0] == 200
    assert call("confirm-labels", cards=cards, action="printed")[0] == 409
    assert len(call("cards", label_status="queued")[1]["items"]) == 1
    history = call("kanban-desk", view="history", card_id="BIN-A")[1]["prints"]
    assert [row["action"] for row in history] == ["unqueue", "queue", "place", "printed", "queue"]
    assert history[3]["size"] == "a6" and history[3]["actor_name"] == "River"


def test_bulk_edit_is_atomic_version_checked_and_keeps_existing_photos(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    call("save-cards", rows=[change(photo=photo()), change(card_id="B", photo=photo())])
    patch = {"source": "Bay Hardware", "refill": "80", "tags": ["Zone 7"], "color": "green"}
    cards = [KEY, KEY | {"key": "B"}]
    with pytest.raises(Forbidden):
        call("kanban-bulk", OPERATOR.sid, cards=cards, patch=patch, note="Change to 2 boxes")
    call("refill", card_id="B", version="1", action="request", expected_event="0")
    assert call("kanban-bulk", cards=cards, patch=patch, note="Adjust pack")[0] == 409
    assert {row["version"] for row in call("cards")[1]["items"]} == {"1"}
    call("refill", card_id="B", version="1", action="refill", expected_event="1")
    result = call("kanban-bulk", cards=cards, patch=patch, note="Adjust pack")
    assert result[0] == 200
    assert call("kanban-bulk", cards=cards, patch=patch, note="Stale")[0] == 409
    for row in call("cards", tag="zone 7", source_kind="buy")[1]["items"]:
        assert row["version"] == "2" and row["card"]["photo"] == photo()
        assert row["card"]["refill"] == "80" and row["card"]["source"] == "Bay Hardware"
    assert len(call("cards", search="zone 7")[1]["items"]) == 2
    assert not call("cards", source_kind="make")[1]["items"]


def test_issued_line_is_checked_at_link_and_never_doubles_a_purchase_or_changes_stock(
    lean,  # noqa: F811
    issued_ten,  # noqa: F811
    orders,  # noqa: F811
    delivery,  # noqa: F811
    users,  # noqa: F811
):
    issued, _ = issued_ten
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    send, _, _ = users
    before = send("/inventory/query", body={"search": "COMP"})[1]["result"]
    cards = [change(part_number="007", refill="10"), change(part_number="007", card_id="B", bin="Shelf")]
    assert call("save-cards", rows=cards)[0] == 200
    query = dict(view="supply", card_id="BIN-A", version="1")
    with pytest.raises(Forbidden):
        call("kanban-desk", OTHER, **query)
    (line,) = call("kanban-desk", **query)[1]["supply"]
    assert line["open_quantity"] == "10" and line["expected_date"] == "2090-01-04"
    assert line["po_number"] == issued["po_number"] and line["line_number"] == 1
    key = {field: line[field] for field in ("order_id", "revision", "line_id")}
    for name in ("BIN-A", "B"):
        assert call("refill", OPERATOR.sid, card_id=name, version="1", expected_event="0", action="request")[0] == 200
    link = dict(card_id="BIN-A", version="1", expected_event="1", action="reorder", line=key)
    with pytest.raises(Forbidden):
        call("refill", OTHER, **link)
    changed = orders("command", acknowledge(issued, promise(issued)))[1]["order"]
    assert call("refill", **link) == (409, {"error": "kanban_supply"})
    key["revision"] = changed["revision"]
    assert call("refill", **link)[1]["outcome"] == "reordered"
    manual = dict(card_id="BIN-A", version="1", expected_event="2", action="update_supply", reference="Typed PO")
    assert call("refill", **manual) == (409, {"error": "kanban_supply"})
    assert call("refill", **(link | {"card_id": "B"})) == (409, {"error": "kanban_assigned"})
    assert call("kanban-desk", **query)[1]["supply"][0]["linked_card"] == "BIN-A"
    card = call("cards", card_ids=["BIN-A"])[1]["items"][0]
    assert card["refill"]["line"]["split"] and card["refill"]["line"]["open_quantity"] == "10"
    assert issued["po_number"] not in str(call("cards", OPERATOR.sid, card_ids=["BIN-A"])[1])
    assert send("/inventory/query", body={"search": "COMP"})[1]["result"] == before
    assert [row["operation"] for row in delivery.applied] == ["issue_po"]
    partial = orders("command", receive(changed, "3"))[1]["order"]
    assert call("kanban-desk", **query)[1]["supply"][0]["open_quantity"] == "7"
    assert call("refill", **(link | {"action": "update_supply", "expected_event": "2"}))[0] == 409
    key["revision"] = partial["revision"]
    assert call("refill", **(link | {"action": "update_supply", "expected_event": "2"}))[0] == 200
    assert call("refill", OPERATOR.sid, card_id="BIN-A", version="1", expected_event="3", action="refill")[0] == 200
    rows = call("cards", card_ids=["BIN-A"])[1]["history"]
    assert [row["refill"]["line"]["open_quantity"] for row in rows[:3]] == ["7", "7", "10"]
    assert [row["operation"] for row in delivery.applied] == ["issue_po", "receive_po"]


def test_partial_paired_bin_keeps_one_request_rechecks_permission_and_fences_the_same_event(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    assert call("save-cards", rows=[change(refill="20", order_quantity="2", order_unit="BOX")])[0] == 200
    key = dict(card_id="BIN-A", version="1")
    start = dict(**key, expected_event="0", action="request")
    request = call("refill", OPERATOR.sid, **start)[1]
    command = str(uuid4())
    placed = dict(**key, expected_event="1", action="refill", placed_quantity="12", stock_unit="EA")
    first = call("refill", OPERATOR.sid, command=command, **placed)
    assert first[0] == 200 and first[1]["outcome"] == "partly_refilled" and first[1]["revision"] == "2"
    assert first[1]["reference"] == request["reference"] == "BIN-A/1/1"
    assert call("refill", OPERATOR.sid, command=command, **placed) == first
    assert call("refill", OPERATOR.sid, command=command, **(placed | {"placed_quantity": "4"})) == (
        409,
        {"error": "changed_command"},
    )
    assert call("refill", **placed) == (409, {"error": "stale_lean"})
    assert call("refill", **start)[1]["outcome"] == "existing"
    pending = call("cards", OPERATOR.sid, show="open", signal="partial", card_ids=["BIN-A"])[1]
    assert pending["total"] == 1
    (item,) = pending["items"]
    assert (item["card"]["bin"], item["card"]["second_bin"]) == ("L", "R")
    assert item["refill"]["state"] == "requested" and item["refill"]["remaining_quantity"] == "8"
    assert item["refill"]["placed_total"] == "12" and item["refill"]["requested_quantity"] == "20"
    assert item["refill"]["stock_unit"] == "EA" and item["requested_at"] == pending["history"][-1]["recorded_at"]
    assert len(pending["history"]) == 2 and not pending["history"][0].get("recorded_by")
    assert call("save-cards", rows=[change("1")]) == (409, {"error": "lean_open_pull"})
    finish = placed | {"expected_event": "2", "placed_quantity": "8"}
    for bad in [{"placed_quantity": "8.001"}, {"stock_unit": "BOX"}]:
        assert call("refill", OPERATOR.sid, **(finish | bad)) == (409, {"error": "kanban_quantity"})
    assert call("kanban-settings", expected_revision="0", policy={"operator_actions": "request"})[0] == 200
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, command=command, **placed)
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, **finish)
    assert call("refill", **finish)[1]["outcome"] == "refilled"
    assert not call("cards", signal="partial")[1]["items"] and not call("cards", show="open")[1]["items"]
    assert call("refill", **finish) == (409, {"error": "stale_lean"})
    assert call("save-cards", rows=[change("1", refill="30")])[0] == 200
    history = call("cards", card_ids=["BIN-A"])[1]["history"]
    assert [(e["refill"].get("placed_quantity"), e["refill"]["remaining_quantity"]) for e in history] == [
        ("8", "0"),
        ("12", "8"),
        (None, "20"),
    ]
    assert history[1]["recorded_by"] == OPERATOR.sid and history[0]["recorded_by"] == ADMIN.sid
    assert all(event["version"] == "1" and event["refill"]["request"] == "1" for event in history)


def test_purchase_receipt_and_physical_placement_keep_link_unique(lean, issued_ten, orders, delivery, users):  # noqa: F811
    issued, _ = issued_ten
    call, enable = lean
    enable("kanban")
    send, _, _ = users
    assert (
        call(
            "save-cards",
            rows=[change(part_number="007", refill="10"), change(part_number="007", card_id="B", bin="Shelf")],
        )[0]
        == 200
    )
    query = dict(view="supply", card_id="BIN-A", version="1")
    (line,) = call("kanban-desk", **query)[1]["supply"]
    key = {field: line[field] for field in ("order_id", "revision", "line_id")}
    for card_id in ("BIN-A", "B"):
        assert call("refill", card_id=card_id, version="1", expected_event="0", action="request")[0] == 200
    link = dict(card_id="BIN-A", version="1", expected_event="1", action="reorder", line=key)
    assert call("refill", **link)[0] == 200
    received = orders("command", receive(issued, "3"))[1]["order"]
    assert call("cards", card_ids=["BIN-A"])[1]["items"][0]["refill"]["remaining_quantity"] == "10"
    before = send("/inventory/query", body={"search": "COMP"})[1]["result"]
    placement = dict(
        card_id="BIN-A", version="1", expected_event="2", action="refill", stock_unit="EA", placed_quantity="3"
    )
    assert call("refill", OPERATOR.sid, **placement)[1]["outcome"] == "partly_refilled"
    (live,) = call("kanban-desk", **query)[1]["supply"]
    assert live["open_quantity"] == "7" and live["linked_card"] == "BIN-A"
    key["revision"] = received["revision"]
    assert call("refill", **(link | {"card_id": "B"})) == (409, {"error": "kanban_assigned"})
    assert call("refill", **(link | {"action": "update_supply", "expected_event": "3"}))[0] == 200
    pending = call("cards", card_ids=["BIN-A"], signal="partial")[1]
    event = pending["items"][0]["refill"]
    assert event["state"] == "reordered" and event["remaining_quantity"] == "7"
    assert event["line"]["open_quantity"] == "7" and event["placed_total"] == "3" and not event.get("placed_quantity")
    assert pending["history"][1]["refill"]["line"]["open_quantity"] == "10"
    public = call("cards", OPERATOR.sid, card_ids=["BIN-A"])[1]
    assert public["items"][0]["refill"]["remaining_quantity"] == "7" and issued["po_number"] not in str(public)
    assert (
        call("refill", OPERATOR.sid, card_id="BIN-A", version="1", expected_event="4", action="refill")[1]["outcome"]
        == "refilled"
    )
    final = call("cards", card_ids=["BIN-A"])[1]["items"][0]["refill"]
    assert final["placed_quantity"] == "7" and final["placed_total"] == "10" and final["remaining_quantity"] == "0"
    assert send("/inventory/query", body={"search": "COMP"})[1]["result"] == before
    assert [row["operation"] for row in delivery.applied] == ["issue_po", "receive_po"]


def test_print_receipts_check_the_whole_selection_and_restore_the_previous_state(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    call("save-cards", rows=[change(), change(card_id="B")])
    second = KEY | {"key": "B"}
    call("confirm-labels", cards=[second], action="queue", expected_prints=["0"])
    result = call(
        "confirm-labels", cards=[KEY, second], action="printed", size="a6", layout="both", expected_prints=["0", "0"]
    )
    assert result == (409, {"error": "stale_lean"})
    assert [item["card"]["card_id"] for item in call("cards", label_status="due")[1]["items"]] == ["BIN-A"]
    assert not call("kanban-desk", view="history", card_id="BIN-A")[1]["prints"]
    queued = call("cards", label_status="queued")[1]["items"]
    call("confirm-labels", cards=[second], action="unqueue", expected_prints=[queued[0]["print_id"]])
    assert call("cards", label_status="due")[1]["total"] == 2
    with pytest.raises(Rejected):
        call("confirm-labels", cards=[KEY, second], action="queue", expected_prints=["0"])


def test_bulk_supplier_changes_cannot_repurpose_old_contacts_or_mix_stock_units(lean):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    design = {"qr_target": "supplier", "item_code": "OLD-23"}
    rows = [change(supplier=BUY, design=design), change(card_id="B", stock_unit="KG")]
    assert call("save-cards", rows=rows)[0] == 200
    targets = [KEY, KEY | {"key": "B"}]
    assert call("kanban-bulk", cards=targets, patch={"refill": "25"}, note="One value") == (
        409,
        {"error": "kanban_patch"},
    )
    with pytest.raises(Forbidden):
        call("kanban-bulk", OTHER, cards=[KEY], patch={"source": "New buyer"}, note="Change supplier")
    with pytest.raises(Rejected):
        call("kanban-bulk", cards=[KEY], patch={"clear_supplier": True, "supplier": BUY}, note="Invalid terms")
    assert call("kanban-bulk", cards=[KEY], patch={"source": "New buyer"}, note="Supplier changed")[0] == 200
    (released,) = call("cards", card_ids=["BIN-A"])[1]["items"]
    assert released["version"] == "2" and not released["has_supplier"] and not released["supplier_grid"]
    assert not released["card"]["design"]["item_code"] and released["card"]["design"]["qr_target"] == "refill"
    assert "example.invalid" not in str(released)
    updated = {"source": "Replacement", "supplier": {"email": "other@example.invalid"}, "qr_target": "supplier"}
    assert call("kanban-bulk", cards=[KEY | {"version": "2"}], patch=updated, note="Review new details")[0] == 200
    (released,) = call("cards", card_ids=["BIN-A"])[1]["items"]
    assert released["supplier_grid"] and released["card"]["supplier"]["email"] == "other@example.invalid"
    assert not released["card"]["supplier"]["price"] and not released["card"]["supplier"]["links"]
    assert (
        call("kanban-bulk", cards=[KEY | {"version": "3"}], patch={"clear_supplier": True}, note="Remove details")[0]
        == 200
    )
    assert not call("cards", card_ids=["BIN-A"])[1]["items"][0]["has_supplier"]


def test_published_heading_snapshots_and_private_tags_survive_paging_and_new_defaults(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    labels = {"trigger": "Pull at", "refill": "Send", "source": "Get from", "purchase": "Buy"}
    assert call("kanban-settings", expected_revision="0", policy={"headings": labels})[0] == 200
    rows = [
        change(card_id=f"K-{i:03d}", bin=f"Shelf {i}", design={"tags": ["Left" if i % 2 else "Right", "Cart"]})
        for i in range(45)
    ]
    assert call("save-cards", rows=rows, expected_policy="1")[0] == 200
    first = call("cards", tag="Cart", group_by="tag", summary_only=True)[1]
    assert first["total"] == 45 and first["next_offset"] == 20
    assert first["items"][0]["card"]["design"]["headings"] == labels and not first["items"][0]["grid"]
    assert call("kanban-settings", expected_revision="1", policy={"private_tags": ["LEFT"]})[0] == 200
    assert call("save-cards", rows=[change()], expected_policy="1") == (409, {"error": "kanban_policy"})
    assert call("save-cards", rows=[change()], expected_policy="2")[0] == 200
    assert (
        call("cards", card_ids=["BIN-A"])[1]["items"][0]["card"]["design"]["headings"]["trigger"]
        == "When this many remain"
    )
    for offset, count in [(0, 20), (20, 3)]:
        page = call("cards", OPERATOR.sid, tag="Cart", group_by="area", offset=offset, summary_only=True)[1]
        assert len(page["items"]) == count and page["total"] == 23
        assert all(row["card"]["design"]["headings"] == labels for row in page["items"])
        assert all("Left" not in str(row) for row in page["items"])
    assert call("cards", OPERATOR.sid, search="K-001")[1]["total"] == 0
    assert call("cards", OPERATOR.sid, tag="left")[1]["total"] == 0
    assert not call("cards", OPERATOR.sid, card_ids=["K-001"])[1]["items"]


def test_history_pages_include_every_refill_and_print_without_reordering(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    call("save-cards", rows=[change()])
    for index in range(11):
        for i, action in enumerate(("request", "refill")):
            assert (
                call("refill", card_id="BIN-A", version="1", action=action, expected_event=str(2 * index + i))[0] == 200
            )
        assert call("confirm-labels", cards=[KEY], action="printed", size="a5", layout="pull")[0] == 200
    history = call("cards", card_ids=["BIN-A"])[1]
    next_page = call("cards", card_ids=["BIN-A"], history_offset=history["next_history"])[1]
    events = [int(entry["refill"]["event"]) for page in (history, next_page) for entry in page["history"]]
    assert events == list(range(22, 0, -1)) and next_page["next_history"] is None
    history = call("kanban-desk", view="history", card_id="BIN-A")[1]
    assert len(history["prints"]) == 10 and history["next_offset"] == 10
    final = call("kanban-desk", view="history", card_id="BIN-A", offset=10)[1]
    assert len(final["prints"]) == 1 and not final["versions"] and final["next_offset"] is None


def test_pre_upgrade_placements_survive_reprint_and_original_command_receipts_still_replay(
    lean,  # noqa: F811
    policies,  # noqa: F811
    operations,  # noqa: F811
):
    """Seed only the legacy fixture. Exercise the upgrade via the signed public service."""
    import json
    from hashlib import sha256

    from psycopg.types.json import Jsonb

    from pilot_tests.test_inventory_api import context

    call, enable = lean
    enable("kanban")
    owner = policies[3]
    old = {
        "card_id": "BIN-A",
        "part_number": "CLIP",
        "description": None,
        "photo": None,
        "source_kind": "buy",
        "source": "Supply Co",
        "area": "Stores",
        "bin": "L",
        "second_bin": "R",
        "stock_unit": "EA",
        "trigger": "20",
        "refill": "40",
        "order_unit": None,
        "order_quantity": None,
        "lead_days": None,
        "procedure_id": None,
        "retired": False,
    }
    owner.execute(
        "INSERT INTO companion_service.lean_cards(card_id,version,part_number,retired,search_key,card,actor_sid) "
        "VALUES ('BIN-A',1,'CLIP',false,'bin-a clip',%s,%s)",
        (Jsonb(old), ADMIN.sid),
    )
    owner.execute(
        "INSERT INTO companion_service.lean_labels(card_id,version,actor_sid,confirmed_at) "
        "VALUES ('BIN-A',1,%s,'2026-01-01T00:00:00Z')",
        (OPERATOR.sid,),
    )
    actor = context(operations)
    request = dict(card_id="BIN-A", version="1", expected_event="0", action="request")
    for route, method, payload, submit, receipt in [
        (
            "save-cards",
            "saveKanbanCards",
            {"rows": [{"expected_version": "0", "card": old}]},
            {"rows": [change()]},
            ("saved", "1", "BIN-A"),
        ),
        ("confirm-labels", "confirmKanbanLabels", {"cards": [KEY]}, {"cards": [KEY]}, ("labels_confirmed", "0", "1")),
        (
            "refill",
            "changeKanbanRefill",
            request | dict(reference=None, expected_date=None, reason=None),
            request,
            ("requested", "1", "BIN-A/1/1"),
        ),
    ]:
        operation = str(uuid4())
        serialized = json.dumps({"expected_context": actor} | payload, separators=(",", ":"))
        fingerprint = sha256((method + "\n" + serialized).encode()).hexdigest()
        original = dict(
            contract="companion-v1", context=actor, outcome=receipt[0], revision=receipt[1], reference=receipt[2]
        )
        owner.execute(
            "INSERT INTO companion_service.lean_commands(actor_sid,command_id,input_sha256,receipt) VALUES (%s,%s,%s,%s)",
            (ADMIN.sid, operation, fingerprint, Jsonb(original)),
        )
        assert call(route, command=operation, **submit) == (200, original)
    current = call("cards", card_ids=["BIN-A"])[1]
    assert current["items"][0]["print_status"] == "placed" and not current["history"]
    assert call("confirm-labels", cards=[KEY], action="printed", size="credit", layout="first")[0] == 200
    assert call("confirm-labels", cards=[KEY])[0] == 200
    events = call("kanban-desk", view="history", card_id="BIN-A")[1]["prints"]
    assert [event["action"] for event in events] == ["place", "printed", "place"]
    assert events[-1]["actor"] == OPERATOR.sid and events[0]["actor"] == ADMIN.sid


def test_open_refill_total_survives_cancelling_the_only_card_on_page_two(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", "https://fixture.invalid")

    remaining = [f"BIN-{n:02d}" for n in range(1, 21)]
    last = "BIN-24"
    ids = [*remaining, last]
    rows = []
    for key in ids:
        tags = ["Cart"] if key in remaining[:5] or key == last else ["Rack"]
        if key == remaining[0]:
            tags.append("Restricted")
        rows.append(
            change(
                card_id=key,
                bin=f"{key}-L",
                second_bin=f"{key}-R",
                trigger="5",
                refill="20",
                design={"tags": tags},
            )
        )
    assert call("save-cards", rows=rows)[0] == 200
    for key in ids:
        status, receipt = call("refill", OPERATOR.sid, card_id=key, version="1", action="request", expected_event="0")
        assert status == 200 and receipt["reference"] == f"{key}/1/1"

    def open_page(sid, offset=0, *, summary=True, **filters):
        status, page = call("cards", sid, show="open", offset=offset, summary_only=summary, **filters)
        assert status == 200
        return [row["card"]["card_id"] for row in page["items"]], page["total"], page["next_offset"]

    def edit_lookup(key):
        return call("kanban-phone", OTHER, card_id=key, intent="edit", label_version="1")

    target = dict(card_id=last, version="1")
    status, placed = call(
        "refill", OPERATOR.sid, **target, action="refill", expected_event="1", placed_quantity="5", stock_unit="EA"
    )
    assert status == 200 and placed["outcome"] == "partly_refilled" and placed["revision"] == "2"
    assert open_page(OTHER) == (remaining, 21, 20)
    assert open_page(OTHER, 20, summary=False) == ([last], 21, None)
    assert open_page(OTHER, signal="partial") == ([last], 1, None)
    assert edit_lookup(last) == (409, {"error": "lean_open_pull"})

    status, stopped = call("refill", **target, action="cancel", expected_event="2", reason="Bin relocated")
    assert status == 200 and stopped["outcome"] == "cancelled" and stopped["revision"] == "3"
    assert stopped["reference"] == placed["reference"] == f"{last}/1/1"

    status, detail = call("cards", OTHER, card_ids=[last])
    assert status == 200
    (item,) = detail["items"]
    events = [entry["refill"] for entry in detail["history"]]
    assert item["refill"] == events[0] and events[0]["reason"] == "Bin relocated"
    assert all((e["request"], e["requested_quantity"], e["stock_unit"]) == ("1", "20", "EA") for e in events)
    assert [
        (e["event"], e["state"], e.get("placed_quantity"), e["placed_total"], e["remaining_quantity"]) for e in events
    ] == [
        ("3", "cancelled", None, "5", "15"),
        ("2", "requested", "5", "5", "15"),
        ("1", "requested", None, "0", "20"),
    ]
    assert edit_lookup(remaining[1]) == (409, {"error": "lean_open_pull"})
    status, editable = edit_lookup(last)
    assert status == 200 and editable["version"] == "1"
    assert editable["card"]["card_id"] == last and editable["card"]["refill"] == "20"

    assert open_page(OTHER, signal="partial") == ([], 0, None)
    assert open_page(OTHER) == (remaining, 20, None)
    assert open_page(OTHER, 20, summary=False) == ([], 20, None)

    # Changing visibility must affect the count even when the page has no rows.
    assert call("kanban-settings", expected_revision="0", policy={"private_tags": ["Restricted"]})[0] == 200
    assert open_page(OTHER, 20) == ([], 20, None)
    assert open_page(OPERATOR.sid) == (remaining[1:], 19, None)
    assert open_page(OPERATOR.sid, 20) == ([], 19, None)
    assert open_page(OPERATOR.sid, tag="cart") == (remaining[1:5], 4, None)
    assert open_page(OPERATOR.sid, 20, tag="cart") == ([], 4, None)
    assert open_page(OPERATOR.sid, 20, tag="Restricted") == ([], 0, None)
