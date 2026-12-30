"""Capture a single-level Work Order from the service's retained, read-only source."""

from collections import Counter
from decimal import Decimal, localcontext

from pcmrp.source_dates import bom_line_effective, parse_source_date

from .bom_editor import source_structure
from .bom_routing import slots
from .dispatch_values import (
    DispatchComponent,
    DispatchConflict,
    DispatchDemand,
    DispatchSelection,
    DispatchSource,
    decimal_text,
    fingerprint,
)


def _order_part(line):
    return str(line.get("SONO") or "").strip(), str(line.get("PARTNO") or "").strip().upper()


def source_options(reader, origin):
    """Keep Planning's occurrence number for selection within this retained capture only."""
    if origin == "assembly":
        for number in reader.assembly_order:
            if reader.parents_with_components([number]):
                yield DispatchDemand(
                    demand_id=None,
                    sales_order=None,
                    requested_on=None,
                    serial=None,
                    part_number=number,
                    description=reader.get_part(number).get("DESCRIPT") or "",
                    quantity=None,
                )
        return

    lines = tuple(reader.open_sales_orders())
    siblings = Counter((order.upper(), number) for order, number in map(_order_part, lines))
    occurrences = Counter()
    for line in lines:
        order, number = _order_part(line)
        ordered = Decimal(str(line.get("QTYORD") or 0))
        shipped = Decimal(str(line.get("QTYFILL") or 0))
        remaining = ordered - shipped
        if not order or not number or remaining <= 0:
            continue
        occurrences[order, number] += 1
        part = reader.parts.get(number)
        if not part or part["PART_ASSY"] != "A" or not reader.parents_with_components([number]):
            continue
        # The retained projection has no stable native line ID. Never mint a
        # cross-generation key from a repeated order/part or its open ordinal.
        identity = [
            order,
            number,
            *(str(line.get(key) or "").strip() for key in ("SERIAL", "ACCOUNTNO", "ORDERDATE", "CUSTPONO")),
        ]
        yield DispatchDemand(
            demand_id=f"demand:{order}:{number}:{occurrences[order, number]}",
            line_key=fingerprint(identity) if siblings[order.upper(), number] == 1 else None,
            ordered=decimal_text(ordered),
            shipped=decimal_text(shipped),
            sales_order=order,
            part_number=number,
            description=part.get("DESCRIPT") or "",
            quantity=decimal_text(remaining),
            serial=str(line.get("SERIAL") or "").strip() or None,
            requested_on=parse_source_date(line.get("DATEREQ")),
        )


def _demand(reader, selection, parent):
    if selection.demand_id:
        for line in source_options(reader, "order"):
            if line.demand_id == selection.demand_id and line.part_number == selection.part_number:
                if Decimal(line.shipped) < 0:
                    raise DispatchConflict("dispatch_reconcile")
                if Decimal(selection.quantity) <= Decimal(line.quantity):
                    return line
        raise DispatchConflict("dispatch_demand")
    reference = selection.reference.strip()
    return DispatchDemand(
        demand_id="manual:" + fingerprint([selection.part_number, reference.casefold()]),
        reference=reference,
        part_number=selection.part_number,
        description=parent.get("DESCRIPT") or "",
        sales_order=None,
        requested_on=None,
        serial=None,
        quantity=selection.quantity,
    )


def _effective(line, build_on):
    start, end = line.effective_from, line.effective_to
    first, last = parse_source_date(start), parse_source_date(end)
    if (start and not first) or (end and not last) or (first and last and first > last):
        raise DispatchConflict("dispatch_bom")
    return bom_line_effective(start, end, build_on)


