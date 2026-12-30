"""Standalone Reports preserve visible canonical rows through review and rendering."""

import json
from pathlib import Path

import pytest
from pypdf import PdfReader

from book_builder.main import IPCHandler
from tests.book_preparation import render_reviewed_book
from tests.test_document_publication import publication_backends as publication_backends
from tests.test_production_planning_baseline import FIXTURE_PATH, SanitizedPlanningReader
from tests.test_production_planning_baseline import planning_handler as planning_handler


@pytest.mark.parametrize("type_name", ["PURCHASED", "CNC Plasma"])
def test_setting_controls_report_table_and_both_printed_reports(planning_handler, type_name):
    handler = planning_handler
    if type_name == "CNC Plasma":
        handler.db.add_part_type(type_name, show_in_production_orders=False)
    for row in handler.db.list_part_types():
        handler.db.update_part_type(row["name"], show_in_production_orders=False)
    handler.db.set_override("ASSY-FRAME", ticket_type=type_name)
    scope = {"aerials": ["UTLN1000"]}
    initial = handler.handle_request("get_production_orders_data", scope)
    assert initial["items"] == []

    handler.db.update_part_type(type_name, show_in_production_orders=True)
    visible = handler.handle_request("get_production_orders_data", scope)
    [row] = visible["items"]
    assert row["part_number"] == "ASSY-FRAME"
    assert row["ticket_type"].upper() == type_name.upper()
    assert row["qty_required"] > row["on_hand"]
    plan, _ = handler._production_planning.production_orders(scope["aerials"])
    selected_demand = {entry["part_number"] for entry in plan["evidence"]["demands"]}
    if type_name == "PURCHASED":
        assert row["net_needed"] == 0 and "BUY-BOLT" not in selected_demand
    else:
        assert row["net_needed"] > 0 and "BUY-BOLT" in selected_demand
    table = {**scope, "visible_parts": ["ASSY-FRAME"], "table_id": visible["table_id"]}
    standalone = handler.handle_request("generate_make_report", table)
    book = render_reviewed_book(
        handler._get_production_documents(),
        {**scope, "sections": {"checklist": False, "production_orders_report": True}, "delivery_mode": "print"},
    )
    appended = next(group for group in book["print_jobs"] if group["section_names"] == ["production_orders_report"])
    for report in (standalone, appended):
        pages = PdfReader(report["output_path"]).pages
        contents = "\n".join(page.extract_text() for page in pages)
        assert f"ASSY-FRAME\nWELDED FRAME\n{row['ticket_type']}\n" in contents
        assert "BASELINE MULTI LEVEL UNIT" not in contents
        assert f"Total assemblies to manufacture: {int(row['net_needed'] > 0)}" in contents

    handler.db.update_part_type(type_name, show_in_production_orders=False)
    current = handler.handle_request("get_production_orders_data", scope)
    assert current["items"] == []
    with pytest.raises(ValueError, match="table changed"):
        handler.handle_request("preflight_check", {**table, "document_type": "production_orders_report"})


def test_report_empty_visible_filter_does_not_print_all_rows(planning_handler):
    request = {"sales_order": ["S1000"]}
    table = planning_handler.handle_request("get_production_orders_data", request)
    assert table["items"]
    result = planning_handler.handle_request(
        "generate_make_report",
        {**request, "visible_parts": [], "table_id": table.get("table_id")},
    )
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    assert "ASSY-FRAME" not in text
    assert "Total assemblies to manufacture: 0" in text


def test_report_retains_reviewed_rows_and_destination(planning_handler, tmp_path):
    handler = planning_handler
    request = {"document_type": "production_orders_report", "sales_order": ["S1000"]}
    table = handler.handle_request("get_production_orders_data", request)
    request.update(visible_parts=["ASSY-FRAME"], table_id=table.get("table_id"))
    reviewed = handler.handle_request("preflight_check", request)
    assert not reviewed["warning_ids"], "A Report has no drawing requirement"
    for row in handler.reader._tables["PARTMAST"]:
        if row["PARTNO"] == "ASSY-FRAME":
            row["DESCRIPT"] = "CHANGED AFTER REVIEW"
    handler.handle_request("refresh_data", {})
    handler.db.set_override("ASSY-FRAME", ticket_type="PURCHASED")
    handler.db.set_config("output_path", str(tmp_path / "new-output"))
    result = handler.handle_request(
        "generate_make_report",
        {**request, "preparation_id": reviewed["preparation_id"], "accepted_warning_ids": reviewed["warning_ids"]},
    )
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    assert "WELDED FRAME" in text and "CHANGED AFTER REVIEW" not in text
    assert result["output_path"].startswith(str(tmp_path / "output"))


