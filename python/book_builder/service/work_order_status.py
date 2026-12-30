"""Verify a sheet against its owned original, then project optional, current job evidence."""

from datetime import UTC, datetime
from decimal import Decimal, localcontext
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field

from book_builder.bridge_assertions import Actor
from book_builder.production_work_orders import packet_reference

from .api_contract import DocumentNotFound
from .individual_review import IndividualPreparationView
from .policy_values import Identity, Model
from .work_order_evidence import (
    ComponentNumber,
    DispatchSnapshot,
    JobRelease,
    MaterialEvidence,
    MaterialEvidenceLine,
    MaterialMovement,
    OperationActuals,
    OperationEvidence,
    PacketComponent,
    PacketIdentity,
    WorkOrderDispatch,
    WorkOrderPickLists,
)


class JobProgress(OperationActuals):
    observed_at: datetime
    remaining_good: str
    over_target: str


class MaterialBalance(Model):
    component_number: ComponentNumber
    uom: Identity
    required: str
    issued: str
    returned: str
    scrapped: str
    outstanding: str
    excess: str
    movements: Annotated[tuple[MaterialMovement, ...], Field(max_length=10000)]


class MaterialReadout(Model):
    observed_at: datetime
    lines: Annotated[tuple[MaterialBalance, ...], Field(max_length=10000)]


class PacketInspection(Model):
    reference: str
    packet: PacketIdentity
    components: Annotated[tuple[PacketComponent, ...], Field(max_length=10000)]
    state: Literal["unconnected", "unverified", "preparation_only", "verified"]
    observed_at: datetime | None = None
    valid_until: datetime | None = None
    release: JobRelease | None = None
    progress: JobProgress | None = None
    materials: MaterialReadout | None = None


def _amount(value: Decimal) -> str:
    return format(value.normalize(), "f") if value else "0"


def _progress(actuals: OperationEvidence | None, release: JobRelease, now) -> JobProgress | None:
    if (
        actuals is None
        or release.state == "correction_review"
        or not actuals.applies_to(release, now)
        or actuals.confirmed_at > actuals.observed_at
        or not any(step.operation_id == actuals.operation_id for step in release.operations)
    ):
        return None
    difference = Decimal(release.target) - Decimal(actuals.good)
    return JobProgress(
        **actuals.model_dump(include=set(OperationActuals.model_fields)),
        observed_at=actuals.observed_at,
        remaining_good=_amount(max(difference, Decimal(0))),
        over_target=_amount(max(-difference, Decimal(0))),
    )


def _balance(line: MaterialEvidenceLine, observed_at, seen) -> MaterialBalance:
    issues = {}
    withdrawn = {}
    returned = scrapped = Decimal(0)
    for movement in line.movements:
        if movement.movement_id in seen or movement.posted_at > observed_at:
            raise ValueError("Duplicate or unconfirmed movement")
        seen.add(movement.movement_id)
        if movement.kind == "issue":
            issues[movement.movement_id] = movement
    for movement in line.movements:
        if movement.kind == "issue":
            continue
        original = issues.get(movement.original_issue_id)
        if original is None or original.posted_at > movement.posted_at:
            raise ValueError("The original issue is unavailable")
        amount = Decimal(movement.quantity)
        total = withdrawn.get(original.movement_id, Decimal(0)) + amount
        if total > Decimal(original.quantity):
            raise ValueError("Returns and scrap exceed their original issue")
        withdrawn[original.movement_id] = total
        if movement.kind == "return":
            returned += amount
        else:
            scrapped += amount
    issued = sum((Decimal(row.quantity) for row in issues.values()), Decimal(0))
    outstanding = Decimal(line.required) - issued + returned + scrapped
    return MaterialBalance(
        component_number=line.component_number,
        uom=line.uom,
        required=line.required,
        issued=_amount(issued),
        returned=_amount(returned),
        scrapped=_amount(scrapped),
        outstanding=_amount(max(outstanding, Decimal(0))),
        excess=_amount(max(-outstanding, Decimal(0))),
        movements=line.movements,
    )


