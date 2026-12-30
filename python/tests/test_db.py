import json
import os
import sqlite3
import tempfile

import pytest

from pcmrp.db import LocalDB


@pytest.fixture
def db():
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    d = LocalDB(path)
    yield d
    d.close()
    os.unlink(path)


def test_set_and_get_override(db):
    db.set_override("701502", ticket_type="WELD")
    assert next((r["ticket_type"] for r in db.list_overrides() if r["part_number"] == "701502"), None) == "WELD"


def test_override_not_found(db):
    assert next((r["ticket_type"] for r in db.list_overrides() if r["part_number"] == "NONEXISTENT"), None) is None


def test_override_update(db):
    db.set_override("701502", ticket_type="WELD")
    db.set_override("701502", ticket_type="FAB")
    assert next((r["ticket_type"] for r in db.list_overrides() if r["part_number"] == "701502"), None) == "FAB"


def test_list_overrides(db):
    db.set_override("701502", ticket_type="WELD")
    db.set_override("701503", ticket_type="FAB")
    overrides = db.list_overrides()
    assert len(overrides) == 2


def test_get_config(db):
    db.set_config("pcmrp_path", r"\\server\share\pcmrp")
    assert db.get_config("pcmrp_path") == r"\\server\share\pcmrp"


def test_config_default(db):
    assert db.get_config("nonexistent", "default") == "default"


# --- New multi-field override tests ---


def test_set_override_multi_field(db):
    db.set_override("701502", ticket_type="WELD", has_print=1, notes="Check welds")
    full = next((r for r in db.list_overrides() if r["part_number"] == "701502"), None)
    assert full["ticket_type"] == "WELD"
    assert full["has_print"] == 1
    assert full["notes"] == "Check welds"


def test_get_override_full(db):
    db.set_override("701502", ticket_type="FAB", print_file="701502.pdf", is_raw_material=0)
    full = next((r for r in db.list_overrides() if r["part_number"] == "701502"), None)
    assert full["part_number"] == "701502"
    assert full["ticket_type"] == "FAB"
    assert full["print_file"] == "701502.pdf"
    assert full["is_raw_material"] == 0


def test_get_override_full_not_found(db):
    assert next((r for r in db.list_overrides() if r["part_number"] == "NONEXISTENT"), None) is None


def test_partial_update(db):
    """Updating one field should preserve others."""
    db.set_override("701502", ticket_type="WELD", notes="First note")
    db.set_override("701502", notes="Updated note")
    full = next((r for r in db.list_overrides() if r["part_number"] == "701502"), None)
    assert full["ticket_type"] == "WELD"  # Preserved
    assert full["notes"] == "Updated note"  # Updated


def test_nullable_ticket_type(db):
    """ticket_type can be None when only setting other fields."""
    db.set_override("701502", notes="Just a note", has_print=0)
    assert (
        next((r["ticket_type"] for r in db.list_overrides() if r["part_number"] == "701502"), None) is None
    )  # No ticket_type
    full = next((r for r in db.list_overrides() if r["part_number"] == "701502"), None)
    assert full["notes"] == "Just a note"
    assert full["has_print"] == 0


def test_migrate_adds_columns(db):
    """Migration should not fail on a fresh DB (all columns already exist)."""
    # Just verify the migration method completes without error
    db._migrate_overrides()
    # Verify we can still write all columns
    db.set_override(
        "TEST",
        ticket_type="FAB",
        has_print=1,
        print_file="test.pdf",
        locate="WLD",
        notes="Test",
        is_raw_material=0,
    )
    full = next((r for r in db.list_overrides() if r["part_number"] == "TEST"), None)
    assert full["locate"] == "WLD"
    assert full["is_raw_material"] == 0


