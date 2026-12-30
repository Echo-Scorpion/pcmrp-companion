"""Use narrow synthetic pc/MRP DBFs. History never changes the allocator's incoming supply."""

import json
from datetime import date

import pytest

from book_builder.service.inventory_view import LocalInventoryViews
from pcmrp.source_capture import CaptureError
from tests.test_source_generation import prepare, source_files, write_table
from tests.test_supplier_terms import ADDRESS, relationship


def purchase_source(root, *, recorded_vendor="Tool Supply", closed_part="COMP"):
    data = source_files(root / "core", root_description="Practice frame")
    extra = root / "history"
    extra.mkdir()
    base = {
        "PONO": "000007",
        "ITEMNO": "01",
        "PARTNO": "COMP",
        "ONORDER": 9,
        "QTYREC": 2,
        "REJQTY": 1,
        "CONTRACT": "SO-000231",
        "ORDATEREQ": date(2026, 10, 3),
        "ORSHIPDATE": date(2026, 10, 2),
        "RVSHIPDATE": "10/03/2026",
        "CONFIRMED": True,
        "FREIGHT": 8,
        "DISCOUNT": 3.25,
        "TAXR": 7.125,
        "COMPLETE": "N",
        "PODATE": date(2026, 10, 1),
        "DLRYDATE": "10/04/2026",
        "UNIT": "EA",
        "COST": 12.345678,
        "VENDOR1": recorded_vendor,
        "ACCOUNTNO": "V001",
        "TERMS": "Net 15",
        "PHONE": "PRIVATE CONTACT",
    }
    write_table(
        extra,
        "PURCHASE",
        "PONO C(6); ITEMNO C(4); PARTNO C(20); ONORDER N(12,2); QTYREC N(12,2); "
        "COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4); "
        "PODATE D; COST N(14,6); ACCOUNTNO C(10); VENDOR1 C(254); TERMS C(20); PHONE C(40); "
        "REJQTY N(12,2); CONTRACT C(21); ORDATEREQ D; ORSHIPDATE D; RVSHIPDATE C(10); "
        "CONFIRMED L; FREIGHT N(6,2); DISCOUNT N(6,2); TAXR N(8,4)",
        [
            base,
            base | {"PONO": "000005", "PARTNO": closed_part, "COMPLETE": "Y", "QTYREC": 9},
            base | {"PONO": "000009", "DLRYDATE": "", "QTYREC": 0, "REJQTY": 0, "CONTRACT": ""},
            base | {"PONO": "000002", "PARTNO": "NONINVENTORY"},
        ],
    )
    fields = (
        "PARTNO C(16); VENDID C(9); VENDNAME C(41); VENDPN C(30); VENDCURNCY C(10); "
        "VENDLEAD N(6,3); PRICEDATE D; PREFER N(3,0); "
        + "; ".join(f"QTYL{i} N(13,3)" for i in range(2, 16))
        + "; "
        + "; ".join(f"STDCOST{i} N(14,6)" for i in range(1, 16))
    )
    write_table(extra, "PARTVEND", fields, [relationship(PARTNO="COMP", VENDID="V001")])
    write_table(
        extra,
        "ADDRBOOK",
        "ID C(9); NAME C(41); TYPE C(3); STATUS C(3); TERMS C(20); ADDRESS C(40)",
        [
            ADDRESS | {"ID": "V001", "NAME": "Tool Supply", "ADDRESS": "PRIVATE ADDRESS", "TERMS": "Net 15"},
            {"ID": "X", "TYPE": "CUS", "NAME": "PRIVATE CUSTOMER"},
        ],
    )
    return data | {path.name: path.read_bytes() for path in extra.iterdir()}


def _view(generation):
    from pilot_tests.test_service_policy import baseline

    return LocalInventoryViews().open(generation, baseline(), date(2026, 10, 8))


