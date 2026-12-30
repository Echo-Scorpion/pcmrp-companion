"""Generate detached Visual FoxPro tables from synthetic observations only."""

from collections import UserDict
from copy import replace
from datetime import UTC, date, datetime
from decimal import Decimal
from hashlib import sha256

import dbf
import pytest
import receipt_qualification as rq
from receipt_qualification import (
    Capture,
    Event,
    Line,
    QualificationError,
    Refresh,
    StoresObservation,
    StoresProof,
    checked_stores,
    compare,
)
from receipt_tables import selected_rows

DAY = date(2026, 12, 17)
LINE = Line("000472", "0007", "TEST-WASHER", "BOX", "BOX", Decimal("2"), Decimal("3"), Decimal("8"))
SCHEMAS = {
    "PURCHASE": (
        "PONO C(6); ITEMNO C(4); PARTNO C(24); UNIT C(6); ONORDER N(12,3); QTYREC N(12,3); "
        "REJQTY N(12,3); COMPLETE C(1); PODATE C(10); FREIGHT N(10,2)"
    ),
    "PARTMAST": (
        "PARTNO C(24); UNIT C(6); POUNIT C(6); PORATIO N(12,6); ONHAND N(12,3); "
        "ONORDER N(12,3); LASTPHYDAT C(10); AVAIL N(12,3); " + "; ".join(f"AREA{i}QTY N(12,3)" for i in range(2, 21))
    ),
    "RECEIVE": (
        "PONO C(6); ITEMNO C(4); PARTNO C(24); RECEIVENO C(6); UNIT C(6); QTYREC N(12,3); "
        "ONORDER N(12,3); BACKORDER N(12,3); INTOAREA C(12); DATERECD C(10); PACKLIST C(20); "
        "FREIGHT N(10,2); ORGAREAQTY N(12,3); HOLD L"
    ),
    "STOCKTRA": (
        "STKTRANO C(6); ACTION C(6); INVENTAREA C(15); RECEIVENO C(6); RELDOCNO C(6); "
        "PARTNO C(24); UNIT C(6); RETURNQTY N(12,4); QTYISSUED N(12,4); DATEISSUE C(10)"
    ),
}


def receipt(number, boxes, outstanding, *, slip="", area="STORES", freight=8, prior=11):
    return {
        "PONO": "000472",
        "ITEMNO": "0007",
        "PARTNO": "TEST-WASHER",
        "RECEIVENO": number,
        "UNIT": "BOX",
        "QTYREC": boxes,
        "ONORDER": 3,
        "BACKORDER": outstanding,
        "INTOAREA": area,
        "DATERECD": "12/17/2026",
        "PACKLIST": slip,
        "FREIGHT": freight,
        "ORGAREAQTY": prior,
        "HOLD": False,
    }


def rows(received, stores, held, incoming, receipts, *, rejected=0, transfers=(), available=17):
    return {
        "PURCHASE": [
            {
                "PONO": "000472",
                "ITEMNO": "0007",
                "PARTNO": "TEST-WASHER",
                "UNIT": "BOX",
                "ONORDER": 3,
                "QTYREC": received,
                "REJQTY": rejected,
                "COMPLETE": "Y" if received == 3 else "N",
                "PODATE": "12/12/2026",
                "FREIGHT": 8,
            }
        ],
        "PARTMAST": [
            {
                "PARTNO": "TEST-WASHER",
                "UNIT": "BOX",
                "POUNIT": "BOX",
                "PORATIO": 2,
                "ONHAND": stores,
                **{f"AREA{i}QTY": 0 for i in range(2, 21)},
                "AREA7QTY": held,
                "ONORDER": incoming,
                "LASTPHYDAT": "12/01/2026",
                "AVAIL": available,
            }
        ],
        "RECEIVE": list(receipts),
        "STOCKTRA": list(transfers),
    }


def capture(root, index, observed, schemas=SCHEMAS):
    tables = {}
    for name, schema in schemas.items():
        path = root / f"{index}-{name}.dbf"
        with dbf.Table(str(path), schema, dbf_type="vfp", codepage="cp1252") as table:
            for record in observed[name]:
                table.append(record)
        tables[name] = path.read_bytes()
    return Capture(
        source_id="synthetic",
        capture_id=f"cut-{index}",
        previous_id=f"cut-{index - 1}" if index else None,
        captured_at=datetime(2026, 12, 17, 14, index, tzinfo=UTC),
        tables=tables,
    )


def tombstone(cut, name, index):
    image = bytearray(cut.tables[name])
    start = int.from_bytes(image[8:10], "little")
    width = int.from_bytes(image[10:12], "little")
    image[start + index * width] = ord("*")
    return replace(cut, tables=cut.tables | {name: bytes(image)})


def test_final_stores_read_uses_original_receiver_numbers_and_the_published_purchase(tmp_path):
    events, earlier, final, proof = stores_example(tmp_path)
    result = checked_stores(LINE, events, earlier, final, proof)
    assert result.receivers == ("000035", "000039")
    assert (result.added_to_stores, result.line_on_order, result.part_on_order) == (6, 0, 0)
    assert (result.receipt_freight, result.freight_difference) == (16, 8)
    assert not isinstance(result, rq.Result)


def stores_example(tmp_path, *, deleted_in_first_receipt=False):
    events = [
        Event("receive_po", "000035", Decimal("2"), DAY, "Stores", "", Decimal("8")),
        Event("receive_po", "000039", Decimal("4"), DAY, "Stores", "", Decimal("8")),
    ]
    first, second = receipt("000035", 1, 2), receipt("000039", 2, 0, prior=13)
    earlier = []
    for i, obs in enumerate([rows(0, 11, 0, 6, []), rows(1, 13, 0, 4, [first]), rows(3, 17, 0, 0, [first, second])]):
        cut = capture(tmp_path, i, obs)
        if i == 1 and deleted_in_first_receipt:
            cut = tombstone(cut, "RECEIVE", 0)
        records = {k: list(selected_rows(k, image, {"PARTNO": {LINE.part_number}})) for k, image in cut.tables.items()}
        earlier.append(StoresObservation(cut.source_id, cut.captured_at, {k: len(v) for k, v in obs.items()}, records))
    final = replace(capture(tmp_path, 3, rows(3, 17, 0, 0, [second, first], available=9)), previous_id=None)
    return events, earlier, final, stores_proof(final)


def test_final_stores_rejects_a_deleted_intermediate_document_even_when_it_reappears(tmp_path):
    example = stores_example(tmp_path, deleted_in_first_receipt=True)
    with pytest.raises(QualificationError, match="inactive_observation"):
        checked_stores(LINE, *example)


@pytest.mark.parametrize("flag", [None, 0, "", True, "False"])
def test_final_stores_requires_a_known_active_flag_for_each_observation(tmp_path, flag):
    events, earlier, final, proof = stores_example(tmp_path)
    opening = earlier[0].records["PURCHASE"]
    opening[0] = flag, opening[0][1]
    with pytest.raises(QualificationError, match="inactive_observation"):
        checked_stores(LINE, events, earlier, final, proof)


