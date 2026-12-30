"""Purchasing supplier terms use exact source identities, units and recorded prices."""

import json
from datetime import date
from decimal import Decimal
from uuid import uuid4

import dbf
import pytest

from pcmrp import supplier_terms
from pcmrp.supplier_terms import export_catalog, project_suppliers, read_supplier_parts

PART = {"PARTNO": " P-1 ", "UNIT": "EA", "POUNIT": "BOX", "PORATIO": Decimal("12.5")}
ADDRESS = {"ID": "V1", "NAME": "Sample supplier", "TYPE": "VEN", "STATUS": "APP", "TERMS": "NET 30"}
SID = "S-1-5-21-101-102-103-1000"


def relationship(**values):
    return {
        "PARTNO": "p-1",
        "VENDID": "v1 ",
        "VENDNAME": "Old display name",
        "PREFER": 1,
        "VENDPN": "S-01",
        "VENDLEAD": Decimal("2.125"),
        "PRICEDATE": date(2026, 12, 3),
        "VENDCURNCY": "",
        **{f"STDCOST{i}": None for i in range(1, 16)},
        "STDCOST1": Decimal("0.123456"),
        **{f"QTYL{i}": None for i in range(2, 16)},
        "QTYL2": Decimal("2"),
        "STDCOST2": Decimal("0.1"),
        **values,
    }


def test_export_reports_the_actual_vendor_terms_and_converts_po_breaks_to_stock_exactly():
    rows = [relationship(), relationship(VENDID="v2", PREFER=2, STDCOST1=Decimal("0.543201"))]
    table = project_suppliers([PART], rows, [ADDRESS, ADDRESS | {"ID": "V2", "NAME": "Other supplier", "STATUS": ""}])
    part = table["P-1"]
    assert part["pack_size_stock"] == part["stock_per_purchase_unit"] == "12.5"
    first, second = part["options"]
    assert first == {
        "supplier_id": "V1",
        "name": "Sample supplier",
        "vendor_part_number": "S-01",
        "selectable": True,
        "review_reason": None,
        "source_status": "APP",
        "payment_terms": "NET 30",
        "currency": None,  # Price in the base currency, never inferred USD
        "price_breaks": [
            {"minimum_stock": "0", "minimum_purchase": "0", "price_per_stock_unit": "0.123456"},
            {"minimum_stock": "25", "minimum_purchase": "2", "price_per_stock_unit": "0.1"},
        ],
        "lead_time_days": "2.125",
        "price_date": "2026-12-03",
        "ship_to_address": None,
    }
    assert second["supplier_id"] == "V2" and second["source_status"] is None and second["selectable"]
    assert second["price_breaks"][0]["price_per_stock_unit"] == "0.543201"


@pytest.mark.parametrize(
    ("masters", "relations", "addresses", "reason"),
    [
        ([PART, PART], [relationship()], [ADDRESS], "part records"),
        ([PART], [relationship(), relationship()], [ADDRESS], "part–vendor links"),
        ([PART], [relationship()], [ADDRESS, ADDRESS], "unique address-book"),
        ([PART], [relationship()], [], "unique address-book"),
        ([PART], [relationship(VENDID="")], [ADDRESS], "no vendor ID"),
        ([PART], [relationship()], [ADDRESS | {"TYPE": "CUS"}], "VEN vendor type"),
        ([PART], [relationship()], [ADDRESS | {"TYPE": "DIS"}], "discontinued"),
        ([PART], [relationship()], [ADDRESS | {"STATUS": "DIS"}], "discontinued"),
        ([PART], [relationship()], [ADDRESS | {"STATUS": "PRB"}], "Review"),
        ([PART], [relationship()], [ADDRESS | {"STATUS": "OTH"}], "Review"),
    ],
)
def test_buyer_cannot_select_an_ambiguous_or_unverified_vendor(masters, relations, addresses, reason):
    (option,) = project_suppliers(masters, relations, addresses)["P-1"]["options"]
    assert not option["selectable"] and reason in option["review_reason"]
    if addresses and addresses[0]["TYPE"] != "VEN":
        assert option["name"] != ADDRESS["NAME"] and option["payment_terms"] is None