def _request(handler, **options):
    scope = {"sales_order": ["S1000"]}
    table = handler.handle_request("get_production_orders_data", scope)
    return {
        **scope,
        "document_type": "production_orders_report",
        "visible_parts": [row["part_number"] for row in table["items"]],
        "table_id": table["table_id"],
        **options,
    }


def _confirmed(request, reviewed, **options):
    return {
        **request,
        "preparation_id": reviewed["preparation_id"],
        "accepted_warning_ids": reviewed["warning_ids"],
        **options,
    }


@pytest.mark.parametrize("change", ["source", "type", "lead_time", "scope"])
def test_report_rejects_changed_table_before_review(planning_handler, change):
    handler = planning_handler
    request = _request(handler)
    if change == "source":
        handler.reader._tables["SALES"][0]["ORQTYREQ"] = 50
        handler.handle_request("refresh_data", {})
    elif change == "type":
        handler.db.set_override("ASSY-FRAME", ticket_type="FAB")
    elif change == "lead_time":
        handler.db.set_part_lead_override("ASSY-FRAME", 32)
    else:
        request["sales_order"] = ["S1000", "S1001"]
    with pytest.raises(ValueError, match="table changed. Refresh"):
        handler.handle_request("preflight_check", request)


@pytest.mark.parametrize(
    "field,value",
    [
        ("visible_parts", []),
        ("table_id", "another-table"),
        ("filter_needs_only", True),
        ("filter_types", ["WELD"]),
        ("sales_order", ["S1001"]),
        ("unit_types", ["kit"]),
        ("output_path", "another-output"),
    ],
)
def test_report_content_changes_require_new_review(planning_handler, field, value):
    request = _request(planning_handler)
    reviewed = planning_handler.handle_request("preflight_check", request)
    with pytest.raises(ValueError, match="selection changed. Prepare again"):
        planning_handler.handle_request("generate_make_report", _confirmed(request, reviewed, **{field: value}))


@pytest.mark.parametrize("age_before", [True, False])
def test_report_stale_source_requires_matching_confirmation(planning_handler, monkeypatch, age_before):
    from tests.test_prepared_work_orders import _advance_clock

    request = _request(planning_handler)
    if age_before:
        _advance_clock(monkeypatch)
    reviewed = planning_handler.handle_request("preflight_check", request)
    if age_before:
        assert reviewed["warning_ids"] == [f"{reviewed['preparation_id']}:source"]
        with pytest.raises(ValueError, match="Confirm the warnings"):
            planning_handler.handle_request(
                "generate_make_report", _confirmed(request, reviewed, accepted_warning_ids=[])
            )
        result = planning_handler.handle_request("generate_make_report", _confirmed(request, reviewed))
        assert Path(result["output_path"]).is_file()
        with pytest.raises(ValueError, match="Prepare and confirm"):
            planning_handler.handle_request("generate_make_report", {**request, "accepted_warning_ids": ["invented"]})
    else:
        _advance_clock(monkeypatch)
        with pytest.raises(ValueError, match="now stale. Prepare again"):
            planning_handler.handle_request("generate_make_report", _confirmed(request, reviewed))


@pytest.mark.parametrize("fault", ["unknown", "wrong_kind", "missing", "changed", "wrong_ack"])
def test_report_rejects_unusable_preparations(planning_handler, tmp_path, fault):
    request = _request(planning_handler)
    reviewed = planning_handler.handle_request("preflight_check", request)
    confirmed = _confirmed(request, reviewed)
    if fault == "unknown":
        confirmed["preparation_id"] = "unknown"
    elif fault == "wrong_kind":
        other = planning_handler.handle_request("preflight_check", {"items": [{"part_number": "ASSY-FRAME", "qty": 2}]})
        confirmed = _confirmed(request, other)
    elif fault == "wrong_ack":
        confirmed["accepted_warning_ids"] = ["other:source"]
    else:
        retained = next((tmp_path / "output").glob("prepared_report*/*.json"))
        if fault == "missing":
            retained.unlink()
        else:
            retained.write_text("{}", encoding="utf-8")
    with pytest.raises((ValueError, RuntimeError), match="Prepare again|Confirm the warnings"):
        planning_handler.handle_request("generate_make_report", confirmed)