def capture_source(reader, selection: DispatchSelection, captured_at: str) -> DispatchSource:
    """Build from native occurrences, never from a client component list or an unreleased draft."""
    number = selection.part_number
    parent = reader.parts.get(number)
    if not parent or parent["PART_ASSY"] != "A":
        raise DispatchConflict("dispatch_bom")
    demand = _demand(reader, selection, parent)
    header, occurrences = source_structure(reader, number)
    lines = [line for line in occurrences if _effective(line, selection.build_on)]
    if not lines or header["source_routing"]["state"] == "ambiguous":
        raise DispatchConflict("dispatch_bom")
    parts = {number} | {line.part_number for line in lines}
    units = reader.stock_units(sorted(parts))
    if set(units) != parts:
        raise DispatchConflict("dispatch_units")
    components = []
    for line in lines:
        component = reader.parts.get(line.part_number)
        if not component or line.part_number == number or line.quantity <= 0:
            raise DispatchConflict("dispatch_bom")
        # SQLite preserves the source's projected numeric value. Convert once,
        # then keep the unrounded stock-unit product as decimal text throughout.
        per = Decimal(str(line.quantity))
        with localcontext() as arithmetic:
            arithmetic.prec = 48
            total = per * Decimal(selection.quantity)
        components.append(
            DispatchComponent(
                line_id=line.line_id,
                item_number=line.item_number,
                part_number=line.part_number,
                description=component.get("DESCRIPT") or "",
                per_assembly=decimal_text(per),
                quantity=decimal_text(total),
                unit=units[line.part_number],
                instruction=line.reference,
                effective_from=line.effective_from,
                effective_to=line.effective_to,
            )
        )
    comments = slots(header["source_routing"])
    result = DispatchSource(
        generation_id=selection.generation_id,
        captured_at=captured_at,
        policy_revision=selection.policy_revision,
        demand=demand,
        part_number=number,
        description=header["description"],
        revision=header["source_revision"],
        build_on=selection.build_on,
        required_on=selection.required_on,
        quantity=selection.quantity,
        unit=units[number],
        bom_fingerprint=header["source_fingerprint"],
        components=tuple(components),
        native_comments=tuple(comments) if comments is not None else None,
    )
    # Keep headroom for the routing, history and wire envelope in the service's 17 MiB limit.
    if len(result.model_dump_json().encode()) > 8 * 1024 * 1024:
        raise DispatchConflict("dispatch_bom")
    return result


def link_packet(reports, actor, packet_id, source):
    """Link only the caller's verified Individual PDF for the same build and direct requirements."""
    from uuid import UUID

    from .dispatch_values import DispatchPacket

    if not packet_id:
        return source
    if reports is None:
        raise DispatchConflict("dispatch_packet")
    try:
        key = UUID(hex=packet_id)
        job = reports.read(actor, key, document_kind="individual")
        if (
            job.operation != "generate"
            or job.state != "completed"
            or job.generation_id != source.generation_id
            or str(job.policy_revision) != source.policy_revision
            or job.business_date != source.build_on
        ):
            raise DispatchConflict("dispatch_packet")
        generated = reports.result(actor, key)
        prepared = reports.individual_reviewed(actor, UUID(hex=generated["preparation_id"]))
        packet = next(p for p in generated["packets"] if p["part_number"] == source.part_number)
        original = next(p for p in prepared["packets"] if p["part_number"] == source.part_number)
    except (KeyError, StopIteration) as error:
        raise DispatchConflict("dispatch_packet") from error
    root = original["root"]
    requirements = Counter((row["part_number"], Decimal(str(row["qty_per"]))) for row in root["children"])
    expected = Counter((row.part_number, Decimal(row.per_assembly)) for row in source.components)
    if (
        Decimal(source.quantity) != packet["qty"]
        or original["qty"] != packet["qty"]
        or root["rev_level"] != source.revision
        or requirements != expected
    ):
        raise DispatchConflict("dispatch_packet")
    artifact = packet["artifact"]
    link = DispatchPacket(
        job_id=packet_id,
        preparation_id=generated["preparation_id"],
        artifact_id=artifact["artifact_id"],
        sha256=artifact["sha256"],
        page_count=artifact["page_count"],
    )
    return source.model_copy(update={"packet": link})
