"""Synthetic source facts, manual assignments and the shared production settings."""

from contextlib import nullcontext
from copy import deepcopy
from itertools import product
from types import SimpleNamespace

from book_builder.document_preparation import captured_book_work_order_types
from book_builder.production_planning_service import ProductionPlanning
from pcmrp import production_planning as engine
from pcmrp.classifier import PartClassifications, classify_bom_node, resolve_classifications
from pcmrp.models import BomNode, resolve_work_order_types
from pcmrp.planning_inputs import CompanionPlanningInputs, PlanningConfiguration

KINDS = ("CNC PLASMA", "SUB ASSEMBLY", "CUSTOM TYPE")


def definitions(work, report):
    return tuple(
        dict(
            name=name,
            default_lead_time_days=index+1,
            is_work_order=bool(work & (1 << index)),
            show_in_production_orders=bool(report & (1 << index)),
        )
        for index, name in enumerate(KINDS)
    )


def test_manual_types_override_conflicting_facts_and_survive_filtered_views():
    for member, legacy, part_kind, location, label in product(
        (False,True), ("SUB ASSEMBLY", "SUB_ASSEMBLY"), ("A","P"), ("", "BENCH"), ("Plate", "STR, WELD")
    ):
        # A missed registry refresh must not silently reclassify saved assignments.
        registry = definitions(0,0) if member else ()
        config = PlanningConfiguration(
            {number:dict(ticket_type=kind) for number,kind in zip(("01","02","03"),("CNC PLASMA",legacy,"CUSTOM TYPE"),strict=True)},
            registry, ()
        )
        parts = {key:dict(PART_ASSY=part_kind,LOCATE=location,DESCRIPT=label,PARTTYPE="FAB")
                 for key in config.overrides}
        before = deepcopy((parts,config))
        expected = dict(zip(parts,KINDS,strict=True))
        lazy = PartClassifications(parts,config,lambda _number: ())
        assert set(KINDS).issubset(lazy.possible_names)
        assert dict(lazy) == expected == resolve_classifications(parts, (), config)
        for number,fact in reversed(parts.items()):
            selected=resolve_classifications(parts, (), config, numbers={number,"ABSENT"})
            assert selected == {number:expected[number]}
            node=BomNode(number, label, "", "", 1, 1, 1, 0, 0, part_kind, location, "EA", "001", "", 1)
            classify_bom_node(node, fact, config.overrides, {row["name"] for row in registry})
            assert node.is_override and node.ticket_type == lazy[number]
        assert (parts,config) == before


def test_book_work_order_choices_use_only_enabled_types_and_do_not_rewrite_saved_books():
    for enabled in range(8):
        registry=list(definitions(enabled,7))
        allowed=[row["name"] for row in registry if row["is_work_order"]]
        assert resolve_work_order_types(None,registry)==allowed
        for names in product(("cnc plasma", "SUB_ASSEMBLY", "SUB ASSEMBLY", "CUSTOM TYPE", "UNKNOWN"), repeat=3):
            expected=[]
            for raw in names:
                name=raw.upper().replace("SUB_ASSEMBLY","SUB ASSEMBLY")
                if name in allowed and name not in expected:
                    expected.append(name)
            chosen=resolve_work_order_types(list(names),registry)
            assert chosen==expected
            saved={"version":2,"part_types":registry,"work_order_types":chosen}
            for row in registry:
                row["is_work_order"]=not row["is_work_order"]
            assert captured_book_work_order_types(saved)==expected
            registry=list(definitions(enabled,7))
        assert resolve_work_order_types([],registry)==[]


def test_report_visibility_never_changes_material_allocation_or_book_settings():
    for quantity in (1,3):
        for work,visible in product(range(8),repeat=2):
            flags = definitions(work,visible)
            overrides={part:dict(ticket_type=kind) for part,kind in zip(("CUT","SUB","ROOT"),KINDS,strict=True)}
            config=PlanningConfiguration(overrides,flags,())
            parts={part:dict(PART_ASSY="A",DESCRIPT=part,LOCATE="",PARTTYPE="") for part in overrides}
            snapshot=engine.PlanningSnapshot(
                f"{quantity}-{work}-{visible}","2026-12-24",
                engine.InventoryAreaPolicy("v1",(engine.InventoryAreaRule("MAIN","AVAILABLE"),)),
                tuple(engine.PartSnapshot(part,"A",part,0) for part in parts),
                (engine.BomLineSnapshot("ROOT","SUB",2,"1"),
                 engine.BomLineSnapshot("SUB","CUT",3,"2")),
                (engine.InventoryAreaQuantity("CUT","MAIN",1),), (),
                (engine.DemandSnapshot("D","SO-1","ROOT",quantity,None),),
                configuration=config,part_records=parts,
            )
            owner=ProductionPlanning(snapshot_reader=SimpleNamespace(use_capture=nullcontext),
                    inputs=CompanionPlanningInputs(config,(),()))
            with owner.operation(lambda:snapshot):
                plan,shown=owner.production_orders(["ROOT"], sales_orders=["SO-1"])
                assert owner.resolved_parts()["CUT"]["parttype"]=="CNC PLASMA"
            quantities={"ROOT":quantity,"SUB":2*quantity,"CUT":6*quantity}
            amounts={row["part_number"]:row["qty_required"] for row in plan["items"]}
            assert amounts == quantities
            for item in plan["items"]:
                assert item["net_needed"]==quantities[item["part_number"]] - int(item["part_number"]=="CUT")
            assert {row["part_number"]:row["ticket_type"] for row in shown}=={
                part:kind for i,(part,kind) in enumerate(zip(parts,KINDS,strict=True)) if visible & (1<<i)
            }
            assert all(row["qty_required"]==amounts[row["part_number"]] for row in shown)
