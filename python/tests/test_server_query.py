"""Tests for server-side query engine in SnapshotManager."""

import os
import tempfile

import pytest

from book_builder.inventory_query import query_inventory
from pcmrp.snapshot import SnapshotManager


@pytest.fixture
def snap():
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    sm = SnapshotManager(path)
    sm.init_schema()
    c = sm.conn
    test_parts = [
        ("PART001", "Steel Plate", "A", "FAB", 10, 5, 5, "RK1A"),
        ("PART002", "Weld Assembly", "A", "WELD", 0, 10, -10, "SHOP"),
        ("PART003", "Bolt Kit", "P", "PURCHASED", 100, 0, 100, "RK2A"),
        ("PART004", "Frame Sub-Assy", "A", "SUB_ASSEMBLY", 3, 0, 3, "ASSY"),
        ("PART005", "Obsolete Widget", "A", "FAB", 5, 0, 5, "OBS"),
    ]
    for pn, desc, pa, pt, oh, oo, av, loc in test_parts:
        c.execute(
            "INSERT INTO partmast (partno, descript, part_assy, parttype, onhand, onorder, avail, locate) VALUES (?,?,?,?,?,?,?,?)",
            (pn, desc, pa, pt, oh, oo, av, loc),
        )
    c.commit()
    yield sm
    sm.close()
    os.unlink(path)


def test_basic_query(snap):
    """query_inventory returns items, total, and aggregates."""
    result = query_inventory(
        snap,
    )
    assert "items" in result
    assert "total" in result
    assert "aggregates" in result
    assert result["total"] == 5
    assert len(result["items"]) == 5
    assert result["aggregates"]["onhand"] == 118  # 10+0+100+3+5


def test_search_filter(snap):
    """Text search narrows results to matching parts."""
    result = query_inventory(snap, search="steel")
    assert result["total"] == 1
    assert result["items"][0]["partno"] == "PART001"


def test_search_wildcard_prefix(snap):
    """Wildcard prefix search works."""
    result = query_inventory(snap, search="*assembly")
    assert result["total"] == 1
    assert result["items"][0]["partno"] == "PART002"


def test_search_wildcard_suffix(snap):
    """Wildcard suffix search works."""
    result = query_inventory(snap, search="bolt*")
    assert result["total"] == 1
    assert result["items"][0]["partno"] == "PART003"


def test_type_filter(snap):
    """parttype filter narrows to matching type."""
    result = query_inventory(snap, type_filter="FAB")
    assert result["total"] == 2
    for item in result["items"]:
        assert item["parttype"] == "FAB"


def test_quick_filter_in_stock(snap):
    """Quick filter in_stock returns only parts with onhand > 0."""
    result = query_inventory(snap, quick_filter="in_stock")
    assert result["total"] == 4  # all except PART002 (onhand=0)
    for item in result["items"]:
        assert item["onhand"] > 0


def test_quick_filter_out_of_stock(snap):
    """Quick filter out_of_stock returns only parts with onhand = 0."""
    result = query_inventory(snap, quick_filter="out_of_stock")
    assert result["total"] == 1
    assert result["items"][0]["partno"] == "PART002"


def test_quick_filter_obsolete(snap):
    """Quick filter obsolete returns parts located at OBS."""
    result = query_inventory(snap, quick_filter="obsolete")
    assert result["total"] == 1
    assert result["items"][0]["partno"] == "PART005"


def test_column_filter_set(snap):
    """Set filter (locate IN (...)) works."""
    result = query_inventory(
        snap,
        column_filters={
            "locate": {"type": "set", "values": ["RK1A", "RK2A"]},
        },
    )
    assert result["total"] == 2
    locations = {item["locate"] for item in result["items"]}
    assert locations == {"RK1A", "RK2A"}


def test_column_filter_numeric(snap):
    """Numeric range filter works (min/max/nonZero)."""
    # nonZero
    result = query_inventory(
        snap,
        column_filters={
            "onorder": {"type": "numeric", "nonZero": True},
        },
    )
    assert result["total"] == 2  # PART001 (5) and PART002 (10)

    # min/max range
    result = query_inventory(
        snap,
        column_filters={
            "onhand": {"type": "numeric", "min": 5, "max": 50},
        },
    )
    assert result["total"] == 2  # PART001 (10) and PART005 (5)


def test_sort(snap):
    """sort_field + sort_dir orders results correctly."""
    result = query_inventory(snap, sort_field="onhand", sort_dir="desc")
    values = [item["onhand"] for item in result["items"]]
    assert values == sorted(values, reverse=True)

    result = query_inventory(snap, sort_field="partno", sort_dir="asc")
    values = [item["partno"] for item in result["items"]]
    assert values == sorted(values)


def test_pagination(snap):
    """limit/offset paginate correctly while total stays accurate."""
    result = query_inventory(snap, limit=2, offset=0)
    assert result["total"] == 5
    assert len(result["items"]) == 2

    result2 = query_inventory(snap, limit=2, offset=2)
    assert result2["total"] == 5
    assert len(result2["items"]) == 2

    # Items should not overlap
    page1_ids = {item["partno"] for item in result["items"]}
    page2_ids = {item["partno"] for item in result2["items"]}
    assert page1_ids.isdisjoint(page2_ids)


def test_aggregates(snap):
    """Aggregates sum correctly over filtered set."""
    result = query_inventory(snap, type_filter="FAB")
    assert result["aggregates"]["onhand"] == 15  # 10 + 5
    assert result["aggregates"]["onorder"] == 5  # 5 + 0
    assert result["aggregates"]["avail"] == 10  # 5 + 5


def test_override_materialized(snap):
    """materialize_single_override changes the part type in queries."""
    snap.materialize_single_override("PART001", "CUSTOM_TYPE")
    result = query_inventory(snap, type_filter="CUSTOM_TYPE")
    assert result["total"] == 1
    assert result["items"][0]["partno"] == "PART001"


def test_invalid_sort_field_fallback(snap):
    """Invalid sort_field falls back to partno."""
    result = query_inventory(snap, sort_field="invalid_field")
    assert result["total"] == 5
    # Should be sorted by partno (the fallback)
    values = [item["partno"] for item in result["items"]]
    assert values == sorted(values)


def test_disallowed_column_filter_ignored(snap):
    """Column filters on non-whitelisted fields are ignored."""
    result = query_inventory(
        snap,
        column_filters={
            "comment": {"type": "set", "values": ["test"]},
        },
    )
    # Should still return all 5 parts since the filter was ignored
    assert result["total"] == 5
