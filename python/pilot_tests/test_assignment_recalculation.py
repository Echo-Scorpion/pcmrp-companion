"""New and replaced assignments must use the same calculation as a fresh view."""

from datetime import date
from unittest.mock import patch

from book_builder.production_planning_service import ProductionPlanning
from book_builder.service.policy_values import Override
from pcmrp import production_planning as engine
from pcmrp import sourcing
from pilot_tests.test_service_policy import baseline
from tests.test_source_generation import prepare, source_files


def assignment(number, name, **fields):
    return Override.model_validate(
        dict.fromkeys(Override.model_fields) | {"part_number": number, "ticket_type": name, **fields}
    )


def test_new_and_cleared_assignments_match_cold_plans_without_revisiting_other_parts(tmp_path):
    source = prepare(tmp_path / "snapshot", source_files(tmp_path / "input", stock=-2))
    initial = baseline()
    purchased = initial.part_types[0].model_copy(update={"name": "PURCHASED", "sourcing": "buy"})
    initial = initial.model_copy(update={"part_types": (*initial.part_types, purchased)})
    number = "UTLN-TEST"
    with source.open_reader() as (reader, purchases):

        def cold(values):
            return ProductionPlanning(
                snapshot_reader=reader,
                inputs=values.inputs(),
                as_of=date(2026, 10, 8),
                source_purchase_supply=purchases,
                retain_book_lines=True,
            )

        live = cold(initial)
        live.inventory()
        untouched = live.resolved_parts()["COMP"]
        for name, shortage in (("FAB", 7), ("PURCHASED", 0), (None, 7)):
            after = initial.model_copy(update={"overrides": (*initial.overrides, assignment(number, name))})
            with patch.object(sourcing, "_method", wraps=sourcing._method) as method:
                live = live.with_policy(after.inputs())
                actual = live.inventory()
                methods = live.capture().sourcing
                display = live.resolved_parts()
            reference = cold(after)
            assert actual.to_dict() == reference.inventory().to_dict()
            assert actual.book_selections(live.capture().demands) == reference.inventory().book_selections(
                reference.capture().demands
            )
            assert actual.additional_unit_nodes(number) == reference.inventory().additional_unit_nodes(number)
            assert methods == reference.capture().sourcing
            assert display == reference.resolved_parts()
            assert actual.view["parts"]["COMP"]["to_make"] == shortage
            assert display["COMP"] is untouched
            assert [call.args[0] for call in method.call_args_list] == [number]


def test_parent_rules_and_registry_changes_take_the_full_path(tmp_path):
    source = prepare(tmp_path / "snapshot", source_files(tmp_path / "input"))
    values = baseline()
    with source.open_reader() as (reader, purchases):

        def cold(policy):
            return ProductionPlanning(
                snapshot_reader=reader,
                inputs=policy.inputs(),
                as_of=date(2026, 10, 8),
                source_purchase_supply=purchases,
            )

        live = cold(values)
        live.inventory()
        for edit in (
            {"overrides": (assignment("COMP", "CNC Plasma", is_raw_material=True),)},
            {"overrides": (assignment("COMP", "CNC Plasma", locate="RACK"),)},
            {"part_types": (values.part_types[0].model_copy(update={"sourcing": "buy"}), *values.part_types[1:])},
        ):
            previous = live.resolved_parts()
            values = values.model_copy(update=edit)
            live = live.with_policy(values.inputs())
            reference = cold(values)
            assert live.inventory().to_dict() == reference.inventory().to_dict()
            assert live.capture().sourcing == reference.capture().sourcing
            assert live.resolved_parts() == reference.resolved_parts()
            assert live.resolved_parts()["UTLN-TEST"] is not previous["UTLN-TEST"]