def stores_proof(cut):
    digests = {k: sha256(v).hexdigest() for k, v in cut.tables.items()}
    refresh = Refresh(cut.source_id, cut.capture_id, cut.captured_at, digests["PURCHASE"], digests["PARTMAST"])
    return StoresProof(refresh, digests["RECEIVE"], digests["STOCKTRA"])


@pytest.mark.parametrize("field", ["receive_sha256", "stocktra_sha256", "purchase_sha256", "partmast_sha256"])
def test_final_stores_binds_all_four_files_to_the_verified_refresh(tmp_path, field):
    events, earlier, final, proof = stores_example(tmp_path)
    changed = {field: "0" * 64}
    forged = (
        replace(proof, **changed)
        if hasattr(proof, field)
        else replace(proof, refresh=replace(proof.refresh, **changed))
    )
    with pytest.raises(QualificationError, match="digest"):
        checked_stores(LINE, events, earlier, final, forged)


def test_final_stores_requires_a_separate_later_refresh_for_this_company(tmp_path):
    events, earlier, final, proof = stores_example(tmp_path)
    with pytest.raises(QualificationError, match="invalid_refresh"):
        checked_stores(LINE, events, earlier, final, None)
    different = replace(proof, refresh=replace(proof.refresh, capture_id="a-different-generation"))
    with pytest.raises(QualificationError, match="refresh_identity"):
        checked_stores(LINE, events, earlier, final, different)
    stale = replace(final, captured_at=earlier[-1].observed_at)
    with pytest.raises(QualificationError, match="stale_refresh"):
        checked_stores(LINE, events, earlier, stale, stores_proof(stale))
    earlier[0] = replace(earlier[0], source_id="another-company")
    with pytest.raises(QualificationError, match="source_changed"):
        checked_stores(LINE, events, earlier, final, proof)


def test_final_stores_refuses_incomplete_history_and_reordered_receivers(tmp_path):
    events, earlier, final, proof = stores_example(tmp_path)
    for wrong in (earlier[1:], [*earlier, earlier[-1]], earlier[::-1]):
        with pytest.raises(QualificationError):
            checked_stores(LINE, events, wrong, final, proof)
    first, last = events
    for bad in (
        [first, last._replace(area="Hold")],
        events[::-1],
        [first, last._replace(receiver_number=first.receiver_number)],
        [first._replace(receiver_number=last.receiver_number), last._replace(receiver_number=first.receiver_number)],
    ):
        with pytest.raises(QualificationError):
            checked_stores(LINE, bad, earlier, final, proof)
    earlier[1] = replace(earlier[1], observed_at=earlier[0].observed_at)
    with pytest.raises(QualificationError, match="observation_order"):
        checked_stores(LINE, events, earlier, final, proof)


@pytest.mark.parametrize("table, count", [("RECEIVE", 2), ("STOCKTRA", 1), ("PURCHASE", True), ("PARTMAST", 0)])
def test_final_stores_counts_physical_records_even_when_an_id_is_missing(tmp_path, table, count):
    events, earlier, final, proof = stores_example(tmp_path)
    earlier[1].counts[table] = count
    with pytest.raises(QualificationError, match="observation_counts"):
        checked_stores(LINE, events, earlier, final, proof)


def test_final_stores_requires_all_documents_and_unique_selected_rows(tmp_path):
    events, earlier, final, proof = stores_example(tmp_path)
    with pytest.raises(QualificationError, match="table_set"):
        checked_stores(LINE, events, earlier, replace(final, tables={}), proof)
    deleted = tombstone(final, "RECEIVE", 1)
    with pytest.raises(QualificationError, match="ambiguous_document"):
        checked_stores(LINE, events, earlier, deleted, stores_proof(deleted))
    earlier[2].records["RECEIVE"].append(earlier[2].records["RECEIVE"][0])
    with pytest.raises(QualificationError, match="ambiguous_document"):
        checked_stores(LINE, events, earlier, final, proof)


@pytest.mark.parametrize(
    "table,field,value",
    [
        ("RECEIVE", "FREIGHT", "7"),
        ("RECEIVE", "BACKORDER", "0"),
        ("PARTMAST", "PARTNO", "OTHER"),
        ("PARTMAST", "ONORDER", None),
        ("PURCHASE", "QTYREC", "3"),
        ("RECEIVE", "ORGAREAQTY", "0"),
    ],
)
def test_final_stores_validates_each_original_observation(tmp_path, table, field, value):
    events, earlier, final, proof = stores_example(tmp_path)
    _, row = earlier[1].records[table][0]
    if value is None:
        del row[field]
    else:
        row[field] = value
    with pytest.raises(QualificationError):
        checked_stores(LINE, events, earlier, final, proof)


@pytest.mark.parametrize(
    "table, change",
    [
        ("RECEIVE", {"PACKLIST": "CHANGED"}),
        ("RECEIVE", {"UNIT": "EA"}),
        ("RECEIVE", {"FREIGHT": 0}),
        ("RECEIVE", {"ORGAREAQTY": 0}),
        ("PARTMAST", {"AREA3QTY": 5}),
        ("PARTMAST", {"ONORDER": 1}),
        ("PARTMAST", {"ONHAND": 18}),
        ("PURCHASE", {"REJQTY": 1}),
        ("PURCHASE", {"COMPLETE": "N"}),
    ],
)
def test_final_stores_checks_the_new_rows_after_refresh(tmp_path, table, change):
    events, earlier, _, _ = stores_example(tmp_path)
    data = rows(3, 17, 0, 0, [receipt("000035", 1, 2), receipt("000039", 2, 0, prior=13)])
    data[table][0].update(change)
    final = replace(capture(tmp_path, 4, data), previous_id=None)
    with pytest.raises(QualificationError, match="mismatch"):
        checked_stores(LINE, events, earlier, final, stores_proof(final))


@pytest.mark.parametrize(
    "table,extra",
    [
        ("PURCHASE", {"PONO": LINE.po_number, "ITEMNO": "0008", "PARTNO": "OTHER"}),
        ("RECEIVE", {"RECEIVENO": "000040", "PONO": LINE.po_number, "ITEMNO": "0008"}),
        ("RECEIVE", {"RECEIVENO": "000035", "PONO": "000473", "ITEMNO": "0008"}),
        ("STOCKTRA", {"PARTNO": "OTHER", "RELDOCNO": LINE.po_number, "STKTRANO": "A00125"}),
        ("STOCKTRA", {"PARTNO": "OTHER", "RECEIVENO": "000035", "STKTRANO": "A00125"}),
    ],
)
def test_final_stores_rejects_extra_linked_records_even_if_counts_agree(tmp_path, table, extra):
    events, earlier, _, _ = stores_example(tmp_path)
    data = rows(3, 17, 0, 0, [receipt("000035", 1, 2), receipt("000039", 2, 0, prior=13)])
    data[table].append(extra)
    for obs in earlier:
        obs.counts[table] += 1
    final = replace(capture(tmp_path, 4, data), previous_id=None)
    with pytest.raises(QualificationError, match="unexpected_transfer|unexpected_line"):
        checked_stores(LINE, events, earlier, final, stores_proof(final))


