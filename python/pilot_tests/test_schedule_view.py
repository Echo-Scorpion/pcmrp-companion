"""No database service. Use a new disposable source and the real retained Inventory view."""

from datetime import date

from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.schedule_values import ScheduleProjection, ScheduleRequest
from book_builder.service.view_worker import _QUERIES
from pilot_tests.test_service_policy import baseline
from tests.test_source_generation import prepare, source_files


def test_sealed_scope_shares_inventory_and_bad_comparisons_do_not_evict_the_book_view(tmp_path):
    raw = source_files(tmp_path / "new", stock=-2, ordered=7, stock_targets=(3, 10))
    generation = prepare(tmp_path / "sealed", raw)
    assert _QUERIES["schedule"] is ScheduleRequest
    with LocalInventoryViews().open(generation, baseline(), date(2026, 10, 8)) as view:
        before = view.read("detail", {"part_number": "COMP"})
        source = view.read("schedule", {"find": {"kind": "order"}})["result"]
        demand = source["sources"][0]
        assert demand["demand_id"] == "demand:SO1:UTLN-TEST:1" and demand["required_on"] == "2026-10-20"
        assert demand["unit"] == "EA"
        assert (
            view.read("schedule", {"draft": {"demand_ids": ["not-present"]}})["result"]["error"] == "invalid_schedule"
        )
        result = view.read("schedule", {"draft": {"demand_ids": [demand["demand_id"]]}})["result"]
        import json

        run = ScheduleProjection.model_validate_json(json.dumps(result))
        assert run.snapshot_id == before["result"]["snapshot_id"]
        assert (run.lines[1].part_number, run.lines[1].minimum, run.lines[1].total_shortage) == ("COMP", "3", "10")
        assert run.lines[1].gross == "10"
        assert before == view.read("detail", {"part_number": "COMP"})


def test_private_release_against_the_signed_service_fixture_has_available_capacity(tmp_path):
    generation = prepare(tmp_path / "sealed", source_files(tmp_path / "new", stock=-2))
    with LocalInventoryViews().open(generation, baseline(), date(2027, 1, 4)) as view:
        args = {
            "draft": {
                "demand_ids": ["sales:R1"],
                "calendars": [{"name": "Shop", "owner": "Floor", "capacity": 1}],
                "rules": [{"part_number": "COMP", "center": "Shop"}],
            },
            "links": {
                "sales_state": "available",
                "sales": [
                    {
                        "line_id": "R1",
                        "order_number": "PILOT",
                        "part_number": "COMP",
                        "quantity": "1",
                        "unit": "EA",
                        "required_on": "2027-04-04",
                    }
                ],
            },
        }
        result = view.read("schedule", args)["result"]
        assert not result["blockers"]
        assert len(result["lines"][0]["timing"]["booked"]) == 12
        assert result["lines"][0]["timing"]["days_late"] == 0
