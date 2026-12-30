"""The classic desktop sends the whole move in one call. These use only private databases."""

import sqlite3
from itertools import permutations

import pytest

from book_builder.main import IPCHandler
from pcmrp.db import LocalDB


@pytest.fixture
def catalog(tmp_path):
    db = LocalDB(str(tmp_path / "types.db"))
    with db.conn:
        db.conn.execute("DELETE FROM part_types")
    for index, name in enumerate(("LASER", "CNC PLASMA", "DECAL", "CUT & BEND"), 1):
        db.add_part_type(
            name=name,
            color="#625599",
            description="Group " + name,
            is_work_order=index == 1,
            default_lead_time_days=index,
            sort_order=index,
        )
    db.set_override("ITEM-1", ticket_type="CNC PLASMA")
    try:
        yield db
    finally:
        db.close()


def names(db):
    return [item["name"] for item in db.list_part_types()]


def test_every_four_type_permutation_preserves_properties_and_assignments(catalog):
    def capture():
        types = catalog.list_part_types()
        assert [t["sort_order"] for t in types] == [1, 2, 3, 4]
        for item in types:
            del item["sort_order"]
        return {item["name"]: item for item in types}, catalog.list_overrides()

    before = capture()
    current = names(catalog)
    for order in permutations(current):
        catalog.reorder_part_types(current, list(order))
        assert names(catalog) == list(order)
        assert capture() == before
        current = list(order)


def test_conflicting_move_or_changed_membership_preserves_newer_work(catalog):
    other = catalog.open_connection()
    try:
        old = names(catalog)
        other.reorder_part_types(old, old[::-1])
        with pytest.raises(ValueError, match="changed"):
            catalog.reorder_part_types(old, old[1:] + old[:1])
        assert names(catalog) == old[::-1]
        other.add_part_type(name="NEW", color="#000000")
        with pytest.raises(ValueError, match="changed"):
            catalog.reorder_part_types(old[::-1], old)
        assert names(catalog) == old[::-1] + ["NEW"]
    finally:
        other.close()


def test_no_partial_order_after_a_storage_failure(catalog):
    snapshot = catalog.list_part_types()
    expected = names(catalog)
    with catalog.conn:
        catalog.conn.execute("""CREATE TRIGGER reject_second BEFORE UPDATE ON part_types
                              WHEN NEW.sort_order=2
                              BEGIN SELECT RAISE(ABORT,'synthetic refusal'); END;""")
    with pytest.raises(sqlite3.IntegrityError, match="synthetic refusal"):
        catalog.reorder_part_types(expected, expected[::-1])
    assert not catalog.conn.in_transaction
    assert catalog.list_part_types() == snapshot


def test_reorder_accepts_only_an_exact_permutation(catalog):
    current = names(catalog)
    before = catalog.list_part_types()
    malformed = [
        [],
        None,
        True,
        "LASER",
        current[:-1],
        current + ["NEW"],
        current[:3] + [current[0]],
        current[:3] + ["UNKNOWN"],
        current[:3] + [{}],
        current[:3] + [42],
        current[:3] + [None],
    ]
    for value in malformed:
        for first, second in ((current, value), (value, current)):
            with pytest.raises(ValueError):
                catalog.reorder_part_types(first, second)
            assert catalog.list_part_types() == before


def test_desktop_reorder_dispatch_and_status_are_exact(tmp_path, request):
    handler = IPCHandler(db_path=str(tmp_path / "isolated.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    request.addfinalizer(handler.close)

    def read():
        return [p["name"] for p in handler.handle_request("list_part_types", {})]

    original = read()
    assert len(original) > 1
    move = {"expected": original, "ordered": original[::-1]}
    assert handler.handle_request("reorder_part_types", move) == {"ok": True}
    assert read() == original[::-1]
    with pytest.raises(ValueError, match="changed"):
        handler.handle_request("reorder_part_types", move)
    assert read() == original[::-1]


def test_tied_positions_have_one_starting_order_for_both_editors(catalog):
    with catalog.conn:
        catalog.conn.execute("UPDATE part_types SET sort_order = 1")
    other = catalog.open_connection()
    try:
        current = sorted(names(catalog))
        assert names(catalog) == names(other) == current
        catalog.reorder_part_types(current, current[::-1])
        assert names(other) == current[::-1]
    finally:
        other.close()


def test_busy_writer_preserves_uncommitted_edits_and_never_borrows_a_transaction(catalog):
    editor = catalog.open_connection()
    original = names(catalog)
    try:
        editor.conn.execute("PRAGMA busy_timeout=20")
        catalog.conn.execute("BEGIN IMMEDIATE")
        catalog.conn.execute("UPDATE part_types SET description='Editing' WHERE name='DECAL'")
        with pytest.raises(RuntimeError, match="transaction"):
            catalog.reorder_part_types(original, original[::-1])
        assert catalog.conn.in_transaction
        with pytest.raises(sqlite3.OperationalError, match="locked"):
            editor.reorder_part_types(original, original[::-1])
        assert not editor.conn.in_transaction
        assert names(editor) == original
        assert next(t for t in editor.list_part_types() if t["name"] == "DECAL")["description"] == "Group DECAL"
        catalog.conn.commit()
        editor.reorder_part_types(original, original[::-1])
        assert names(catalog) == original[::-1]
        assert next(t for t in catalog.list_part_types() if t["name"] == "DECAL")["description"] == "Editing"
    finally:
        catalog.conn.rollback()
        editor.close()


def test_a_skipped_middle_write_rolls_back_every_position(catalog):
    before = catalog.list_part_types()
    expected = names(catalog)
    with catalog.conn:
        catalog.conn.execute("""
            CREATE TRIGGER skip_second BEFORE UPDATE ON part_types
            WHEN NEW.sort_order=2 BEGIN SELECT RAISE(IGNORE); END
        """)
    with pytest.raises(RuntimeError, match="order"):
        catalog.reorder_part_types(expected, expected[::-1])
    assert not catalog.conn.in_transaction
    assert catalog.list_part_types() == before


def test_memory_backend_gets_the_same_complete_order_guarantee():
    db = LocalDB(":memory:")
    try:
        current = names(db)
        db.reorder_part_types(current, current[::-1])
        assert names(db) == current[::-1]
        with pytest.raises(ValueError, match="changed"):
            db.reorder_part_types(current, current[::-1])
        assert names(db) == current[::-1]
    finally:
        db.close()
