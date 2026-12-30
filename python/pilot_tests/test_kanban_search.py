"""All search records in these cases are invented and already within a supervisor's scope."""

import pytest

from book_builder.service.kanban_search import matching_page
from book_builder.service.kanban_values import KanbanCatalog


def card(key, words, creator="River", **values):
    return dict(card_id=key, description=words, created_by=creator, **values)


def page(rows, term=None, *, offset=0, **options):
    query = KanbanCatalog(part_description=term, **options)
    return matching_page(iter(rows), query, offset)


@pytest.mark.parametrize(
    ("term", "eligible", "other"),
    [
        ("caP", "cabinet", "Bolt"),
        ("moutn", "mounting bracket", "angle"),
        ("FLANGE", "plunge cutter", "pgynge"),
        ("transducer", "YrOnsduker", "yxonsduker"),
        ("vise", "vse clamp", "wxop"),
        ("lubrictan", "lubricants", "washer"),
        ("S/O", "S/O", "S-A"),
        ("AX", "AXLE", "XA"),
        ("1042", "1042", "1024"),
        ("XA12", "XA12", "XA21"),
        ("AB-31", "AB-31", "AB-13"),
        ("%_", "25%_A", "25Xa"),
        ("Maße", "MASSE", "Rohre"),
    ],
)
def test_supported_word_lengths_swaps_prefixes_and_literal_codes(term, eligible, other):
    assert page([card("A", eligible), card("B", other)], term) == (["A"], 1)


def test_all_terms_can_match_across_fields_but_codes_never_gain_spelling_corrections():
    row = card("A", "driver", used_for="Fixture assembly", part_number="CLIP", item_code="DEMO-45")
    assert page([row], "Fixtuer drive CLIP demo-45") == (["A"], 1)
    for term in ("assembly none", "fixture clpi", "demo-54", "assembly rack"):
        assert page([row], term) == ([], 0)


def test_literal_matches_precede_close_ones_and_sort_is_stable_before_paging():
    rows = [card("A", "brakcet"), card("B", "brackets"), card("C", "BRACKET"), card("D", "unrelated")]
    # One lookahead row tells the caller there is another page.
    assert page(rows, "bracket", per_page=1) == (["B", "C"], 3)
    assert page(rows, "bracket", per_page=1, offset=1) == (["C", "A"], 3)
    assert page(rows, "bracket", per_page=1, offset=2) == (["A"], 3)
    assert page(rows, "bracket", per_page=1, offset=3) == ([], 3)
    assert page(rows, "bracket", sort="card_id") == (["A", "B", "C"], 3)


def test_creator_fallback_checks_all_visible_creators_and_each_word_before_paging():
    rows = [
        card("A", "fixture", "Rvier Adams"),
        card("B", "fixture", "River Jones"),
        card("C", "fixture", "RIVER Bell"),
        card("D", "fixture", None),
    ]
    assert page(rows, "fixture", created_by="River") == (["B", "C"], 2)
    assert page(rows, created_by="RiVER Admas") == (["A"], 1)
    assert page(rows, created_by="RievR Jonse") == (["B"], 1)
    assert page(rows, created_by="River Moore") == ([], 0)
    assert page(rows, created_by="S-1-123") == ([], 0)
