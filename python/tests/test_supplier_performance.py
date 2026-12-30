"""Supplier delivery evidence comes only from the immutable buyer history."""

import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date
from decimal import Decimal

import pytest
from pydantic import ValidationError

from book_builder.service.purchase_read import BuyerReportPage, BuyerReportQuery
from pcmrp.purchase_reporting import DeliveryIndex, buyer_report, seal_purchase_reporting
from pcmrp.purchase_supply import project_purchase_supply


def test_delivery_filters_are_opt_in_and_bounded():
    query = BuyerReportQuery.model_validate_json(
        '{"scope":"performance","due_from":"2026-10-01","due_to":"2026-10-31","outcome":"late","supplier_limit":1}'
    )
    assert query.model_dump(mode="json")["due_from"] == "2026-10-01"
    for invalid in (
        {"due_from": "2026-10-02", "due_to": "2026-10-01"},
        {"due_to": "2026-02-30"},
        {"outcome": "all"},
        {"supplier_id": "007", "missing_supplier": True},
        {"supplier_limit": 0},
        {"supplier_limit": 251},
        {"supplier_offset": -1},
        {"supplier_offset": 1000001},
        {"scope": "open", "outcome": "on_time"},
        {"scope": "history", "due_from": "2026-10-01"},
    ):
        with pytest.raises(ValidationError):
            BuyerReportQuery.model_validate_json(json.dumps({"scope": "performance", **invalid}))

    assert BuyerReportQuery().model_dump(mode="json") == {
        "scope": "open",
        "part_number": None,
        "supplier_id": None,
        "search": "",
        "offset": 0,
        "limit": 100,
    }
    empty = BuyerReportPage(
        captured=False,
        items=(),
        total=0,
        open_count=0,
        late_count=0,
        partial_count=0,
        undated_count=0,
        excluded_count=0,
    )
    assert "performance" not in empty.model_dump(mode="json")


@pytest.fixture
def report():
    """A query-only copy of the original 17-column history projection."""

    def read(rows, *, first_rowid=1, **filters):
        with closing(sqlite3.connect(":memory:")) as db:
            db.row_factory = sqlite3.Row
            db.execute(
                """CREATE TABLE source_purchase_history (
                    po_number TEXT, item_number TEXT, part_number TEXT, supplier_id TEXT, supplier_name TEXT,
                    order_date TEXT, due_date TEXT, last_receipt TEXT, terms TEXT,
                    unit TEXT, stock_unit TEXT, ordered TEXT, received TEXT, stock_open TEXT,
                    cost TEXT, alternate_currency TEXT, status TEXT
                )"""
            )
            base = {
                "po_number": "000010",
                "part_number": "A",
                "supplier_id": "007",
                "supplier_name": "Tool Supply",
                "order_date": "2026-09-01",
                "due_date": "2026-10-08",
                "last_receipt": "2026-10-08",
                "ordered": "10",
                "received": "10",
                "terms": "NET 30",
                "status": "closed",
            }
            db.executemany(
                """INSERT INTO source_purchase_history
                   (po_number,item_number,part_number,supplier_id,supplier_name,order_date,due_date,
                    last_receipt,ordered,received,terms,status)
                   VALUES (:po_number,:item_number,:part_number,:supplier_id,:supplier_name,:order_date,:due_date,
                           :last_receipt,:ordered,:received,:terms,:status)""",
                (base | {"item_number": f"{index:04}"} | row for index, row in enumerate(rows, 1)),
            )
            if first_rowid != 1:
                db.execute("UPDATE source_purchase_history SET rowid=? WHERE rowid=1", (first_rowid,))
            db.execute("PRAGMA query_only=ON")
            query = BuyerReportQuery.model_validate_json(json.dumps({"scope": "performance", **filters}))
            page = buyer_report(db, query.model_dump(mode="json"), date(2026, 10, 10))
            return BuyerReportPage.model_validate_json(json.dumps(page)).model_dump(mode="json")

    return read