def test_sourcing_flip_keeps_unclaimed_stock_but_rebuilds_the_work_order(tmp_path):
    from book_builder.service.inventory_view import InventoryView

    source = prepare(tmp_path / "snapshot", source_files(tmp_path / "input", stock=3, sales_quantity=0))
    initial = baseline()
    purchased = initial.part_types[0].model_copy(update={"name": "PURCHASED", "sourcing": "buy"})
    initial = initial.model_copy(update={"part_types": (*initial.part_types, purchased)})
    after = initial.model_copy(update={"overrides": (*initial.overrides, assignment("UTLN-TEST", "PURCHASED"))})
    day = date(2026, 10, 8)
    with source.open_reader() as (reader, purchases):
        live = InventoryView(reader, purchases, initial, day)
        previous = live._planning.inventory()
        original_work_order = previous.additional_unit_nodes("UTLN-TEST")
        old_rows = live._catalog._inventory_rows[1].rows
        before = live._planning.capture().material_assemblies
        published = []
        supply = engine._inventory_supply_evidence

        def capture_supply(*args, **kwargs):
            rows = supply(*args, **kwargs)
            published.extend(row["part_number"] for row in rows)
            return rows

        with (
            patch.object(engine, "_build_requirements", wraps=engine._build_requirements) as index,
            patch.object(engine, "_inventory_supply_evidence", capture_supply),
        ):
            live.reconfigure(after)
        index.assert_not_called()
        assert previous.view["parts"]["COMP"]["evidence"]["supply"]
        assert "COMP" not in published
        assert before != live._planning.capture().material_assemblies
        reference = InventoryView(reader, purchases, after, day)
        actual = live._planning.inventory()
        assert actual.to_dict() == reference._planning.inventory().to_dict()
        assert actual.additional_unit_nodes("UTLN-TEST") == reference._planning.inventory().additional_unit_nodes(
            "UTLN-TEST"
        )
        assert original_work_order != actual.additional_unit_nodes("UTLN-TEST")
        assert previous.additional_unit_nodes("UTLN-TEST") == original_work_order
        assert not previous.view["parts"]["COMP"]["evidence"]["demands"]
        assert actual.view["parts"]["COMP"] is previous.view["parts"]["COMP"]
        updated = live._catalog._inventory_rows[1].rows
        assert updated == reference._catalog._inventory_rows[1].rows
        assert updated["COMP"] is old_rows["COMP"]
        assert updated["UTLN-TEST"] is not old_rows["UTLN-TEST"]
        with patch.object(engine, "_build_requirements", wraps=engine._build_requirements) as index:
            live.reconfigure(initial)
        index.assert_not_called()
        restored = live._planning.inventory()
        assert restored.to_dict() == previous.to_dict()
        assert restored.additional_unit_nodes("UTLN-TEST") == original_work_order
        assert actual.additional_unit_nodes("UTLN-TEST") == reference._planning.inventory().additional_unit_nodes(
            "UTLN-TEST"
        )


def test_lost_and_returning_component_demand_rebuilds_all_supply_evidence(tmp_path):
    """A former claimant must give back stock and receipts, including order warnings."""
    values = baseline()
    purchased = values.part_types[0].model_copy(update={"name": "PURCHASED", "sourcing": "buy"})
    values = values.model_copy(update={"part_types": (*values.part_types, purchased)})
    buy = values.model_copy(update={"overrides": (*values.overrides, assignment("UTLN-TEST", "PURCHASED"))})
    source = prepare(tmp_path / "snapshot", source_files(tmp_path / "input", stock=3, aggregate_on_order=9))
    with source.open_reader() as (reader, purchases):

        def cold(policy):
            return ProductionPlanning(
                snapshot_reader=reader,
                inputs=policy.inputs(),
                as_of=date(2026, 10, 8),
                source_purchase_supply=purchases,
                retain_book_lines=True,
            )

        initial = cold(values)
        first = initial.inventory()
        original = first.to_dict()
        assert first.view["parts"]["COMP"]["to_make"] == 2
        changed = initial.with_policy(buy.inputs())
        released = changed.inventory()
        assert released.to_dict() == cold(buy).inventory().to_dict()
        part = released.view["parts"]["COMP"]
        assert not part["evidence"]["demands"]
        assert not part["evidence"]["allocations"]
        assert part["planning_available"] == 8
        assert part["to_make"] == 0
        remaining = {s["kind"]: s["remaining_quantity"] for s in part["evidence"]["supply"] if s["quantity"]}
        assert remaining == {"inventory_area": 3, "purchase_line": 5, "aggregate_on_order": 9}
        restored = changed.with_policy(values.inputs()).inventory()
        assert restored.to_dict() == original == first.to_dict()
        assert restored.additional_unit_nodes("UTLN-TEST") == first.additional_unit_nodes("UTLN-TEST")
        assert released.to_dict() == cold(buy).inventory().to_dict()
