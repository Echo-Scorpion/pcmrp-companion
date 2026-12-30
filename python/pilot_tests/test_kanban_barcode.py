"""Service barcode encodings for synthetic cards, with no printer or operational data."""

import pytest
from pydantic import ValidationError

from book_builder.service.kanban_catalog import _barcode
from book_builder.service.kanban_values import KanbanDesign
from book_builder.service.lean_kanban import KanbanCard
from book_builder.service.lean_values import stored
from pilot_tests.test_kanban_integration import demo_card


def card(**design):
    return stored(KanbanCard, demo_card() | {"design": design})


def test_legacy_card_values_print_the_same_code_and_do_not_gain_code128_or_bin_flags():
    row = card(barcode="W25")
    assert _barcode(row) == "bSbsBsBsbiBSBsbsbsbibsBSbsbsBiBsbSBsbsbibSbsBsBsb"
    fields = row.model_dump(mode="json")["design"]
    assert "code128" not in fields and "barcode_on_bins" not in fields
    assert _barcode(card(barcode="W25", barcode_on_bins=True)) == _barcode(row)


@pytest.mark.parametrize(
    ("raw", "symbol"),
    [
        ("A", "BaAbAdAaAcBcAcAaBcBcCaAaB"),
        ("x", "BaAbAdDbAbAaBaBaDaBcCaAaB"),
        ("01", "BaAbCbBbBaBbAbAbBcBcCaAaB"),
        ("BRKT/a-5.01", "BaAbAdAcAaBcBcAaCaAaBcCaBaCcAaAaCbBbAbAaBdAbBaCbBaCbAbAbBbCaAbCaBbAbCbBaBaCbAbBcCaAaB"),
    ],
)
def test_128_keeps_case_and_leading_zeroes_and_generates_checksum_and_stop(raw, symbol):
    row = card(code128=raw, barcode_on_bins=True)
    assert row.design.code128 == raw and row.design.barcode_on_bins
    assert _barcode(row) == symbol


def test_128_supports_printable_ascii_and_rejects_blank_control_or_conflicting_format():
    for text in ("!" + "~" * 19, "00001#case", "space inside", "B+/-?@"):
        assert _barcode(card(code128=text))
    for fields in [
        {"code128": ""},
        {"code128": "  "},
        {"code128": "x" * 21},
        {"code128": "x\t"},
        {"code128": "x\n"},
        {"code128": "red\x7f"},
        {"code128": "ñ"},
        {"code128": "手"},
        {"code128": "B", "barcode": "A"},
        {"barcode_on_bins": True},
        {"barcode_on_bins": 1, "barcode": "W25"},
    ]:
        with pytest.raises(ValidationError):
            KanbanDesign(**fields)