def test_final_stores_will_not_certify_partial_receipts_or_transfer_history(tmp_path):
    events, earlier, final, proof = stores_example(tmp_path)
    data = rows(1, 13, 0, 4, [receipt("000035", 1, 2)])
    partial = replace(capture(tmp_path, 4, data), previous_id=None)
    with pytest.raises(QualificationError, match="incomplete_line"):
        checked_stores(LINE, events[:1], earlier[:2], partial, stores_proof(partial))
    earlier[1].records["STOCKTRA"].append((False, {"STKTRANO": "A00125"}))
    with pytest.raises(QualificationError, match="observation_scope"):
        checked_stores(LINE, events, earlier, final, proof)


def test_final_stores_keeps_incoming_stock_from_another_order(tmp_path):
    events, earlier, _, _ = stores_example(tmp_path)
    data = rows(3, 17, 0, 4, [receipt("000035", 1, 2), receipt("000039", 2, 0, prior=13)])
    data["PURCHASE"].append(data["PURCHASE"][0] | {"PONO": "000401", "QTYREC": 1, "COMPLETE": "N"})
    for obs in earlier:
        obs.counts["PURCHASE"] += 1
        _, row = obs.records["PARTMAST"][0]
        row["ONORDER"] = str(Decimal(row["ONORDER"]) + 4)
    final = replace(capture(tmp_path, 4, data), previous_id=None)
    result = checked_stores(LINE, events, earlier, final, stores_proof(final))
    assert (result.added_to_stores, result.line_on_order, result.part_on_order) == (6, 0, 4)


@pytest.mark.parametrize("second_slip", ["S-2", ""])
def test_partial_stores_deliveries_keep_distinct_numbers_and_expose_repeated_freight(tmp_path, second_slip):
    events = [
        Event("receive_po", "000035", Decimal("2"), DAY, "Stores", "", freight=Decimal("8")),
        Event("receive_po", "000039", Decimal("4"), DAY, "Stores", second_slip, freight=Decimal("8")),
    ]
    first = receipt("000035", 1, 2)
    second = receipt("000039", 2, 0, slip=second_slip, prior=13)
    result = compare(
        LINE,
        events,
        [
            capture(tmp_path, 0, rows(0, 11, 0, 6, [])),
            capture(tmp_path, 1, rows(1, 13, 0, 4, [first])),
            # A separate MRP run changed availability. It supplied no stock.
            capture(tmp_path, 2, rows(3, 17, 0, 0, [second, first], available=9)),
        ],
    )
    assert result.receipts == 2
    assert (result.usable, result.held, result.rejected, result.on_order) == (6, 0, 0, 0)
    assert result.receipt_freight == 16 and result.freight_difference == 8


def inspection():
    events = [
        Event("receive_po", "000041", Decimal("6"), DAY, "Hold", "H-1", freight=Decimal("8")),
        Event("correct_receipt", "000041", Decimal("1"), DAY, "Hold", "H-1"),
        Event("accept_receipt", "000041", Decimal("3"), DAY, "Stores", "H-1", transfer_number="A00001"),
        Event("reject_receipt", "000041", Decimal("2"), DAY, "Return", "H-1", debit_number="000045"),
        Event("receive_po", "000050", Decimal("1"), DAY, "Stores", "S-2", freight=Decimal("0")),
    ]
    held = receipt("000041", 3, 0, slip="H-1", area="QC HOLD")
    corrected = held | {"QTYREC": 2.5, "BACKORDER": 0.5}
    transfer = {
        "STKTRANO": "A00001",
        "ACTION": "RECFB",
        "INVENTAREA": "7  QC HOLD",
        "RECEIVENO": "000041",
        "RELDOCNO": "000472",
        "PARTNO": "TEST-WASHER",
        "UNIT": "BOX",
        "RETURNQTY": 3,
        "QTYISSUED": 0,
        "DATEISSUE": "12/17/2026",
    }
    debit = receipt("000045", -1, 0.5, slip="H-1", area="QC HOLD", freight=0, prior=16)
    last = receipt("000050", 0.5, 0, slip="S-2", freight=0, prior=14)
    cuts = [
        rows(0, 11, 0, 6, []),
        rows(3, 11, 6, 0, [held]),
        rows(2.5, 11, 5, 1, [corrected]),
        rows(2.5, 14, 2, 1, [corrected], transfers=[transfer]),
        rows(2.5, 14, 0, 1, [corrected, debit], rejected=1, transfers=[transfer]),
        rows(3, 15, 0, 0, [corrected, debit, last], rejected=1, transfers=[transfer]),
    ]
    return events, cuts


def test_hold_correction_transfer_and_negative_receiver_keep_the_original_key(tmp_path):
    events, cuts = inspection()
    result = compare(LINE, events, (capture(tmp_path, i, data) for i, data in enumerate(cuts)))
    assert (result.receipts, result.corrections, result.transfers, result.debits) == (2, 1, 1, 1)
    assert (result.usable, result.held, result.rejected, result.on_order) == (4, 0, 2, 0)
    assert result.receipt_freight == 8 and result.freight_difference == 0


@pytest.fixture(scope="module", name="partial")
def partial_observations(tmp_path_factory):
    root = tmp_path_factory.mktemp("partial")
    event = Event("receive_po", "000035", Decimal(2), DAY, "Stores", "", freight=Decimal(8))
    before = capture(root, 0, rows(0, 11, 0, 6, []))
    after = capture(root, 1, rows(1, 13, 0, 4, [receipt("000035", 1, 2)]))
    return event, before, after


@pytest.mark.parametrize(
    "change",
    [
        {"source_id": "another"},
        {"capture_id": ""},
        {"capture_id": "cut-0"},
        {"previous_id": "wrong"},
        {"previous_id": None},
        {"captured_at": datetime(2026, 12, 17, 14, tzinfo=UTC)},
        {"captured_at": datetime(2026, 12, 17, 14, 5)},
    ],
)
def test_refuse_a_stale_or_unrelated_cut_despite_matching_totals(partial, change):
    event, before, after = partial
    with pytest.raises(QualificationError):
        compare(LINE, [event], [before, replace(after, **change)])


def test_capture_before_the_local_issue_day_is_too_early(partial):
    event, before, after = partial
    before = replace(before, captured_at=datetime(2026, 12, 12, 5, 59, tzinfo=UTC))
    with pytest.raises(QualificationError, match="unissued_order"):
        compare(LINE, [event], [before, after])