def test_only_full_receipts_with_dates_measure_delivery_and_partials_stay_open(report):
    rows = [
        {},
        {"status": "fulfilled", "last_receipt": "2026-10-09", "received": "10.0001"},
        {"last_receipt": None},
        {"due_date": None},
        {"ordered": None},
        {"received": "9.999999999999999999"},
        {"received": "0", "last_receipt": None},
        {"status": "partial", "received": "3"},
        {"status": "open", "received": "0", "due_date": "2026-10-10", "last_receipt": None},
        {"status": "open", "received": "0", "due_date": None, "last_receipt": None},
        {"status": "excluded"},
    ]
    page = report(rows)
    expected = {
        "total": 11,
        "eligible": 2,
        "on_time": 1,
        "late": 1,
        "missing": 3,
        "closed_short": 2,
        "open_overdue": 1,
        "open": 2,
        "excluded": 1,
    }
    assert page["performance"] == {
        "as_of": "2026-10-10",
        "overall": expected,
        "supplier_total": 1,
        "suppliers": [expected | {"supplier_id": "007", "supplier_name": "Tool Supply"}],
    }
    by_item = {line["item_number"]: line for line in page["items"]}
    assert [by_item[f"{item:04}"]["outcome"] for item in range(1, 12)] == [
        "on_time",
        "late",
        "missing",
        "missing",
        "missing",
        "closed_short",
        "closed_short",
        "open_overdue",
        "open",
        "open",
        "excluded",
    ]
    assert by_item["0008"]["late"] and not by_item["0002"]["late"]
    assert page["open_count"] == 3 and page["late_count"] == page["partial_count"] == 1
    assert page["undated_count"] == page["excluded_count"] == 1
    assert page["history_count"] == page["total"] == 11


def test_due_range_and_exact_supplier_filters_apply_to_every_page_and_drill_down(report):
    rows = [
        {"due_date": "2026-10-07"},
        {},
        {"due_date": None},
        {"due_date": "2026-10-06"},
        {"due_date": "2026-10-09"},
        {"supplier_id": "7"},
        {"supplier_id": "0070"},
        {"part_number": "AA"},
        {"terms": "COD"},
    ]
    common = {
        "supplier_id": "007",
        "part_number": "a",
        "search": "*Supply* & *NET*",
        "due_from": "2026-10-07",
        "due_to": "2026-10-08",
        "limit": 1,
    }
    first = report(rows, **common)
    second = report(rows, **common, offset=1)
    assert first["performance"] == second["performance"]
    assert first["total"] == 2 and first["performance"]["overall"]["eligible"] == 2
    assert [page["items"][0]["item_number"] for page in (first, second)] == ["0001", "0002"]
    late = report(rows, **common, outcome="late")
    assert late["performance"] == first["performance"]
    assert late["total"] == 1 and late["items"] == first["items"]
    assert report(rows, **common, outcome="missing")["total"] == 0
    assert report(rows, **common, offset=2)["items"] == []
    assert report(rows, due_from="2026-10-09")["total"] == 1
    assert report(rows, due_to="2026-10-06")["total"] == 1
    assert report(rows, due_from="2026-10-07", due_to="2026-10-07")["total"] == 1
    assert report(rows, supplier_id="007*")["total"] == 0


def test_contradictory_completion_evidence_cannot_improve_delivery_counts(report):
    rows = [
        {"last_receipt": "2026-10-11", "due_date": "2026-10-12"},
        {"last_receipt": "2026-08-31"},
        {"ordered": "0"},
        {"received": None},
        {"ordered": "-1"},
        {"received": "NaN"},
        {"received": "-1"},
        {"ordered": "not known"},
        {"status": "fulfilled", "received": "9"},
    ]
    result = report(rows, outcome="missing")
    assert result["total"] == len(rows)
    assert result["performance"]["overall"]["eligible"] == 0
    assert all(item["outcome"] == "missing" for item in result["items"])


