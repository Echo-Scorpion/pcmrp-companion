"""Exact stock, price and delivery measurements in the active supplier projections."""

from datetime import UTC, date, datetime
from decimal import Decimal
from fractions import Fraction
from itertools import product
from math import ceil

from book_builder.service.observed_lead_calculation import source_line
from book_builder.service.quote_values import QuoteLine, QuoteTerms, priced_reply, supplier_totals
from pcmrp.purchase_reporting import _lines, _quantity_gap, _recorded_supplier_name
from pcmrp.purchase_supply import project_purchase_supply
from pcmrp.supplier_terms import project_suppliers


def offer(quantity, *, part="P", vendor="V", **values):
    options = {
        "price": "2.17",
        "price_basis": "unit",
        "units_per_pack": "1",
        "currency": "USD",
        "discount_percent": "10",
        "tax_percent": "3.125",
        "lot_charge": "1.25",
        "freight": "4.89",
    } | values
    line = QuoteLine(part_number=part, quantity=quantity, description="Stock", stock_unit="EA")
    reply = {
        "revision": 1,
        "recorded_at": datetime(2026, 3, 1, tzinfo=UTC),
        "terms": QuoteTerms(**options).model_dump_json(),
        "part_number": part,
        "supplier_id": vendor,
    }
    return priced_reply(reply, line)


def test_exact_pack_measurement_preserves_stock_and_net_price_at_fractional_boundaries():
    # Fractions avoid both Decimal context precision and the client's Number range.
    for request, ratio, minimum, price, discount in product(
        ("0.000001", "1", "2.5", "2.500001", "999999999999.999999"),
        (None, "0.000001", "1", "2.5", "999999999999.999999"),
        (None, "2", "1234567"),
        ("0", "0.000001", "999999999999.999999"),
        ("0", "2.55", "100"),
    ):
        reply = offer(
            request,
            price=price,
            price_basis="pack" if ratio else "unit",
            units_per_pack=ratio or "1",
            minimum_units=minimum,
            discount_percent=discount,
        )
        need = Fraction(request)
        stock = Fraction(ratio or "1")
        ordered = Fraction(reply.order_units)
        expected = max(ceil(need / stock) if ratio else need, Fraction(minimum or "0"))
        assert ordered == expected and ordered * stock >= need
        assert Fraction(reply.quoted_total) == expected * Fraction(price) * (1 - Fraction(discount) / 100)
        if ratio and ordered > Fraction(minimum or "0"):
            assert (ordered - 1) * stock < need


def test_delivered_baskets_count_shared_charges_once_and_never_merge_unknown_or_incompatible_totals():
    for freight, lot, tax, discount, change in product(
        ("0", "1.25"),
        ("0", "5"),
        ("0", "7.125"),
        ("0", "12.25"),
        (
            "none",
            "different_supplier",
            "different_money",
            "missing_tax",
            "missing_discount",
            "missing_freight",
            "missing_lot",
            "different_freight",
            "different_lot",
            "blocked_spec",
        ),
    ):
        common = dict(freight=freight, lot_charge=lot, tax_percent=tax, discount_percent=discount)
        first = offer("2", part="A", **common)
        altered = {
            "different_supplier": dict(vendor="V2"),
            "different_money": dict(currency="CAD"),
            "missing_tax": dict(tax_percent=None),
            "missing_discount": dict(discount_percent=None),
            "missing_freight": dict(freight=None),
            "missing_lot": dict(lot_charge=None),
            "different_freight": dict(freight="9.99"),
            "different_lot": dict(lot_charge="9.99"),
        }.get(change, {})
        second = offer("3", part="B", **(common | altered))
        if change == "blocked_spec":
            second = second.model_copy(update={"award_block": "specification"})
        totals = supplier_totals([first, second], 2)
        assert totals == supplier_totals([second, first], 2)
        assert sum(row.quoted_lines for row in totals) == (1 if change == "blocked_spec" else 2)
        assert len(totals) == (2 if change in {"different_supplier", "different_money"} else 1)
        if change != "none":
            assert all(row.delivered_total is None for row in totals)
            continue
        material = 5 * Fraction(217, 100) * (1 - Fraction(discount) / 100)
        assert Fraction(totals[0].quoted_total) == material
        assert Fraction(totals[0].tax) == material * Fraction(tax) / 100
        assert Fraction(totals[0].delivered_total) == (
            material * (1 + Fraction(tax) / 100) + Fraction(freight) + Fraction(lot)
        )