@pytest.mark.parametrize("day,hour", [(DAY, 6), (date(2027, 7, 17), 5)])
def test_capture_day_starts_at_central_midnight_in_both_seasons(tmp_path, day, hour):
    event = Event("receive_po", "000035", Decimal(2), day, "Stores", "", freight=Decimal(8))
    first = receipt("000035", 1, 2) | {"DATERECD": day.strftime("%m/%d/%Y")}
    before = capture(tmp_path, 0, rows(0, 11, 0, 6, []))
    after = capture(tmp_path, 1, rows(1, 13, 0, 4, [first]))
    midnight = datetime(day.year, day.month, day.day, hour, tzinfo=UTC)
    before = replace(before, captured_at=midnight.replace(hour=hour - 1))
    early = replace(after, captured_at=midnight.replace(hour=hour - 1, minute=59))
    with pytest.raises(QualificationError, match="capture_before_event"):
        compare(LINE, [event], [before, early])
    assert compare(LINE, [event], [before, replace(after, captured_at=midnight)]).usable == 2


@pytest.mark.parametrize("cutoff", ["", "  /  /    ", "12/17/2026"])
def test_only_a_blank_cutoff_can_stand_for_no_prior_physical_count(tmp_path, cutoff):
    event = Event("receive_po", "000035", Decimal(2), DAY, "Stores", "", freight=Decimal(8))
    cuts = [rows(0, 11, 0, 6, []), rows(1, 13, 0, 4, [receipt("000035", 1, 2)])]
    for data in cuts:
        data["PARTMAST"][0]["LASTPHYDAT"] = cutoff
    captures = [capture(tmp_path, i, data) for i, data in enumerate(cuts)]
    if cutoff:
        with pytest.raises(QualificationError):
            compare(LINE, [event], captures)
    else:
        assert compare(LINE, [event], captures).usable == 2


def test_every_step_needs_a_distinct_observation(partial):
    event, before, after = partial
    for cuts in (
        [before],
        [before, after, None],
        [before, after, after],
        [before, replace(after, tables=before.tables)],
    ):
        with pytest.raises(QualificationError):
            compare(LINE, [event], cuts)
    with pytest.raises(QualificationError):
        compare(LINE, [], [before])


@pytest.mark.parametrize(
    "change",
    [
        {"area": "Return"},
        {"stock_quantity": Decimal("-2")},
        {"stock_quantity": 2.0},
        {"stock_quantity": Decimal("NaN")},
        {"received_date": date(2026, 12, 18)},
        {"packing_slip": None},
        {"freight": None},
        {"debit_number": "000087"},
        {"transfer_number": "A00001"},
        {"receiver_number": "35"},
    ],
)
def test_an_expected_event_cannot_fill_in_unknown_or_conflicting_evidence(partial, change):
    event, before, after = partial
    with pytest.raises(QualificationError):
        compare(LINE, [replace(event, **change)], [before, after])


@pytest.mark.parametrize(
    "change",
    [
        {"units_per_purchase": Decimal(0)},
        {"units_per_purchase": Decimal("3")},
        {"units_per_purchase": 2.0},
        {"ordered": Decimal("Infinity")},
        {"item_number": "7"},
        {"part_number": ""},
        {"purchase_unit": "EA"},
    ],
)
def test_reject_unproven_line_and_pack_basis(partial, change):
    event, before, after = partial
    with pytest.raises(QualificationError):
        compare(replace(LINE, **change), [event], [before, after])


@pytest.mark.parametrize("first_slip,second_slip", [("Slip-3", "Slip-3"), ("Slip-3", "slip-3")])
def test_two_stores_deliveries_cannot_share_a_slip(tmp_path, first_slip, second_slip):
    a = receipt("000041", 1, 2, slip=first_slip)
    b = receipt("000042", 2, 0, slip=second_slip, freight=0, prior=13)
    cuts = [rows(0, 11, 0, 6, []), rows(1, 13, 0, 4, [a]), rows(3, 17, 0, 0, [a, b])]
    events = [
        Event("receive_po", "000041", Decimal(2), DAY, "Stores", first_slip, freight=Decimal(8)),
        Event("receive_po", "000042", Decimal(4), DAY, "Stores", second_slip, freight=Decimal(0)),
    ]
    with pytest.raises(QualificationError, match="duplicate_packing_slip"):
        compare(LINE, events, (capture(tmp_path, i, data) for i, data in enumerate(cuts)))


@pytest.mark.parametrize(
    "problem, reason",
    [
        ("unproved", "invalid_slip"),
        ("missing_column", "missing_column"),
        ("duplicate", "ambiguous_document"),
        ("missing", "document_set"),
        ("swapped", "document_mismatch"),
        ("prior", "document_mismatch"),
        ("stock", "stock_mismatch"),
        ("freight", "document_mismatch"),
        ("nonblank", "document_mismatch"),
    ],
)
def test_blank_stores_slips_still_need_independent_receiver_evidence(tmp_path, partial, problem, reason):
    first, before, middle = partial
    last = Event("receive_po", "000039", Decimal(4), DAY, "Stores", "", freight=Decimal(8))
    a = receipt("000035", 1, 2)
    b = receipt("000039", 2, 0, prior=13)
    final = rows(3, 17, 0, 0, [a, b])
    if problem == "unproved":
        last = replace(last, packing_slip=None)
    elif problem == "duplicate":
        b["RECEIVENO"] = a["RECEIVENO"]
    elif problem == "missing":
        final["RECEIVE"].pop()
    elif problem == "swapped":
        a["RECEIVENO"], b["RECEIVENO"] = b["RECEIVENO"], a["RECEIVENO"]
    elif problem == "prior":
        b["ORGAREAQTY"] = 11
    elif problem == "stock":
        final["PARTMAST"][0]["ONHAND"] = 16
    elif problem == "freight":
        b["FREIGHT"] = 0
    elif problem == "nonblank":
        b["PACKLIST"] = "S-2"
    after = capture(tmp_path, 2, final)
    if problem == "missing_column":
        image = after.tables["RECEIVE"].replace(b"PACKLIST", b"UNKNOWNX")
        after = replace(after, tables=after.tables | {"RECEIVE": image})
    with pytest.raises(QualificationError, match=reason):
        compare(LINE, [first, last], [before, middle, after])


@pytest.mark.parametrize("hold_first", [True, False])
def test_a_blank_hold_slip_cannot_share_a_blank_stores_slip_in_either_order(tmp_path, hold_first):
    first = receipt("000041", 1, 2, area="QC HOLD" if hold_first else "STORES")
    last = receipt("000042", 2, 0, area="STORES" if hold_first else "QC HOLD", freight=0, prior=13)
    cuts = [
        rows(0, 11, 0, 6, []),
        rows(1, 11 if hold_first else 13, 2 if hold_first else 0, 4, [first]),
        rows(3, 15 if hold_first else 13, 2 if hold_first else 4, 0, [first, last]),
    ]
    events = [
        Event("receive_po", "000041", Decimal(2), DAY, "Hold" if hold_first else "Stores", "", freight=Decimal(8)),
        Event("receive_po", "000042", Decimal(4), DAY, "Stores" if hold_first else "Hold", "", freight=Decimal(0)),
    ]
    with pytest.raises(QualificationError, match="duplicate_packing_slip"):
        compare(LINE, events, (capture(tmp_path, i, data) for i, data in enumerate(cuts)))


