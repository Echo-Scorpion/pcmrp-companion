"""Tests for the SQLite -> PostgreSQL migration module.

These tests use only SQLite (no real PostgreSQL), testing the migration
logic with mocked PG connections where needed, and testing the helper
functions directly.
"""

import os
import sqlite3
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

import pytest

from pcmrp.db import LocalDB
from pcmrp.migrate_to_postgres import (
    BOOL_COLUMNS,
    MIGRATION_TABLES,
    MigrationProgress,
    _convert_row,
    _count_rows,
    _get_sqlite_columns,
    backup_sqlite,
    check_migration_needed,
    restore_from_backup,
)


@pytest.fixture
def sqlite_db(tmp_path):
    """Create a populated SQLite database for migration testing."""
    db_path = str(tmp_path / "overrides.db")
    db = LocalDB(db_path)
    # Add some test data
    db.set_override("PART-001", ticket_type="WELD")
    db.set_override("PART-002", ticket_type="FAB")
    db.set_override("PART-003", ticket_type="PURCHASED")
    db.set_config("pcmrp_path", r"C:\PCMRP\Data")
    db.set_config("output_path", r"C:\Output")
    yield db, db_path
    db.close()


class TestBackupRestore:
    def test_backups_in_one_second_preserve_each_version(self, sqlite_db):
        db, path = sqlite_db
        with patch("pcmrp.migrate_to_postgres.datetime") as clock:
            clock.now.return_value = datetime(2026, 9, 10, 12)
            first = backup_sqlite(path)
            db.set_config("synthetic_revision", "second")
            second = backup_sqlite(path)
        assert first != second
        with sqlite3.connect(first) as earlier:
            assert earlier.execute("SELECT value FROM config WHERE key = 'synthetic_revision'").fetchone() is None
        earlier.close()
        with sqlite3.connect(second) as later:
            assert later.execute("SELECT value FROM config WHERE key = 'synthetic_revision'").fetchone()[0] == "second"
        later.close()

    def test_backup_creates_file(self, sqlite_db):
        db, db_path = sqlite_db
        backup_path = backup_sqlite(db_path)
        assert os.path.isfile(backup_path)
        assert "backup_" in backup_path
        # Cleanup
        os.unlink(backup_path)

    def test_backup_nonexistent_raises(self, tmp_path):
        from pcmrp.migrate_to_postgres import MigrationError

        with pytest.raises(MigrationError, match="not found"):
            backup_sqlite(str(tmp_path / "nonexistent.db"))

    def test_restore_from_backup(self, sqlite_db, tmp_path):
        db, db_path = sqlite_db
        backup_path = backup_sqlite(db_path)
        # Corrupt original
        db.set_override("CORRUPTED", ticket_type="BAD")
        assert next((r["ticket_type"] for r in db.list_overrides() if r["part_number"] == "CORRUPTED"), None) == "BAD"
        db.close()

        # Restore
        restore_from_backup(backup_path, db_path)
        restored_db = LocalDB(db_path)
        assert (
            next((r["ticket_type"] for r in restored_db.list_overrides() if r["part_number"] == "CORRUPTED"), None)
            is None
        )
        assert (
            next((r["ticket_type"] for r in restored_db.list_overrides() if r["part_number"] == "PART-001"), None)
            == "WELD"
        )
        restored_db.close()
        os.unlink(backup_path)

    def test_restore_nonexistent_backup_raises(self, tmp_path):
        from pcmrp.migrate_to_postgres import MigrationError

        with pytest.raises(MigrationError, match="not found"):
            restore_from_backup(str(tmp_path / "no.bak"), str(tmp_path / "db"))


class TestCheckMigrationNeeded:
    def test_no_file(self, tmp_path):
        result = check_migration_needed(str(tmp_path / "nonexistent.db"))
        assert result["exists"] is False
        assert result["total_rows"] == 0

    def test_populated_db(self, sqlite_db):
        _, db_path = sqlite_db
        result = check_migration_needed(db_path)
        assert result["exists"] is True
        assert result["total_rows"] > 0
        assert "overrides" in result["tables"]
        assert result["tables"]["overrides"] == 3
        assert "schedule_config" in result["tables"]
        assert result["tables"]["schedule_config"] > 0

    def test_empty_db(self, tmp_path):
        db_path = str(tmp_path / "empty.db")
        db = LocalDB(db_path)
        db.close()
        result = check_migration_needed(db_path)
        assert result["exists"] is True
        # Some tables may have seed data (locations, etc.)
        assert isinstance(result["total_rows"], int)


