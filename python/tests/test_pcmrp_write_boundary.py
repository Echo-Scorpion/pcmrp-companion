"""Production Core has no executable DBF mutation path."""

import hashlib

import dbf
import pytest

from book_builder.main import IPCHandler
from pcmrp.reader import PcmrpReader


@pytest.mark.parametrize(
    "method",
    [
        "push_overrides",
        "run_sync_now",
        "set_sync_schedule",
        "push_schedule_dates",
        "adjust_inventory_quantity",
        "transfer_inventory_location",
        "approve_cycle_count",
        "release_orders",
        "record_work_completion",
    ],
)
def test_retired_mutations_cannot_be_dispatched_even_with_legacy_opt_in(tmp_path, monkeypatch, method):
    monkeypatch.setenv("PCMRP_RUNTIME_PROFILE", "test")
    monkeypatch.setenv(
        "PCMRP_WRITEBACK_ALLOWLIST",
        "part_type_override,inventory_balance_adjustment,sales_order_completion,cycle_count_audit,schedule_date_change",
    )
    handler = IPCHandler(db_path=str(tmp_path / "companion.db"))
    with pytest.raises(KeyError, match="Unknown method"):
        handler.handle_request(method, {})
    assert not hasattr(PcmrpReader, "write_sales_datereq")


def test_lookup_preserves_source_dbf_bytes(tmp_path):
    table_path = tmp_path / "PARTMAST.DBF"
    table = dbf.Table(str(table_path), "PARTNO C(30); DESCRIPT C(60); PART_ASSY C(1); PARTTYPE C(20)")
    table.open(mode=dbf.READ_WRITE)
    table.append(("PART-001", "Test Widget", "P", "FAB"))
    table.close()
    before = hashlib.sha256(table_path.read_bytes()).digest()
    record = PcmrpReader(str(tmp_path)).read_table_fields("PARTMAST", frozenset({"PARTNO"}))[0]
    assert record["PARTNO"].strip() == "PART-001"
    assert hashlib.sha256(table_path.read_bytes()).digest() == before


def test_startup_does_not_initialize_retired_verticals(tmp_path):
    handler = IPCHandler(db_path=str(tmp_path / "companion.db"))
    assert handler.handle_request("get_app_status", {})["snapshot"]["offline"] is False
    assert {p.name for p in tmp_path.glob("*.db")} == {"companion.db", "snapshot.db"}
