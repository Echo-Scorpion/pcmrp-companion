"""Tests for mixed sales-order unit resolution helpers."""

import os
import tempfile
from itertools import permutations
from pathlib import Path

import pytest
from pypdf import PdfReader

from book_builder.contract_json import read_object
from book_builder.main import IPCHandler
from book_builder.service.book_components import BookComponentQuery, component_page
from pcmrp.models import BomNode, TicketType
from tests import test_production_planning_baseline
from tests.book_preparation import render_reviewed_book
from tests.test_print_resolution import drawing

planning_handler = test_production_planning_baseline.planning_handler


def _make_handler():
    fd, db_path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    handler = IPCHandler(pcmrp_data_path=None, db_path=db_path)
    return handler, db_path


@pytest.mark.parametrize("section", ["production_orders_report", "checklist", "cover_only"])
def test_print_book_preserves_section_staple_groups(planning_handler, tmp_path, section):
    sections = {
        "cover": True,
        "shortage": False,
        "shipout": False,
        "checklist": False,
        "top_level_bom": False,
        "expanded_boms": False,
        "bom_comments": False,
        "work_orders": {},
    }
    if section == "checklist":
        for part in planning_handler.reader._tables["PARTMAST"]:
            if part["PARTNO"] == "UTLN1000":
                part["DESCRIPT"] = "UTLN35A SYNTHETIC UNIT"
        planning_handler.handle_request("refresh_data", {})
        folder = tmp_path / "templates" / "Production Checklists"
        folder.mkdir(parents=True)
        drawing(folder / "UTLN35A & UVN35A Production Checklist.pdf", "SYNTHETIC CHECKLIST")
        planning_handler.db.set_config("templates_path", str(folder.parent))
    if section != "cover_only":
        sections[section] = True
    result = render_reviewed_book(
        planning_handler._get_production_documents(),
        {
            "aerials": ["UTLN1000"],
            "sections": sections,
            "delivery_mode": "print",
        },
    )
    groups = result["print_jobs"]
    expected = "checklist_UTLN1000" if section == "checklist" else section
    assert [group["section_names"] for group in groups] == (
        [["cover"]] if section == "cover_only" else [["cover"], [expected]]
    )
    assert [group["staple"] for group in groups] == ([False] if section == "cover_only" else [False, True])
    assert planning_handler.handle_request("list_print_jobs", {}) == []


def test_group_units_for_book_packets_combines_kits_and_parts_per_sales_order():
    """Book packets should combine kit/part_order units by sales order."""
    handler, db_path = _make_handler()
    try:
        units = [
            {"unit_type": "aerial", "sales_order": "SO900", "part_number": "UTLN9000"},
            {"unit_type": "kit", "sales_order": "SO900", "part_number": "KIT-900-A", "parent_aerial_id": "UTLN9000"},
            {"unit_type": "kit", "sales_order": "SO900", "part_number": "KIT-900-B", "parent_aerial_id": "UTLN9000"},
            {"unit_type": "part_order", "sales_order": "SO901", "part_number": "PART-901-A"},
            {"unit_type": "part_order", "sales_order": "SO901", "part_number": "PART-901-B"},
        ]

        packets = handler._get_production_documents()._group_units_for_book_packets(units)

        assert len(packets) == 3
        assert packets[0]["packet_type"] == "aerial"
        assert len(packets[0]["units"]) == 1
        assert packets[1]["packet_type"] == "kit"
        assert packets[1]["combined"] is True
        assert len(packets[1]["units"]) == 2
        assert packets[2]["packet_type"] == "part_order"
        assert packets[2]["combined"] is True
        assert len(packets[2]["units"]) == 2
    finally:
        handler.db.close()
        try:
            os.unlink(db_path)
        except OSError:
            pass


def test_every_interleaving_keeps_kits_and_parts_with_their_sales_order(tmp_path):
    handler = IPCHandler(pcmrp_data_path=None, db_path=str(tmp_path / "packets.db"))
    try:
        documents = handler._get_production_documents()
        for category in ("kit", "part_order"):
            examples = [
                ("SO01", category, "first"),
                ("SO01", category, "second"),
                ("SO02", category, "third"),
                ("SO02", category, "fourth"),
                ("SO01", "part_order" if category == "kit" else "kit", "other"),
            ]
            for ordering in permutations(examples):
                units = [
                    {"sales_order": order, "unit_type": kind, "part_number": line} for order, kind, line in ordering
                ]
                packets = documents._group_units_for_book_packets(units)
                assert len(packets) == 3
                # The first occurrence sets the position. Preserve every line within each packet.
                for packet, (order, kind) in zip(
                    packets, dict.fromkeys((order, kind) for order, kind, _ in ordering), strict=True
                ):
                    assert packet["combined"] is True
                    assert (packet["sales_order"], packet["packet_type"]) == (order, kind)
                    assert [item["part_number"] for item in packet["units"]] == [
                        line for so, name, line in ordering if so == order and name == kind
                    ]
    finally:
        handler.db.close()


