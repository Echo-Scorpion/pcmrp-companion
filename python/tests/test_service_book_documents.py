"""Verify Book replay and print groups at the private service boundary."""

from hashlib import sha256
from pathlib import Path

import pytest
from pypdf import PdfReader

from book_builder.contract_json import read_object
from book_builder.document_artifact import ArtifactError, describe_pdf_bytes
from book_builder.document_preparation import (
    PreparationReviewError,
    retain_preparation,
)
from book_builder.service.api_contract import DocumentNotFound
from book_builder.service.book_components import BookComponentQuery, component_page
from book_builder.service.book_documents import render_retained_book
from tests.test_print_resolution import drawing
from tests.test_production_planning_baseline import planning_handler as planning_handler


def test_approved_checklists_keep_verified_bytes_and_check_the_unselected_originals(tmp_path, monkeypatch):
    from docx import Document

    from book_builder.book_templates import BookTemplateCapture
    from book_builder.service import book_templates

    folder = tmp_path / "Production Checklists"
    folder.mkdir()
    name = "UTLN41 & UTLN46 Production Checklist"
    original = folder / f"{name}.docx"
    Document().save(original)
    data = original.read_bytes()
    files = []
    for index in range(8):
        path = original if index == 0 else folder / f"other-{index}.docx"
        path.write_bytes(data)
        files.append(
            {
                "relativePath": f"Production Checklists/{path.name}",
                "bytes": len(data),
                "sha256": sha256(data).hexdigest(),
                "selectable": index != 7,
            }
        )
    monkeypatch.setattr(book_templates, "approved_manifest", lambda _: {"files": files})
    templates = book_templates.ApprovedBookTemplates(tmp_path, tmp_path / "manifest.json")
    selected = templates.selected(["UTLN41", "UTLN46"])
    assert set(selected) == {name}
    original.write_bytes(b"changed after selection")
    captured = BookTemplateCapture(
        None,
        str(tmp_path / "capture"),
        include_shortage=True,
        checklist_models=("UTLN41", "UTLN46"),
        verified_checklists=selected,
    ).prepared_state()
    first = captured["checklists"]["UTLN41"]["resource"]
    assert first == captured["checklists"]["UTLN46"]["resource"]
    assert Path(first["path"]).read_bytes() == data and len(captured["manifest"]["files"]) == 1
    assert captured["shortage_path"] is None and all(audit is None for audit in captured["audits"].values())
    with pytest.raises(ValueError, match="Missing Production Checklist template"):
        BookTemplateCapture(
            None,
            str(tmp_path / "unmatched"),
            include_shortage=False,
            checklist_models=("UJI",),
            verified_checklists=selected,
        )
    original.write_bytes(data)
    (folder / "other-7.docx").write_bytes(b"x" * len(data))
    with pytest.raises(ValueError, match="approved Book checklist original changed"):
        templates.selected(["UTLN41"])


