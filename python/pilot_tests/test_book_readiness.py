"""A readiness check is an Inventory read, independent of Book admission."""

import json
from datetime import date

import dbf

from book_builder.service.api import AssemblyPage
from book_builder.service.inventory import AssemblySearchQuery
from book_builder.service.inventory_view import LocalInventoryViews
from pilot_tests.test_service_policy import baseline
from tests.test_source_generation import prepare, source_files


def check(view, **params):
    query = AssemblySearchQuery.model_validate_json(json.dumps(params))
    result = view.read("assemblies", query.model_dump(mode="json"))["result"]
    return AssemblyPage.model_validate_json(json.dumps(result))


def test_selected_roots_use_published_shortages_and_keep_nonassemblies_and_missing_units(tmp_path):
    source = prepare(
        tmp_path / "source",
        source_files(
            tmp_path / "fixture",
            stock=0,
            ordered=0,
            extra_parts=[dict(PARTNO="UTLN-HELD", PART_ASSY="P")],
        ),
    )
    with LocalInventoryViews().open(source, baseline(), date(2026, 10, 19)) as view:
        catalog = check(view)
        units = {"scope": "aerial", "numbers": ["UTLN-TEST", "UTLN-HELD", "UTLN-UNKNOWN"]}
        first = check(view, book_selection=units, limit=2)
        assert first.total == 3 and first.items == ()
        assembly, held = first.unit_checks
        assert assembly.part_number == "UTLN-TEST" and assembly.status == "assembly"
        assert assembly.sales_order == "SO1" and assembly.need_by == date(2026, 10, 20)
        assert assembly.shortage_count == 1 and assembly.short_parts == ("COMP",)
        assert held.status == "part" and held.shortage_count is None and held.need_by is None
        [missing] = check(view, book_selection=units, offset=2).unit_checks
        assert missing.status == "missing" and missing.part_number == "UTLN-UNKNOWN"
        assert check(view) == catalog


def test_sales_selection_exposes_missing_nested_parts_and_unresolved_orders_without_losing_valid_units(tmp_path):
    source = prepare(
        tmp_path / "source",
        source_files(
            tmp_path / "fixture",
            extra_bom_lines=[dict(BOMNO="COMP", PARTNO="NO-RECORD", ITEMNO="020", QTY=2)],
        ),
    )
    with LocalInventoryViews().open(source, baseline(), date(2026, 10, 19)) as view:
        selected = {"scope": "sales", "numbers": ["SO1", "SO-NOT-OPEN"]}
        first, missing = check(view, book_selection=selected).unit_checks
        assert first.part_number == "UTLN-TEST" and first.missing_parts == ("NO-RECORD",)
        assert first.missing_count == 1
        assert first.shortage_count is None and first.short_parts == ("COMP",)
        assert missing.status == "order_missing" and missing.sales_order == "SO-NOT-OPEN"
        assert missing.part_number is None and missing.shortage_count is None


def test_repeated_sales_lines_only_report_shortages_for_the_selected_demand(tmp_path):
    # Each line needs ten. Stock covers only the earliest line, which was entered second.
    data = source_files(tmp_path / "fixture", stock=10, ordered=0, aggregate_on_order=0)
    sales = tmp_path / "fixture" / "SALES.DBF"
    with dbf.Table(str(sales)) as lines:
        for order, due in (("SO1", "10/19/2026"), ("SO2", "10/21/2026")):
            lines.append(dict(SONO=order, PARTNO="UTLN-TEST", ORQTYREQ=1, COMPLETE="N", DATEREQ=due))
    data["SALES.DBF"] = sales.read_bytes()
    source = prepare(tmp_path / "source", data)
    with LocalInventoryViews().open(source, baseline(), date(2026, 10, 19)) as view:
        sales_units = check(view, book_selection={"scope": "sales", "numbers": ["SO1", "SO2"]})
        first, later = sales_units.unit_checks
        assert (first.sales_order, first.need_by) == ("SO1", date(2026, 10, 19))
        assert first.shortage_count == 0 and first.short_parts == ()
        assert (later.sales_order, later.need_by) == ("SO2", date(2026, 10, 21))
        assert later.shortage_count == 1 and later.short_parts == ("COMP",)
        by_part = check(view, book_selection={"scope": "aerial", "numbers": ["UTLN-TEST"]})
        assert by_part.unit_checks == (first,)
