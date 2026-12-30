"""Lead-time policy must agree across the real operator IPC views."""

import os
import uuid

import pytest

from book_builder.main import IPCHandler
from tests.test_production_planning_baseline import SanitizedPlanningReader, _rpc


@pytest.fixture(params=["sqlite", "postgres"])
def lead_handler(tmp_path, request):
    conninfo = None
    if request.param == "postgres":
        conninfo = os.environ.get("PCMRP_PG_TEST_CONNINFO")
        if not conninfo:
            pytest.skip("Synthetic PostgreSQL requires PCMRP_PG_TEST_CONNINFO")
    classification = f"SYN-LEAD-{uuid.uuid4().hex[:8].upper()}"
    handler = IPCHandler(
        pcmrp_data_path=None,
        db_path=str(tmp_path / "overrides.db"),
        snapshot_db_path=str(tmp_path / "snapshot.db"),
        db_connection_string=conninfo,
    )
    try:
        if conninfo:
            from pcmrp.postgres import PostgresBackend

            assert isinstance(handler.db, PostgresBackend)
        handler.reader = SanitizedPlanningReader(
            {
                "PARTMAST": [
                    {"PARTNO": "SYN-LT-TOP", "PART_ASSY": "A", "LTIME": 21},
                    {"PARTNO": "SYN-LT-SUB", "PART_ASSY": "A", "LTIME": 9},
                    {"PARTNO": "SYN-LT-PART", "PART_ASSY": "A", "LTIME": 12},
                ],
                "BOM": [
                    {"BOMNO": "SYN-LT-TOP", "PARTNO": "SYN-LT-SUB", "QTYPER": 1, "ITEMNO": "1"},
                    {"BOMNO": "SYN-LT-TOP", "PARTNO": "SYN-LT-PART", "QTYPER": 1, "ITEMNO": "2"},
                    {"BOMNO": "SYN-LT-SUB", "PARTNO": "SYN-LT-PART", "QTYPER": 2, "ITEMNO": "1"},
                ],
                "SALES": [{"SONO": "SYN-LT-SO", "PARTNO": "SYN-LT-TOP", "QTYORD": 1}],
            },
            tmp_path / "synthetic-source",
        )
        _rpc(
            handler,
            "add_part_type",
            {"name": classification, "default_lead_time_days": 5, "show_in_production_orders": True},
        )
        for part_number in ("SYN-LT-TOP", "SYN-LT-SUB", "SYN-LT-PART"):
            _rpc(handler, "set_override", {"part_number": part_number, "ticket_type": classification})
        _rpc(handler, "refresh_data")
        yield handler, classification
    finally:
        try:
            for part_number in ("SYN-LT-TOP", "SYN-LT-SUB", "SYN-LT-PART"):
                handler.db.delete_part_lead_override(part_number)
                handler.db.execute("DELETE FROM overrides WHERE part_number = ?", (part_number,))
                handler.db.execute("DELETE FROM override_history WHERE part_number = ?", (part_number,))
            handler.db.delete_part_type(classification)
        finally:
            handler.close()


def _all_nodes(trees):
    for tree in trees:
        for node in tree:
            yield node
            yield from _all_nodes([node["children"]])


def _lead(item):
    return item["lead_days"], item["lead_source"]


def test_all_views_follow_the_accepted_precedence(lead_handler):
    handler, classification = lead_handler
    for override, pcmrp, default, expected in (
        (None, 12, 5, (12, "pcmrp")),
        (3, 12, 5, (3, "override")),
        (0, 12, 5, (12, "pcmrp")),
        (-2, 12, 5, (12, "pcmrp")),
        (None, 0, 7, (7, "type_default")),
        (None, -4, 7, (7, "type_default")),
        (None, 0, 0, (5, "global_default")),
        (None, -4, -2, (5, "global_default")),
    ):
        handler.reader._tables["PARTMAST"][2]["LTIME"] = pcmrp
        _rpc(handler, "update_part_type", {"name": classification, "default_lead_time_days": default})
        if override is None:
            _rpc(handler, "delete_part_lead_override", {"part_number": "SYN-LT-PART"})
        else:
            _rpc(handler, "set_part_lead_override", {"part_number": "SYN-LT-PART", "lead_days": override})
        _rpc(handler, "refresh_data")

        inventory = _rpc(handler, "query_inventory", {"search": "SYN-LT-PART"})["items"]
        book = list(_all_nodes(_rpc(handler, "explode_bom", {"aerials": ["SYN-LT-TOP"]})))
        report = _rpc(handler, "get_production_orders_data", {"aerials": ["SYN-LT-TOP"]})["items"]
        occurrences = [node for node in book if node["part_number"] == "SYN-LT-PART"]
        assert len(occurrences) == 2  # Both the nested and direct occurrence.
        assert [_lead(node) for node in occurrences] == [expected, expected]
        assert _lead(inventory[0]) == expected
        assert _lead(next(row for row in report if row["part_number"] == "SYN-LT-PART")) == expected
        assert handler.snapshot.get_part("SYN-LT-PART")["lead_days"] == expected[0]


def test_grouped_book_uses_source_lead_time_for_roots_and_children(lead_handler):
    handler, _classification = lead_handler
    result = _rpc(handler, "explode_bom", {"aerials": ["SYN-LT-TOP"], "group_boms": True})
    nodes = list(_all_nodes(result))
    assert [_lead(node) for node in nodes] == [(21, "pcmrp"), (9, "pcmrp"), (12, "pcmrp"), (12, "pcmrp")]


def test_grouped_root_uses_actual_classification_without_changing_its_label(lead_handler):
    handler, classification = lead_handler
    handler.reader._tables["PARTMAST"][0]["LTIME"] = 0
    _rpc(handler, "update_part_type", {"name": classification, "default_lead_time_days": 7})
    _rpc(handler, "refresh_data")
    inventory = _rpc(handler, "query_inventory", {"search": "SYN-LT-TOP"})["items"][0]
    root = _rpc(handler, "explode_bom", {"aerials": ["SYN-LT-TOP"], "group_boms": True})[0][0]
    assert root["ticket_type"] == "ASSEMBLY"  # Preserve the group's presentation.
    assert inventory["parttype"] == classification
    assert _lead(root) == _lead(inventory) == (7, "type_default")


def test_book_keeps_captured_lead_time_during_refresh(lead_handler, monkeypatch):
    handler, _classification = lead_handler
    params = {"aerials": ["SYN-LT-TOP"], "group_boms": True}
    capture = handler._capture_production_planning_snapshot

    def publish_after_capture():
        result = capture()
        handler.reader._tables["PARTMAST"][2]["LTIME"] = 40
        _rpc(handler, "refresh_data")
        return result

    monkeypatch.setattr(handler, "_capture_production_planning_snapshot", publish_after_capture)
    during = list(_all_nodes(_rpc(handler, "explode_bom", params)))
    assert [_lead(node) for node in during if node["part_number"] == "SYN-LT-PART"] == [
        (12, "pcmrp"),
        (12, "pcmrp"),
    ]
    monkeypatch.setattr(handler, "_capture_production_planning_snapshot", capture)
    after = list(_all_nodes(_rpc(handler, "explode_bom", params)))
    assert [_lead(node) for node in after if node["part_number"] == "SYN-LT-PART"] == [
        (40, "pcmrp"),
        (40, "pcmrp"),
    ]