def test_packet_cover_options_for_combined_kit_packet_include_so_and_parent():
    """Combined kit packet cover should include SO+count header and parent aerial reference."""
    handler, db_path = _make_handler()
    try:
        packet = {
            "packet_type": "kit",
            "sales_order": "SO777",
            "combined": True,
            "units": [
                {"part_number": "KIT-777-A", "parent_aerial_id": "UTLN7770"},
                {"part_number": "KIT-777-B", "parent_aerial_id": "UTLN7771"},
            ],
        }
        subtitle, reference, serials, bom_mode = handler._get_production_documents()._packet_cover_options(packet)

        assert subtitle == "KIT MINI-BOOK"
        assert reference == "Parent Aerials: UTLN7770, UTLN7771"
        assert serials == ["SO777 - 2 Kits"]
        assert bom_mode == "root_expanded"
    finally:
        handler.db.close()
        try:
            os.unlink(db_path)
        except OSError:
            pass


def test_build_packet_root_node_keeps_unit_as_top_level_for_exploded_bom():
    """Combined kit packets should render the kit part itself as the exploded BOM root."""
    handler, db_path = _make_handler()
    try:
        child = BomNode(
            part_number="KIT-CHILD-1",
            description="Child Component",
            model_no="",
            rev_level="A",
            level=1,
            qty_per=1,
            qty_required=1,
            on_hand=0,
            effective_available=0,
            part_assy="P",
            locate="BIN-1",
            uom="EA",
            item_number="0001",
            refdesmemo="",
            net_needed=1,
            ticket_type=TicketType.PURCHASED,
            children=[],
        )

        root = handler._get_production_documents()._build_packet_root_node(
            {
                "unit_type": "kit",
                "part_number": "700387-01",
                "description": "KIT ROOT",
            },
            [child],
            root_planning={"qty_required": 1, "planning_available": 0, "to_make": 1, "competing_demand": 0},
            valid_types={"ASSEMBLY", "PURCHASED", "WELD", "FAB", "SUB_ASSEMBLY"},
            overrides={},
        )

        assert root.part_number == "700387-01"
        assert len(root.children) == 1
        assert root.children[0].part_number == "KIT-CHILD-1"
    finally:
        handler.db.close()
        try:
            os.unlink(db_path)
        except OSError:
            pass


def test_build_packet_root_node_applies_shipout_override_for_top_level_scanning():
    """Top-level synthetic roots should honor overrides so shipout scans don't miss kits."""
    handler, db_path = _make_handler()
    try:
        root = handler._get_production_documents()._build_packet_root_node(
            {
                "unit_type": "kit",
                "part_number": "703045-01",
                "description": "KIT SHIPOUT ROOT",
            },
            [],
            root_planning={"qty_required": 1, "planning_available": 0, "to_make": 1, "competing_demand": 0},
            valid_types={"ASSEMBLY", "PURCHASED", "SHIPOUT"},
            overrides={"703045-01": "SHIPOUT"},
        )

        assert str(root.ticket_type) == "SHIPOUT"
        assert root.is_override is True
    finally:
        handler.db.close()
        try:
            os.unlink(db_path)
        except OSError:
            pass


@pytest.mark.parametrize("root", ["KIT-ROOT", "DIRECT-ROOT"])
@pytest.mark.parametrize(("paint", "needed"), [(0.2, 0.7), (1.2, 0)])
def test_expanded_book_root_keeps_its_canonical_shortage_and_work_order(planning_handler, root, paint, needed):
    handler = planning_handler
    tables = handler.reader._tables
    original = tables["PARTMAST"][0]
    tables["PARTMAST"] = [
        {**original, "PARTNO": root, "ONHAND": 0.1, "AREA2QTY": paint},
        {**original, "PARTNO": "CHILD", "PART_ASSY": "P", "ONHAND": 0.1, "AREA2QTY": 0.2},
    ]
    tables["SALES"] = [{**tables["SALES"][0], "PARTNO": root, "SONO": "S1", "ORQTYREQ": 1}]
    tables["BOM"] = [{"BOMNO": root, "PARTNO": "CHILD", "QTYPER": 1, "ITEMNO": "01"}]
    handler.db.set_override(root, ticket_type="FAB")
    handler.handle_request("refresh_data", {})
    documents = handler._get_production_documents()
    request = {"sales_order": ["S1"], "sections": {"checklist": False}}
    prepared = documents.prepare_production_book(request, "a" * 32)
    capture = read_object(Path(prepared["resource"]["path"]).read_bytes())
    packet = capture["packets"][0][1]
    row = component_page(capture, BookComponentQuery())["rows"][0]
    assert (row["qty_required"], row["on_hand"], row["net_needed"]) == (1, 0.3 if needed else 1.3, needed)
    child = component_page(capture, BookComponentQuery(path=(0,)))["rows"][0]
    assert (child["qty_required"], child["on_hand"]) == (needed, 0.3)
    assert packet["wo_unit_qty"] == ({root: {root: 1}} if needed else {})
    confirmed = {
        **request,
        "preparation_id": prepared["view"]["preparation_id"],
        "accepted_warning_ids": prepared["view"]["warning_ids"],
        "delivery_mode": "print",
    }
    # The original must still print exactly what was captured after live stock changes.
    tables["PARTMAST"][0]["ONHAND"] = 200
    handler.handle_request("refresh_data", {})
    rendered = documents.render_prepared_book(prepared["resource"], confirmed)
    assert any(f"wo_{root}" in job["section_names"] for job in rendered["print_jobs"]) == bool(needed)


