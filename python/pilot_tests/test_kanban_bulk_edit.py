"""Local Kanban batch checks. No database, inventory changes or document files."""

from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from book_builder.service import lean_cards
from book_builder.service.kanban_values import KanbanBulk, KanbanPatch
from book_builder.service.lean_kanban import ConfirmLabels
from book_builder.service.lean_values import LeanConflict, stored
from book_builder.service.store import Forbidden

CONTEXT = {"instance_id": "48bcde33-59d9-4829-8d7a-34d95d3801c6", "actor_sid": "S-1-5-21-1-2-3-9"}
CARD = {
    "card_id": "BIN-1",
    "part_number": "0041",
    "description": "Threaded insert",
    "source_kind": "buy",
    "source": "Supplier",
    "area": "Stores",
    "bin": "A",
    "stock_unit": "EA",
    "trigger": "20",
    "refill": "40",
    "order_quantity": "4",
    "order_unit": "BOX",
    "supplier": {"email": "contact@example.invalid"},
    "design": {"qr_target": "supplier", "item_code": "OLD-0041", "barcode": "0041", "tags": ["Bay"]},
}


def batch(count, **patch):
    cards = [{"key": f"BIN-{i + 1}", "version": "1"} for i in range(count)]
    return stored(
        KanbanBulk, dict(expected_context=CONTEXT, cards=cards, patch=patch, note="Reassign", expected_policy="2")
    )


def test_batch_limit_is_independent_of_print_and_older_input_digests():
    old = KanbanPatch(area="Assembly")
    assert old.model_dump_json() == (
        '{"area":"Assembly","bin":null,"source":null,"trigger":null,"refill":null,"order_quantity":null,'
        '"order_unit":null,"lead_days":null,"tags":null,"color":null,"headings":null,"template":null,'
        '"qr_target":null,"supplier":null,"clear_supplier":null}'
    )
    original = batch(100, description="Stamped insert")
    assert len(original.cards) == 100
    with pytest.raises(ValidationError):
        batch(101, description="Too many")
    with pytest.raises(ValidationError):
        ConfirmLabels(expected_context=original.expected_context, cards=original.cards[:51])
    with pytest.raises(ValidationError):
        batch(1, description="Keep", clear_description=True)


def fake_storage(monkeypatch, last=None):
    def current(_connection, key):
        if key == "BIN-100" and last:
            return last
        return {"card": CARD | {"card_id": key}, "version": 1, "retired": False}

    save = Mock(side_effect=lambda _connection, _actor, command: command)
    monkeypatch.setattr(lean_cards, "current", current)
    monkeypatch.setattr(lean_cards, "save", save)
    return save


def test_type_switch_drops_vendor_data_and_preserves_labels_in_one_checked_save(monkeypatch):
    save = fake_storage(monkeypatch)
    request = batch(100, source_kind="make", source="Cell 4", description="Turned insert")
    result = lean_cards.bulk(None, None, request)
    save.assert_called_once()
    assert len(result.rows) == 100 and result.expected_policy == "2"
    for n, entry in enumerate(result.rows, 1):
        card = entry.card
        assert (card.card_id, card.source_kind, card.source) == (f"BIN-{n}", "make", "Cell 4")
        assert card.description == "Turned insert" and card.part_number == "0041"
        assert card.order_quantity is card.order_unit is card.supplier is card.design.item_code is None
        assert card.design.qr_target == "refill" and card.design.tags == ("Bay",) and card.design.barcode == "0041"
    assert CARD["design"]["qr_target"] == "supplier"


def test_removing_description_does_not_replace_supplier_details(monkeypatch):
    fake_storage(monkeypatch)
    result = lean_cards.bulk(None, None, batch(1, clear_description=True))
    card = result.rows[0].card
    assert card.description is None
    assert card.supplier.email == "contact@example.invalid" and card.design.item_code == "OLD-0041"