def test_report_survives_backend_restart_without_source(publication_backends, tmp_path):
    writer, reopened = publication_backends
    handler = IPCHandler(db_path=str(tmp_path / "device.db"), snapshot_db_path=str(tmp_path / "source.db"))
    try:
        handler._replace_backend(writer)
        handler.reader = SanitizedPlanningReader(
            json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"], tmp_path / "source"
        )
        handler.handle_request("refresh_data", {})
        handler.handle_request("set_config", {"key": "output_path", "value": str(tmp_path / "output")})
        request = _request(handler)
        reviewed = handler.handle_request("preflight_check", request)
        handler.close()
        handler = IPCHandler(db_path=str(tmp_path / "device.db"), snapshot_db_path=str(tmp_path / "source.db"))
        handler._replace_backend(reopened)
        result = handler.handle_request("generate_make_report", _confirmed(request, reviewed))
        text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
        assert "WELDED FRAME" in text
        assert result["preparation_id"] == reviewed["preparation_id"]
    finally:
        handler.close()


@pytest.mark.parametrize(
    "visible,needs,types,expected",
    [
        (["ASSY-FRAME"], False, [], ["ASSY-FRAME"]),
        (["ASSY-FRAME", "ASSY-SINGLE"], False, ["ASSEMBLY"], ["ASSY-SINGLE"]),
        (["ASSY-FRAME", "ASSY-SINGLE"], True, [], ["ASSY-FRAME"]),
        ([], False, [], []),
    ],
)
def test_report_combines_visible_membership_needs_and_type_filters(planning_handler, visible, needs, types, expected):
    handler = planning_handler
    for row in handler.reader._tables["PARTMAST"]:
        if row["PARTNO"] == "ASSY-SINGLE":
            row["ONHAND"] = 20
    handler.handle_request("refresh_data", {})
    scope = {"aerials": ["UTLN1000", "UTLN3000"]}
    table = handler.handle_request("get_production_orders_data", scope)
    request = {
        **scope,
        "document_type": "production_orders_report",
        "visible_parts": visible,
        "table_id": table["table_id"],
        "filter_needs_only": needs,
        "filter_types": types,
    }
    reviewed = handler.handle_request("preflight_check", request)
    result = handler.handle_request("generate_make_report", _confirmed(request, reviewed))
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    for part in ["ASSY-FRAME", "ASSY-SINGLE"]:
        assert (part in text) == (part in expected)


def test_report_preserves_full_quantities_for_same_root_on_multiple_orders(planning_handler):
    handler = planning_handler
    handler.reader._tables["SALES"] = [
        {"SONO": "SYN-ONE", "PARTNO": "UTLN3000", "ORQTYREQ": 3, "QTYSHIP": 1},
        {"SONO": "SYN-TWO", "PARTNO": "UTLN3000", "ORQTYREQ": 3, "QTYSHIP": 0},
    ]
    handler.handle_request("refresh_data", {})
    scope = {"sales_order": ["SYN-ONE", "SYN-TWO"]}
    table = handler.handle_request("get_production_orders_data", scope)
    assert table["items"][0]["qty_required"] == 10
    assert table["items"][0]["net_needed"] == 10
    request = {
        **scope,
        "document_type": "production_orders_report",
        "visible_parts": ["ASSY-SINGLE"],
        "table_id": table["table_id"],
    }
    reviewed = handler.handle_request("preflight_check", request)
    before = handler.snapshot.conn.total_changes
    result = handler.handle_request("generate_make_report", _confirmed(request, reviewed))
    assert handler.snapshot.conn.total_changes == before
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    assert "\n10\n0\n10\n" in text


@pytest.mark.parametrize("visible", [["UNKNOWN"], ["ASSY-FRAME", "ASSY-FRAME"], [42], "ASSY-FRAME"])
def test_report_rejects_invalid_row_membership(planning_handler, visible):
    with pytest.raises(ValueError, match="row selection is invalid|must be a list"):
        planning_handler.handle_request("preflight_check", _request(planning_handler, visible_parts=visible))


def test_report_offline_source_requires_review(planning_handler):
    handler = planning_handler
    request = _request(handler)

    class OfflineReader:
        def clear_cache(self):
            pass

        def _load_table(self, _name):
            raise OSError("Synthetic source disconnected")

    handler.reader = OfflineReader()
    assert handler.handle_request("refresh_data", {})["offline"] is True
    reviewed = handler.handle_request("preflight_check", request)
    assert reviewed["source"]["offline"] is True
    assert reviewed["warning_ids"] == [f"{reviewed['preparation_id']}:source"]
    with pytest.raises(ValueError, match="Confirm the warnings"):
        handler.handle_request("generate_make_report", _confirmed(request, reviewed, accepted_warning_ids=[]))
    assert Path(handler.handle_request("generate_make_report", _confirmed(request, reviewed))["output_path"]).is_file()