def test_due_before_po_requires_review_without_inventing_a_date_or_changing_balances(report):
    rows = [
        {"due_date": "2026-08-31"},
        {"due_date": "2026-08-30", "received": "8"},
        {"due_date": "2026-08-29", "status": "excluded"},
        {"due_date": "2026-08-28", "status": "partial", "received": "2"},
        {"order_date": "2026-10-08", "due_date": "2026-10-08"},
    ]
    for filters in ({}, {"supplier_id": "007"}, {"due_from": "2026-08-28", "due_to": "2026-10-08"}):
        page = report(rows, **filters)
        assert page["total"] == 5 and page["late_count"] == page["open_count"] == 1
        assert [line["outcome"] for line in page["items"]] == [
            "open_overdue",
            "excluded",
            "closed_short",
            "missing",
            "on_time",
        ]
        assert page["performance"]["overall"]["eligible"] == 1
        assert page["performance"]["overall"]["late"] == 0
        review = report(rows, outcome="missing", **filters)
        assert review["total"] == 1 and review["items"] == page["items"][3:4]
        assert review["items"][0]["due_date"] == "2026-08-31"
        assert review["items"][0]["order_date"] == "2026-09-01"
        assert report(rows, offset=3, limit=1, **filters)["items"] == review["items"]


def test_retained_mailing_blocks_stay_out_of_search_results_and_supplier_groups(report):
    def recorded(name, contact):
        return f"{name:<41}{contact:<41}{'PRIVATE STREET':<82}{'Privateville':<30}TX"

    name = "10  North Tools"
    full_width = "A" * 41
    rows = [
        {"supplier_name": recorded(name, "PRIVATE FIRST")},
        {"supplier_name": recorded(name, "PRIVATE SECOND")},
        {"supplier_id": "7", "supplier_name": recorded(full_width, "DO NOT INCLUDE")},
        {"supplier_id": "8", "supplier_name": recorded("", "NO COMPANY")},
        {"supplier_id": "9", "supplier_name": "Unknown freeform supplier and mailing address without field widths"},
        {"supplier_id": "10", "supplier_name": "Short name".ljust(254)},
    ]
    for page in (report(rows), report(rows, due_from="2026-10-01")):
        assert page["total"] == page["performance"]["overall"]["on_time"] == 6
        labels = {r["supplier_id"]: r["supplier_name"] for r in page["performance"]["suppliers"]}
        assert labels == {"007": name, "7": full_width, "8": None, "9": None, "10": "Short name"}
        assert [r["supplier_name"] for r in page["items"]] == [name, name, full_width, "", "", "Short name"]
        assert "PRIVATE" not in json.dumps(page)
    assert report(rows, search="*north* & *tools*")["total"] == 2
    assert report(rows, search="PRIVATE")["total"] == 0
    assert report(rows, search="007")["total"] == 2


def test_supplier_pages_do_not_merge_similar_ids_or_guess_a_name(report):
    rows = [
        {"supplier_id": "007", "supplier_name": "Tool"},
        {"supplier_id": "7", "supplier_name": "Tool"},
        {"supplier_id": "007", "supplier_name": "Trading"},
        {"supplier_id": "X", "supplier_name": "Alpha"},
        {"supplier_id": "x", "supplier_name": "Alpha"},
        {"supplier_id": "", "supplier_name": "Tool"},
        {"supplier_id": "", "supplier_name": "Other"},
    ]
    full = report(rows)["performance"]
    assert full["supplier_total"] == 5
    assert full["overall"]["eligible"] == 5 and full["overall"]["excluded"] == 2
    assert [(row["supplier_id"], row["supplier_name"]) for row in full["suppliers"]] == [
        ("007", None),
        ("X", "Alpha"),
        ("x", "Alpha"),
        ("7", "Tool"),
        ("", None),
    ]
    pages = [report(rows, supplier_offset=n, supplier_limit=2, limit=1) for n in (0, 2, 4, 6)]
    assert all(page["performance"]["supplier_total"] == 5 for page in pages)
    assert [supplier for page in pages for supplier in page["performance"]["suppliers"]] == full["suppliers"]
    assert all(page["items"] == pages[0]["items"] for page in pages)
    assert pages[-1]["performance"]["suppliers"] == []
    for supplier in full["suppliers"]:
        identity = supplier["supplier_id"]
        selected = report(rows, **({"supplier_id": identity} if identity else {"missing_supplier": True}))
        assert selected["total"] == supplier["total"]
        assert selected["performance"]["suppliers"] == [supplier]
        assert all(line["supplier_id"] == identity for line in selected["items"])
        if not identity:
            assert all(line["outcome"] == "excluded" for line in selected["items"])