def test_invalid_type_change_or_last_stale_card_never_dispatches_partial_save(monkeypatch):
    save = fake_storage(monkeypatch, last={"version": 2, "retired": False})
    with pytest.raises(LeanConflict, match="stale_lean"):
        lean_cards.bulk(None, None, batch(100, description="Corrected name"))
    with pytest.raises(LeanConflict, match="kanban_patch"):
        lean_cards.bulk(None, None, batch(1, source_kind="move"))
    with pytest.raises(ValidationError):
        batch(1, source_kind="make", source="Bay", order_quantity="1", order_unit="BOX")
    save.assert_not_called()


def test_lost_buyer_access_on_the_last_card_prevents_every_publication(monkeypatch):
    def current(_connection, key):
        card = CARD | {"card_id": key}
        if key != "BIN-100":
            card.pop("supplier")
            card.pop("design")
        return {"card": card, "version": 1, "state": None, "retired": False, "pending": False}

    publish = Mock()
    monkeypatch.setattr(lean_cards, "current", current)
    monkeypatch.setattr(lean_cards, "policy", lambda _connection: ("2", Mock(approval_required=False)))
    monkeypatch.setattr(lean_cards, "authorize_permission", Mock(side_effect=Forbidden("Buyer access changed")))
    monkeypatch.setattr(lean_cards, "_publish", publish)
    with pytest.raises(Forbidden):
        lean_cards.bulk(None, None, batch(100, source_kind="move", source="Stores"))
    publish.assert_not_called()


def test_hundred_buy_cards_change_both_bins_and_terms_without_moving_old_item_codes(monkeypatch):
    save = fake_storage(monkeypatch)
    request = batch(
        100,
        source="Supplier West",
        supplier={"email": "west@example.invalid", "price": "12.50", "currency": "USD", "carriage": "2.25"},
        order_quantity="6",
        order_unit="PACK",
        trigger="9",
        refill="36",
        area="Assembly",
        bin="A1",
        second_bin="A2",
        lead_days=0,
    )
    result = lean_cards.bulk(None, None, request)
    save.assert_called_once()
    assert len(result.rows) == 100
    for n, entry in enumerate(result.rows, 1):
        card = entry.card
        assert (card.card_id, entry.expected_version) == (f"BIN-{n}", "1")
        assert (card.source, card.supplier.email, card.supplier.carriage) == (
            "Supplier West",
            "west@example.invalid",
            "2.25",
        )
        assert (card.order_quantity, card.order_unit, card.lead_days) == ("6", "PACK", 0)
        assert (card.bin, card.second_bin, card.area) == ("A1", "A2", "Assembly")
        assert (card.trigger, card.refill, card.stock_unit) == ("9", "36", "EA")
        assert not card.design.item_code and card.design.qr_target == "supplier"
        assert card.design.barcode == "0041" and card.design.tags == ("Bay",)


def test_bulk_quantity_across_different_purchase_units_requires_an_explicit_unit(monkeypatch):
    save = fake_storage(
        monkeypatch, {"card": CARD | {"card_id": "BIN-100", "order_unit": "PAIR"}, "version": 1, "retired": False}
    )
    with pytest.raises(LeanConflict, match="kanban_patch"):
        lean_cards.bulk(None, None, batch(100, order_quantity="5"))
    save.assert_not_called()
    command = lean_cards.bulk(None, None, batch(100, order_quantity="5", order_unit="TRAY"))
    assert all((entry.card.order_quantity, entry.card.order_unit) == ("5", "TRAY") for entry in command.rows)


def test_second_bin_can_be_removed_but_cannot_shadow_the_first(monkeypatch):
    save = fake_storage(
        monkeypatch, {"card": CARD | {"card_id": "BIN-100", "second_bin": "B"}, "version": 1, "retired": False}
    )
    with pytest.raises(ValidationError):
        batch(100, second_bin="B", clear_second_bin=True)
    with pytest.raises(LeanConflict, match="kanban_patch"):
        lean_cards.bulk(None, None, batch(100, second_bin="a"))
    save.assert_not_called()
    result = lean_cards.bulk(None, None, batch(100, clear_second_bin=True))
    assert all(entry.card.second_bin is None and entry.card.bin == "A" for entry in result.rows)
