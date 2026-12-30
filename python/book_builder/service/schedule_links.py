"""Read optional pilot facts inside the caller's authorized transaction.

These providers may land independently. An empty authorized result, missing
installation, denied access and unusable data are deliberately different.
"""

import json
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

import psycopg
from pydantic import AfterValidator, Field

from .policy_values import Identity, Model, PartNumber
from .schedule_capacity import Day
from .store import Forbidden
from .systems import require_system
from .users import authorize_permission


def _positive(value):
    if Decimal(value) <= 0:
        raise ValueError("Outstanding quantity must be positive")
    return value


def _timestamp(value):
    datetime.fromisoformat(value)
    return value


Quantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,14})(\.[0-9]{1,12})?$")]
Positive = Annotated[Quantity, AfterValidator(_positive)]
Timestamp = Annotated[str, Field(max_length=45), AfterValidator(_timestamp)]
Availability = Literal["available", "unavailable_for_employee", "not_installed", "invalid", "too_large", "failed"]


class SalesDemand(Model):
    line_id: Identity
    order_number: Identity
    part_number: PartNumber
    quantity: Positive
    required_on: Day | None
    unit: Identity
    source_line_id: Identity | None = None


class ApprovedLead(Model):
    part_number: PartNumber
    kind: Literal["buy", "make"]
    days: Annotated[int, Field(ge=0, le=3650)]
    supplier_id: Identity | None


class Component(Model):
    line_id: Identity
    part_number: PartNumber
    quantity: Positive
    unit: Identity


class ReleasedJob(Model):
    job_id: Identity
    part_number: PartNumber
    revision: Identity | None
    quantity: Positive
    required_on: Day | None
    released_at: Timestamp | None
    completed_at: Timestamp | None
    components: Annotated[tuple[Component, ...], Field(max_length=1000)]


class InputStatus(Model):
    sales_state: Availability = "not_installed"
    leads_state: Availability | Literal["buy_only"] = "not_installed"
    jobs_state: Availability = "not_installed"
    purchasing: bool = False


class LinkedInputs(InputStatus):
    sales: tuple[SalesDemand, ...] = ()
    leads: tuple[ApprovedLead, ...] = ()
    jobs: tuple[ReleasedJob, ...] = ()

    def status(self):
        return InputStatus(**{key: getattr(self, key) for key in InputStatus.model_fields})


def _sales(connection):
    from .sales_links import sales_demand_for_system

    return sales_demand_for_system(connection)


def _leads(connection, *, include_make):
    from .observed_lead_links import approved_leads_for_system

    for lead in approved_leads_for_system(connection):
        if include_make or lead["kind"] != "make":
            yield lead


def _jobs(connection):
    from .dispatch_links import released_jobs_for_system

    # The shared Dispatch view also includes routing, progress and timing.
    # Only the approved completion and the material inputs belong in Planning.
    for job in released_jobs_for_system(connection):
        selected = {field: job[field] for field in ReleasedJob.model_fields}
        # Dispatch preserves an empty REV_LEVEL. Keep this job visible with
        # a missing-revision blocker rather than invalidating every release.
        if isinstance(selected["revision"], str):
            selected["revision"] = selected["revision"].strip() or None
        if not isinstance(selected["components"], (list, tuple)):
            raise TypeError("A released job requires a component sequence")
        selected["components"] = [
            {field: line[field] for field in Component.model_fields} for line in selected["components"]
        ]
        yield selected


def _read(connection, actor, system, load, model, key):
    try:
        require_system(connection, actor, system)
        # A missing optional relation must not abort the planning transaction.
        with connection.transaction():
            rows = {}
            for value in load(connection):
                item = model.model_validate_json(json.dumps(value, allow_nan=False))
                identity = key(item)
                if identity in rows and rows[identity] != item:
                    return "invalid", ()
                rows[identity] = item
                if len(rows) > 5000:
                    return "too_large", ()
            return "available", tuple(rows[k] for k in sorted(rows))
    except Forbidden:
        return "unavailable_for_employee", ()
    except ImportError:
        return "not_installed", ()
    except (TypeError, ValueError, ArithmeticError, KeyError):
        return "invalid", ()
    except (psycopg.Error, OSError, RuntimeError):
        return "failed", ()


def read_inputs(connection, actor, *, supervise=False):
    require_system(connection, actor, "planning", supervise=supervise)
    try:
        authorize_permission(connection, actor, "purchasing")
        purchasing = True
    except Forbidden:
        purchasing = False
    sales_state, sales = _read(connection, actor, "sales", _sales, SalesDemand, lambda row: row.line_id)
    jobs_state, jobs = _read(connection, actor, "dispatch", _jobs, ReleasedJob, lambda row: row.job_id)
    leads_state, leads = "unavailable_for_employee", ()
    if purchasing:
        try:
            require_system(connection, actor, "dispatch", supervise=True)
            include_make = True
        except Forbidden:
            include_make = False
        leads_state, leads = _read(
            connection,
            actor,
            "lead-times",
            lambda conn: _leads(conn, include_make=include_make),
            ApprovedLead,
            lambda row: (row.part_number, row.kind, row.supplier_id or ""),
        )
        if not include_make and leads_state == "available":
            leads_state = "buy_only"
    return LinkedInputs(
        purchasing=purchasing,
        sales_state=sales_state,
        sales=sales,
        jobs_state=jobs_state,
        jobs=jobs,
        leads_state=leads_state,
        leads=leads,
    )