def test_supplier_history_tiers_keep_purchase_thresholds_and_never_borrow_another_vendors_terms():
    vendor = dict(
        PARTNO="P",
        VENDID="A",
        VENDNAME="North",
        VENDPN="N",
        PREFER=1,
        VENDCURNCY="EUR",
        VENDLEAD=Decimal("2.75"),
        PRICEDATE=date(2026, 1, 1),
    )
    vendor.update({f"STDCOST{i}": None for i in range(1, 16)})
    vendor.update({f"QTYL{i}": None for i in range(2, 16)})
    unknown = vendor | {"VENDID": "B", "VENDLEAD": 0, "PREFER": 2}
    addresses = [dict(ID=key, NAME=key, TYPE="VEN", STATUS="APP", TERMS="NET 30") for key in ("A", "B")]
    for factor, level, base, purchase in product(
        (None, Decimal(0), Decimal(1), Decimal("12.5")), range(2, 16), (0, Decimal("3.25")), ("BX", "YD")
    ):
        unit = "EA" if purchase == "BX" else "FT"
        part = dict(PARTNO="P", UNIT=unit, POUNIT=purchase, PORATIO=factor)
        current = vendor | {"STDCOST1": base, f"QTYL{level}": Decimal("2.5"), f"STDCOST{level}": Decimal("1.05")}
        view = project_suppliers([part], [unknown, current], addresses)["P"]
        first, second = view["options"]
        assert first["supplier_id"] == "A" and first["lead_time_days"] == "2.75"
        assert first["currency"] is None  # The alternate currency is not evidence of a conversion.
        assert second["supplier_id"] == "B" and second["lead_time_days"] is None and not second["price_breaks"]
        assert len(first["price_breaks"]) == 1 + bool(base)
        tier = first["price_breaks"][-1]
        assert (tier["minimum_purchase"], tier["price_per_stock_unit"]) == ("2.5", "1.05")
        assert bool(view["pack_size_stock"]) is bool(factor and purchase == "BX")
        if factor:
            assert Decimal(tier["minimum_stock"]) == factor * Decimal("2.5")
        else:
            assert tier["minimum_stock"] is None and first["review_reason"]
        malformed = current | {f"QTYL{level}": Decimal(0)}
        broken = project_suppliers([part], [malformed], addresses)["P"]["options"][0]
        assert broken["review_reason"] and len(broken["price_breaks"]) == bool(base)


def test_purchase_history_preserves_exact_gross_units_without_turning_rejections_or_price_into_supply():
    for ratio, ordered, received, rejected, closed in product(
        (1, 3, Decimal("12.5")), (1, 3), (0, 1, 2, 3), (0, 1), (False, True)
    ):
        if rejected > received or received > ordered:
            continue
        line = dict(
            PARTNO="P",
            PONO="01",
            ITEMNO="0001",
            ACCOUNTNO="A",
            VENDOR1="North",
            COMPLETE="Y" if closed else "N",
            UNIT="BX",
            ONORDER=ordered,
            QTYREC=received,
            REJQTY=rejected,
            DRVSONO="",
            DRVITEMNO="",
            DLRYDATE="03/20/2026",
            DATERECVD="03/12/2026",
            PODATE="03/01/2026",
            COST=Decimal("1.123456"),
            ALTCUR="CAD",
            MRPLOCK=True,
        )
        part = dict(PARTNO="P", UNIT="EA", POUNIT="BX", PORATIO=ratio)
        capture = project_purchase_supply([line], [part])
        changed = line | {"REJQTY": 0, "COST": 100, "DATERECVD": "03/19/2026", "MRPLOCK": False}
        assert project_purchase_supply([changed], [part]).supply == capture.supply
        (record,) = _lines([line], {"P": "EA"}, capture)
        assert record[9:13] == ("BX", "EA", str(ordered), str(received))
        assert record[14:16] == ("1.123456", "CAD") and record[17] == str(rejected)
        if closed or ordered == received:
            assert not capture.supply and not capture.date_locked_ids
            assert record[16] == ("closed" if closed else "fulfilled")
        else:
            (supply,) = capture.supply
            assert capture.date_locked_ids == (supply.supply_id,)
            assert Decimal(record[13]) == Decimal(str(supply.outstanding_quantity)) == (ordered - received) * ratio
            assert record[16] == ("partial" if received else "open")


def test_retained_supplier_name_discards_all_packed_address_fields_without_guessing_a_name():
    for size, start in product((1, 13, 38, 39), (41, 82, 123, 164, 194, 214, 224)):
        name = "X" * size
        for private in ("STREET", "CITY", "SECRET  SECOND PART"):
            packed = name.ljust(start) + private
            assert _recorded_supplier_name(packed) == name
            assert _recorded_supplier_name(name.ljust(start) + private[::-1]) == name
    for invalid in (None, "", "Bad\nField", "X" * 42, "X" * 255):
        assert _recorded_supplier_name(invalid) == ""


def test_history_without_release_or_inspection_evidence_stays_reference_only():
    raw = dict(
        po_number="7",
        item_number="1",
        part_number="P",
        supplier_id="S",
        supplier_name="North",
        order_date="2026-03-01",
        last_receipt="2026-03-12",
        due_date="2026-03-15",
        outcome="on_time",
        unit="BX",
        stock_unit="EA",
        ordered="2",
        received="2.000000",
        rejected="0",
    )
    for outcome, received, returned, purchase_unit, document in product(
        ("on_time", "late", "excluded", "open", "closed_short"),
        ("0", "1.999999", "2", "2.000001"),
        ("0", "0.001"),
        ("BX", None),
        ("", "C-1"),
    ):
        line = source_line(
            raw
            | dict(
                outcome=outcome, received=received, rejected=returned, unit=purchase_unit, related_document=document
            ),
            date(2026, 4, 1),
        )
        comparable = (
            outcome in {"on_time", "late"}
            and received == "2"
            and returned == "0"
            and purchase_unit == "BX"
            and not document
        )
        assert line.elapsed_days == (11 if comparable else None)
        assert (line.exclusion == "unproven") == comparable
    for status, recorded, delivered in product(("closed", "fulfilled"), ("1", "2.000001", "0"), ("0", "1", "2", None)):
        outcome = _quantity_gap(status, recorded, delivered)
        if delivered is None or not Decimal(recorded):
            assert outcome == "missing"
        elif Fraction(delivered) < Fraction(recorded):
            assert outcome == ("closed_short" if status == "closed" else "missing")
        else:
            assert outcome is None
