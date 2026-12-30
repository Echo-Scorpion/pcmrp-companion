"""Signed synthetic Kanban floor workflows, including two-bin and cross-page history."""

from uuid import uuid4

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_kanban_work import BUY, KEY, change
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_all_hundred_released_cards_keep_new_supplier_units_and_locations_after_reopening(lean):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    ids = [f"RACK-{n:03d}" for n in range(1, 101)]
    rows = [
        change(
            card_id=key,
            supplier=BUY,
            design={"item_code": "OLD", "qr_target": "supplier", "tags": ["Shop"]},
            order_quantity="2",
            order_unit="CASE" if key == ids[-1] else "BOX",
        )
        for key in ids
    ]
    assert call("save-cards", rows=rows)[0] == 200
    selection = [dict(key=key, version="1") for key in ids]
    edits = dict(cards=selection, expected_policy="0", expected_review=False, note="Transfer to Bay 7")
    assert call("kanban-bulk", **edits, patch={"order_quantity": "3"}) == (409, {"error": "kanban_patch"})
    patch = {
        "source": "Supply West",
        "supplier": {"email": "west@example.invalid", "price": "8.75", "carriage": "3.00", "currency": "USD"},
        "order_quantity": "3",
        "order_unit": "PACK",
        "refill": "18",
        "trigger": "6",
        "lead_days": 4,
        "area": "Bay 7",
        "bin": "B1",
        "second_bin": "B2",
    }
    operation = str(uuid4())
    receipt = call("kanban-bulk", command=operation, **edits, patch=patch)
    assert receipt[0] == 200, receipt
    assert receipt[1]["card_results"] == [dict(key=key, previous="1", version="2") for key in ids]
    assert call("kanban-bulk", command=operation, **edits, patch=patch) == receipt
    for keys in [ids[:50], ids[50:]]:
        released = call("cards", card_ids=keys, summary_only=True)[1]["items"]
        assert [row["card"]["card_id"] for row in released] == keys
        for row in released:
            card = row["card"]
            assert row["version"] == "2" and row["needs_label"]
            assert {k: card[k] for k in patch if k != "supplier"} == {k: v for k, v in patch.items() if k != "supplier"}
            assert card["supplier"]["email"] == "west@example.invalid" and not card["supplier"]["links"]
            assert card["supplier"]["price"] == "8.75" and not card["supplier"]["bcc"]
            assert card["design"]["tags"] == ["Shop"] and not card["design"]["item_code"]
            assert card["design"]["qr_target"] == "supplier" and card["stock_unit"] == "EA"
    log = call("kanban-desk", view="history", card_id=ids[-1])[1]["versions"]
    assert [(v["version"], v["author_name"]) for v in log] == [("2", "River"), ("1", "River")]
    assert log[0]["note"] == "Transfer to Bay 7" and log[1]["card"]["order_unit"] == "CASE"
    assert "example.invalid" not in str(call("kanban-desk", OTHER, view="history", card_id=ids[-1]))


def test_each_print_and_placement_tracks_its_bin_version_and_receipt(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    assert call("save-cards", rows=[change()])[0] == 200

    def check(first, second, overall, version="1"):
        (item,) = call("cards", label_status=overall, card_ids=["BIN-A"])[1]["items"]
        assert item["version"] == version
        assert (item["first_bin_status"], item["second_bin_status"]) == (first, second)
        assert item["needs_label"] is (overall != "placed")
        return item["print_id"]

    def record(action, layout, expected, **extra):
        return call("confirm-labels", cards=[KEY], expected_prints=[expected], action=action, layout=layout, **extra)

    start = check("due", "due", "due")
    assert record("printed", "first", start, size="a6")[0] == 200
    one = check("printed", "due", "printed")
    assert record("place", "second", one) == (409, {"error": "lean_transition"})
    assert record("place", "both", one) == (409, {"error": "lean_transition"})
    assert call("confirm-labels", cards=[KEY]) == (409, {"error": "lean_transition"})
    assert record("place", "first", start) == (409, {"error": "stale_lean"})
    operation = str(uuid4())
    placement = record("place", "first", one, command=operation)
    assert placement[0] == 200, placement
    two = check("placed", "due", "due")
    assert record("printed", "second", two, size="credit")[0] == 200
    three = check("placed", "printed", "printed")
    assert record("place", "second", three)[0] == 200
    four = check("placed", "placed", "placed")
    assert record("place", "first", one, command=operation) == placement
    assert record("printed", "back", four, size="a4")[0] == 200
    five = check("placed", "placed", "placed")
    assert record("printed", "second", five, size="a5")[0] == 200
    six = check("placed", "printed", "printed")
    assert record("queue", None, six)[0] == 200
    queued = check("placed", "printed", "queued")
    assert record("unqueue", None, queued)[0] == 200
    current = check("placed", "printed", "printed")
    assert call("save-cards", rows=[change("1", bin="R9")], note="Move shelf")[0] == 200
    check("due", "due", "due", "2")
    assert record("place", "second", current) == (409, {"error": "stale_lean"})
    log = call("kanban-desk", view="history", card_id="BIN-A")[1]["prints"]
    assert [(r["layout"], r["actor_name"], r["version"]) for r in log if r["action"] == "place"] == [
        ("second", "River", "1"),
        ("first", "River", "1"),
    ]
    assert len(log) == 8


def test_printed_headings_are_versioned_and_history_boundary_cards_stay_redacted(lean):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    names = {"description": "Component", "source": "Vendor", "purchase": "Boxes", "order_number": "Reference"}
    assert call("kanban-settings", expected_revision="0", policy={"headings": names})[0] == 200
    assert call("save-cards", rows=[change(supplier=BUY)], expected_policy="1")[0] == 200
    assert call("kanban-settings", expected_revision="1", policy={})[0] == 200
    first = call("cards", card_ids=["BIN-A"])[1]["items"][0]
    assert first["card"]["design"]["headings"]["description"] == "Component"
    defaults = call("cards")[1]["access"]["policy"]["headings"]
    assert "description" not in defaults
    assert (
        call(
            "kanban-bulk",
            cards=[KEY],
            patch={"headings": defaults},
            note="Restore labels",
            expected_review=False,
            expected_policy="2",
        )[0]
        == 200
    )
    for number in range(2, 11):
        assert call("save-cards", rows=[change(str(number), area=f"Cell {number}")], note="Relocate")[0] == 200
    history = call("kanban-desk", view="history", card_id="BIN-A")[1]
    assert history["next_offset"] == 10 and history["versions"][-1]["version"] == "2"
    assert history["prior_card"]["design"]["headings"]["order_number"] == "Reference"
    assert history["prior_card"]["supplier"]["email"] == BUY["email"]
    redacted = call("kanban-desk", OTHER, view="history", card_id="BIN-A")[1]
    assert "example.invalid" not in str(redacted) and "12.50" not in str(redacted)
    assert redacted["prior_card"]["design"]["headings"]["description"] == "Component"
    end = call("kanban-desk", view="history", card_id="BIN-A", offset=10)[1]
    assert len(end["versions"]) == 1 and not end.get("prior_card")
