"""Observed calendar days never change Inventory policy or reclassify open supply."""

from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from math import ceil, floor
from statistics import median
from zoneinfo import ZoneInfo

from .observed_lead_values import LeadBasis, LeadEstimate, LeadObservation, LeadSourceLine

PLANT_TIME = ZoneInfo("America/Chicago")


@dataclass(frozen=True)
class Sample:
    basis: LeadBasis
    observation: LeadObservation
    supplier_name: str | None = None
    live_version: str | None = None


def decimal_quantity(value):
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        return None
    if not number.is_finite() or not 0 < number < 10**12 or number.as_tuple().exponent < -6:
        return None
    return number


def quantity_text(value):
    return format(value.normalize(), "f") if value is not None else None


def lot_size(quantity):
    """Use comparable stock quantities, never the number of ordered packs."""
    if quantity is None:
        return "Unknown size"
    if quantity <= 1:
        return "Up to 1"
    for limit in (10, 100, 1000, 10000):
        if quantity <= limit:
            return f"Over {limit // 10:,} to {limit:,}"
    return "Over 10,000"


def day(value):
    if isinstance(value, datetime):
        # Required dates are plant dates, independent of the service host's time zone.
        return value.astimezone(PLANT_TIME).date() if value.tzinfo else None
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def days_between(start, end):
    if start and end and end >= start:
        return (end - start).days
    return None


def on_time(start, completion, due):
    if days_between(start, completion) is None or days_between(start, due) is None:
        return None
    return completion <= due


def _instant(value):
    try:
        instant = value if isinstance(value, datetime) else datetime.fromisoformat(value)
        if instant.tzinfo is not None:
            return instant.astimezone(UTC)
    except (TypeError, ValueError, OverflowError):
        pass
    return None


def _job_hours(job, start, finish):
    """Use the dispatch aggregates, preserving overlaps and unknowns without exposing employees."""

    def seconds(field):
        value = job.get(field)
        return value if type(value) is int and value >= 0 else None

    # Absolute instants preserve the real elapsed duration across daylight saving changes.
    # Open jobs have only the dispatch snapshot, never a live employee clock.
    elapsed = (finish - start).total_seconds() if finish else seconds("elapsed_seconds")
    active = seconds("active_seconds")
    labor = seconds("labor_seconds")
    if active is not None and ((elapsed is not None and active > elapsed) or (labor is not None and labor < active)):
        active = labor = None
    return tuple(value / 3600 if value is not None else None for value in (elapsed, active, labor))


def build_samples(jobs, now):
    """Score completed jobs by plant day, retaining all three independent measures of time."""
    today = day(now)
    jobs = tuple(jobs)
    counts = Counter(str(job.get("job_id") or "") for job in jobs)
    for job in jobs:
        reference = str(job.get("job_id") or "")
        start = _instant(job.get("released_at"))
        finish = _instant(job.get("completed_at"))
        due = day(job.get("required_on"))
        amount = decimal_quantity(job.get("quantity"))
        basis = LeadBasis(
            kind="make",
            part_number=str(job.get("part_number") or "").strip().upper(),
            supplier_id=None,
            site=None,
            unit=str(job.get("unit") or "").strip() or None,
            revision=str(job["revision"]) if job.get("revision") is not None else None,
            lot=lot_size(amount),
        )
        reasons = []
        if not reference or not basis.part_number:
            reasons.append("missing_identity")
        if counts[reference] > 1:
            reasons.append("duplicate")
        if amount is None:
            reasons.append("invalid_quantity")
        if not start:
            reasons.append("missing_start")
        if job.get("completed_at") is None:
            reasons.append("open")
        if (
            (job.get("completed_at") is not None and finish is None)
            or (start and start > now)
            or (finish and (finish > now or (start and finish < start)))
        ):
            reasons.append("invalid_dates")
        opened = day(start)
        complete = day(finish) if "invalid_dates" not in reasons else None
        hours = active = labor = None
        if start and "invalid_dates" not in reasons:
            hours, active, labor = _job_hours(job, start, finish)
        # Dispatch recomputes unfinished clocks on every read. The event version
        # advances on every recorded change, even when two events share a second.
        live = reasons == ["open"] and job.get("finished_at") is None and job.get("version") is not None
        yield Sample(
            basis,
            LeadObservation(
                source="job",
                reference=reference,
                released_at=start,
                completed_at=finish,
                start=opened,
                full_usable=complete,
                full_days=days_between(opened, complete),
                elapsed_hours=hours,
                active_hours=active,
                labor_hours=labor,
                quantity=quantity_text(amount),
                requested=due,
                # A job may have been released after it was already due.
                on_time=complete <= due if complete and due and not reasons else None,
                overdue=bool("open" in reasons and due and due < today),
                exclusions=tuple(reasons),
            ),
            live_version=str(job["version"]) if live else None,
        )


