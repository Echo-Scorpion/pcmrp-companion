import csv
import io
from datetime import date

import pytest

from book_builder.service.bom_release_file import CORE_FIELDS, Unrepresentable, format_native_bom
from book_builder.service.bom_values import EngineeringBomLine


def occurrence(identifier, part="093229", qty=1):
    return EngineeringBomLine(
        line_id=identifier,
        part_number=part,
        item_number="10",
        quantity=qty,
        reference='Use "A", café',
        effective_from="2026-12-07",
        effective_to=None,
    )


def data():
    original = occurrence("one")
    record = dict(
        BOMNO="ROOT",
        BOMDESCRI="Original engineering header",
        PARTNO="093229",
        ITEMNO=10,
        QTY=1,
        PART_ASSY="P",
        REFDESMEMO=original.reference,
        SDATE=date(2026, 12, 7),
        EDATE=None,
        STAGEBIN="ST-6",
        ALTPART1="ALT",
        KEYID="old-id",
    )
    masters = {
        "093229": {"PART_ASSY": "P", "DESCRIPT": "Original"},
        "OTHER": {"PART_ASSY": "P", "DESCRIPT": "Alternate"},
    }
    fields = (*CORE_FIELDS, "KEYID", "ALTPART1", "STAGEBIN")
    return original, record, masters, fields


def test_native_file_preserves_padded_part_identity_signed_quantities_dates_memos_and_extra_fields():
    original, record, masters, fields = data()
    duplicate = occurrence("two", qty=-2.25).model_dump()
    payload = format_native_bom(
        "ROOT", "Part description", [original.model_dump(), duplicate], [original], [record], masters, fields
    )
    assert payload.startswith(b'"BOMNO","BOMDESCRI",') and payload.endswith(b"\r\n")
    imported = list(csv.DictReader(io.StringIO(payload.decode("cp1252"), newline="")))
    assert len(imported) == 2 and "KEYID" not in imported[0]
    assert imported[0]["ALTPART1"] == "ALT" and imported[0]["STAGEBIN"] == "ST-6"
    assert imported[0]["BOMDESCRI"] == "Original engineering header" and imported[0]["REFDESMEMO"] == original.reference
    assert imported[1]["QTY"] == "-2.2500" and imported[1]["PARTNO"] == "093229" and imported[1]["ITEMNO"] == "10"
    assert imported[1]["SDATE"] == "12/07/2026" and imported[1]["EDATE"] == ""


def test_native_labor_and_unspecified_classification():
    original, record, masters, fields = data()
    record["PART_ASSY"] = masters["093229"]["PART_ASSY"] = "L"
    approved = [original.model_dump()]
    csv_bytes = format_native_bom("ROOT", "Root", approved, [original], [record], masters, fields)
    assert next(csv.DictReader(io.StringIO(csv_bytes.decode("cp1252"))))["PART_ASSY"] == "L"
    record["PART_ASSY"] = ""
    with pytest.raises(Unrepresentable):
        format_native_bom("ROOT", "Root", approved, [original], [record], masters, fields)


@pytest.mark.parametrize(
    "alter",
    ["quantity", "unit-length", "missing_component", "unknown_field", "line_count", "item", "encoding", "empty"],
)
def test_refuses_lossy_native_release(alter):
    original, record, masters, fields = data()
    lines = [original.model_dump()]
    if alter == "quantity":
        lines[0]["quantity"] = 1.23456
    if alter == "unit-length":
        lines[0]["quantity"] = -10000000
    if alter == "missing_component":
        masters.clear()
    if alter == "unknown_field":
        fields = (*fields, "CUSTOM")
        record["CUSTOM"] = "keep"
    if alter == "line_count":
        record["PARTNO"] = "WRONG"
    if alter == "item":
        lines[0]["item_number"] = "B"
    if alter == "encoding":
        lines[0]["reference"] = "☃"
    if alter == "empty":
        lines = []
    with pytest.raises(Unrepresentable):
        format_native_bom("ROOT", "Root", lines, [original], [record], masters, fields)


def test_new_bom_uses_parent_master_but_existing_blank_bom_label_stays_blank():
    from book_builder.service.bom_release_file import native_bom_rows

    original, record, masters, fields = data()
    added = occurrence("new", "OTHER").model_dump()
    first = native_bom_rows("ROOT", "Inventory description", [added], [], [], masters, fields)
    assert first.proposed[0]["BOMDESCRI"] == "Inventory description"
    existing = native_bom_rows(
        "ROOT", "Inventory description", [added], [original], [record | {"BOMDESCRI": ""}], masters, fields
    )
    assert existing.proposed[0]["BOMDESCRI"] == ""
    replaced = native_bom_rows("ROOT", "Inventory description", [added], [original], [record], masters, fields)
    assert replaced.proposed[0]["BOMDESCRI"] == record["BOMDESCRI"]


@pytest.mark.parametrize(
    ("numbers", "retained", "expected"),
    [
        (["1", "2", "0003", "", ""], [0, 1, 2], ["1", "2", "0003", "4", "5"]),
        (["", "", "2", "", "10"], [2, 4], ["0", "1", "2", "3", "10"]),
        (["2", "", "3"], [0, 2], ["2", "", "3"]),
        (["2", "", "2"], [0, 2], ["2", "", "2"]),
        (["", ""], [], ["1", "2"]),
        (["9999", ""], [0], ["9999", ""]),
        (["", "3"], [0, 1], ["", "3"]),
        (["10", "", "4"], [0, 2], ["10", "", "4"]),
        (["bad", ""], [0], ["bad", ""]),
    ],
)
def test_assigns_only_unambiguous_new_blank_items(numbers, retained, expected):
    from book_builder.service.bom_items import fill_new_item_numbers

    lines = [{"line_id": str(index), "item_number": item} for index, item in enumerate(numbers)]
    original = [lines[index] for index in retained]
    assigned = fill_new_item_numbers(lines, original)
    assert [row["item_number"] for row in assigned] == expected
    assert [row["item_number"] for row in lines] == numbers