def test_a_blank_hold_slip_remains_reserved_after_correction_release_and_return(tmp_path):
    events, cuts = inspection()
    events = [replace(event, packing_slip="") for event in events]
    for data in cuts:
        for entry in data["RECEIVE"]:
            entry["PACKLIST"] = ""
    captures = [capture(tmp_path, i, data) for i, data in enumerate(cuts)]
    resolved = compare(LINE, events[:-1], captures[:-1])
    assert (resolved.corrections, resolved.transfers, resolved.debits, resolved.held) == (1, 1, 1, 0)
    with pytest.raises(QualificationError, match="duplicate_packing_slip"):
        compare(LINE, events, captures)


def test_equal_net_quantity_cannot_tie_a_debit_to_two_identical_hold_slips(tmp_path):
    a = receipt("000041", 1, 2, area="QC HOLD")
    b = receipt("000042", 2, 0, area="QC HOLD", freight=0, prior=13)
    debit = receipt("000045", -1, 0, area="QC HOLD", freight=0, prior=17)
    cuts = [
        rows(0, 11, 0, 6, []),
        rows(1, 11, 2, 4, [a]),
        rows(3, 11, 6, 0, [a, b]),
        rows(3, 11, 4, 0, [a, b, debit], rejected=1),
    ]
    events = [
        Event("receive_po", "000041", Decimal(2), DAY, "Hold", "", freight=Decimal(8)),
        Event("receive_po", "000042", Decimal(4), DAY, "Hold", "", freight=Decimal(0)),
        Event("reject_receipt", "000041", Decimal(2), DAY, "Return", "", debit_number="000045"),
    ]
    with pytest.raises(QualificationError, match="duplicate_packing_slip"):
        compare(LINE, events, (capture(tmp_path, i, data) for i, data in enumerate(cuts)))


def test_old_hold_cannot_be_corrected_across_a_later_costing_receipt(tmp_path):
    events, cuts = inspection()
    for data in cuts:
        data["RECEIVE"].append(receipt("000042", 1, 0) | {"PONO": "000471"})
    with pytest.raises(QualificationError):
        compare(LINE, events[:2], (capture(tmp_path, i, data) for i, data in enumerate(cuts[:3])))


@pytest.mark.parametrize("other_order", [True, False])
def test_a_later_correction_date_cannot_make_a_backdated_hold_the_latest_receipt(tmp_path, other_order):
    earlier = date(2026, 12, 15)
    events = [
        Event("receive_po", "000041", Decimal(4), earlier, "Hold", "H", freight=Decimal(0)),
        Event("correct_receipt", "000041", Decimal(1), DAY, "Hold", "H"),
    ]
    first = receipt("000035", 1, 2)
    held = receipt("000041", 2, 1 if other_order else 0, area="QC HOLD", slip="H", freight=0, prior=13)
    held["DATERECD"] = "12/15/2026"
    correction = held | {"QTYREC": 1.5, "BACKORDER": 1.5 if other_order else 0.5}
    if other_order:
        first["PONO"] = "000471"
        cuts = [
            rows(0, 13, 0, 6, [first]),
            rows(2, 13, 4, 2, [first, held]),
            rows(1.5, 13, 3, 3, [first, correction]),
        ]
    else:
        events.insert(0, Event("receive_po", "000035", Decimal(2), DAY, "Stores", "", freight=Decimal(8)))
        cuts = [
            rows(0, 11, 0, 6, []),
            rows(1, 13, 0, 4, [first]),
            rows(3, 13, 4, 0, [first, held]),
            rows(2.5, 13, 3, 1, [first, correction]),
        ]
    with pytest.raises(QualificationError, match="later_part_receipt"):
        compare(LINE, events, (capture(tmp_path, i, data) for i, data in enumerate(cuts)))


@pytest.mark.parametrize("sibling", ["unchanged", "absent", "changed", "duplicate"])
def test_opening_on_order_must_account_for_the_other_open_lines(tmp_path, sibling):
    event = Event("receive_po", "000035", Decimal(2), DAY, "Stores", "", freight=Decimal(8))
    initial = rows(0, 11, 0, 12, [])
    later = rows(1, 13, 0, 10, [receipt("000035", 1, 2)])
    other = initial["PURCHASE"][0] | {"PONO": "000471"}
    if sibling != "absent":
        initial["PURCHASE"].append(other)
        later["PURCHASE"].append(other | {"QTYREC": 1} if sibling == "changed" else other)
    if sibling == "duplicate":
        for data in (initial, later):
            data["PURCHASE"].append(other | {"COMPLETE": "Y"})
    cuts = [capture(tmp_path, 0, initial), capture(tmp_path, 1, later)]
    if sibling == "unchanged":
        assert compare(LINE, [event], cuts).on_order == 4
    else:
        with pytest.raises(QualificationError):
            compare(LINE, [event], cuts)


@pytest.mark.parametrize("observation", ["matched", "prior_excludes_area", "unexpected_movement", "missing_balance"])
def test_other_stock_areas_must_explain_the_prior_quantity_and_remain_stable(tmp_path, observation):
    event = Event("receive_po", "000035", Decimal(2), DAY, "Stores", "", freight=Decimal(8))
    before = rows(0, 11, 0, 6, [])
    before["PARTMAST"][0]["AREA20QTY"] = 3
    first = receipt("000035", 1, 2, prior=11 if observation == "prior_excludes_area" else 14)
    after = rows(1, 13, 0, 4, [first])
    after["PARTMAST"][0]["AREA20QTY"] = 2 if observation == "unexpected_movement" else 3
    if observation == "missing_balance":
        del after["PARTMAST"][0]["AREA2QTY"]
    captures = [capture(tmp_path, 0, before), capture(tmp_path, 1, after)]
    if observation == "matched":
        assert compare(LINE, [event], captures).usable == 2
    else:
        with pytest.raises(QualificationError):
            compare(LINE, [event], captures)


@pytest.fixture(scope="module", name="verified")
def inspection_observations(tmp_path_factory):
    root = tmp_path_factory.mktemp("inspection")
    events, cuts = inspection()
    return events, [capture(root, i, data) for i, data in enumerate(cuts)]


