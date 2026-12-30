"""Search semantics and work per query across retained and streamed rows."""

from types import SimpleNamespace

import pytest

from book_builder.inventory_query import prepare_inventory_rows, query_inventory


@pytest.fixture
def source():
    return {
        number: {
            "PARTNO": number,
            "DESCRIPT": description,
            "LOCATE": location,
            "PARTTYPE": "FAB",
            "ONHAND": stock,
            "ONORDER": 0,
            "AVAIL": stock,
            "AREA2QTY": 0,
            "LTIME": 5,
        }
        for number, description, location, stock in (
            ("AbC-1", "Straße plate", "North", 2),
            ("XYZ-abc", "STRASSE bolt", "south", 3),
            ("Ång-İ", "Case*star", "NONE", 4),
            ("Z-4", None, "İstanbul", 5),
        )
    }


def test_scrolling_reuses_matching_rows_and_totals_but_keeps_pages_independent(source, monkeypatch):
    prepared = prepare_inventory_rows(source, {}, {})
    snapshot = SimpleNamespace(ALLOWED_FIELDS={"partno", "onhand"})

    def page(offset, **filters):
        return query_inventory(snapshot, source_parts=source, prepared_rows=prepared, limit=1, offset=offset, **filters)

    first = page(0, search="abc")
    first["items"][0]["partno"] = "changed"
    first["aggregates"]["onhand"] = 0
    with monkeypatch.context() as patch:
        patch.setattr("book_builder.inventory_query.quantity_total", lambda _values: pytest.fail("Repeated totals"))
        second = page(1, search="abc")
        assert second["items"][0]["partno"] == "XYZ-abc"
        assert second["aggregates"]["onhand"] == 5
        assert page(0, search="abc")["items"][0]["partno"] == "AbC-1"
    assert page(0, search="abc", sort_dir="desc")["items"][0]["partno"] == "XYZ-abc"
    narrowed = page(0, search="abc", column_filters={"onhand": {"type": "numeric", "min": 3}})
    assert narrowed["total"] == 1 and narrowed["aggregates"]["onhand"] == 3
    assert page(0, search="abc", type_filter="OTHER")["total"] == 0


def query(source, search, retained, **params):
    snapshot = SimpleNamespace(ALLOWED_FIELDS={"partno", "descript", "parttype", "onhand"})
    prepared = prepare_inventory_rows(source, {}, {}) if retained else None
    return query_inventory(snapshot, source_parts=source, prepared_rows=prepared, search=search, **params)


@pytest.mark.parametrize("retained", [False, True])
def test_all_filtered_quantity_totals_are_decimal_before_paging(source, retained):
    snapshot = SimpleNamespace(ALLOWED_FIELDS={"partno"})
    planning = {}
    for row, amount in zip(source.values(), (0.1, 0.2, 0.8, 0.9), strict=True):
        row.update(ONHAND=amount, AREA2QTY=amount, ONORDER=amount)
        planning[row["PARTNO"].upper()] = dict.fromkeys(
            ("planning_available", "system_demand", "allocated_supply", "open_purchase_supply", "to_make"), amount
        )
    result = query_inventory(
        snapshot,
        source_parts=source,
        planning_by_part=planning,
        search="abc",
        limit=1,
        offset=1,
        prepared_rows=prepare_inventory_rows(source, planning, {}) if retained else None,
    )
    assert len(result["items"]) == 1 and result["total"] == 2
    assert result["aggregates"] == dict.fromkeys(
        (
            "onhand",
            "onorder",
            "avail",
            "area2qty",
            "system_demand",
            "allocated_supply",
            "open_purchase_supply",
            "to_make",
        ),
        0.3,
    )


