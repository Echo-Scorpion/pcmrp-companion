"""Exercise memo-only plans and readback matching with synthetic, in-memory records."""

from datetime import date
from types import SimpleNamespace

import pytest

from book_builder.service import bom_design, bom_direct_release

SHAPES = ("absent", "blank", *range(1, 21))


def _slots(shape):
    if shape == "absent":
        return None
    return ["Note" if position == shape else "" for position in range(1, 21)]


def _row(memo):
    return {"KEYID": "a" * 32, "PARTNO": "SYN-PART", "ITEMNO": 10, "QTY": "1.2500", "REFDESMEMO": memo}


@pytest.mark.parametrize("approved", SHAPES)
def test_memo_only_plan_accepts_exactly_the_approved_routing_shape(monkeypatch, approved):
    """Each reviewed shape has one matching and 21 mismatched independent readbacks."""
    request = SimpleNamespace(
        parent_part_number="SYN-PARENT",
        source_revision="A",
        expected_revision="2",
        serial_scope=None,
        effective_date=date(2026, 12, 1),
    )
    header = {
        "part_kind": "A",
        "source_revision": "A",
        "source_routing": {
            "state": "available",
            "records": [] if approved == "absent" else [_slots(approved)],
        },
    }
    approval = {
        "details": {
            "serial_scope": None,
            "effective_date": "2026-12-01",
            "routing_expected": {"records": [] if approved == "absent" else [_slots(approved)]},
        }
    }
    design = SimpleNamespace(
        fields=tuple(_row("")),
        originals=[_row("Original")],
        proposed=[_row("Revised")],
    )
    monkeypatch.setattr(bom_direct_release, "approved_design", lambda *_: (header, approval, design))
    monkeypatch.setattr(bom_direct_release, "saved_edit", lambda *_: None)
    monkeypatch.setattr(bom_design, "first_bom_intent", lambda *_: None)

    # No session, database or writer exists. The plan and comparison are the real functions.
    target = bom_direct_release.plan(object(), object(), request)
    assert target["expected"]["header"] == _slots(approved)
    assert target["desired"]["header"] == _slots(approved)
    assert target["expected"]["rows"] == [_row("Original")]
    assert target["desired"]["rows"] == [_row("Revised")]
    for observed in SHAPES:
        actual = {"kind": "A", "revision": "A", "rows": [_row("Revised")], "header": _slots(observed)}
        assert bom_direct_release._matches(target, actual) is (observed == approved), (approved, observed)