class TestConvertRow:
    def test_bool_conversion(self):
        row = {"part_number": "P1", "has_print": 1, "is_raw_material": 0, "ticket_type": "WELD"}
        pg_cols = {"part_number", "has_print", "is_raw_material", "ticket_type"}
        result = _convert_row(row, "overrides", pg_cols)
        assert result["has_print"] is True
        assert result["is_raw_material"] is False
        assert result["ticket_type"] == "WELD"

    def test_none_bool_stays_none(self):
        row = {"part_number": "P1", "has_print": None}
        pg_cols = {"part_number", "has_print"}
        result = _convert_row(row, "overrides", pg_cols)
        assert result["has_print"] is None

    def test_filters_missing_pg_columns(self):
        row = {"part_number": "P1", "extra_col": "x"}
        pg_cols = {"part_number"}
        result = _convert_row(row, "overrides", pg_cols)
        assert "extra_col" not in result
        assert result["part_number"] == "P1"


class TestMigrationProgress:
    def test_initial_state(self):
        p = MigrationProgress()
        d = p.to_dict()
        assert d["phase"] == "preparing"
        assert d["tables_done"] == 0
        assert d["tables_total"] == len(MIGRATION_TABLES)

    def test_update_progress(self):
        p = MigrationProgress()
        p.phase = "migrating"
        p.current_table = "overrides"
        p.current_row = 50
        p.total_rows = 200
        d = p.to_dict()
        assert d["phase"] == "migrating"
        assert d["current_table"] == "overrides"
        assert d["current_row"] == 50


class TestSqliteHelpers:
    def test_get_columns(self, sqlite_db):
        db, db_path = sqlite_db
        cols = _get_sqlite_columns(db.conn, "overrides")
        assert "part_number" in cols
        assert "ticket_type" in cols

    def test_count_rows(self, sqlite_db):
        db, db_path = sqlite_db
        count = _count_rows(db.conn, "overrides")
        assert count == 3

    def test_count_empty_table(self, sqlite_db):
        db, db_path = sqlite_db
        count = _count_rows(db.conn, "sessions")
        assert count == 0


class TestMigrationTableOrder:
    def test_parents_before_children(self):
        """Verify schedule_orders comes before schedule_tasks in migration order."""
        table_names = [t[1] for t in MIGRATION_TABLES]
        orders_idx = table_names.index("schedule_orders")
        tasks_idx = table_names.index("schedule_tasks")
        assert orders_idx < tasks_idx

        batches_idx = table_names.index("schedule_batches")
        assert batches_idx < orders_idx

    def test_inventory_transactions_after_schedule_refs(self):
        """Verify inventory_transactions comes after the tables it references."""
        table_names = [t[1] for t in MIGRATION_TABLES]
        orders_idx = table_names.index("schedule_orders")
        tasks_idx = table_names.index("schedule_tasks")
        txns_idx = table_names.index("inventory_transactions")
        assert orders_idx < txns_idx
        assert tasks_idx < txns_idx

    def test_checklists_before_items(self):
        table_names = [t[1] for t in MIGRATION_TABLES]
        cl_idx = table_names.index("shortage_checklists")
        items_idx = table_names.index("shortage_checklist_items")
        assert cl_idx < items_idx

    def test_jobs_before_transitions(self):
        table_names = [t[1] for t in MIGRATION_TABLES]
        jobs_idx = table_names.index("jobs")
        trans_idx = table_names.index("job_transitions")
        assert jobs_idx < trans_idx

    def test_schedule_support_tables_included(self):
        table_names = [t[1] for t in MIGRATION_TABLES]
        assert "schedule_config" in table_names
        assert "internal_due_dates" in table_names

    def test_purchase_order_lines_are_included(self):
        table_names = [table[1] for table in MIGRATION_TABLES]
        assert "purchase_orders" in table_names
        assert "synced_from_pcmrp" in BOOL_COLUMNS["purchase_orders"]
        migration = (
            Path(__file__).parents[1] / "pcmrp" / "migrations" / "026_purchase_order_line_identity.sql"
        ).read_text(encoding="utf-8")
        assert "source_line_id" in migration
        assert "idx_po_source_identity" in migration


class TestBoolColumns:
    def test_all_bool_tables_in_migration(self):
        """All tables in BOOL_COLUMNS should exist in MIGRATION_TABLES."""
        migration_sqlite_tables = {t[0] for t in MIGRATION_TABLES}
        for table in BOOL_COLUMNS:
            assert table in migration_sqlite_tables, f"{table} not in migration list"
