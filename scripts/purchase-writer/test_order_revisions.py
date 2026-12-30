"""Isolated pack-order amendments. No company files or processes."""

from copy import replace
from datetime import timedelta
from decimal import Decimal as D

import pytest
from order_revisions import Change, check_revisions
from receipt_qualification import Event, QualificationError
from test_receipt_qualification import DAY, LINE, SCHEMAS, capture, receipt, rows, tombstone

LAYOUT = SCHEMAS | {
    "PURCHASE": SCHEMAS["PURCHASE"]
    + "; DLRYDATE C(10); ORDATEREQ D; ORSHIPDATE D; COST N(14,6); ACCOUNTNO C(9); NOTES M; COMMENT M",
    "PARTMAST": SCHEMAS["PARTMAST"] + "; COST N(14,6); LASTPOCOST N(14,6)",
}
FIRST = Event("receive_po", "000035", D("2"), DAY, "Stores", "", D("8"))
ORIGINAL = DAY + timedelta(days=3)
LATER = DAY + timedelta(days=10)
EDITS = (Change(LATER, D("3")), Change(LATER, D("5")), Change(LATER, D("5"), close=True))


def observed(tmp_path, edit=None):
    cuts = []
    for i, (ordered, due, incoming) in enumerate(
        [(3, ORIGINAL, 6), (3, ORIGINAL, 4), (3, LATER, 4), (5, LATER, 8), (5, LATER, 0)]
    ):
        no_receipt = i == 0
        delivered = [] if no_receipt else [receipt("000035", 1, 2)]
        stock = 11 if no_receipt else 13
        image = rows(int(not no_receipt), stock, 0, incoming, delivered, available=stock + incoming - 7)
        image["PURCHASE"][0].update(
            ONORDER=ordered,
            COMPLETE="Y" if i == 4 else "N",
            DLRYDATE=due.strftime("%m/%d/%Y"),
            ORDATEREQ=ORIGINAL,
            ORSHIPDATE=ORIGINAL,
            COST=5,
            ACCOUNTNO="V001",
            COMMENT=f"revision {i}",
        )
        image["PARTMAST"][0].update(COST=2 if no_receipt else 2.1, LASTPOCOST=2.50)
        if edit:
            edit(i, image)
        cuts.append(capture(tmp_path, i, image, LAYOUT))
    return cuts


def check(cuts, edits=EDITS):
    return check_revisions(LINE, FIRST, ORIGINAL, edits, iter(cuts))


def test_close_only_the_outstanding_commitment_after_reschedule_and_resize(tmp_path):
    # Seven units were already allocated. Changing dates cannot release them.
    assert check(observed(tmp_path)) == (4, 8, 0)


@pytest.mark.parametrize(
    ("at", "table", "field", "bad"),
    [
        (0, "PURCHASE", "ORDATEREQ", LATER),
        (1, "PURCHASE", "DLRYDATE", LATER.strftime("%m/%d/%Y")),
        (1, "PARTMAST", "AVAIL", 17),
        (2, "PURCHASE", "ORSHIPDATE", LATER),
        (2, "PURCHASE", "DLRYDATE", ORIGINAL.strftime("%m/%d/%Y")),
        (2, "PURCHASE", "ACCOUNTNO", "V002"),
        (2, "PURCHASE", "ITEMNO", "0008"),
        (2, "PARTMAST", "LASTPOCOST", 8),
        (2, "PARTMAST", "COST", 3),
        (3, "RECEIVE", "PACKLIST", "wrong"),
        (3, "RECEIVE", "FREIGHT", 0),
        (3, "PURCHASE", "ONORDER", 8),
        (3, "PURCHASE", "COMPLETE", "Y"),
        (3, "PURCHASE", "QTYREC", 0),
        (3, "PARTMAST", "PORATIO", 1),
        (3, "PARTMAST", "ONORDER", 10),
        (3, "PARTMAST", "AVAIL", 21),
        (4, "PURCHASE", "COMPLETE", "N"),
        (4, "PURCHASE", "QTYREC", 5),
        (4, "PURCHASE", "ONORDER", 1),
        (4, "PARTMAST", "ONHAND", 21),
        (4, "PARTMAST", "AREA7QTY", 1),
        (4, "PARTMAST", "ONORDER", -2),
    ],
)
def test_each_observation_must_agree_even_if_final_supply_is_zero(tmp_path, at, table, field, bad):
    def corrupt(i, image):
        if i == at:
            image[table][0][field] = bad

    with pytest.raises(QualificationError):
        check(observed(tmp_path, corrupt))


@pytest.mark.parametrize("table", ["RECEIVE", "PURCHASE", "PARTMAST"])
def test_cancellation_must_not_delete_a_record(tmp_path, table):
    cuts = observed(tmp_path)
    cuts[-1] = tombstone(cuts[-1], table, 0)
    with pytest.raises(QualificationError):
        check(cuts)


def test_require_a_unique_chain_and_terminal_close(tmp_path):
    cuts = observed(tmp_path)
    for invalid in (
        cuts[:-1],
        cuts + [cuts[-1]],
        cuts[:2] + [cuts[3], cuts[2], cuts[4]],
        cuts[:-1] + [replace(cuts[-1], source_id="another")],
        cuts[:-1] + [replace(cuts[-1], captured_at=cuts[1].captured_at)],
        cuts[:-1] + [replace(cuts[-1], capture_id=cuts[0].capture_id)],
        cuts[:-1] + [replace(cuts[-1], previous_id=None)],
    ):
        with pytest.raises(QualificationError):
            check(invalid)
    with pytest.raises(QualificationError):
        check(cuts, EDITS + (Change(LATER, D("4")),))