class TestPartTypeRegistry:
    @pytest.mark.parametrize("both", [True, False])
    def test_sub_assembly_upgrade_retains_settings_and_override_fields(self, db, both):
        canonical = "SUB ASSEMBLY"
        retired = "Sub_Assembly"
        db.add_part_type("CNC PLASMA", description="Keep this")
        db.set_override("UNCHANGED", ticket_type="CNC PLASMA", notes="Keep too")
        db.set_override("OLD", ticket_type=canonical, locate="BENCH", notes="Keep my notes")
        db.conn.execute("UPDATE overrides SET ticket_type=? WHERE part_number='OLD'", (retired,))
        db.conn.execute("UPDATE part_types SET name=? WHERE name=?", (retired, canonical))
        if both:
            db.add_part_type(canonical, description="Chosen settings", color="#abcdef", default_lead_time_days=12)
        db.conn.commit()
        expected = {row["name"]: row for row in db.list_part_types()}
        older = expected.pop(retired)
        expected.setdefault(canonical, older | {"name": canonical})
        overrides = {row["part_number"]: row for row in db.list_overrides()}
        overrides["OLD"]["ticket_type"] = canonical
        for _ in range(2):
            migrated = LocalDB(db.db_path)
            try:
                assert {row["name"]: row for row in migrated.list_part_types()} == expected
                assert {row["part_number"]: row for row in migrated.list_overrides()} == overrides
                with pytest.raises(sqlite3.IntegrityError):
                    migrated.add_part_type(retired)
                migrated.conn.rollback()
            finally:
                migrated.close()

    def test_default_types_seeded(self, db):
        types = db.list_part_types()
        assert len(types) == 8
        names = [t["name"] for t in types]
        for name in ["WELD", "FAB", "ASSEMBLY", "SUB ASSEMBLY", "PURCHASED", "RAW_MATERIAL", "SHIPOUT", "KIT"]:
            assert name in names

    def test_default_type_colors(self, db):
        types = {t["name"]: t for t in db.list_part_types()}
        assert types["WELD"]["color"] == "#ED1C23"
        assert types["FAB"]["color"] == "#17AEEB"
        assert types["ASSEMBLY"]["color"] == "#22C55E"

    def test_add_custom_type(self, db):
        db.add_part_type("CNC PLASMA", color="#FF6600", description="CNC cut parts", sort_order=8, is_work_order=True)
        t = next((r for r in db.list_part_types() if r["name"] == "CNC PLASMA"), None)
        assert t is not None
        assert t["color"] == "#FF6600"
        assert t["is_work_order"] == 1

    def test_update_type(self, db):
        db.update_part_type("WELD", color="#FF0000")
        assert next((r for r in db.list_part_types() if r["name"] == "WELD"), None)["color"] == "#FF0000"

    def test_delete_type(self, db):
        db.add_part_type("TEMP", color="#000", sort_order=99)
        db.delete_part_type("TEMP")
        assert next((r for r in db.list_part_types() if r["name"] == "TEMP"), None) is None

    def test_types_ordered_by_sort_order(self, db):
        types = db.list_part_types()
        orders = [t["sort_order"] for t in types]
        assert orders == sorted(orders)

    def test_work_order_types_only(self, db):
        wo = [t for t in db.list_part_types() if t["is_work_order"]]
        names = [t["name"] for t in wo]
        assert "WELD" in names and "FAB" in names and "ASSEMBLY" in names
        assert "PURCHASED" not in names and "RAW_MATERIAL" not in names

    def test_seed_is_idempotent(self, db):
        """Calling _seed_part_types twice doesn't duplicate."""
        db._seed_part_types()
        db._seed_part_types()
        assert len(db.list_part_types()) == 8

    def test_migration_adds_table_to_existing_db(self, tmp_path):
        """Issue #13: existing DBs without part_types get it on next open."""
        db_path = str(tmp_path / "old.db")
        # Create DB with only overrides table (old schema)
        import sqlite3

        conn = sqlite3.connect(db_path)
        conn.execute("CREATE TABLE overrides (part_number TEXT PRIMARY KEY, ticket_type TEXT, updated_at TEXT)")
        conn.execute("CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT)")
        conn.commit()
        conn.close()
        # Open with LocalDB — should add part_types and seed
        from pcmrp.db import LocalDB

        db = LocalDB(db_path)
        assert len(db.list_part_types()) == 8


