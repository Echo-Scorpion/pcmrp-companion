"""Cross-check Settings samples against the real policy edit, classification and supply rules."""

import json
from pathlib import Path
from uuid import UUID

import pytest

from book_builder.service.part_types import CreatePartType, TypeDefinition, TypePatch, UpdatePartType, apply_type_change
from book_builder.service.policy_values import PartType, PolicyValues
from pcmrp.classifier import resolve_classifications
from pcmrp.models import AERIAL_PREFIXES
from pcmrp.planning_inputs import PlanningConfiguration
from pcmrp.production_planning import BomLineSnapshot
from pcmrp.sourcing import resolve_supply_methods

EXAMPLES = json.loads(
    (Path(__file__).resolve().parents[2] / "contracts/part-type-preview-examples.json").read_text(encoding="utf8")
)


def _assigned_rule(case):
    # Exercise service normalization for new, renamed and unchanged registry names.
    existing = TypeDefinition(name=case.get("current", "OTHER"), color="#17AEEB")
    values = PolicyValues(
        overrides=(), part_types=(PartType(**existing.model_dump(), is_builtin=False),), lead_overrides=()
    )
    if "current" in case:
        command = UpdatePartType(
            command_id=UUID(int=1),
            expected_revision=1,
            name=existing.name,
            changes=TypePatch(new_name=case["name"], sourcing=case["sourcing"]),
        )
    else:
        command = CreatePartType(
            command_id=UUID(int=1),
            expected_revision=1,
            value=TypeDefinition(name=case["name"], color=existing.color, sourcing=case["sourcing"]),
        )
    policy, rejection = apply_type_change(values, command, set())
    assert rejection is None
    registry = policy["part_types"]
    return PlanningConfiguration(
        overrides={case["number"]: {"ticket_type": registry[-1]["name"]}},
        part_types=registry,
        lead_overrides=(),
    )


def _check_assignment(case):
    number = case["number"]
    # Deliberately conflicting raw and previously classified types. The preview assumes
    # the proposed type is assigned, including on P records with a reference BOM.
    parts = {
        number: {
            "PART_ASSY": "A" if case["structure"] == "assembly" else "P",
            "RAW_PARTTYPE": "FAB",
            "PARTTYPE": "PURCHASED",
        }
    }
    lines = (BomLineSnapshot(number, "CHILD", 1, "1"),) if case["structure"] == "part-bom" else ()
    config = _assigned_rule(case)
    assert resolve_classifications(parts, lines, config)[number] == case["display"]
    assert resolve_supply_methods(parts, lines, config)[number] == case["method"]


@pytest.mark.parametrize("case", EXAMPLES["examples"], ids=lambda case: case["number"])
def test_assigned_type_and_supply_method(case):
    _check_assignment(case)


def test_aerial_boms_cover_every_service_prefix():
    aerial = EXAMPLES["aerial"]
    assert sorted(aerial["prefixes"]) == sorted(AERIAL_PREFIXES)
    for prefix in aerial["prefixes"]:
        _check_assignment(aerial | {"number": f"{prefix}-TEST"})