@pytest.mark.parametrize(
    ("changes", "conversion", "pack"),
    [
        ({"POUNIT": "EA", "PORATIO": Decimal("1")}, "1", None),
        ({"UNIT": "FT", "POUNIT": "YD", "PORATIO": Decimal("3")}, "3", None),
        ({"POUNIT": "EA", "PORATIO": Decimal("12")}, None, None),
        ({"UNIT": "PKG", "POUNIT": "PKG", "PORATIO": Decimal("2")}, "2", "2"),
        ({"UNIT": "PKG", "POUNIT": "PKG", "PORATIO": Decimal("1")}, "1", None),
        ({"POUNIT": "", "ORDMULT": 24}, None, None),
        ({"POUNIT": "EA", "PORATIO": None}, "1", None),
        ({"PORATIO": Decimal(0)}, None, None),
    ],
)
def test_unit_conversion_and_order_multiples_do_not_invent_a_physical_pack(changes, conversion, pack):
    part = project_suppliers([PART | changes], [relationship()], [ADDRESS])["P-1"]
    assert part["stock_per_purchase_unit"] == conversion and part["pack_size_stock"] == pack
    if conversion is None:
        assert part["options"][0]["price_breaks"] == [
            {"minimum_stock": "0", "minimum_purchase": "0", "price_per_stock_unit": "0.123456"},
            {"minimum_stock": None, "minimum_purchase": "2", "price_per_stock_unit": "0.1"},
        ]
        assert "conversion" in part["options"][0]["review_reason"]


def test_unknown_price_and_lead_never_borrow_from_another_vendor_or_claim_free_same_day():
    row = relationship(STDCOST1=Decimal(0), STDCOST2=None, QTYL2=None, VENDLEAD=Decimal(0), PRICEDATE=None)
    (option,) = project_suppliers([PART], [row], [ADDRESS])["P-1"]["options"]
    assert option["price_breaks"] == [] and option["lead_time_days"] is None and option["price_date"] is None


@pytest.mark.parametrize("bad", [{"QTYL3": Decimal("1"), "STDCOST3": 2}, {"QTYL3": 2}, {"STDCOST3": 2}])
def test_inconsistent_price_levels_do_not_quote_the_previous_rate(bad):
    (option,) = project_suppliers([PART], [relationship(**bad)], [ADDRESS])["P-1"]["options"]
    assert option["price_breaks"] == [
        {"minimum_stock": "0", "minimum_purchase": "0", "price_per_stock_unit": "0.123456"}
    ]
    assert "conflict" in option["review_reason"]


def test_a_known_po_tier_without_a_base_price_or_stock_unit_is_shown_only_for_its_purchase_quantity():
    row = relationship(STDCOST1=None, QTYL2=Decimal("200.375"), STDCOST2=Decimal("0.015001"))
    part = project_suppliers([PART | {"UNIT": ""}], [row], [ADDRESS])["P-1"]
    assert part["stock_unit"] is None
    (option,) = part["options"]
    assert option["selectable"] and "purchase units" in option["review_reason"]
    assert option["price_breaks"] == [
        {"minimum_stock": None, "minimum_purchase": "200.375", "price_per_stock_unit": "0.015001"}
    ]


def write_table(path, fields, rows):
    table = dbf.Table(str(path), fields)
    with table:
        for row in rows:
            table.append(row)


def write_sources(root):
    root.mkdir()
    write_table(root / "PARTMAST.DBF", "PARTNO C(16); UNIT C(6); POUNIT C(6); PORATIO N(14,6); ORDMULT N(5,0)", [PART])
    fields = (
        "PARTNO C(16); VENDID C(9); VENDNAME C(41); VENDPN C(30); VENDCURNCY C(10); "
        "VENDLEAD N(6,3); PRICEDATE D; PREFER N(3,0); "
        + "; ".join(f"QTYL{i} N(13,3)" for i in range(2, 16))
        + "; "
        + "; ".join(f"STDCOST{i} N(14,6)" for i in range(1, 16))
    )
    write_table(root / "PARTVEND.DBF", fields, [relationship()])
    write_table(
        root / "ADDRBOOK.DBF",
        "ID C(9); NAME C(41); TYPE C(3); STATUS C(3); TERMS C(20); COMMENT M; ADDRESS C(40)",
        [ADDRESS | {"COMMENT": "private memo", "ADDRESS": "private address"}],
    )