class TestPartTypesV2Migration:
    """Tests for show_in_mrp / show_in_production_orders migration."""

    def test_migration_adds_show_in_columns(self, tmp_path):
        """Migration adds columns to an existing part_types table lacking them."""
        db_path = str(tmp_path / "old_v1.db")
        import sqlite3

        conn = sqlite3.connect(db_path)
        # Old v1 schema — no show_in_* columns
        conn.execute("""CREATE TABLE overrides (
            part_number TEXT PRIMARY KEY, ticket_type TEXT, updated_at TEXT
        )""")
        conn.execute("CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT)")
        conn.execute("""CREATE TABLE part_types (
            name TEXT PRIMARY KEY, color TEXT NOT NULL DEFAULT '#9EA7AD',
            description TEXT DEFAULT '', sort_order INTEGER DEFAULT 99,
            is_work_order INTEGER DEFAULT 0, is_builtin INTEGER DEFAULT 0
        )""")
        conn.execute(
            "CREATE TABLE sessions (id INTEGER PRIMARY KEY, aerial_numbers TEXT, created_at TEXT, output_path TEXT)"
        )
        conn.execute(
            "CREATE TABLE sync_log (id INTEGER PRIMARY KEY, timestamp TEXT, records_synced INTEGER, success INTEGER, message TEXT)"
        )
        conn.execute("INSERT INTO part_types (name, is_work_order) VALUES ('WELD', 1)")
        conn.execute("INSERT INTO part_types (name, is_work_order) VALUES ('PURCHASED', 0)")
        conn.commit()
        conn.close()

        from pcmrp.db import LocalDB

        db = LocalDB(db_path)
        types = {t["name"]: t for t in db.list_part_types()}
        # WELD is work order -> show_in_production_orders=1
        assert types["WELD"]["show_in_mrp"] == 0
        assert types["WELD"]["show_in_production_orders"] == 1
        # PURCHASED is not work order -> show_in_mrp=1, show_in_production_orders=0
        assert types["PURCHASED"]["show_in_mrp"] == 1
        assert types["PURCHASED"]["show_in_production_orders"] == 0
        db.close()

    def test_add_part_type_with_show_in_fields(self, db):
        """add_part_type accepts show_in_mrp and show_in_production_orders."""
        db.add_part_type("LASER", color="#00FF00", show_in_production_orders=True, is_work_order=True)
        t = next((r for r in db.list_part_types() if r["name"] == "LASER"), None)
        assert t["show_in_production_orders"] == 1

    def test_list_part_types_includes_show_in_fields(self, db):
        """list_part_types includes show_in_mrp and show_in_production_orders."""
        types = db.list_part_types()
        assert len(types) > 0
        for t in types:
            assert "show_in_mrp" in t
            assert "show_in_production_orders" in t

    def test_default_show_in_mrp_for_work_order_types(self, db):
        """Work order types default to show_in_production_orders=1."""
        types = {t["name"]: t for t in db.list_part_types()}
        for wo_name in ["WELD", "FAB", "ASSEMBLY", "SUB ASSEMBLY"]:
            assert types[wo_name]["show_in_mrp"] == 0, f"{wo_name} should have show_in_mrp=0"
            assert types[wo_name]["show_in_production_orders"] == 1, (
                f"{wo_name} should have show_in_production_orders=1"
            )

    def test_default_show_in_for_non_work_order_types(self, db):
        """Non-work-order types default to show_in_mrp=1, show_in_production_orders=0."""
        types = {t["name"]: t for t in db.list_part_types()}
        for name in ["PURCHASED", "RAW_MATERIAL", "SHIPOUT"]:
            assert types[name]["show_in_mrp"] == 1, f"{name} should have show_in_mrp=1"
            assert types[name]["show_in_production_orders"] == 0, f"{name} should have show_in_production_orders=0"

    def test_update_part_type_show_in_fields(self, db):
        """update_part_type can change show_in_mrp and show_in_production_orders."""
        db.update_part_type("PURCHASED", show_in_production_orders=1)
        t = next((r for r in db.list_part_types() if r["name"] == "PURCHASED"), None)
        assert t["show_in_production_orders"] == 1


