"""Historical scheduling only. No released plan, company files or services."""

import ast
import json
import sqlite3
from contextlib import closing
from datetime import UTC, date, timedelta
from itertools import permutations
from types import SimpleNamespace

import pytest

from tests.retired_function import retired_functions, retired_source

REPLAN = "7936b7b3f01124353061eb45d515ab33ba7d4423"
KITS = "383bbdae351faa48b3d99ae382839c8e33ef9707"


def literal(revision, path, key):
    tree = retired_source(revision, path)
    (value,) = [
        node.value
        for node in tree.body
        if isinstance(node, ast.Assign) and any(isinstance(n, ast.Name) and n.id == key for n in node.targets)
    ]
    return ast.literal_eval(value)


def _replan(db):
    path = "python/book_builder/replanning.py"
    api = retired_functions(
        REPLAN,
        path,
        "configure",
        "_load_orders",
        "_build_replan_orders",
        "_detect_conflicts",
        "generate_replan",
    )
    limit = literal(REPLAN, path, "MAX_ORDERS_PER_ACTION")
    api.generate_replan.__globals__.update(UTC=UTC, MAX_ORDERS_PER_ACTION=limit)
    api.configure(db)
    return api.generate_replan


def _orders(db, count):
    db.execute("CREATE TABLE schedule_orders(aerial_id TEXT, ship_date TEXT, status TEXT)")
    names = [f"ORDER-{k}" for k in range(count)]
    db.executemany(
        "INSERT INTO schedule_orders VALUES(?,?,?)",
        [
            (name, (date(2026, 12, 28) + timedelta(days=k)).isoformat(), ("in_production", "issued")[k % 2])
            for k, name in reversed(list(enumerate(names)))
        ],
    )
    db.executemany(
        "INSERT INTO schedule_orders VALUES(?, '2026-01-01', ?)",
        [(f"Skip {state}", state) for state in ("closed", "planned", "cancelled", "shipped")],
    )
    return names


def test_archived_replan_uses_current_active_orders_in_due_sequence_instead_of_sample_ids():
    params = {"correlation_id": "review"}
    assert not _replan(None)(params)["orders"]
    for count in range(24):
        with closing(sqlite3.connect(":memory:")) as db:
            names = _orders(db, count)
            run = _replan(db)
            writes = db.total_changes
            for requested in (None, 0, 1, 19, 20):
                result = run(dict(params, force_order_count=requested))
                expected = names[: 20 if requested is None else requested]
                assert result["order_count"] == len(expected)
                assert [row["order_id"] for row in result["orders"]] == expected
            with pytest.raises(ValueError, match="20-order"):
                run(dict(params, force_order_count=21))
            assert db.total_changes == writes
            db.execute("UPDATE schedule_orders SET status='shipped' WHERE aerial_id='ORDER-0'")
            assert [row["order_id"] for row in run(params)["orders"]] == names[1:21]


def test_retired_replan_mistook_a_second_shift_for_a_resource_overlap():
    # Preserve an actual counterexample. These windows do not overlap.
    with closing(sqlite3.connect(":memory:")) as db:
        names = _orders(db, 4)
        report = _replan(db)({"correlation_id": "read"})
    first, *_, last = [order["resource_window"] for order in report["orders"]]
    assert first["resource_id"] == last["resource_id"]
    assert first["end"] < last["start"]
    (warning,) = report["conflicts"]
    assert warning["type"] == "resource_double_booking"
    assert warning["affected_orders"] == [names[0], names[-1]]


def _auto_schedule():
    prefixes = literal(KITS, "python/pcmrp/models.py", "AERIAL_PREFIXES")
    api = retired_functions(
        KITS,
        "python/book_builder/schedule_auto.py",
        "_parse_pcmrp_date",
        "_classify_order",
        "_is_aerial",
        "auto_populate_schedule",
    )
    api.auto_populate_schedule.__globals__.update(AERIAL_PREFIXES=prefixes, json=json)
    return api.auto_populate_schedule


def _insert(schedule, sales):
    orders = []
    store = SimpleNamespace(
        get_schedule_data=lambda: {"orders": list(orders)},
        add_schedule_order=lambda **row: orders.append(dict(row, id=len(orders) + 1)),
    )
    source = SimpleNamespace(get_open_sales_orders=lambda: sales, get_part=lambda _: None)
    first = schedule(source, store)
    recorded = [dict(row) for row in orders]
    again = schedule(source, store)
    assert again["created"] == again["kits_added"] == again["updated"] == 0
    assert orders == recorded
    assert len(orders) == len({order["aerial_id"] for order in orders})
    return first, {order["aerial_id"]: order for order in orders}


def test_retired_kit_is_linked_to_the_aerial_and_a_separate_sale_of_the_same_part_is_not():
    schedule = _auto_schedule()
    for part, kind in (("PANEL", "part_order"), ("DEC-123", "decal")):
        lines = [
            {"SONO": "31", "PARTNO": "UTLN-TEST", "DATEREQ": "12/31/2026"},
            {"SONO": "31", "PARTNO": part},
            {"SONO": "32", "PARTNO": part},
            {"SONO": "33", "PARTNO": "UTLI-TEST"},
        ]
        for sales in permutations(lines):
            counts, table = _insert(schedule, sales)
            assert counts["created"] == 3 and counts["kits_added"] == 1
            assert set(table) == {"UTLN-TEST", "UTLI-TEST", f"31:{part}", f"32:{part}"}
            parent = table["UTLN-TEST"]
            assert parent["order_type"] == "aerial" and parent["ship_date"] == "2026-12-31"
            linked = table[f"31:{part}"]
            assert linked["order_type"] == "kit"
            assert linked["parent_order_id"] == parent["id"]
            spare = table[f"32:{part}"]
            assert spare["order_type"] == kind and spare.get("parent_order_id") is None


def test_old_kit_parent_depended_on_sales_line_order_with_two_aerials_on_one_order():
    # A second counterexample to carry forward before any return of this import.
    schedule = _auto_schedule()
    parents = set()
    for parts in permutations(["UTLI-ONE", "UTLN-TWO", "KIT"]):
        _, table = _insert(schedule, [{"SONO": "42", "PARTNO": part} for part in parts])
        key = table["42:KIT"]["parent_order_id"]
        (owner,) = [part for part, row in table.items() if row["id"] == key]
        parents.add(owner)
    assert parents == {"UTLI-ONE", "UTLN-TWO"}
