"""Bounded comparisons of synthetic, closed table images. No provider or installed company."""

from copy import replace
from decimal import Decimal as D
from struct import pack_into, unpack_from

import pytest
from receipt_qualification import QualificationError, StoresObservation, checked_stores, compare
from receipt_tables import selected_rows
from test_order_revisions import EDITS, check, observed
from test_receipt_qualification import (
    DAY,
    LINE,
    Event,
    capture,
    inspection,
    other_transfer,
    receipt,
    rows,
    stores_proof,
    tombstone,
)


def _field(image, field):
    """Locate a synthetic field independently of the production layout and projection."""
    _, header, width = unpack_from("<IHH", image, 4)
    offset = 1
    for descriptor in range(32, header, 32):
        if image[descriptor : descriptor + 11].split(b"\0")[0].decode("ascii") == field:
            return descriptor, header + offset, width
        offset += image[descriptor + 16]
    raise AssertionError(field)


def _change(cut, table, field, value, record=0):
    image = bytearray(cut.tables[table])
    descriptor, start, width = _field(image, field)
    size = image[descriptor + 16]
    start += width * record
    if isinstance(value, str):
        text = value.ljust(size)
    else:
        text = format(D(value), f".{image[descriptor + 17]}f").rjust(size)
        assert D(text) == value
    assert len(text) == size and start + size <= len(image)
    image[start : start + size] = text.encode("ascii")
    return replace(cut, tables=cut.tables | {table: bytes(image)})


def test_a_delivered_pack_cannot_hide_a_too_large_revised_stock_total(tmp_path):
    # Leave 13 stock units allocated so even the boundary witness has representable
    # availability and outstanding balances. Only the gross quantity fails.
    def allocate(index, image):
        image["PARTMAST"][0]["AVAIL"] = (4, 4, 4, 8, 0)[index]

    original = observed(tmp_path, allocate)
    for thousandths in (-2, -1, 0, 1, 2):
        packs = D(5_000_000) + D(thousandths) / 1000
        remaining = 2 * (packs - 1)
        amended = [replace(edit, ordered=packs) for edit in EDITS[1:]]
        cuts = list(original)
        for i in (3, 4):
            cuts[i] = _change(cuts[i], "PURCHASE", "ONORDER", packs)
        for key in ("AVAIL", "ONORDER"):
            cuts[3] = _change(cuts[3], "PARTMAST", key, remaining)
        edits = (EDITS[0], *amended)
        if thousandths < 0:
            assert check(cuts, edits) == (4, remaining, 0)
        else:
            with pytest.raises(QualificationError, match="invalid_quantity"):
                check(cuts, edits)


@pytest.fixture(scope="module")
def inspection_images(tmp_path_factory):
    root = tmp_path_factory.mktemp("inspection")
    events, history = inspection()
    images = [capture(root, i, data) for i, data in enumerate(history)]
    return events, history, images


def test_changing_stock_units_preserves_every_inspection_prefix_and_receiver_charge(inspection_images):
    events, history, images = inspection_images
    # Re-express only physical units. Purchase packs, receipt count and money stay fixed.
    positions = [(0, 6, 0, 0), (0, 5, 0, 1), (3, 2, 0, 1), (3, 0, 2, 1), (4, 0, 2, 0)]
    for scale in map(D, ("0.001", "0.25", "1", "1.5", "7")):
        line = replace(LINE, units_per_purchase=LINE.units_per_purchase * scale)
        steps = [replace(event, stock_quantity=event.stock_quantity * scale) for event in events]
        cuts = []
        for data, cut in zip(history, images, strict=True):
            for table, fields in (
                ("PARTMAST", ("PORATIO", "ONHAND", "ONORDER", "AREA7QTY", "AVAIL")),
                ("RECEIVE", ("ORGAREAQTY",)),
                ("STOCKTRA", ("RETURNQTY",)),
            ):
                for record, row in enumerate(data[table]):
                    for name in fields:
                        cut = _change(cut, table, name, row[name] * scale, record)
            cuts.append(cut)
        for n, position in enumerate(positions, 1):
            proof = stores_proof(cuts[n]).refresh
            result = compare(line, steps[:n], cuts[: n + 1], refresh=proof)
            actual = (result.usable, result.held, result.rejected, result.on_order)
            assert actual == tuple(qty * scale for qty in position)
            assert sum(actual) == line.ordered * line.units_per_purchase
            assert result.refresh_matched and result.receipt_freight == 8 and result.freight_difference == 0