def test_malformed_keys_and_closed_duplicates_stay_excluded_even_when_filter_hides_the_other_copy(report):
    rows = [
        {"item_number": "0011"},
        {"item_number": "0011", "supplier_id": "21", "due_date": "2026-12-02", "part_number": "B"},
        {"item_number": ""},
        {"po_number": ""},
        {"part_number": ""},
        {},
    ]
    full = report(rows)
    assert full["performance"]["overall"]["eligible"] == 1
    assert full["performance"]["overall"]["excluded"] == 5
    assert full["history_count"] == full["total"] == 6
    selected = report(rows, supplier_id="007", due_to="2026-10-09", part_number="A", outcome="excluded")
    assert selected["total"] == 3
    assert {line["item_number"] for line in selected["items"]} == {"0011", "", "0004"}
    assert selected["performance"]["overall"]["eligible"] == 1
    assert report(rows, supplier_id="21")["performance"]["overall"]["eligible"] == 0


def test_current_capture_uses_recorded_delivery_date_and_gross_receipts_not_ship_dates_or_inspection():
    line = {
        "PONO": "001234",
        "ITEMNO": "0001",
        "PARTNO": "COMP",
        "ACCOUNTNO": "V-1",
        "VENDOR1": "Vendor",
        "COMPLETE": "Y",
        "CONTRACT": "SO-145",
        "CONFIRMED": False,
        "PODATE": "10/01/2026",
        "ORDATEREQ": "10/05/2026",
        "DLRYDATE": "10/09/2026",
        "ORSHIPDATE": "10/03/2026",
        "RVSHIPDATE": "10/08/2026",
        "DATERECVD": "10/09/2026",
        "ONORDER": Decimal("1.5"),
        "QTYREC": Decimal("1.50"),
        "REJQTY": Decimal("0.5"),
    }
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        rows = [line, line | {"ITEMNO": "0002", "DATERECVD": "  /  /    "}]
        purchases = project_purchase_supply(rows, parts=())
        seal_purchase_reporting(db, None, purchases, rows, {}, suppliers=False)
        db.execute("PRAGMA query_only=ON")

        def read(scope):
            query = BuyerReportQuery(scope=scope, search="SO-145").model_dump(mode="json")
            result = buyer_report(db, query, date(2026, 10, 10))
            return BuyerReportPage.model_validate_json(json.dumps(result)).model_dump(mode="json")

        ordinary = read("history")
        page = read("performance")
        assert page["performance"]["overall"]["eligible"] == 1
        first, unknown = page["items"]
        assert first["original_required"] == "2026-10-05" and first["revised_ship"] == "2026-10-08"
        assert first["outcome"] == "on_time" and first["due_date"] == first["last_receipt"] == "2026-10-09"
        assert first["acknowledged"] is False and first["rejected"] == "0.5"
        assert unknown["last_receipt"] is None and unknown["outcome"] == "missing"
        assert read("history") == ordinary and "performance" not in ordinary
        assert all("outcome" not in item for item in ordinary["items"])
        assert read("performance") == page


def test_no_history_is_distinct_from_a_captured_empty_report(report):
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("PRAGMA query_only=ON")
        query = BuyerReportQuery(scope="performance").model_dump(mode="json")
        unavailable = buyer_report(db, query, date(2026, 10, 10))
        assert unavailable["captured"] is False and "performance" not in unavailable
    empty = report([])
    assert empty["captured"] is True and empty["total"] == 0 and empty["items"] == []
    assert empty["performance"]["supplier_total"] == 0 and empty["performance"]["suppliers"] == []
    assert not any(empty["performance"]["overall"].values())