@pytest.mark.parametrize(
    ("index", "name", "record", "change"),
    [
        (1, "RECEIVE", 0, {"PONO": "000471"}),
        (1, "RECEIVE", 0, {"ITEMNO": "0001"}),
        (1, "RECEIVE", 0, {"PARTNO": "OTHER"}),
        (1, "RECEIVE", 0, {"RECEIVENO": "000042"}),
        (1, "RECEIVE", 0, {"UNIT": "EA"}),
        (1, "RECEIVE", 0, {"INTOAREA": "STORES", "HOLD": True}),
        (1, "RECEIVE", 0, {"DATERECD": "12/16/2026"}),
        (1, "RECEIVE", 0, {"PACKLIST": ""}),
        (1, "RECEIVE", 0, {"FREIGHT": 0}),
        (1, "PARTMAST", 0, {"AREA7QTY": 0, "ONHAND": 17}),
        (1, "PARTMAST", 0, {"PORATIO": 1}),
        (1, "PARTMAST", 0, {"LASTPHYDAT": "12/17/2026"}),
        (2, "RECEIVE", 0, {"BACKORDER": 0}),
        (2, "RECEIVE", 0, {"ORGAREAQTY": 17}),
        (2, "RECEIVE", 0, {"QTYREC": 3}),
        (2, "PURCHASE", 0, {"COMPLETE": "Y"}),
        (2, "PURCHASE", 0, {"QTYREC": 3}),
        (2, "PARTMAST", 0, {"ONORDER": 0}),
        (3, "STOCKTRA", 0, {"STKTRANO": "A00002"}),
        (3, "STOCKTRA", 0, {"RECEIVENO": "000042"}),
        (3, "STOCKTRA", 0, {"RELDOCNO": "000471"}),
        (3, "STOCKTRA", 0, {"ACTION": "OTHER"}),
        (3, "STOCKTRA", 0, {"INVENTAREA": "2  PAINT"}),
        (3, "STOCKTRA", 0, {"RETURNQTY": 1.5}),
        (3, "STOCKTRA", 0, {"QTYISSUED": 1}),
        (3, "STOCKTRA", 0, {"DATEISSUE": "12/18/2026"}),
        (4, "RECEIVE", 1, {"RECEIVENO": "000041"}),
        (4, "RECEIVE", 1, {"QTYREC": 1}),
        (4, "RECEIVE", 1, {"ORGAREAQTY": 14}),
        (4, "PURCHASE", 0, {"REJQTY": 0}),
        (5, "PARTMAST", 0, {"ONHAND": 17}),
        (5, "PARTMAST", 0, {"ONORDER": 2}),
        (5, "RECEIVE", 2, {"RECEIVENO": "000035"}),
    ],
)
def test_one_bad_native_field_stops_the_whole_comparison(tmp_path, verified, *, index, name, record, change):
    events, cuts = verified
    _, snapshots = inspection()
    observed = snapshots[index]
    observed[name][record].update(change)
    damaged = capture(tmp_path, index, observed)
    with pytest.raises(QualificationError):
        compare(LINE, events, [*cuts[:index], damaged, *cuts[index + 1 :]])


def test_native_packing_slip_retains_leading_spaces(verified):
    events, cuts = verified
    # dbf strips leading whitespace on assignment. Change the fixed-width
    # field directly to preserve the distinction in this detached image.
    image = cuts[1].tables["RECEIVE"]
    assert image.count(b"H-1 ") == 1
    shifted = image.replace(b"H-1 ", b" H-1")
    after = replace(cuts[1], tables=cuts[1].tables | {"RECEIVE": shifted})
    with pytest.raises(QualificationError, match="document_mismatch"):
        compare(LINE, events[:1], [cuts[0], after])


def test_independent_reader_preserves_the_spelling_and_deleted_flag_for_an_accented_key(tmp_path):
    data = rows(0, 11, 0, 6, [])
    data["RECEIVE"] = [receipt("000030", 1, 2) | {"PARTNO": "café"}]
    cut = tombstone(capture(tmp_path, 0, data), "RECEIVE", 0)
    matches = selected_rows("RECEIVE", cut.tables["RECEIVE"], {"PARTNO": {"CAFÉ"}})
    assert [(deleted, row["PARTNO"]) for deleted, row in matches] == [(True, "café")]


@pytest.mark.parametrize("identity", ["lowercase", "case_changed", "second_active", "second_deleted"])
def test_cp1252_part_search_finds_all_variants_but_retains_exact_identity(tmp_path, identity):
    part = "café" if identity == "lowercase" else "CAFÉ"
    line = replace(LINE, part_number=part)
    event = Event("receive_po", "000035", Decimal(2), DAY, "Stores", "", freight=Decimal(8))
    first = receipt("000035", 1, 2) | {"PARTNO": part}
    cuts = [rows(0, 11, 0, 6, []), rows(1, 13, 0, 4, [first])]
    images = []
    for i, data in enumerate(cuts):
        data["PURCHASE"][0]["PARTNO"] = part
        master = data["PARTMAST"][0]
        master["PARTNO"] = "café" if identity == "case_changed" else part
        if identity.startswith("second"):
            data["PARTMAST"].append(master | {"PARTNO": "café"})
        cut = capture(tmp_path, i, data)
        images.append(tombstone(cut, "PARTMAST", 1) if identity == "second_deleted" else cut)
    if identity == "lowercase":
        assert compare(line, [event], images).usable == 2
    else:
        with pytest.raises(QualificationError):
            compare(line, [event], images)


@pytest.mark.parametrize("column", ["PURCHASE", "PARTMAST", "RECEIVE", "STOCKTRA"])
def test_missing_and_truncated_tables_never_count_as_an_empty_result(partial, column):
    event, before, after = partial
    missing = dict(after.tables)
    image = missing.pop(column)
    for tables in (missing, missing | {column: image[:-2]}, missing | {column: b""}):
        with pytest.raises(QualificationError):
            compare(LINE, [event], [before, replace(after, tables=tables)])


@pytest.mark.parametrize("kind", ["deleted", "duplicate", "other_po", "reserved", "unused_debit"])
def test_tombstones_collisions_and_unexpected_debits_are_not_ignored(tmp_path, partial, kind):
    event, before, _ = partial
    first = receipt("000035", 1, 2)
    extra = {
        "deleted": [],
        "duplicate": [first],
        "other_po": [first | {"PONO": "000471", "PARTNO": "OTHER"}],
        "reserved": [first | {"PONO": "000471", "PARTNO": "OTHER"}],
        "unused_debit": [receipt("000038", -1, 2, freight=0)],
    }
    after = capture(tmp_path, 1, rows(1, 13, 0, 4, [first, *extra[kind]]))
    if kind in {"deleted", "reserved"}:
        after = tombstone(after, "RECEIVE", 1 if kind == "reserved" else 0)
    with pytest.raises(QualificationError):
        compare(LINE, [event], [before, after])


def test_reject_mutable_or_unqualified_table_images(partial):
    event, before, after = partial
    image = after.tables["RECEIVE"]
    for invalid in [
        "RECEIVE.DBF",
        bytearray(image),
        memoryview(bytearray(image)).toreadonly(),
        b"\x03" + image[1:],
        image.replace(b"RECEIVENO", b"UNKNOWNXX"),
        image.replace(b"RECEIVENO", b"PARTNO\0\0\0"),
    ]:
        with pytest.raises(QualificationError):
            compare(LINE, [event], [before, replace(after, tables=after.tables | {"RECEIVE": invalid})])