@pytest.mark.parametrize("stored_override", [None, "SUB_ASSEMBLY"])
def test_direct_order_root_and_nested_work_order_use_shared_subassembly_spelling(planning_handler, stored_override):
    handler = planning_handler
    tables = handler.reader._tables
    template = tables["PARTMAST"][0] | {"LOCATE": "S/A", "ONHAND": 0, "AREA2QTY": 0}
    tables["PARTMAST"] = [
        template | {"PARTNO": "DIRECT-ROOT"},
        template | {"PARTNO": "NESTED"},
        template | {"PARTNO": "BOLT", "PART_ASSY": "P"},
    ]
    tables["SALES"] = [tables["SALES"][0] | {"PARTNO": "DIRECT-ROOT", "SONO": "S1", "ORQTYREQ": 1}]
    tables["BOM"] = [
        {"BOMNO": parent, "PARTNO": part, "QTYPER": 1, "ITEMNO": "01"}
        for parent, part in (("DIRECT-ROOT", "NESTED"), ("NESTED", "BOLT"))
    ]
    # Model an imported registry with the shop's spaced name and an older saved override.
    handler.db.update_part_type("SUB ASSEMBLY", is_work_order=True)
    if stored_override:
        handler.db.set_override("DIRECT-ROOT", ticket_type=stored_override)
        handler.db.set_override("NESTED", ticket_type=stored_override)
    handler.handle_request("refresh_data", {})
    request = {"sales_order": ["S1"], "sections": {"checklist": False, "work_orders": {"SUB ASSEMBLY": True}}}
    prepared = handler._get_production_documents().prepare_production_book(request, "c" * 32)
    capture = read_object(Path(prepared["resource"]["path"]).read_bytes())
    assert capture["work_order_types"] == ["SUB ASSEMBLY"]
    assert component_page(capture, BookComponentQuery())["work_order_count"] == 2
    for path, part in (((), "DIRECT-ROOT"), ((0,), "NESTED")):
        [row] = component_page(capture, BookComponentQuery(path=path))["rows"]
        assert (row["part_number"], row["ticket_type"], row["can_force_work_order"]) == (part, "SUB ASSEMBLY", True)


def test_appended_report_keeps_all_canonical_rows(planning_handler):
    params = {"aerials": ["UTLN1000"], "sections": {"checklist": False, "production_orders_report": True}}
    # Source stock changes make the make row fully covered, but the Book's
    # appended report must retain it instead of applying the needs-only filter.
    for part in planning_handler.reader._tables["PARTMAST"]:
        if part["PARTNO"] == "ASSY-FRAME":
            part["ONHAND"] = 1000
    planning_handler.handle_request("refresh_data", {})
    rows = planning_handler.handle_request("get_production_orders_data", {"aerials": ["UTLN1000"]})["items"]
    assert next(row for row in rows if row["part_number"] == "ASSY-FRAME")["net_needed"] == 0
    result = render_reviewed_book(planning_handler._get_production_documents(), {**params, "delivery_mode": "print"})
    report = next(group for group in result["print_jobs"] if group["section_names"] == ["production_orders_report"])
    text = "\n".join(page.extract_text() for page in PdfReader(report["output_path"]).pages)
    assert "ASSY-FRAME" in text


@pytest.mark.parametrize("sections", [{"checklist": False}, {"checklist": False, "production_orders_report": False}])
def test_appended_report_is_opt_in(planning_handler, sections):
    result = render_reviewed_book(
        planning_handler._get_production_documents(), {"aerials": ["UTLN1000"], "sections": sections}
    )
    assert "production_orders_report" not in [section["name"] for section in result["sections"]]