class TestJobQueue:
    def test_create_job(self, db):
        job_id = db.create_job("print_document", {"pdf_path": "/tmp/test.pdf"})
        assert job_id > 0
        jobs = db.list_jobs()
        assert len(jobs) == 1
        assert jobs[0]["type"] == "print_document"
        assert jobs[0]["status"] == "pending"

    def test_claim_next_job(self, db):
        db.create_job("print_document", {"file": "a.pdf"})
        db.create_job("print_document", {"file": "b.pdf"})
        job = db.claim_next_job("print_document")
        assert job is not None
        assert job["status"] == "pending"  # status before claim in returned row
        # Verify it's now running in DB
        jobs = db.list_jobs(status="running")
        assert len(jobs) == 1

    def test_claim_returns_none_when_empty(self, db):
        result = db.claim_next_job("print_document")
        assert result is None

    def test_complete_job(self, db):
        job_id = db.create_job("print_document", {"file": "a.pdf"})
        db.claim_next_job("print_document")
        db.complete_job(job_id, {"pages_printed": 5})
        jobs = db.list_jobs(status="completed")
        assert len(jobs) == 1
        assert jobs[0]["completed_at"] is not None

    def test_fail_job(self, db):
        job_id = db.create_job("print_document", {"file": "a.pdf"})
        db.claim_next_job("print_document")
        db.fail_job(job_id, "printer offline")
        jobs = db.list_jobs(status="failed")
        assert len(jobs) == 1
        import json

        result = json.loads(jobs[0]["result"])
        assert result["error"] == "printer offline"

    def test_priority_ordering(self, db):
        db.create_job("print_document", {"file": "low.pdf"}, priority=0)
        db.create_job("print_document", {"file": "high.pdf"}, priority=10)
        job = db.claim_next_job("print_document")
        assert job is not None
        data = json.loads(job["data"])
        assert data["file"] == "high.pdf"

    def test_full_book_children_are_claimed_in_sequence(self, db):
        parent_id = db.create_job("production_document_delivery", {"delivery_mode": "print"})
        first_id = db.create_job(
            "print_document",
            {"document_type": "full_production_book", "sequence": 1},
            parent_job_id=parent_id,
        )
        second_id = db.create_job(
            "print_document",
            {"document_type": "full_production_book", "sequence": 2},
            parent_job_id=parent_id,
        )

        db.complete_job(parent_id, {"print_job_ids": [first_id, second_id]})
        assert db.claim_next_job("print_document")["id"] == first_id
        assert db.claim_next_job("print_document") is None

        db.complete_job(first_id, {"success": True})
        assert db.claim_next_job("print_document")["id"] == second_id

    def test_job_transitions_recorded(self, db):
        job_id = db.create_job("print_document", {"file": "a.pdf"})
        db.claim_next_job("print_document")
        db.complete_job(job_id)
        transitions = db.conn.execute(
            "SELECT * FROM job_transitions WHERE job_id = ? ORDER BY created_at", (job_id,)
        ).fetchall()
        states = [dict(t)["to_state"] for t in transitions]
        assert states == ["pending", "running", "completed"]

    def test_list_jobs_filters(self, db):
        db.create_job("print_document", {"file": "a.pdf"})
        db.create_job("generate_book", {"file": "b.pdf"})
        prints = db.list_jobs(job_type="print_document")
        assert len(prints) == 1
        assert prints[0]["type"] == "print_document"


# ---------------------------------------------------------------------------
# Phase A schema tests (A1-A6)
# ---------------------------------------------------------------------------


class TestInventoryTransactions:
    """A1: inventory_transactions table."""

    def test_inventory_transactions_table_exists(self, db):
        """Insert and query an inventory transaction row."""
        db.conn.execute(
            """INSERT INTO inventory_transactions
               (part_number, qty_change, location, source_type, actor, notes)
               VALUES ('701502', -3.0, 'STORES', 'issue', 'jdoe', 'issued to order')"""
        )
        db.conn.commit()
        row = db.conn.execute("SELECT * FROM inventory_transactions WHERE part_number = '701502'").fetchone()
        assert row is not None
        r = dict(row)
        assert r["qty_change"] == -3.0
        assert r["location"] == "STORES"
        assert r["source_type"] == "issue"
        assert r["synced_to_pcmrp"] == 0
        assert r["created_at"] is not None