def source_line(row, today):
    """The retained buyer view knows the last receipt, not release or inspection events."""
    opened = day(row.get("order_date"))
    received = day(row.get("last_receipt"))
    elapsed = days_between(opened, received)
    outcome = row.get("outcome", "missing")
    if outcome == "excluded" or not row.get("part_number") or not row.get("supplier_id"):
        reason = "ambiguous"
    elif row.get("related_document"):
        # A related document might be a contract. It cannot prove a dated call-off.
        reason = "agreement"
    elif not row.get("unit") or not row.get("stock_unit"):
        reason = "unit"
    elif decimal_quantity(row.get("rejected")):
        reason = "returned"
    elif outcome in {"open", "open_overdue", "closed_short"}:
        reason = "incomplete"
    elif elapsed is None or not today or received > today:
        reason = "dates"
    elif decimal_quantity(row.get("ordered")) is None or decimal_quantity(row.get("ordered")) != decimal_quantity(
        row.get("received")
    ):
        reason = "incomplete"
    else:
        reason = "unproven"
    return LeadSourceLine(
        **{
            key: row.get(key)
            for key in (
                "po_number",
                "item_number",
                "part_number",
                "supplier_id",
                "supplier_name",
                "ordered",
                "received",
                "rejected",
                "unit",
                "stock_unit",
            )
        },
        order_date=opened,
        last_receipt=received,
        due_date=day(row.get("due_date")),
        elapsed_days=elapsed if reason == "unproven" else None,
        outcome=outcome,
        exclusion=reason,
    )


def assess(basis, observations, *, live_versions=None):
    """One vote per release line or job. Ties on a completion day have the same rank."""
    rows = sorted(
        observations,
        key=lambda row: (row.full_usable or row.start or date.min, row.reference, row.order_id or ""),
        reverse=True,
    )
    eligible = [row for row in rows if row.full_days is not None and not row.exclusions]
    values = [row.full_days for row in eligible]
    ranks = {d: i for i, d in enumerate(sorted({row.full_usable for row in eligible}), 1)}
    middle = median(values) if values else None
    lower = upper = None
    if len(values) >= 5:
        # Bound the influence of a single extreme completion even when MAD is zero.
        radius = max(2, 3 * median(abs(value - middle) for value in values))
        lower, upper = max(0, floor(middle - radius)), ceil(middle + radius)
    total_weight = raw = adjusted = flagged = 0
    for index, row in enumerate(rows):
        if row.exclusions or row.full_days is None:
            continue
        weight = ranks[row.full_usable]
        used = row.full_days if lower is None else min(upper, max(lower, row.full_days))
        total_weight += weight
        raw += weight * row.full_days
        adjusted += weight * used
        flagged += used != row.full_days
        rows[index] = row.model_copy(update={"weight": weight, "used_days": used})
    estimate = LeadEstimate(
        samples=len(values),
        excluded=len(rows) - len(values),
        overdue=sum(row.overdue for row in rows),
        scored=sum(row.on_time is not None for row in rows),
        on_time=sum(row.on_time is True for row in rows),
        flagged=flagged,
        lower=lower,
        upper=upper,
        oldest=min(ranks, default=None),
        newest=max(ranks, default=None),
        minimum=min(values, default=None),
        maximum=max(values, default=None),
        mean=sum(values) / len(values) if values else None,
        median=middle,
        raw_weighted=raw / total_weight if values else None,
        weighted=adjusted / total_weight if values else None,
        days=(adjusted + total_weight - 1) // total_weight if values else None,
    )
    # A publication compares every observation, including rows outside the visible page.
    digest = sha256(basis.model_dump_json().encode())
    digest.update(estimate.model_dump_json().encode())
    for item in rows:
        if live_versions and item.reference in live_versions:
            # Keep clock availability, dates, quantities and exclusions in the
            # comparison. Only the running values drift without a recorded event.
            digest.update(f"dispatch:{live_versions[item.reference]}:".encode())
            clocks = ("elapsed_hours", "active_hours", "labor_hours")
            item = item.model_copy(update={name: 0.0 for name in clocks if getattr(item, name) is not None})
        digest.update(item.model_dump_json().encode())
    return estimate, tuple(rows), digest.hexdigest()