def test_one_intermediate_discrepancy_is_not_erased_by_a_later_matching_balance(inspection_images):
    events, history, images = inspection_images
    assert compare(LINE, events, images).on_order == 0
    for step in range(1, len(images) - 1):
        for table, names in (
            ("PARTMAST", ("ONHAND", "ONORDER", "AREA7QTY", "AREA20QTY")),
            ("PURCHASE", ("QTYREC", "REJQTY")),
            ("RECEIVE", ("ORGAREAQTY", "BACKORDER", "QTYREC")),
            ("STOCKTRA", ("RETURNQTY", "QTYISSUED")),
        ):
            for record, row in enumerate(history[step][table]):
                for field in names:
                    cuts = list(images)
                    cuts[step] = _change(cuts[step], table, field, D(row[field]) + D("0.001"), record)
                    with pytest.raises(QualificationError, match="(stock|purchase|document)_mismatch"):
                        compare(LINE, events, cuts)


@pytest.mark.parametrize("step", [0, 2, 3, 4])
def test_new_document_numbers_exceed_unrelated_live_and_deleted_reservations(inspection_images, tmp_path, step):
    events, _, images = inspection_images
    _, history = inspection()
    if step == 2:
        table, key = "STOCKTRA", "STKTRANO"
        extra = other_transfer("A00000")
        candidates = ("999999", "A00000", "A00001", "A00002", "Z99999")
        target = events[step].transfer_number
    else:
        table, key = "RECEIVE", "RECEIVENO"
        extra = receipt("000001", 1, 0) | {"PONO": "000471", "PARTNO": "OTHER"}
        target = events[step].debit_number or events[step].receiver_number
        candidates = [f"{int(target) + offset:06d}" for offset in (-2, -1, 0, 1, 2)]
    record = len(history[step][table])
    history[step][table].append(extra)
    prior = capture(tmp_path, step, history[step])
    for cut in (prior, tombstone(prior, table, record)):
        for number in candidates:
            cuts = images[: step + 2]
            cuts[step] = _change(cut, table, key, number, record)
            if number < target:
                assert compare(LINE, events[: step + 1], cuts) == compare(LINE, events[: step + 1], images[: step + 2])
            else:
                with pytest.raises(QualificationError, match="sequence|ambiguous_document|document_set"):
                    compare(LINE, events[: step + 1], cuts)


def test_both_transfer_quantity_columns_require_the_qualified_numeric_descriptor(inspection_images):
    _, _, images = inspection_images
    empty = images[0].tables["STOCKTRA"]
    for field in ("RETURNQTY", "QTYISSUED"):
        offset, _, width = _field(empty, field)
        for byte in range(256):
            for size, scale in ((byte, 4), (12, byte)):
                image = bytearray(empty)
                image[offset + 16 : offset + 18] = bytes([size, scale])
                # Keep the record width consistent. Reject bad precision even with no rows.
                pack_into("<H", image, 10, width + size - 12)
                probe = selected_rows("STOCKTRA", bytes(image), {"PARTNO": {LINE.part_number}})
                if (size, scale) == (12, 4):
                    assert list(probe) == []
                else:
                    with pytest.raises(QualificationError, match="transfer_quantity_layout|invalid_descriptor"):
                        list(probe)


def test_release_with_blank_unused_direction_is_equivalent_to_zero_only(inspection_images):
    events, _, images = inspection_images
    # The release supplies the return quantity. Its unused issue field alone
    # may be twelve spaces, including on later observations of that release.
    for end in range(3, len(events) + 1):
        expected = compare(LINE, events[:end], images[: end + 1])
        for column in ("QTYISSUED", "RETURNQTY"):
            for value in ("", D(0), D("0.0001"), D("-0.0001"), D(3)):
                changed = images[:3] + [_change(cut, "STOCKTRA", column, value) for cut in images[3 : end + 1]]
                correct = value in ("", D(0)) if column == "QTYISSUED" else value == D(3)
                if correct:
                    assert compare(LINE, events[:end], changed) == expected
                else:
                    with pytest.raises(QualificationError, match="document_mismatch|invalid_number"):
                        compare(LINE, events[:end], changed)