@pytest.fixture
def captured_book(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    origin = tmp_path / "capture"
    origin.mkdir()
    output = tmp_path / "generation"
    output.mkdir()
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    original = drawing(drawings / "ASSY-FRAME.pdf", "DRAWING AT SERVICE CAPTURE")
    templates = tmp_path / "templates"
    templates.mkdir()
    shortage = drawing(templates / "Shortage list.pdf", "SHORTAGE AT SERVICE CAPTURE")
    for key, path in (("output_path", origin), ("drawings_path", drawings), ("templates_path", templates)):
        handler.db.set_config(key, str(path))
    documents = handler._get_production_documents()
    request = {"aerials": ["UTLN1000"], "sections": {"checklist": False, "shipout": False}}
    prepared = documents.prepare_production_book(request, "a" * 32)
    confirmed = {
        **request,
        "preparation_id": prepared["view"]["preparation_id"],
        "accepted_warning_ids": prepared["view"]["warning_ids"],
    }
    return origin, output, prepared, confirmed, original, shortage


def test_book_service_replays_exact_retained_resources_in_separate_attempt(captured_book):
    origin, output, prepared, request, original, shortage = captured_book
    retained = Path(prepared["resource"]["path"]).read_bytes()
    digest = sha256(retained).hexdigest()
    payload = read_object(retained)
    # The installed 0.1.14 reader checks the complete outer key set and version.
    assert payload["version"] == 1
    assert set(payload) == {
        "version",
        "kind",
        "request",
        "view",
        "output_dir",
        "shared_output_path",
        "root_parts",
        "planning",
        "part_types",
        "work_order_types",
        "shipout_types",
        "packets",
        "drawings",
        "templates",
        "report",
    }
    assert payload["root_parts"] == ["UTLN1000"]
    [packet] = payload["packets"]
    [unit] = packet[1]["units"]
    assert (unit["part_number"], unit["sales_order"], unit["model"]) == ("UTLN1000", "S1000", "BASE-MULTI")
    assert payload["planning"]["authoritative_path"] == "canonical"
    assert payload["planning"]["writes_permitted"] is False

    drawing(original, "DRAWING CHANGED AFTER CAPTURE")
    drawing(shortage, "SHORTAGE CHANGED AFTER CAPTURE")
    result = render_retained_book(
        retained, preparation_sha256=digest, confirmation=request, origin=origin, directory=output, delivery_mode="pdf"
    )
    artifact = describe_pdf_bytes(Path(result["output_path"]).read_bytes())
    pages = [page.extract_text() for page in PdfReader(result["output_path"]).pages]
    section_names = [row["name"] for row in result["sections"]]
    assert section_names[:2] == ["cover", "shortage_list"]
    assert section_names.index("wo_ASSY-FRAME") < section_names.index("drawing_ASSY-FRAME")
    assert "PRODUCTION BOOK" in pages[0]
    assert "SHORTAGE AT SERVICE CAPTURE" in pages[1]
    drawing_index = next(i for i, page in enumerate(pages) if "DRAWING AT SERVICE CAPTURE" in page)
    counts = result["section_page_counts"]
    assert len(counts) == len(section_names)
    assert sum(counts) == len(pages)
    assert sum(counts[: section_names.index("drawing_ASSY-FRAME")]) == drawing_index
    assert "WELDED FRAME" in pages[drawing_index - 1]
    assert not any("CHANGED AFTER CAPTURE" in page for page in pages)
    assert artifact["page_count"] == len(pages)
    assert result["planning"] == payload["planning"]
    assert result["source"] == prepared["view"]["source"]

    print_attempt = output.with_name("print")
    print_attempt.mkdir()
    printed = render_retained_book(
        retained,
        preparation_sha256=digest,
        confirmation=request,
        origin=origin,
        directory=print_attempt,
        delivery_mode="print",
    )
    jobs = printed["print_jobs"]
    assert [name for job in jobs for name in job["section_names"]] == section_names
    assert jobs[0]["section_names"] == section_names[: section_names.index("wo_ASSY-FRAME")]
    assert jobs[0]["staple"] is False
    [frame] = [job for job in jobs if "wo_ASSY-FRAME" in job["section_names"]]
    assert frame["section_names"] == ["wo_ASSY-FRAME", "drawing_ASSY-FRAME"]
    assert frame["staple"] is True
    assert [page.extract_text() for job in jobs for page in PdfReader(job["output_path"]).pages] == pages


def test_book_component_review_uses_the_captured_tree_at_each_level(captured_book):
    _, _, prepared, _, _, _ = captured_book
    captured = read_object(Path(prepared["resource"]["path"]).read_bytes())
    packet = captured["packets"][0][1]
    assert packet["part_numbers"] == ["UTLN1000"]
    root = component_page(captured, BookComponentQuery())
    frame = next(i for i, row in enumerate(root["rows"]) if row["part_number"] == "ASSY-FRAME")
    assert root["rows"][frame]["has_children"]
    assert (root["component_count"], root["shortage_count"]) == (3, 3)
    assert (root["unit_parts"], root["sales_order"]) == (["UTLN1000"], "S1000")
    assert root["selection"]["aerials"] == ["UTLN1000"]
    assert root["rows"][frame]["lead_days"] == 4
    assert root["rows"][frame]["can_force_work_order"]
    children = component_page(captured, BookComponentQuery(path=(frame,)))
    assert [(row["part_number"], row["net_needed"]) for row in children["rows"]] == [("BUY-BOLT", 2)]
    assert all(not row["can_force_work_order"] for row in children["rows"])
    assert len(children["rows"]) == len(packet["tree"][frame]["children"])
    for row, retained in zip(children["rows"], packet["tree"][frame]["children"], strict=True):
        for field in ("part_number", "ticket_type", "qty_per", "qty_required", "on_hand", "net_needed"):
            assert row[field] == retained[field]
    with pytest.raises(DocumentNotFound):
        component_page(captured, BookComponentQuery(path=(root["total"],)))

    packet["tree"] = packet["tree"][:1] * 101
    assert len(component_page(captured, BookComponentQuery())["rows"]) == 100
    assert len(component_page(captured, BookComponentQuery(offset=100))["rows"]) == 1


def test_older_preparation_preserves_shortage_counts_and_marks_uncaptured_leads(captured_book):
    _, _, prepared, _, _, _ = captured_book
    captured = read_object(Path(prepared["resource"]["path"]).read_bytes())
    captured["version"] = 1
    packet = captured["packets"][0][1]
    del packet["work_order_count"]
    # Replay the actual synthetic quantities captured before minimum-stock planning.
    frame, panel = packet["tree"]
    [bolt] = frame["children"]
    assert (frame["part_number"], panel["part_number"], bolt["part_number"]) == ("ASSY-FRAME", "BUY-PANEL", "BUY-BOLT")
    frame["net_needed"], panel["net_needed"], bolt["net_needed"] = 1, 2, 0
    for field in ("lead_days", "component_count", "shortage_count"):
        del packet[field]
    captured["work_order_types"] = []
    review = component_page(captured, BookComponentQuery())
    assert (review["component_count"], review["shortage_count"]) == (3, 2)
    assert component_page(captured, BookComponentQuery(path=(0,)))["rows"][0]["net_needed"] == 0
    assert all(row["lead_days"] is None and not row["can_force_work_order"] for row in review["rows"])
    captured["work_order_types"] = None
    captured["part_types"] = []
    assert next(
        row for row in component_page(captured, BookComponentQuery())["rows"] if row["part_number"] == "ASSY-FRAME"
    )["can_force_work_order"]


@pytest.mark.parametrize("name", ["PURCHASED", "SUB ASSEMBLY", "ROBOT WELD"])
def test_book_work_orders_follow_captured_type_settings_through_review_and_print(planning_handler, name):
    handler = planning_handler
    registry = handler.db
    for row in registry.list_part_types():
        registry.update_part_type(row["name"], is_work_order=False)
    if name == "ROBOT WELD":
        registry.add_part_type(name)
    registry.set_override("ASSY-FRAME", ticket_type=name, has_print=False)
    # Identically typed inventory leaves never produce assembly work orders.
    registry.set_override("BUY-BOLT", ticket_type=name, has_print=False)
    documents = handler._get_production_documents()
    request = {"aerials": ["UTLN1000"], "sections": {"checklist": False}}

    def prepare(selection, token):
        prepared = documents.prepare_production_book(selection, token * 32)
        captured = read_object(Path(prepared["resource"]["path"]).read_bytes())
        return prepared, captured

    def frame(capture):
        return next(
            row for row in component_page(capture, BookComponentQuery())["rows"] if row["part_number"] == "ASSY-FRAME"
        )

    # With everything disabled, neither a stale selection nor Force can enable a type.
    forced = {"work_orders": {name: True}}
    for section_selection in ({}, forced):
        _, excluded = prepare(
            {
                **request,
                "sections": request["sections"] | section_selection,
                "forced_work_order_part_numbers": ["ASSY-FRAME"],
            },
            "b",
        )
        assert excluded["work_order_types"] == []
        assert not frame(excluded)["can_force_work_order"]
        assert component_page(excluded, BookComponentQuery())["work_order_count"] == 0
        assert excluded["packets"][0][1]["wo_unit_qty"] == {}

    registry.update_part_type(name, is_work_order=True)
    prepared, eligible = prepare(request, "c")
    assert eligible["work_order_types"] == [name]
    assert frame(eligible)["can_force_work_order"]
    assert component_page(eligible, BookComponentQuery())["work_order_count"] == 1
    assert eligible["packets"][0][1]["wo_unit_qty"]["ASSY-FRAME"]["UTLN1000"] > 0
    _, deselected = prepare({**request, "sections": request["sections"] | {"work_orders": {name: False}}}, "d")
    assert component_page(deselected, BookComponentQuery())["work_order_count"] == 0
    assert not frame(deselected)["can_force_work_order"]

    # Render the original review after a subsequent policy change.
    registry.update_part_type(name, is_work_order=False)
    confirmed = {
        **request,
        "delivery_mode": "print",
        "preparation_id": prepared["view"]["preparation_id"],
        "accepted_warning_ids": prepared["view"]["warning_ids"],
    }
    result = documents.render_prepared_book(prepared["resource"], confirmed)
    names = [section for group in result["print_jobs"] for section in group["section_names"]]
    assert [section for section in names if section.startswith("wo_")] == ["wo_ASSY-FRAME"]


@pytest.mark.parametrize("name,eligible", [("PURCHASED", False), ("SUB_ASSEMBLY", False), ("SUB ASSEMBLY", True)])
def test_older_book_keeps_its_reviewed_work_order_eligibility(captured_book, name, eligible):
    origin, output, prepared, request, *_ = captured_book
    capture = read_object(Path(prepared["resource"]["path"]).read_bytes())
    capture["version"] = 1
    del capture["packets"][0][1]["work_order_count"]
    capture["work_order_types"] = [name]
    tree = capture["packets"][0][1]["tree"]
    next(row for row in tree if row["part_number"] == "ASSY-FRAME")["ticket_type"] = name
    for selection in capture["drawings"]["selections"]:
        if selection["part"]["part_number"] == "ASSY-FRAME":
            selection["part"]["ticket_type"] = name
    reviewed = next(
        row for row in component_page(capture, BookComponentQuery())["rows"] if row["part_number"] == "ASSY-FRAME"
    )
    assert reviewed["can_force_work_order"] is eligible
    data = Path(retain_preparation(capture, origin)["path"]).read_bytes()
    result = render_retained_book(
        data,
        preparation_sha256=sha256(data).hexdigest(),
        confirmation=request,
        origin=origin,
        directory=output,
        delivery_mode="print",
    )
    assert (
        any(section == "wo_ASSY-FRAME" for job in result["print_jobs"] for section in job["section_names"]) is eligible
    )


@pytest.mark.parametrize(
    ("fault", "expected_error", "message"),
    [
        ("preparation", ValueError, "Retained Book preparation changed"),
        ("selection", PreparationReviewError, "selection changed"),
        ("warnings", PreparationReviewError, "Confirm the warnings"),
        ("drawing", ArtifactError, "Retained Book PDF changed"),
        ("outside", ValueError, "outside its owned capture directory"),
        ("shared_output", ValueError, "outside its owned attempt"),
        ("manifest", ValueError, "manifest differs"),
        ("docx", ValueError, "no admitted renderer"),
    ],
)
def test_book_service_rejects_retained_input_failure_before_output(captured_book, fault, expected_error, message):
    origin, output, prepared, request, original, _shortage = captured_book
    resource = prepared["resource"]
    payload = read_object(Path(resource["path"]).read_bytes())
    if fault == "outside":
        row = payload["drawings"]["manifest"]["files"][0]
        path = row["path"]
        row["path"] = str(original)
        for selection in payload["drawings"]["selections"]:
            resolution = selection["resolution"]
            resolution["files"] = [str(original) if value == path else value for value in resolution["files"]]
        resource = retain_preparation(payload, origin)
    elif fault == "shared_output":
        payload["shared_output_path"] = str(output.parent)
        resource = retain_preparation(payload, origin)
    elif fault == "manifest":
        payload["drawings"]["manifest"]["files"].append(payload["drawings"]["manifest"]["files"][0])
        resource = retain_preparation(payload, origin)
    elif fault == "docx":
        # Model the exact selected DOCX row that would otherwise enter Word COM.
        row = payload["templates"]["manifest"]["files"][0]
        row["format"] = "docx"
        payload["templates"]["checklists"]["BASE-MULTI"] = {"base": "CHECKLIST", "resource": row}
        payload["templates"]["audits"]["BASE-MULTI"] = None
        resource = retain_preparation(payload, origin)
    retained = Path(resource["path"]).read_bytes()
    digest = sha256(retained).hexdigest()
    if fault == "preparation":
        retained = b"changed preparation"
    elif fault == "selection":
        request = {**request, "aerials": ["UTLN2000"]}
    elif fault == "warnings":
        request = {**request, "accepted_warning_ids": ["different-review"]}
    elif fault == "drawing":
        Path(payload["drawings"]["manifest"]["files"][0]["path"]).write_bytes(b"changed drawing")

    with pytest.raises(expected_error, match=message):
        render_retained_book(
            retained,
            preparation_sha256=digest,
            confirmation=request,
            origin=origin,
            directory=output,
            delivery_mode="pdf",
        )
    assert not list(output.iterdir())