def _materials(ledger: MaterialEvidence, release: JobRelease, components, now) -> MaterialReadout | None:
    if not ledger.complete or not ledger.applies_to(release, now):
        return None
    if sum(len(line.movements) for line in ledger.lines) > 10000:
        return None
    seen, processed = set(), set()
    lines = []
    for line in ledger.lines:
        number = line.component_number
        if number > len(components) or number in processed:
            return None
        component = components[number - 1]
        if (line.item_number, line.part_number) != (component.item_number, component.part_number):
            return None
        if component.uom.strip() and component.uom.strip().upper() != line.uom.strip().upper():
            return None
        processed.add(number)
        lines.append(_balance(line, ledger.observed_at, seen))
    # A missing line stays unresolved. Only an explicit, complete line may show zero issues.
    return MaterialReadout(observed_at=ledger.observed_at, lines=tuple(lines)) if lines else None


# Fail closed at each optional boundary. A missing ledger must not erase a verified route.
_UNAVAILABLE = (OSError, ValueError, LookupError, TypeError, RuntimeError)


def inspect_packet(
    actor: Actor,
    instance_id: UUID,
    document_job_id: UUID,
    pdf,
    reviewed: IndividualPreparationView,
    packet_number: int,
    *,
    dispatch: WorkOrderDispatch | None,
    pick_lists: WorkOrderPickLists | None,
    now: datetime | None = None,
) -> PacketInspection:
    """Accept only previously validated, actor-owned document and preparation receipts."""
    if (
        pdf.preparation_id != reviewed.preparation_id
        or len(pdf.packets) != len(reviewed.packets)
        or not 1 <= packet_number <= len(pdf.packets)
    ):
        raise DocumentNotFound
    original = pdf.packets[packet_number - 1]
    prepared = reviewed.packets[packet_number - 1]
    if (original.part_number, original.qty) != (prepared.part_number, prepared.qty):
        raise DocumentNotFound
    packet = PacketIdentity(
        instance_id=str(instance_id),
        document_job_id=document_job_id.hex,
        preparation_id=pdf.preparation_id,
        packet_number=packet_number,
        artifact_sha256=original.artifact.sha256,
        part_number=original.part_number,
        revision=prepared.root.rev_level.strip(),
        quantity=original.qty,
    )
    with localcontext() as arithmetic:
        arithmetic.prec = 64
        components = tuple(
            PacketComponent(
                component_number=index,
                item_number=child.item_number,
                part_number=child.part_number,
                description=child.description,
                uom=child.uom,
                packet_required=_amount(Decimal(str(child.qty_required)) * original.qty),
            )
            for index, child in enumerate(prepared.root.children, 1)
        )
        status = _check_job(actor, packet, components, dispatch, pick_lists, now)
    return PacketInspection(
        reference=packet_reference(document_job_id, packet_number),
        packet=packet,
        components=components,
        **status,
    )


def _check_job(actor, packet, components, dispatch, pick_lists, now):
    if dispatch is None:
        return {"state": "unconnected"}
    unknown = {"state": "unverified"}
    try:
        snapshot = dispatch.read_dispatch(actor, packet)
        if not isinstance(snapshot, DispatchSnapshot) or snapshot.packet != packet:
            return unknown
        # model_copy and partially migrated adapters can bypass nested model validation.
        snapshot = DispatchSnapshot.model_validate(snapshot.model_dump())
        current = now or datetime.now(UTC)
        if not snapshot.observed_at <= current < snapshot.valid_until:
            return unknown
    except _UNAVAILABLE:
        return unknown
    verified = {"observed_at": snapshot.observed_at, "valid_until": snapshot.valid_until}
    release = snapshot.release
    if release is None:
        return {"state": "preparation_only", **verified} if snapshot.progress is None else unknown
    if not packet.revision or release.revision != packet.revision or release.part_number != packet.part_number:
        return unknown
    ledger = None
    if pick_lists is not None:
        try:
            ledger = pick_lists.read_materials(actor, packet, release)
        except _UNAVAILABLE:
            pass
    # Recheck the validity window after the second provider has returned.
    current = now or datetime.now(UTC)
    if not snapshot.observed_at <= current < snapshot.valid_until:
        return unknown
    try:
        progress = _progress(snapshot.progress, release, current)
        if progress is not None:
            verified["progress"] = progress
            verified["valid_until"] = min(verified["valid_until"], snapshot.progress.valid_until)
    except _UNAVAILABLE:
        pass
    if isinstance(ledger, MaterialEvidence):
        try:
            ledger = MaterialEvidence.model_validate(ledger.model_dump())
            materials = _materials(ledger, release, components, current)
            if materials is not None:
                verified["materials"] = materials
                verified["valid_until"] = min(verified["valid_until"], ledger.valid_until)
        except _UNAVAILABLE:
            pass
    return {"state": "verified", "release": release, **verified}