def test_only_independent_refresh_metadata_can_bind_the_final_cut(partial):
    event, before, after = partial
    assert not compare(LINE, [event], [before, after]).refresh_matched
    report = Refresh(
        source_id="synthetic",
        capture_id="cut-1",
        captured_at=datetime(2026, 12, 17, 14, 1, tzinfo=UTC),
        purchase_sha256=sha256(after.tables["PURCHASE"]).hexdigest().upper(),
        partmast_sha256=sha256(after.tables["PARTMAST"]).hexdigest(),
    )
    assert compare(LINE, [event], [before, after], refresh=report).refresh_matched
    for change in [
        {"source_id": "other"},
        {"capture_id": "cut-0"},
        {"captured_at": before.captured_at},
        {"purchase_sha256": sha256(before.tables["PURCHASE"]).hexdigest()},
        {"partmast_sha256": sha256(before.tables["PARTMAST"]).hexdigest()},
        {"partmast_sha256": ""},
    ]:
        with pytest.raises(QualificationError):
            compare(LINE, [event], [before, after], refresh=replace(report, **change))


def test_refresh_cannot_reread_a_different_image_from_the_input_mapping(partial):
    event, before, after = partial

    class ChangingImages(UserDict):
        def __getitem__(self, name):
            observed = super().__getitem__(name)
            self.data[name] = before.tables[name]
            return observed

    stale = Refresh(
        after.source_id,
        after.capture_id,
        after.captured_at,
        sha256(before.tables["PURCHASE"]).hexdigest(),
        sha256(before.tables["PARTMAST"]).hexdigest(),
    )
    cut = replace(after, tables=ChangingImages(after.tables))
    with pytest.raises(QualificationError):
        compare(LINE, [event], [before, cut], refresh=stale)


@pytest.mark.parametrize("change", ["nonzero", "blank"])
def test_a_quantity_issued_change_to_another_hold_transfer_is_not_invisible(tmp_path, change):
    events, cuts = inspection()
    other = cuts[3]["STOCKTRA"][0] | {
        "STKTRANO": "999999",
        "RECEIVENO": "000040",
        "RELDOCNO": "000471",
    }
    cuts[0]["STOCKTRA"].append(other)
    changed = other | {"QTYISSUED": 1}
    if change == "blank":
        del changed["QTYISSUED"]
    cuts[1]["STOCKTRA"].append(changed)
    with pytest.raises(QualificationError, match="surrounding_history_changed"):
        compare(LINE, events[:1], [capture(tmp_path, i, data) for i, data in enumerate(cuts[:2])])


def test_recfb_can_leave_the_unused_issue_direction_blank_across_observations(tmp_path):
    events, cuts = inspection()
    for data in cuts:
        for transfer in data["STOCKTRA"]:
            transfer.pop("QTYISSUED", None)
    images = [capture(tmp_path, i, data) for i, data in enumerate(cuts)]
    assert all(b"      3.0000" + b" " * 12 in image.tables["STOCKTRA"] for image in images[3:])
    result = compare(LINE, events, images)
    assert (result.transfers, result.usable, result.held, result.rejected) == (1, 4, 0, 2)


@pytest.mark.parametrize("column", ["QTYISSUED", "RETURNQTY"])
@pytest.mark.parametrize(
    "layout, contents",
    [
        ("N(8,2)", "blank"),
        ("N(12,3)", "blank"),
        ("N(8,4)", "blank"),
        ("N(14,4)", "zero"),
        ("N(12,5)", "empty"),
    ],
)
def test_only_the_qualified_stocktra_quantity_layout_is_accepted(
    tmp_path, monkeypatch, verified, *, column, layout, contents
):
    events, cuts = verified
    _, observations = inspection()
    # Generate a well-formed alternative table so record lengths and offsets
    # are correct. Changing either descriptor alone must disqualify the image.
    schema = SCHEMAS["STOCKTRA"].replace(f"{column} N(12,4)", f"{column} {layout}")
    monkeypatch.setitem(SCHEMAS, "STOCKTRA", schema)
    index = 0 if contents == "empty" else 3
    if contents == "blank":
        del observations[index]["STOCKTRA"][0]["QTYISSUED"]
    changed = capture(tmp_path, index, observations[index])
    with pytest.raises(QualificationError, match="transfer_quantity_layout"):
        compare(LINE, events, [*cuts[:index], changed, *cuts[index + 1 :]])


@pytest.mark.parametrize(
    "problem, reason",
    [
        ("column", "missing_column"),
        ("nonzero", "document_mismatch"),
        ("invalid", "invalid_number"),
        ("tab", "invalid_number"),
        ("missing_return", "invalid_number"),
        ("wrong_action", "document_mismatch"),
        ("duplicate", "ambiguous_document"),
    ],
)
def test_recfb_requires_one_unambiguous_direction_and_a_proven_return(tmp_path, verified, problem, reason):
    events, cuts = verified
    _, observations = inspection()
    transfers = observations[3]["STOCKTRA"]
    row = transfers[0]
    del row["QTYISSUED"]
    if problem == "missing_return":
        del row["RETURNQTY"]
    elif problem == "wrong_action":
        row["ACTION"] = "ISSUE"
    elif problem == "duplicate":
        transfers.append(row | {"QTYISSUED": 0})
    after = capture(tmp_path, 3, observations[3])
    image = after.tables["STOCKTRA"]
    if problem == "column":
        image = image.replace(b"QTYISSUED", b"UNKNOWNXX")
    elif problem in {"invalid", "nonzero", "tab"}:
        value = {"invalid": b"*****", "nonzero": b"0.0001", "tab": b"\t"}[problem]
        image = image.replace(b"      3.0000" + b" " * 12, b"      3.0000" + value.rjust(12))
    after = replace(after, tables=after.tables | {"STOCKTRA": image})
    with pytest.raises(QualificationError, match=reason):
        compare(LINE, events[:3], [*cuts[:3], after])


def test_a_conflicting_transfer_key_on_another_part_cannot_be_hidden_by_case(tmp_path):
    events, cuts = inspection()
    other = cuts[3]["STOCKTRA"][0] | {
        "STKTRANO": "a00001",
        "RECEIVENO": "000040",
        "RELDOCNO": "000471",
        "PARTNO": "OTHER",
    }
    for data in cuts:
        data["STOCKTRA"].append(other)
    with pytest.raises(QualificationError):
        compare(LINE, events, (capture(tmp_path, i, data) for i, data in enumerate(cuts)))