class TestPurchaseOrders:
    """A2: purchase_orders + blanket_pos tables."""

    def test_purchase_orders_table_exists(self, db):
        """Insert and query a purchase order row, verify UNIQUE constraint."""
        db.conn.execute(
            """INSERT INTO purchase_orders
               (po_number, supplier, part_number, qty_ordered, unit_price, status)
               VALUES ('PO-1001', 'Acme Steel', '701502', 10.0, 2.50, 'draft')"""
        )
        db.conn.commit()
        row = db.conn.execute("SELECT * FROM purchase_orders WHERE po_number = 'PO-1001'").fetchone()
        assert row is not None
        r = dict(row)
        assert r["supplier"] == "Acme Steel"
        assert r["qty_ordered"] == 10.0
        assert r["qty_received"] == 0
        assert r["synced_from_pcmrp"] == 0
        # UNIQUE constraint: same po_number + part_number should fail
        with pytest.raises(sqlite3.IntegrityError):
            db.conn.execute(
                """INSERT INTO purchase_orders
                   (po_number, supplier, part_number, qty_ordered)
                   VALUES ('PO-1001', 'Acme Steel', '701502', 5.0)"""
            )

    def test_blanket_pos_table_exists(self, db):
        """Insert and query a blanket PO row."""
        db.conn.execute(
            """INSERT INTO blanket_pos
               (po_number, supplier, part_number, total_qty, unit_price, status)
               VALUES ('BPO-500', 'Steel Mart', '701502', 100.0, 1.25, 'active')"""
        )
        db.conn.commit()
        row = db.conn.execute("SELECT * FROM blanket_pos WHERE po_number = 'BPO-500'").fetchone()
        assert row is not None
        r = dict(row)
        assert r["total_qty"] == 100.0
        assert r["released_qty"] == 0
        assert r["status"] == "active"

    def test_line_identity_migration_preserves_existing_rows(self, tmp_path):
        db_path = tmp_path / "legacy.db"
        connection = sqlite3.connect(db_path)
        connection.executescript(
            """
            CREATE TABLE purchase_orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                po_number TEXT NOT NULL,
                supplier TEXT NOT NULL,
                part_number TEXT NOT NULL,
                qty_ordered REAL NOT NULL,
                qty_received REAL DEFAULT 0,
                unit_price REAL DEFAULT 0,
                expected_date TEXT,
                actual_date TEXT,
                status TEXT DEFAULT 'draft',
                blanket_po_id INTEGER,
                order_id INTEGER,
                notes TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now')),
                synced_from_pcmrp INTEGER DEFAULT 0,
                UNIQUE(po_number, part_number)
            );
            INSERT INTO purchase_orders
                (po_number, supplier, part_number, qty_ordered, synced_from_pcmrp)
            VALUES ('PO-OLD', 'SUPPLIER', 'PART-A', 3, 1);
            """
        )
        connection.close()

        migrated = LocalDB(str(db_path))
        try:
            row = migrated.conn.execute("SELECT * FROM purchase_orders WHERE po_number = 'PO-OLD'").fetchone()
            assert row["part_number"] == "PART-A"
            assert row["source_line_id"] is None
            migrated.conn.execute(
                """INSERT INTO purchase_orders
                   (po_number, source_line_id, supplier, part_number, qty_ordered)
                   VALUES ('PO-OLD', '0001', 'SUPPLIER', 'PART-A', 2)"""
            )
            migrated.conn.execute(
                """INSERT INTO purchase_orders
                   (po_number, source_line_id, supplier, part_number, qty_ordered)
                   VALUES ('PO-OLD', '0002', 'SUPPLIER', 'PART-A', 4)"""
            )
            assert (
                migrated.conn.execute("SELECT COUNT(*) FROM purchase_orders WHERE po_number = 'PO-OLD'").fetchone()[0]
                == 3
            )
        finally:
            migrated.close()


class TestOverridePostProcess:
    """A3: post_process + post_process_lead_days override columns."""

    def test_override_post_process_columns(self, db):
        """Set override with post_process='paint', verify retrieval."""
        db.set_override("701502", post_process="paint", post_process_lead_days=5.0)
        full = next((r for r in db.list_overrides() if r["part_number"] == "701502"), None)
        assert full is not None
        assert full["post_process"] == "paint"
        assert full["post_process_lead_days"] == 5.0

    def test_set_override_dynamic(self, db):
        """Verify set_override writes all _OVERRIDE_COLUMNS fields dynamically."""
        from pcmrp.db import _OVERRIDE_COLUMNS

        # Build kwargs for every column in _OVERRIDE_COLUMNS
        kwargs = {}
        for col in _OVERRIDE_COLUMNS:
            if "TEXT" in _OVERRIDE_COLUMNS[col]:
                kwargs[col] = f"test_{col}"
            elif "REAL" in _OVERRIDE_COLUMNS[col]:
                kwargs[col] = 3.5
            else:
                kwargs[col] = 1
        db.set_override("DYNTEST", **kwargs)
        full = next((r for r in db.list_overrides() if r["part_number"] == "DYNTEST"), None)
        assert full is not None
        for col in _OVERRIDE_COLUMNS:
            assert col in full, f"Column {col} missing from override_full result"


class TestPlatingLocation:
    """A5: PLATING location seeded."""

    def test_plating_location_seeded(self, db):
        """Verify PLATING location exists with correct defaults."""
        row = db.conn.execute("SELECT * FROM locations WHERE code = 'PLATING'").fetchone()
        assert row is not None
        r = dict(row)
        assert r["display_name"] == "Plating"
        assert r["is_external"] == 1
        assert r["expected_days"] == 10
        assert r["sort_order"] == 9
        assert r["color"] == "#F59E0B"
