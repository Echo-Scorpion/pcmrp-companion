"""Signed supervisor lookups and reviewed edits against isolated synthetic records."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from book_builder.service.lean_values import scan_grid
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_kanban_integration import demo_card, example
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_trusted_integrations import sample, save_once


def test_creator_dates_literal_substrings_paging_and_terms_stay_with_the_visible_supervisor_scope(lean):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    base = demo_card()
    second = base | {"card_id": "DEMO-BIN-08", "part_number": "SPARE", "used_for": "Fixture 25%_A"}
    extra = base | {"card_id": "DEMO-BIN-09", "used_for": "Tool setup"}
    assert call("save-cards", rows=[dict(card=card, expected_version="0") for card in (base, second, extra)])[0] == 200
    with pytest.raises(Forbidden):
        call("cards", OPERATOR.sid, catalog={}, summary_only=True)
    public = call("cards", OPERATOR.sid, search="Fixture assembly")[1]["items"]
    assert len(public) == 1 and "origin" not in public[0] and "supplier" not in public[0]["card"]
    common = dict(summary_only=True, tag="Fixture", source_kind="buy")
    assert not call("cards", **common, catalog={"created_by": "Unknown"})[1]["items"]
    (literal,) = call("cards", **common, catalog={"part_description": "%_"})[1]["items"]
    assert literal["card"]["card_id"] == second["card_id"]
    day = datetime.fromisoformat(literal["origin"]["created_at"]).astimezone(UTC).date()
    criteria = dict(created_by="iVeR", part_description="FIXture", sort="name", direction="desc", per_page=1)
    first = call("cards", OTHER, **common, catalog=criteria)[1]
    (row,) = first["items"]
    assert first["total"] == 2 and first["next_offset"] == 1
    assert row["card"]["card_id"] == second["card_id"] and row["origin"]["created_by"] == "River"
    assert row["has_supplier"] and "supplier" not in row["card"] and "S-1-" not in str(row["origin"])
    last = call("cards", **common, catalog=criteria, offset=1)[1]
    (row,) = last["items"]
    assert row["card"]["supplier"]["price"] == "12.50" and row["card"]["card_id"] == base["card_id"]
    assert last["total"] == 2 and last["next_offset"] is None
    assert call("cards", **common, catalog=criteria, offset=2)[1]["total"] == 2
    tomorrow = (day + timedelta(days=1)).isoformat()
    for field in ("created", "updated"):
        dates = {field + "_from": day.isoformat(), field + "_to": day.isoformat()}
        assert call("cards", card_ids=[second["card_id"]], catalog=dates)[1]["total"] == 1
        too_late = {field + "_from": tomorrow}
        assert not call("cards", **common, catalog=too_late)[1]["items"]
    for term, total in [("praCticE", 3), ("demo-clip", 2), ("sup-07", 3), ("Rack B", 0)]:
        assert call("cards", **common, catalog={"part_description": term})[1]["total"] == total

    close = base | {"card_id": "DEMO-BIN-01", "description": "Pratcice brakcet"}
    exact = base | {"card_id": "DEMO-BIN-10", "description": "Practice bracket"}
    assert call("save-cards", rows=[dict(card=card, expected_version="0") for card in (close, exact)])[0] == 200
    filters = dict(part_description="practice bracket Fixture SUP-07", created_by="Rivre", per_page=1)
    ranked = call("cards", OTHER, **common, catalog=filters)[1]
    assert ranked["total"] == 2 and ranked["next_offset"] == 1
    assert ranked["items"][0]["card"]["card_id"] == exact["card_id"]
    next_page = call("cards", OTHER, **common, catalog=filters, offset=1)[1]
    assert next_page["items"][0]["card"]["card_id"] == close["card_id"]
    assert next_page["next_offset"] is None and "supplier" not in next_page["items"][0]["card"]
    ordered = call("cards", **common, catalog=filters | {"sort": "card_id"})[1]
    assert ordered["items"][0]["card"]["card_id"] == close["card_id"]
    for changes in ({"part_description": "fixture SUP-70"}, {"part_description": "bracket washer"}):
        assert not call("cards", **common, catalog=filters | changes)[1]["items"]
    assert not call("cards", **(common | {"tag": "Restricted"}), catalog=filters)[1]["items"]
    assert not call("cards", **common, catalog=filters | {"created_from": tomorrow})[1]["items"]


def test_code128_bins_and_legacy_releases_keep_separate_patterns_and_search(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    card = demo_card()
    key = card["card_id"]
    assert call("save-cards", rows=[dict(card=card, expected_version="0")])[0] == 200
    (legacy,) = call("cards", card_ids=[key])[1]["items"]
    assert legacy["barcode_pattern"] and "code128" not in legacy["card"]["design"]
    design = card["design"] | {"barcode": None, "code128": "BRKT/a-5.01", "barcode_on_bins": True}
    assert call("save-cards", rows=[dict(card=card | {"design": design}, expected_version="1")])[0] == 200
    (row,) = call("cards", search="brkt/A-5.01")[1]["items"]
    assert row["version"] == "2" and row["card"]["design"]["barcode_on_bins"]
    assert row["card"]["design"]["code128"] == "BRKT/a-5.01"
    assert row["barcode_pattern"].startswith("BaAbAd") and row["barcode_pattern"].endswith("BcCaAaB")
    (summary,) = call("cards", summary_only=True, search="brkt")[1]["items"]
    assert not summary.get("barcode_pattern")


def test_custom_kanban_label_search_and_print_language_belong_to_the_saved_version(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    original = demo_card()
    key = original["card_id"]
    assert call("save-cards", rows=[dict(card=original, expected_version="0")])[0] == 200
    (old,) = call("cards", card_ids=[key])[1]["items"]
    assert "print_language" not in old["card"]["design"]
    design = original["design"] | dict(
        custom_field_1="Assembly jig 193",
        custom_field_2="0012",
        header_color="#CDEFBC",
        header_text_color="black",
        print_language="es",
    )
    design["headings"] = design["headings"] | dict(custom_1="Fixture", custom_2="Lot")
    assert call("save-cards", rows=[dict(card=original | {"design": design}, expected_version="1")])[0] == 200
    (item,) = call("cards", search="jig 193")[1]["items"]
    assert item["card"]["design"]["custom_field_2"] == "0012"
    assert item["card"]["design"]["headings"]["custom_1"] == "Fixture"
    assert item["card"]["design"]["print_language"] == "es" and item["version"] == "2"
    history = call("kanban-desk", view="history", card_id=key)[1]["versions"]
    assert history[0]["card"]["design"]["header_text_color"] == "black"
    assert history[1]["card"] == old["card"]


def release_sop(call, key):
    content = sample("procedure")
    content.pop("approvers")
    content["procedure_id"] = key
    assert (
        call(
            "save-procedure",
            expected_revision="0",
            expected_status=None,
            content=content | {"signoffs": 1, "requires_reverification": False},
            approvers=[OTHER],
        )[0]
        == 200
    )
    assert (
        call(
            "review-procedure",
            OTHER,
            procedure_id=key,
            revision="1",
            decision="approve",
            reviewed_languages=["en"],
            note="Checked setup",
        )[1]["outcome"]
        == "approved"
    )


def test_second_kanban_procedure_needs_approval_and_permission_and_has_its_own_scan(lean):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    enable("procedures", supervisors=[OTHER])
    release_sop(call, "DEMO-CHECK")
    card = demo_card()
    key = card["card_id"]
    card.pop("supplier")
    card.update(procedure_id="DEMO-CHECK", second_procedure_id="DEMO-PACK")
    card["design"]["qr_target"] = "procedure2"
    change = dict(rows=[dict(card=card, expected_version="0")])
    assert call("save-cards", **change) == (409, {"error": "lean_not_approved"})
    assert call("cards", card_ids=[key])[1]["items"] == []
    release_sop(call, "DEMO-PACK")
    assert call("kanban-settings", expected_revision="0", policy={"approval_required": True})[0] == 200
    body = change | {"note": "Add both instructions", "expected_policy": "1"}
    command = str(uuid4())
    submission = save_once(call, "save-cards", command, "kanban_submitted", key, **body)
    review = dict(submission=submission, decision="approve", note="Both checked")
    enable("procedures", off=True)
    with pytest.raises(Forbidden):
        call("kanban-review", OTHER, **review)
    enable("procedures", supervisors=[OTHER])
    assert call("kanban-review", OTHER, **review)[1]["outcome"] == "kanban_approved"
    (item,) = call("cards", search="DEMO-PACK")[1]["items"]
    assert item["card"]["design"]["qr_target"] == "procedure2"
    assert item["procedure_grid"] == list(scan_grid(f"KB/{key}/1/SOP"))
    assert item["second_procedure_grid"] == list(scan_grid(f"KB/{key}/1/SOP2"))
    (summary,) = call("cards", summary_only=True, card_ids=[key])[1]["items"]
    assert not summary.get("procedure_grid") and not summary.get("second_procedure_grid")
    enable("procedures", off=True)
    with pytest.raises(Forbidden):
        call("save-cards", command=command, **body)


def test_rich_card_edits_archival_and_restore_need_independent_review_and_keep_price_barcode_and_procedure(lean, users):  # noqa: F811
    call, enable = lean
    _, save, _ = users
    assert save(expected=OTHER, revision="1", purchasing=True)[0] == 200
    enable("kanban", supervisors=[OTHER])
    enable("procedures", supervisors=[OTHER])
    release_sop(call, "DEMO-CHECK")
    assert call("kanban-settings", expected_revision="0", policy={"approval_required": True})[0] == 200
    card = demo_card()
    key = card["card_id"]
    lookup = dict(catalog={}, card_ids=[key], show="all")
    for number, action in enumerate(("create", "edit", "archive", "restore"), start=1):
        fields = example(action)
        prior = call("cards", **lookup)[1]["items"]
        if prior:
            assert prior[0]["version"] == fields["expected_version"]
            card = prior[0]["card"]
        if action == "edit":
            change = fields["changes"]
            card = card | change | {"design": card["design"] | change["design"]}
        elif "retired" in fields:
            card = card | {"retired": fields["retired"]}
        body = dict(
            rows=[dict(card=card, expected_version=fields["expected_version"])],
            expected_policy=fields["expected_policy"],
            note=fields["note"],
        )
        submission = save_once(call, "save-cards", str(uuid4()), "kanban_submitted", key, **body)
        assert call("save-cards", **body)[0] == 409
        unchanged = call("cards", **lookup)[1]["items"]
        assert [item["card"] for item in unchanged] == [item["card"] for item in prior]
        review = dict(submission=submission, decision="approve", note="Check setup on the card")
        assert call("kanban-review", **review)[0] == 409
        assert call("kanban-review", OTHER, **review)[1]["outcome"] == "kanban_approved"
        assert call("save-cards", **body)[0] == 409
        (result,) = call("cards", **lookup)[1]["items"]
        assert result["version"] == str(number) and not result["pending"]
        released = result["card"]
        assert released["retired"] == (action == "archive")
        assert released["supplier"]["price"] == "12.50" and released["supplier"]["currency"] == "USD"
        assert released["used_for"] == "Fixture assembly" and released["design"]["headings"]["trigger"] == "Order at"
        assert released["design"]["barcode"] == ("CLIP-0007" if number == 1 else "CLIP-0008")
        if number > 1:
            assert released["procedure_id"] == "DEMO-CHECK" and released["lead_days"] == 7 and result["procedure_grid"]
        assert call("cards", summary_only=True, catalog={}, show="retired")[1]["total"] == int(action == "archive")
        assert call("cards", summary_only=True, catalog={})[1]["total"] == int(action != "archive")