def test_real_dbf_export_uses_only_projected_scalar_fields_and_preserves_input_bytes(tmp_path):
    source = tmp_path / "source"
    write_sources(source)
    # The memo file is unnecessary and must never be read.
    next(source.glob("*.[dD][bB][tT]")).unlink()
    before = {p.name: p.read_bytes() for p in source.iterdir()}
    destination = tmp_path / "derived.json"
    instance = str(uuid4())
    export_catalog(source, destination, service_instance=instance, actor_sid=SID)
    catalog = json.loads(destination.read_bytes())
    assert catalog["schema_version"] == 2 and catalog["actor_sid"] == SID and catalog["service_instance"] == instance
    assert catalog["captured_at"].endswith("Z")
    assert catalog["parts"] == project_suppliers([PART], [relationship()], [ADDRESS])
    assert "private" not in destination.read_text()
    assert before == {p.name: p.read_bytes() for p in source.iterdir()}


def test_even_a_whole_missing_record_or_a_changed_second_read_preserves_prior_catalog(tmp_path, monkeypatch):
    source = tmp_path / "source"
    write_sources(source)
    destination = tmp_path / "derived.json"
    destination.write_bytes(b"prior verified catalog")
    instance = str(uuid4())
    with monkeypatch.context() as patch:
        original = supplier_terms._read_projection
        count = 0

        def changed(reader):
            nonlocal count
            count += 1
            result = original(reader)
            if count == 2:
                result["PARTVEND"][0]["STDCOST1"] = Decimal("2")
            return result

        patch.setattr(supplier_terms, "_read_projection", changed)
        with pytest.raises(ValueError, match="changed during"):
            export_catalog(source, destination, service_instance=instance, actor_sid=SID)
    path = source / "PARTVEND.DBF"
    data = path.read_bytes()
    path.write_bytes(data[: int.from_bytes(data[8:10], "little")] + b"\x1a")
    with pytest.raises(ValueError, match="Record count"):
        export_catalog(source, destination, service_instance=instance, actor_sid=SID)
    assert destination.read_bytes() == b"prior verified catalog"


def test_unrelated_contacts_and_unknown_parts_are_absent(tmp_path):
    assert not project_suppliers([PART], [relationship(PARTNO="ORPHAN")], [ADDRESS])
    with pytest.raises(FileNotFoundError):
        read_supplier_parts(tmp_path)
    with pytest.raises(ValueError, match="outside pc/MRP"):
        export_catalog(tmp_path, tmp_path / "PARTVEND.DBF", service_instance=str(uuid4()), actor_sid=SID)


def test_posting_uses_the_recorded_purchase_unit_and_requires_an_actual_conversion():
    def captured(unit, ratio):
        master = PART | {"POUNIT": unit, "PORATIO": ratio}
        return project_suppliers([master], [relationship()], [ADDRESS], for_posting=True)["P-1"]

    box = captured("BX", Decimal("12"))
    assert (box["purchase_unit"], box["stock_per_purchase_unit"]) == ("BX", "12")
    blank = captured("", Decimal(1))
    assert (blank["purchase_unit"], blank["stock_per_purchase_unit"]) == ("EA", "1")
    assert captured("EA", None)["stock_per_purchase_unit"] is None
    assert captured("", Decimal("12"))["stock_per_purchase_unit"] is None


def test_posting_requires_both_package_labels_and_the_original_pack_ratio():
    def capture(label):
        part = PART | {"UNIT": "PKG", "POUNIT": label, "PORATIO": Decimal("2")}
        return project_suppliers([part], [relationship()], [ADDRESS], for_posting=True)["P-1"]

    linked = capture("PKG")
    assert linked["stock_per_purchase_unit"] == linked["pack_size_stock"] == "2"
    assert linked["options"][0]["price_breaks"][1]["minimum_stock"] == "4"
    assert capture("")["stock_per_purchase_unit"] is None
