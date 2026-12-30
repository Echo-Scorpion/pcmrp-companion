# python/tests/test_refresh_offline_flag.py
"""Tests for explicit offline reporting from refresh_data.

handle_refresh_data must not swallow unreachable-source errors: the response
needs an explicit offline flag so the UI can show a failure toast instead of
"Data refreshed". _auto_refresh_tick must also flip the offline flag when the
.dbf source disappears mid-session.
"""

from unittest.mock import MagicMock

import pytest

from book_builder.main import IPCHandler


@pytest.fixture
def handler(tmp_path):
    """IPCHandler with a mock reader and temp DB, pre-loaded with snapshot data."""
    db_path = str(tmp_path / "overrides.db")
    snapshot_db_path = str(tmp_path / "snapshot.db")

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
        ],
        "BOM": [],
        "SALES": [],
    }.get(name, [])

    h = IPCHandler(pcmrp_data_path=None, db_path=db_path, snapshot_db_path=snapshot_db_path)
    h.reader = mock_reader
    h.handle_request("refresh_data", {})
    return h


class TestRefreshOfflineFlag:
    def test_should_return_offline_flag_when_source_unreachable(self, handler):
        handler.snapshot.full_load = MagicMock(side_effect=FileNotFoundError("dbf missing"))

        result = handler.handle_request("refresh_data", {})

        assert result["offline"] is True
        assert result["error"]
        # Cached counts must still be present so count displays keep working
        assert result["partmast"] == 1

    def test_should_return_offline_false_when_refresh_succeeds(self, handler):
        result = handler.handle_request("refresh_data", {})

        assert result["offline"] is False
        assert result["partmast"] == 1

    def test_should_set_offline_when_auto_refresh_tick_hits_oserror(self, handler):
        handler._pcmrp_snapshot._refresh_interval = 0  # prevent the tick from rescheduling a timer
        handler.snapshot.full_load = MagicMock(side_effect=OSError("network path unreachable"))
        assert handler._pcmrp_snapshot.offline is False

        handler._pcmrp_snapshot._auto_refresh_tick()

        assert handler._pcmrp_snapshot.offline is True

    def test_should_report_offline_when_required_table_missing(self, handler):
        """full_load tolerating a missing required .dbf is still a failed refresh."""
        handler.snapshot.full_load = MagicMock(
            return_value={"partmast": 1, "bom": 0, "sales": 0, "missing_tables": ["PARTMAST"]}
        )

        result = handler.handle_request("refresh_data", {})

        assert result["offline"] is True
        assert result["error"]
        assert handler._pcmrp_snapshot.offline is True

    def test_should_not_report_offline_when_only_optional_table_missing(self, handler):
        """A missing INVOICE.DBF is expected on some installs and not a failure."""
        handler.snapshot.full_load = MagicMock(
            return_value={"partmast": 1, "bom": 0, "sales": 0, "missing_tables": ["INVOICE"]}
        )

        result = handler.handle_request("refresh_data", {})

        assert result["offline"] is False

    def test_should_set_offline_when_auto_refresh_hits_missing_required_table(self, handler):
        handler._pcmrp_snapshot._refresh_interval = 0
        handler.snapshot.full_load = MagicMock(
            return_value={"partmast": 1, "bom": 0, "sales": 0, "missing_tables": ["PARTMAST"]}
        )
        assert handler._pcmrp_snapshot.offline is False

        handler._pcmrp_snapshot._auto_refresh_tick()

        assert handler._pcmrp_snapshot.offline is True
