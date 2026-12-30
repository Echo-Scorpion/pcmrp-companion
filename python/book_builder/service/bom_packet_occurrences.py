"""Walk the immutable assembly and component identities that Document Preparation retained."""

from dataclasses import dataclass
from datetime import date

from .bom_design_comparison import align_designs
from .bom_production_values import PacketLine


@dataclass(frozen=True, slots=True)
class PacketOccurrence:
    packet: int
    roots: tuple[str, ...]
    path: tuple[str, ...]
    positions: tuple[int, ...]
    sales_order: str
    need_by: str | None
    revision: str | None
    children: list | None


def _part(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Missing part identity")
    return value.strip().upper()


def _basis(packet, part):
    matching = [unit for unit in packet.get("units", []) if _part(unit["part_number"]) == part]
    if len(matching) != 1:
        return None, None
    facts = matching[0].get("bom_review") or {}
    if facts.get("part_number") != part:
        return None, None
    day = facts.get("need_by") if facts.get("demand_id") else None
    return facts.get("revision") or None, date.fromisoformat(day).isoformat() if day else None


def _roots(capture):
    if capture["kind"] == "individual_work_order":
        for index, packet in enumerate(capture["packets"], 1):
            parent = _part(packet["part_number"])
            node = packet["root"]
            yield PacketOccurrence(
                index, (parent,), (parent,), (), "", None, node["rev_level"].strip() or None, node["children"]
            )
        return
    for index, packet in capture["packets"]:
        roots = tuple(_part(n) for n in packet["part_numbers"])
        tree = packet["tree"]
        order = packet.get("sales_order") or ""
        expanded = (packet.get("cover_options") or [None])[-1] == "root_expanded"
        if expanded and (
            len(roots) != len(tree) or any(_part(n["part_number"]) != r for n, r in zip(tree, roots, strict=True))
        ):
            raise ValueError("Root order differs from retained packet")
        for i, root in enumerate(roots):
            revision, need = _basis(packet, root)
            if expanded:
                native = (tree[i].get("rev_level") or "").strip()
                if native and revision and revision != native:
                    raise ValueError("Root revision differs from retained packet")
                revision = native or revision
                children = tree[i]["children"]
            else:
                # Never divide a legacy combined tree between units by guesswork.
                children = tree if len(roots) == 1 else None
            yield PacketOccurrence(
                index, roots, (root,), () if len(roots) == 1 else (i + 1,), order, need, revision, children
            )
        if len(roots) > 1 and not expanded:
            # Keep component matches visible, without claiming a particular unit or need date.
            yield PacketOccurrence(index, roots, (), (), order, None, None, tree)


def occurrences(capture, target):
    for root in _roots(capture):
        stack = [root]
        while stack:
            at = stack.pop()
            if at.path and at.path[-1] == target:
                yield at
            if len(at.positions) > 256:
                raise ValueError("Packet depth exceeds review limit")
            for i, node in reversed(list(enumerate(at.children or [], 1))):
                child = _part(node["part_number"])
                stack.append(
                    PacketOccurrence(
                        at.packet,
                        at.roots,
                        (*at.path, child),
                        (*at.positions, i),
                        at.sales_order,
                        at.need_by,
                        (node.get("rev_level") or "").strip() or None,
                        node["children"] or None,
                    )
                )


def _direct(lines):
    for i, line in enumerate(lines):
        # Packet positions identify the original evidence. They cannot establish
        # continuity of an occurrence across different production revisions.
        yield line | dict(occurrence_path=(str(i),), effective_from=None, effective_to=None, extended=line["quantity"])


def compare_instructions(children, correction):
    if children is None:
        return []
    captured = [
        dict(
            part_number=_part(n["part_number"]),
            item_number=n["item_number"],
            quantity=n["qty_per"],
            reference=n["refdesmemo"],
            unit=(n.get("uom") or "").strip(),
        )
        for n in children
    ]

    def public(row):
        return {k: row[k] for k in PacketLine.model_fields} if row else None

    changes = []
    for pair in align_designs(list(_direct(captured)), list(_direct(correction)), "part", same_root=False):
        if pair["change"] == "unchanged":
            continue
        changes.append(
            dict(
                change=pair["change"],
                reason=pair["reason"],
                fields=[f for f in pair["fields"] if f in PacketLine.model_fields],
                before=public(pair["before"]),
                after=public(pair["after"]),
            )
        )
    return changes