def test_large_tied_pages_retain_every_physical_row_once_and_one_consistent_summary(report):
    rows = [{"supplier_id": f"{i:04}", "supplier_name": "Shared"} for i in range(251)]
    rows += [
        {"supplier_id": "0001", "item_number": "0001", "terms": "Second"},
        {"supplier_id": "0001", "item_number": "0001", "terms": "Third"},
    ]
    first = report(rows, limit=250, supplier_limit=250)
    last = report(rows, offset=250, supplier_offset=250, limit=250, supplier_limit=250)
    assert first["total"] == last["total"] == 253
    assert first["performance"]["supplier_total"] == last["performance"]["supplier_total"] == 251
    assert len(first["performance"]["suppliers"]) == len(first["items"]) == 250
    assert [row["supplier_id"] for row in last["performance"]["suppliers"]] == ["0250"]
    assert [line["item_number"] for line in last["items"]] == ["0249", "0250", "0251"]
    assert first["performance"]["overall"] == last["performance"]["overall"]
    excluded = [report(rows, outcome="excluded", offset=i, limit=1)["items"][0] for i in range(3)]
    assert [line["terms"] for line in excluded] == ["NET 30", "Second", "Third"]


def test_unfiltered_pages_keep_no_callers_filters_and_cannot_cross_snapshots_or_business_dates():
    index = DeliveryIndex()

    def read(db, day=10, **filters):
        query = BuyerReportQuery(scope="performance", **filters).model_dump(mode="json")
        return buyer_report(db, query, date(2026, 10, day), delivery_index=index)

    with (
        closing(sqlite3.connect(":memory:", check_same_thread=False)) as db,
        closing(sqlite3.connect(":memory:", check_same_thread=False)) as other,
    ):
        for connection, supplier in ((db, "007"), (other, "014")):
            connection.row_factory = sqlite3.Row
            connection.execute(
                """CREATE TABLE source_purchase_history AS SELECT '01' po_number,'0001' item_number,
                   'COMP' part_number, ? supplier_id, 'Tool' supplier_name, '2026-09-01' order_date,
                   '2026-10-10' due_date, NULL last_receipt, '1' ordered, '0' received, 'open' status""",
                (supplier,),
            )
            connection.execute("PRAGMA query_only=ON")
        page = read(db)
        assert page["performance"]["overall"]["open"] == 1
        page["performance"]["overall"]["open"] = 0
        page["performance"]["suppliers"][0]["supplier_name"] = "Changed by client"
        assert read(db, supplier_id="014")["total"] == 0
        assert read(db, outcome="open_overdue")["items"] == []
        restored = read(db, outcome="open")
        assert restored["total"] == 1 and restored["performance"]["suppliers"][0]["supplier_name"] == "Tool"
        assert read(db, day=11)["performance"]["overall"]["open_overdue"] == 1
        assert read(other, day=11)["performance"]["suppliers"][0]["supplier_id"] == "014"
        with ThreadPoolExecutor(max_workers=2) as workers:
            first = workers.submit(read, db, 10, outcome="open")
            second = workers.submit(read, other, 11, outcome="open_overdue")
            assert first.result()["items"][0]["supplier_id"] == "007"
            assert second.result()["items"][0]["supplier_id"] == "014"


def test_sparse_histories_and_many_suppliers_fall_back_without_truncation(report):
    rows = [
        {"supplier_id": "001", "supplier_name": "Zeta"},
        {"supplier_id": "X", "supplier_name": "Alpha", "due_date": "2026-10-07"},
        {"supplier_id": "X", "supplier_name": "Beta", "received": "6"},
        {"supplier_id": "", "supplier_name": "Unassigned"},
        {"supplier_id": "301", "supplier_name": "Éclair"},
        {"supplier_id": "302", "supplier_name": "à la carte"},
        {"status": "partial", "received": "1"},
    ]
    for query in ({}, {"outcome": "late"}, {"supplier_offset": 2, "supplier_limit": 1, "offset": 3}):
        assert report(rows, first_rowid=1000000, **query) == report(rows, **query)
        assert report(rows, first_rowid=0, **query) == report(rows, **query)
    validated = BuyerReportPage.model_validate_json(json.dumps(report(rows)))
    with pytest.raises(ValidationError):
        validated.performance.suppliers[0].on_time = 999
    many = [{"supplier_id": f"V{i:04}"} for i in range(2050)]
    last = report(many, supplier_offset=2048, offset=2048)
    assert last["total"] == last["performance"]["supplier_total"] == 2050
    assert [row["supplier_id"] for row in last["performance"]["suppliers"]] == ["V2048", "V2049"]
    assert [line["item_number"] for line in last["items"]] == ["2049", "2050"]