@pytest.mark.parametrize("retained", [False, True])
@pytest.mark.parametrize(
    ("search", "expected"),
    [
        (None, ["AbC-1", "XYZ-abc", "Z-4", "Ång-İ"]),
        ("", ["AbC-1", "XYZ-abc", "Z-4", "Ång-İ"]),
        ("*", ["AbC-1", "XYZ-abc", "Z-4", "Ång-İ"]),
        ("**", ["AbC-1", "XYZ-abc", "Z-4", "Ång-İ"]),
        ("***", ["AbC-1", "XYZ-abc", "Z-4", "Ång-İ"]),
        ("aBc*", ["AbC-1"]),
        ("*ABC", ["XYZ-abc"]),
        ("*AbC*", ["AbC-1", "XYZ-abc"]),
        ("ABC", ["AbC-1", "XYZ-abc"]),
        ("*TH", ["AbC-1", "XYZ-abc"]),
        ("STRASSE", ["XYZ-abc"]),
        ("straße", ["AbC-1"]),
        ("i\u0307", ["Z-4", "Ång-İ"]),
        ("ÅNG*", ["Ång-İ"]),
        ("case*star", ["Ång-İ"]),
        ("case*", ["Ång-İ"]),
        ("*star", ["Ång-İ"]),
        ("*case*star*", ["Ång-İ"]),
        ("NONE", ["Z-4", "Ång-İ"]),
        ("ABC-1Straße", []),
        ("no-match", []),
        ("*bC* & *PLATE*", ["AbC-1"]),
        ("xyz* & *abc & bolt", ["XYZ-abc"]),
        ("xyz & plate", []),
    ],
)
def test_search_preserves_text_and_edge_wildcard_semantics(source, search, expected, retained):
    result = query(source, search, retained)
    assert [row["partno"] for row in result["items"]] == expected
    assert result["total"] == len(expected)
    assert result["aggregates"]["onhand"] == sum(source[number]["ONHAND"] for number in expected)


@pytest.mark.parametrize("retained", [False, True])
def test_search_normalizes_the_query_once(source, retained):
    class SearchText(str):
        normalizations = 0

        def lower(self):
            self.normalizations += 1
            return super().lower()

    search = SearchText("aBc*")
    result = query(source, search, retained)
    assert [row["partno"] for row in result["items"]] == ["AbC-1"]
    assert search.normalizations == 1


@pytest.mark.parametrize("retained", [False, True])
def test_search_filters_totals_and_paging_stay_coherent(source, retained):
    result = query(
        source,
        "*abc*",
        retained,
        column_filters={"onhand": {"type": "numeric", "min": 2}},
        type_filter="fab",
        quick_filter="in_stock",
        sort_field="onhand",
        sort_dir="desc",
        limit=1,
        offset=1,
    )
    assert [row["partno"] for row in result["items"]] == ["AbC-1"]
    assert result["total"] == 2
    assert result["aggregates"]["onhand"] == 5


@pytest.mark.parametrize("retained", [False, True])
def test_extended_search_projection_preserves_matches_in_later_fields(source, retained, monkeypatch):
    import book_builder.inventory_query as inventory_query

    monkeypatch.setattr(inventory_query, "_SEARCH_FIELDS", (*inventory_query._SEARCH_FIELDS, "tag"))
    for number, row in source.items():
        row["TAG"] = "Extra locator" if number == "XYZ-abc" else ""
    result = query(source, "extra*", retained)
    assert [row["partno"] for row in result["items"]] == ["XYZ-abc"]
    assert result["total"] == 1
    assert result["aggregates"]["onhand"] == 3


@pytest.mark.parametrize("search", ["aBc*", "*TH", "*AbC*", "case*star", "i\u0307", "**", "NONE"])
def test_retained_and_streamed_search_return_the_same_complete_page(source, search):
    options = dict(sort_field="onhand", sort_dir="desc", limit=2, offset=1)
    assert query(source, search, True, **options) == query(source, search, False, **options)


def test_retained_search_returns_detached_display_rows(source):
    snapshot = SimpleNamespace(ALLOWED_FIELDS={"partno"})
    prepared = prepare_inventory_rows(source, {}, {})
    first = query_inventory(snapshot, source_parts=source, prepared_rows=prepared, search="aBc*")
    first["items"][0]["descript"] = "Changed returned page"
    second = query_inventory(snapshot, source_parts=source, prepared_rows=prepared, search="aBc*")
    assert second["items"][0]["descript"] == "Straße plate"
    assert second["aggregates"] == first["aggregates"]