def test_one_generation_links_terms_and_retained_order_history_without_exposing_private_columns(tmp_path):
    sealed = prepare(tmp_path / "generation", purchase_source(tmp_path))
    with sealed.open_reader() as (reader, supply):
        assert [(row.quantity_ordered, row.quantity_received) for row in supply] == [(9, 2), (9, 0)]
        for name in ("source_purchase_history", "source_supplier_terms"):
            for row in reader.snapshot.conn.execute(f"SELECT * FROM {name}"):
                assert "PRIVATE" not in json.dumps(dict(row))
    with _view(sealed) as view:

        def report(**patch):
            return view.read("buyer_report", {"scope": "open", "limit": 50, "offset": 0, "search": "", **patch})[
                "result"
            ]

        page = report()
        assert page["total"] == 2 and page["late_count"] == 1 and page["partial_count"] == 1
        assert page["undated_count"] == 1 and page["excluded_count"] == 1
        assert report(scope="late")["items"] == report(scope="partial")["items"]
        first, second = page["items"]
        assert first["po_number"] == "000007" and first["item_number"] == "01" and first["late"]
        assert first["cost"] == "12.345678" and first["currency"] is None
        assert first["stock_open"] == "7" and first["terms"] == "Net 15"
        assert first["rejected"] == "1" and first["related_document"] == "SO-000231"
        assert first["acknowledged"] is True and first["due_date"] == "2026-10-04"
        assert first["original_required"] == "2026-10-03" and first["original_ship"] == "2026-10-02"
        assert first["revised_ship"] == "2026-10-03" and first["freight"] == "8"
        assert first["discount_percent"] == "3.25" and first["tax_percent"] == "7.125"
        assert second["rejected"] == "0" and second["related_document"] is None
        assert report(search="*Tool* & 000231")["items"] == [first]
        assert second["due_date"] is None and not second["late"]
        assert report(search="*Tool* & *COMP*")["total"] == 2
        assert report(scope="history", part_number="COM")["total"] == 0
        history = report(scope="history", part_number="COMP")
        assert history["total"] == 3
        closed = next(line for line in history["items"] if line["po_number"] == "000005")
        assert closed["status"] == "closed" and closed["stock_open"] == "0" and not closed["late"]
        assert report(scope="excluded")["items"][0]["stock_open"] is None
        terms = view.read("supplier_terms", {"part_number": "COMP"})["result"]
        option = terms["options"][0]
        assert option["supplier_id"] == "V001" and option["name"] == "Tool Supply" and option["selectable"]
        assert option["payment_terms"] == "Net 15" and option["ship_to_address"] is None
        selection = {
            "supplier_id": "V001",
            "supplier_name": "Tool Supply",
            "lines": [
                {
                    "part_number": "COMP",
                    "stock_unit": terms["stock_unit"],
                    "purchase_unit": "EA",
                    "units_per_purchase": "1",
                }
            ],
        }

        def eligible(**patch):
            return view.read("verify_purchase_supplier", selection | patch)["result"]

        assert eligible()
        assert not eligible(lines=[selection["lines"][0] | {"purchase_unit": "BX"}])
        assert not eligible(lines=[selection["lines"][0] | {"units_per_purchase": "12"}])
        assert not eligible(supplier_name="Old name")
        assert not eligible(supplier_id="manual:V001")
        assert not eligible(lines=selection["lines"] + [{"part_number": "MISSING", "stock_unit": "EA"}])
        assert not eligible(lines=[{"part_number": "COMP", "stock_unit": "BOXES"}])
        assert view.read("supplier_terms", {"part_number": "NOTFOUND"})["result"]["status"] == "no_match"


def test_captured_purchase_keeps_only_the_recorded_supplier_name(tmp_path):
    old_name = "Line  2 Tooling, Inc."
    block = f"{old_name:<41}{'PRIVATE PERSON':<41}{'PRIVATE STREET':<82}{'Town':<30}{'TX':<20}{'78001':<10}USA"
    sealed = prepare(tmp_path / "generation", purchase_source(tmp_path, recorded_vendor=block))
    with sealed.open_reader() as (reader, supply):
        assert [(row.quantity_ordered, row.quantity_received) for row in supply] == [(9, 2), (9, 0)]
        names = reader.snapshot.conn.execute("SELECT DISTINCT supplier_name FROM source_purchase_history")
        assert [row[0] for row in names] == [old_name]
    with _view(sealed) as view:
        page = view.read("buyer_report", {"scope": "open", "limit": 50, "offset": 0, "search": ""})["result"]
        assert all(line["supplier_name"] == old_name and line["supplier_id"] == "V001" for line in page["items"])
        assert view.read("supplier_terms", {"part_number": "COMP"})["result"]["options"][0]["name"] == "Tool Supply"


def test_unpaired_vendor_files_do_not_change_capture_membership_silently(tmp_path):
    data = purchase_source(tmp_path)
    data.pop("PARTVEND.DBF")
    with pytest.raises(CaptureError):
        prepare(tmp_path / "generation", data)


def test_history_includes_snapshot_description_for_closed_parts_without_reopening_supply(tmp_path):
    sealed = prepare(tmp_path / "generation", purchase_source(tmp_path, closed_part="UTLN-TEST"))
    with _view(sealed) as view:
        query = {"scope": "history", "limit": 10, "offset": 0, "search": ""}
        lines = view.read("buyer_report", query)["result"]["items"]
        closed = next(line for line in lines if line["po_number"] == "000005")
        assert closed["inventory_description"] == "Practice frame"
        assert closed["status"] == "closed" and closed["stock_open"] == "0"
        assert all(not line.get("inventory_description") for line in lines if line != closed)
        assert "PRIVATE" not in json.dumps(lines)
        assert view.read("buyer_report", query | {"search": "000005"})["result"]["items"] == [closed]
        assert view.read("buyer_report", query | {"scope": "open", "search": "000005"})["result"]["items"] == []
