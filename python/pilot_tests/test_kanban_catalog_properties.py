"""Generated checks on visible, already-authorized Kanban results, without a database."""

from datetime import UTC, datetime
from itertools import permutations, product
from types import SimpleNamespace

import pytest

from book_builder.service import kanban_catalog
from book_builder.service.kanban_search import matching_page
from book_builder.service.kanban_values import KanbanCatalog
from book_builder.service.lean_kanban import CardsQuery, KanbanCard, next_refill
from pilot_tests.test_kanban_invariants import CARD
from pilot_tests.test_lean_rules import CONTEXT, refill


def words(length):
    return ("".join(chars) for chars in product("abc", repeat=length))


def one_edit(word):
    """Generate reachable spellings directly, without using a distance function."""
    for i in range(len(word) + 1):
        for c in "abc":
            yield word[:i] + c + word[i:]
            yield word[:i] + c + word[i + 1 :]
        yield word[:i] + word[i + 1 :]
        yield word[:i] + word[i : i + 2][::-1] + word[i + 2 :]


def test_kanban_short_word_search_matches_edit_neighborhood_without_guessing_item_numbers():
    candidates = [word for length in range(1, 6) for word in words(length)]
    for field in ("part_number", "item_code", "description", "used_for"):
        rows = [dict(card_id=word.upper(), created_by="Pat", **{field: word}) for word in candidates]
        for term in words(3):
            alternatives = set(one_edit(term))
            exact = [word for word in candidates if term in word]
            near = []
            if field in ("description", "used_for"):
                near = [
                    word
                    for word in candidates
                    if term not in word and any(word.startswith(prefix) for prefix in alternatives)
                ]
            query = KanbanCatalog(part_description=term.upper(), per_page=100)
            expected = [word.upper() for word in exact + near]
            for offset in range(0, len(expected) + 100, 100):
                keys, total = matching_page(iter(rows), query, offset)
                assert total == len(expected)
                assert keys == expected[offset : offset + 101]


def test_kanban_creator_precedence_and_lookahead_do_not_depend_on_page_boundaries():
    rows = [
        dict(card_id="A", created_by="Rvier", description="hinge"),
        dict(card_id="B", created_by="River", description="hinge"),
        dict(card_id="C", created_by="RIVER", description="higne"),
        dict(card_id="D", created_by="River", description="hinges"),
    ]
    for order, size, sort in product(permutations(rows), (1, 2, 3, 100), (None, "card_id")):
        # A is a spelling fallback. A literal creator anywhere rules it out, even on page one.
        expected = [item["card_id"] for item in order if item["card_id"] != "A"]
        if sort is None:
            expected.sort(key=lambda key: key == "C")
        options = KanbanCatalog(part_description="hinge", created_by="River", per_page=size, sort=sort)
        for offset in range(len(rows) + 1):
            assert matching_page(iter(order), options, offset) == (expected[offset : offset + size + 1], len(expected))


@pytest.mark.parametrize("count", [0, 1, 19, 20, 21])
def test_kanban_history_hides_names_and_order_details_but_never_changes_placed_counts(count, monkeypatch):
    # Scope filtering is a database responsibility. Supply only the visible result page here.
    actor = CONTEXT["actor_sid"]
    card = KanbanCard(**CARD, refill="1")
    event = next_refill(refill("request"), None, card=card)
    event = next_refill(refill("reorder", event.event, reference="PO-PRIVATE"), event, card=card)
    rows = []
    for index in range(count):
        event = next_refill(refill("refill", event.event, placed_quantity="0.001", stock_unit="kg"), event, card=card)
        rows.insert(
            0,
            dict(
                version=2,
                details=event.model_dump(mode="json"),
                recorded_at=datetime(2030, 1, 1, 0, index, tzinfo=UTC),
                actor_sid=actor,
            ),
        )
    source = SimpleNamespace(execute=lambda *_: SimpleNamespace(fetchall=lambda: rows))
    query = CardsQuery(expected_context=CONTEXT, card_ids=("CELL4",))
    calls = []

    def names(_connection, sids):
        calls.extend(sids)
        return {actor: "Synthetic buyer"}

    monkeypatch.setattr(kanban_catalog, "history_names", names)
    monkeypatch.setattr(kanban_catalog, "has_reorders", lambda _: False)
    floor, cursor = kanban_catalog._history(source, None, query, False, ())
    assert calls == []
    buyer, next_cursor = kanban_catalog._history(source, None, query, True, ())
    assert cursor == next_cursor == (20 if count > 20 else None)
    assert len(buyer) == len(floor) == min(count, 20)
    for index, (hidden, shown) in enumerate(zip(floor, buyer, strict=True)):
        assert hidden.recorded_by is None and hidden.recorded_by_name is None
        assert hidden.refill.reference is None and hidden.refill.expected_date is None and hidden.refill.line is None
        assert shown.recorded_by == actor and shown.recorded_by_name == "Synthetic buyer"
        assert shown.refill.reference == "PO-PRIVATE"
        assert hidden.refill.placed_total == shown.refill.placed_total == str((count - index) / 1000)
        assert hidden.refill.remaining_quantity == shown.refill.remaining_quantity
        assert hidden.recorded_at == shown.recorded_at