def test_revised_supply_preserves_allocations_and_protects_the_existing_receipt(tmp_path):
    initial = observed(tmp_path)
    # One pack already arrived and seven units were allocated before the issue.
    for packs in map(D, ("1.001", "1.5", "2", "3.001", "5", "20")):
        remaining = (packs - 1) * 2
        edits = (EDITS[0], *(replace(edit, ordered=packs) for edit in EDITS[1:]))
        cuts = list(initial)
        for i in (3, 4):
            cuts[i] = _change(cuts[i], "PURCHASE", "ONORDER", packs)
        cuts[3] = _change(cuts[3], "PARTMAST", "ONORDER", remaining)
        cuts[3] = _change(cuts[3], "PARTMAST", "AVAIL", 13 + remaining - 7)
        assert check(cuts, edits) == (4, remaining, 0)
        for i in (2, 3, 4):
            for table, field, value in (
                ("PARTMAST", "AVAIL", D("1.001")),
                ("PARTMAST", "ONORDER", D("1.001")),
                ("PARTMAST", "LASTPOCOST", D("2.51")),
                ("PURCHASE", "COST", D("5.01")),
                ("RECEIVE", "QTYREC", D("1.001")),
            ):
                broken = list(cuts)
                broken[i] = _change(cuts[i], table, field, value)
                with pytest.raises(
                    QualificationError, match="unreconciled_supply|protected_fields_changed|receipt_history_changed"
                ):
                    check(broken, edits)


@pytest.mark.parametrize("first", range(1, 6))
@pytest.mark.parametrize("repeat_charge", [0, 8])
def test_closed_stores_refresh_keeps_other_supply_and_every_physical_charge(tmp_path, first, repeat_charge):
    events = (
        Event("receive_po", "000035", D(first), DAY, "Stores", "", freight=D(8)),
        Event("receive_po", "000039", D(6 - first), DAY, "Stores", "", freight=D(repeat_charge)),
    )
    documents = [
        receipt("000035", first / 2, (6 - first) / 2),
        receipt("000039", (6 - first) / 2, 0, freight=repeat_charge, prior=11 + first),
    ]

    def snapshot(i, received, receipts):
        data = rows(received / 2, 11 + received, 0, 8 - received, receipts)
        # A different PO for the same part still has one pack due.
        data["PURCHASE"].append(data["PURCHASE"][0] | {"PONO": "000471", "QTYREC": 2, "COMPLETE": "N"})
        return capture(tmp_path, i, data)

    observed_rows = []
    for i, qty in enumerate((0, first, 6)):
        cut = snapshot(i, qty, documents[:i])
        records = {}
        for table, image in cut.tables.items():
            probe = {"PONO": {LINE.po_number}} if table == "PURCHASE" else {"PARTNO": {LINE.part_number}}
            records[table] = list(selected_rows(table, image, probe))
        counts = {"PARTMAST": 1, "PURCHASE": 2, "RECEIVE": i, "STOCKTRA": 0}
        observed_rows.append(StoresObservation(cut.source_id, cut.captured_at, counts, records))

    # Independent later read, reversed physical row order. Match by number.
    final = replace(snapshot(3, 6, documents[::-1]), previous_id=None)
    proof = stores_proof(final)
    result = checked_stores(LINE, events, observed_rows, final, proof)
    assert result.receivers == ("000035", "000039")
    assert (result.added_to_stores, result.line_on_order, result.part_on_order) == (6, 0, 2)
    assert (result.receipt_freight, result.freight_difference) == (8 + repeat_charge, repeat_charge)
    for name, image in final.tables.items():
        # Change only the table's last-write day, leaving every selected row equal.
        changed = image[:3] + bytes([1 if image[3] != 1 else 2]) + image[4:]
        stale = replace(final, tables=final.tables | {name: changed})
        with pytest.raises(QualificationError, match="(refresh|document)_digest"):
            checked_stores(LINE, events, observed_rows, stale, proof)
