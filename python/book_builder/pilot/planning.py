"""Adapt the fixed synthetic source and retained policy to canonical Planning."""

import copy
import json
from contextlib import nullcontext
from datetime import date
from hashlib import sha256
from pathlib import Path
from types import MappingProxyType

from book_builder.production_planning_service import ProductionPlanning
from pcmrp.planning_inputs import CompanionPlanningInputs, PlanningConfiguration
from pcmrp.production_planning import plan_production_orders

from .policy import Actor, PolicyService

_SOURCE = Path(__file__).with_name("fixtures") / "source-v1.json"


class _Source:
    """A packaged literal source, with no path setting or operational reader."""

    def __init__(self):
        raw = _SOURCE.read_bytes()
        self.generation = "synthetic:" + sha256(raw).hexdigest()
        self.facts = json.loads(raw)

    def planning_read(self):
        return nullcontext()

    def cache_token(self):
        return (self.generation,)

    def get_all_parts(self):
        return copy.deepcopy(self.facts["parts"])

    def get_all_bom_rows(self):
        return tuple(tuple(row) for row in self.facts["bom"])

    def get_open_sales_orders(self):
        return copy.deepcopy(self.facts["sales"])

    def get_snapshot_time(self):
        return self.facts["source_time"]


class _Configuration:
    def __init__(self, policy):
        self._inputs = CompanionPlanningInputs(
            configuration=PlanningConfiguration(
                MappingProxyType({}),
                (MappingProxyType({"name": policy.classification, "default_lead_time_days": policy.days}),),
                (),
            ),
            schedule_orders=(),
            purchase_orders=(),
        )

    def capture_planning_inputs(self):
        return self._inputs


class PilotPlanning:
    def __init__(self, policy: PolicyService):
        self._policy = policy

    def capture(self, actor: Actor, *, revision: int | None = None) -> dict:
        policy = self._policy.read(actor, revision=revision)
        source = _Source()
        owner = ProductionPlanning(
            snapshot_reader=source, db=_Configuration(policy), as_of=date.fromisoformat(source.facts["as_of_date"])
        )
        snapshot = owner.capture()
        resolved = owner.resolved_parts()
        planned = plan_production_orders(snapshot, ["UTLN-PILOT-1"]).to_dict()
        items = []
        for row in planned["items"]:
            part = resolved[row["part_number"]]
            if part["parttype"] != policy.classification:
                continue
            items.append(
                {
                    **row,
                    "ticket_type": part["parttype"],
                    "lead_days": part["lead_days"],
                    "lead_source": part["lead_source"],
                }
            )
        return {
            **planned,
            "items": items,
            "policy_revision": policy.revision,
            "classification_default_days": policy.days,
            "source_generation": source.generation,
        }
