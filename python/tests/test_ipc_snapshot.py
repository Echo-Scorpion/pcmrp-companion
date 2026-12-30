# python/tests/test_ipc_snapshot.py
"""Tests for snapshot IPC methods, reactive data methods, and part type CRUD."""

from unittest.mock import MagicMock

import pytest

from book_builder.main import IPCHandler


@pytest.fixture
def handler(tmp_path):
    """Create an IPCHandler with a mock reader and temp DB, pre-loaded with snapshot data."""
    db_path = str(tmp_path / "overrides.db")
    snapshot_db_path = str(tmp_path / "snapshot.db")

    # Create a mock reader
    mock_reader = MagicMock()
    mock_reader.pcmrp_path = str(tmp_path / "fake_pcmrp")
    mock_reader._load_table.side_effect = lambda name: {
        "PARTMAST": [
            {
                "PARTNO": "PART-001",
                "DESCRIPT": "Widget",
                "PART_ASSY": "P",
                "ONHAND": 10.0,
                "ONORDER": 5.0,
                "AVAIL": 15.0,
                "LOCATE": "SHELF",
                "UOM": "EA",
                "MINQTY": 100.0,
                "PARTTYPE": "",
                "COMMENT": "",
                "MODEL_NO": "",
                "REV_LEVEL": "",
            },
            {
                "PARTNO": "ASSY-001",
                "DESCRIPT": "Top Assembly",
                "PART_ASSY": "A",
                "ONHAND": 0.0,
                "ONORDER": 0.0,
                "AVAIL": 0.0,
                "LOCATE": "ASSY",
                "UOM": "EA",
                "MINQTY": 0.0,
                "PARTTYPE": "WELD",
                "COMMENT": "",
                "MODEL_NO": "",
                "REV_LEVEL": "",
            },
        ],
        "BOM": [
            {
                "BOMNO": "ASSY-001",
                "PARTNO": "PART-001",
                "QTYPER": 3.0,
                "ITEMNO": "001",
                "REFDESMEMO": "",
                "EFFDTE": None,
                "EFFENDDTE": None,
            },
        ],
        "SALES": [
            {
                "SONO": "S1234",
                "PARTNO": "UTLN34088",
                "DESSION": "Test Aerial",
                "CUSTCORP": "ACME Corp",
                "CUSTPO": "PO-99",
                "QTYORD": 1.0,
                "QTYFILL": 0.0,
                "ACCTNO": "A001",
            },
        ],
    }.get(name, [])

    h = IPCHandler(pcmrp_data_path=None, db_path=db_path, snapshot_db_path=snapshot_db_path)
    # Inject mock reader and perform initial load
    h.reader = mock_reader
    h.handle_request("refresh_data", {})
    return h


def _call(handler, method, params=None):
    """Helper to call IPC method and return result dict."""
    result = handler.handle_request(method, params or {})
    return result


class TestSnapshotIPC:
    def test_refresh_data(self, handler):
        result = _call(handler, "refresh_data")
        assert "partmast" in result
        assert result["partmast"] == 2

    def test_get_snapshot_status(self, handler):
        r = _call(handler, "get_snapshot_status")
        assert "last_load" in r
        assert "is_stale" in r
        assert "record_counts" in r
        assert "offline" in r


class TestReactiveDataIPC:
    """Issue #3 fix: JSON data methods for reactive report tables."""

    def test_get_production_orders_data(self, handler):
        """Returns JSON rows for production orders table."""
        result = _call(handler, "get_production_orders_data", {"aerials": ["ASSY-001"], "filter_status": "all"})
        assert "items" in result
        assert isinstance(result["items"], list)


class TestPartTypeIPC:
    @pytest.mark.parametrize(
        "lead_fields, expected", [({"default_lead_time_days": 15}, 15), ({"default_lead_time_days": 0}, 0), ({}, 0)]
    )
    def test_create_preserves_default_lead_time(self, handler, lead_fields, expected):
        result = _call(handler, "add_part_type", {"name": "SYN-LEAD", **lead_fields})
        assert result == {"ok": True}
        created = next(row for row in _call(handler, "list_part_types") if row["name"] == "SYN-LEAD")
        assert created["default_lead_time_days"] == expected

    def test_list_part_types(self, handler):
        result = _call(handler, "list_part_types")
        assert len(result) == 8

    def test_crud_cycle(self, handler):
        _call(handler, "add_part_type", {"name": "CNC", "color": "#FF0000", "is_work_order": True})
        _call(handler, "update_part_type", {"name": "CNC", "color": "#00FF00"})
        result = _call(handler, "list_part_types")
        cnc = next(t for t in result if t["name"] == "CNC")
        assert cnc["color"] == "#00FF00"
        _call(handler, "delete_part_type", {"name": "CNC"})
        result2 = _call(handler, "list_part_types")
        assert not any(t["name"] == "CNC" for t in result2)