def test_accept_one_stock_unit_out_of_a_three_piece_pack_without_rounding_a_new_receipt(tmp_path):
    line = replace(LINE, stock_unit="EA", ordered=Decimal(1), units_per_purchase=Decimal(3))
    held = receipt("000035", 1, 0, area="QC HOLD") | {"ONORDER": 1}
    transfer = {
        "STKTRANO": "A00031",
        "ACTION": "RECFB",
        "INVENTAREA": "7  QC HOLD",
        "RECEIVENO": "000035",
        "RELDOCNO": "000472",
        "PARTNO": "TEST-WASHER",
        "UNIT": "EA",
        "RETURNQTY": 1,
        "QTYISSUED": 0,
        "DATEISSUE": "12/17/2026",
    }
    data = [
        rows(0, 11, 0, 3, []),
        rows(1, 11, 3, 0, [held]),
        rows(1, 12, 2, 0, [held], transfers=[transfer]),
    ]
    for cut in data:
        cut["PURCHASE"][0].update(ONORDER=1, COMPLETE="Y" if cut["RECEIVE"] else "N")
        cut["PARTMAST"][0].update(UNIT="EA", PORATIO=3)
    cuts = [capture(tmp_path, i, tables) for i, tables in enumerate(data)]
    receive = Event("receive_po", "000035", Decimal(3), DAY, "Hold", "", freight=Decimal(8))
    release = Event("accept_receipt", "000035", Decimal(1), DAY, "Stores", "", transfer_number="A00031")
    result = compare(line, [receive, release], cuts)
    assert (result.receipts, result.usable, result.held, result.on_order) == (1, 1, 2, 0)
    with pytest.raises(QualificationError):
        compare(line, [receive, Event("correct_receipt", "000035", Decimal(1), DAY, "Hold", "")], cuts)


def test_new_receiver_cannot_roll_back_the_document_sequence(tmp_path, partial):
    event, before, first = partial
    last = capture(
        tmp_path,
        2,
        rows(3, 17, 0, 0, [receipt("000035", 1, 2), receipt("000034", 2, 0, slip="B", freight=0, prior=13)]),
    )
    second = Event("receive_po", "000034", Decimal(4), DAY, "Stores", "B", freight=Decimal(0))
    with pytest.raises(QualificationError):
        compare(LINE, [event, second], [before, first, last])


def other_transfer(number):
    return {
        "STKTRANO": number,
        "ACTION": "RECFB",
        "INVENTAREA": "7  QC HOLD",
        "RECEIVENO": "000030",
        "RELDOCNO": "000471",
        "PARTNO": "OTHER",
        "UNIT": "EA",
        "QTYISSUED": 0,
        "RETURNQTY": 1,
        "DATEISSUE": "12/16/2026",
    }


@pytest.mark.parametrize("deleted", [False, True])
@pytest.mark.parametrize(
    ("step", "reserved"),
    [
        (0, "000042"),  # The first Receiver is 000041.
        (2, "A00002"),  # The transfer is A00001.
        (3, "000046"),  # The numbered debit is 000045.
        (4, "000051"),  # The subsequent Receiver is 000050.
    ],
)
def test_the_previous_complete_image_reserves_numbers_on_other_parts(tmp_path, step, reserved, deleted):
    events, cuts = inspection()
    if step == 2:
        table, extra = "STOCKTRA", other_transfer(reserved)
    else:
        table = "RECEIVE"
        extra = receipt(reserved, -1 if step == 4 else 1, 0) | {"PONO": "000471", "PARTNO": "OTHER"}
    images = []
    for i, data in enumerate(cuts[: step + 2]):
        # An unrelated document first appears in the image immediately
        # before the operation. Looking only at the opening image is unsafe.
        if i >= step:
            data[table].append(extra)
        image = capture(tmp_path, i, data)
        if deleted and i >= step:
            image = tombstone(image, table, len(data[table]) - 1)
        images.append(image)
    with pytest.raises(QualificationError, match="transfer_sequence" if step == 2 else "receiver_sequence"):
        compare(LINE, events[: step + 1], images)


@pytest.mark.parametrize(
    "previous,current",
    [("999999", "A00000"), ("A99999", "B00000"), ("M00500", "M01650")],
)
def test_transfer_history_allows_numeric_and_lettered_ranges_and_gaps(tmp_path, previous, current):
    events, cuts = inspection()
    events[2] = replace(events[2], transfer_number=current)
    cuts[3]["STOCKTRA"][0]["STKTRANO"] = current
    for data in cuts[:4]:
        data["STOCKTRA"].extend([other_transfer(previous), other_transfer("999990")])
    images = [capture(tmp_path, i, data) for i, data in enumerate(cuts[:4])]
    assert compare(LINE, events[:3], images).transfers == 1


@pytest.mark.parametrize("table", ["STOCKTRA", "RECEIVE"])
def test_an_unreadable_document_maximum_cannot_authorize_the_next_id(tmp_path, table):
    events, cuts = inspection()
    if table == "STOCKTRA":
        prior, step = other_transfer("A-0001"), 2
    else:
        prior, step = receipt("0000-1", 1, 2) | {"PONO": "000471", "PARTNO": "OTHER"}, 0
    cuts[step][table].append(prior)
    images = [capture(tmp_path, i, data) for i, data in enumerate(cuts[: step + 2])]
    with pytest.raises(QualificationError, match="invalid_document_maximum"):
        compare(LINE, events[: step + 1], images)


def test_a_new_unrelated_receiver_does_not_renumber_a_hold_correction(tmp_path):
    events, cuts = inspection()
    for data in cuts[1:3]:
        data["RECEIVE"].append(receipt("000100", 1, 2) | {"PONO": "000471", "PARTNO": "OTHER"})
    images = [capture(tmp_path, i, data) for i, data in enumerate(cuts[:3])]
    assert compare(LINE, events[:2], images).corrections == 1


def test_exact_decimal_values_can_have_trailing_zeroes_but_no_hidden_fraction(partial):
    event, before, after = partial
    padded = replace(event, stock_quantity=Decimal("2.000000"), freight=Decimal("8.0000"))
    assert compare(LINE, [padded], [before, after]).usable == 2
    for qty in ("2.0001", "2.001"):
        with pytest.raises(QualificationError):
            compare(LINE, [replace(event, stock_quantity=Decimal(qty))], [before, after])


def test_wrong_hold_cannot_spend_the_other_receivers_quantity(tmp_path):
    a = receipt("000041", 1, 2, area="QC HOLD", slip="A")
    b = receipt("000042", 2, 0, area="QC HOLD", slip="B", freight=0, prior=13)
    _, sample = inspection()
    cuts = [
        rows(0, 11, 0, 6, []),
        rows(1, 11, 2, 4, [a]),
        rows(3, 11, 6, 0, [a, b]),
        rows(3, 14, 3, 0, [a, b], transfers=sample[3]["STOCKTRA"]),
    ]
    events = [
        Event("receive_po", "000041", Decimal(2), DAY, "Hold", "A", freight=Decimal(8)),
        Event("receive_po", "000042", Decimal(4), DAY, "Hold", "B", freight=Decimal(0)),
        Event("accept_receipt", "000041", Decimal(3), DAY, "Stores", "A", transfer_number="A00001"),
    ]
    with pytest.raises(QualificationError, match="insufficient_hold"):
        compare(LINE, events, (capture(tmp_path, i, cut) for i, cut in enumerate(cuts)))
