"""Compare the public, document-relevant decisions of two retained reviews."""

from collections import Counter
from decimal import Decimal
from hashlib import sha256
from typing import Annotated, Literal

from pydantic import Field

from book_builder.document_drawing import print_part
from book_builder.drawing_capture import DrawingCapture

from .book_inspection import (
    PAGE_SIZE,
    checklist_source,
    packet_sections,
    packet_tree,
    page,
    route_label,
    type_choices,
)
from .policy_values import Model
from .report_results import ResultIdentity


class BookChange(Model):
    unit: str
    packet: int
    route: tuple[str, ...]
    aspect: Literal[
        "packet", "section", "work_order", "revision", "checklist", "drawing", "component", "quantity", "unknown"
    ]
    label: str
    previous: str | None
    current: str | None


class BookChanges(Model):
    kind: Literal["changes"]
    compare_to: ResultIdentity
    total: int
    changed_packets: int
    unchanged_packets: int
    unknown_packets: int
    drawings: int
    quantities: int
    rows: Annotated[tuple[BookChange, ...], Field(max_length=PAGE_SIZE)]


def _packet_index(capture):
    # A kit or part order is one combined packet per Sales Order. An aerial or
    # decal is identified by its own unit, even when another was inserted first.
    index = {}
    seen = Counter()
    for number, packet in capture["packets"]:
        key = (packet["packet_type"], packet["sales_order"], None if packet["combined"] else packet["part_numbers"][0])
        seen[key] += 1
        index[key, seen[key]] = (number, packet)
    return index


def _occurrences(tree, parent=()):
    seen = Counter()
    for node in tree:
        label = route_label(node)
        seen[label] += 1
        suffix = f" (occurrence {seen[label]})" if seen[label] > 1 else ""
        route = (*parent, label + suffix)
        yield route, node
        yield from _occurrences(node.children, route)


def _quantity(value):
    # The default :g format silently rounds decimal inputs to six places.
    text = format(Decimal(str(value)), "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def _numbers(node):
    net = node.exact_net_needed if node.exact_net_needed is not None else node.net_needed
    values = f"{_quantity(node.qty_per)} per · {_quantity(node.qty_required)} required · {_quantity(net)} net"
    if node.work_order_total is not None:
        values += f" · {_quantity(node.work_order_total)} on Work Order"
    return values


def _root_revisions(packet):
    # Flat aerial trees begin at the children. The root's revision belongs to
    # its captured unit, even when a combined packet contains several roots.
    revisions = {}
    for unit in packet.get("units") or ():
        part = unit["part_number"].strip().upper()
        review = unit.get("bom_review") or {}
        revision = review.get("revision")
        if part in revisions or review.get("part_number") != part or not isinstance(revision, str):
            revisions[part] = None
        else:
            revisions[part] = revision.strip() or None
    for root in packet["part_numbers"]:
        yield root, revisions.get(root.strip().upper())


def _comparison_lines(lines):
    # These attributes do not affect Work Order selection. Keep absent evidence
    # distinct from a captured blank, without changing replay or the original.
    return [
        {
            "uom": None,
            "rev_level": None,
            "refdesmemo": None,
            "comment": None,
            **line,
            "children": _comparison_lines(line["children"]),
        }
        for line in lines
    ]


def _note_identity(text):
    # Free-text instructions can contain private details. Only compare their
    # content identity, just as we do for retained drawing files.
    if text is None:
        return None
    text = text.strip()
    return sha256(text.encode("utf-8")).hexdigest() if text else "None"


class _Review:
    def __init__(self, capture):
        self.capture = capture
        self.types = type_choices(capture)
        self.forced = {part.strip().upper() for part in capture["request"]["forced_work_order_part_numbers"]}
        self.drawings = DrawingCapture.from_prepared(capture["drawings"])
        self.digests = {row["path"]: row["artifact"]["sha256"] for row in self.drawings.manifest["files"]}

    def _drawings(self, facts, route, node):
        try:
            [selected] = self.drawings.resolve_many([print_part(node)])
        except KeyError:
            facts[route, "drawing", "Drawing selection"] = None
            return
        if selected.exclusion:
            facts[route, "drawing", "Drawing selection"] = "Excluded"
        if selected.problems or not (selected.files or selected.exclusion):
            facts[route, "drawing", "Drawing availability"] = "Missing at review"
        for number, path in enumerate(selected.files, start=1):
            # The original path is never part of the public identity or the comparison.
            facts[route, "drawing", f"Drawing {number} · SHA-256"] = self.digests.get(path)

    def facts(self, packet):
        sections = packet_sections(packet)
        types = self.types["work_orders"]
        facts = {
            ((), "packet", "Units"): ", ".join(packet["part_numbers"]),
            ((), "section", "Work Order types"): ", ".join(types) or "None",
        }
        for root, revision in _root_revisions(packet):
            facts[(root,), "revision", "Root BOM revision"] = revision
        for section in sections:
            facts[(), "section", section.replace("_", " ").capitalize()] = "Included"
        if "shipout" in sections:
            enabled = self.types["shipout_types"]
            facts[(), "section", "Shipout types"] = (
                "By description" if enabled is None else ", ".join(enabled) or "None"
            )
        if "checklist" in sections:
            for info in packet["infos"]:
                route = (info["part_number"],)
                source = checklist_source(self.capture, info["model_prefix"])
                facts[route, "checklist", "Checklist family"] = info["model_prefix"] or None
                facts[route, "checklist", "Checklist · SHA-256"] = source["sha256"] if source else None
                if source:
                    facts[route, "checklist", "Checklist name"] = source["name"]
                    if source["audit_sha256"]:
                        facts[route, "checklist", "Audit · SHA-256"] = source["audit_sha256"]
        tree, orders = packet_tree({"tree": _comparison_lines(packet["tree"])}, types, self.forced)
        for route, node in _occurrences(tree):
            facts[route, "component", "Part type"] = node.ticket_type
            facts[route, "quantity", "Quantity"] = _numbers(node)
            facts[route, "quantity", "Unit of measure"] = node.uom if node.uom != "" else "Blank"
            facts[route, "revision", "Part revision"] = node.rev_level if node.rev_level != "" else "Blank"
            facts[route, "component", "BOM instructions · SHA-256"] = _note_identity(node.refdesmemo)
            facts[route, "component", "Part comments · SHA-256"] = _note_identity(node.comment)
            order = orders.get(id(node))
            forced = node.part_number.strip().upper() in self.forced
            if order:
                reason = "needed" if node.net_needed > 0 else "forced"
                if forced and node.net_needed > 0:
                    reason = "needed and also forced"
                facts[route, "work_order", "Work Order"] = f"{order} · {reason}"
                self._drawings(facts, route, node)
            elif forced:
                facts[route, "work_order", "Force WO"] = "Excluded"
        return facts


def compare_books(previous, current, offset):
    before, after = _Review(previous), _Review(current)
    old, new = _packet_index(previous), _packet_index(current)
    rows = []
    counts = Counter()
    for key in dict.fromkeys((*old, *new)):
        number, packet = old[key] if key in old else new[key]
        unit = ", ".join(packet["part_numbers"])
        if key not in old or key not in new:
            rows.append({
                "unit": unit, "packet": number, "route": (), "aspect": "packet", "label": "Book packet",
                "previous": "Included" if key in old else None, "current": "Included" if key in new else None,
            })
            counts["changed"] += 1
            continue
        left, right = before.facts(packet), after.facts(new[key][1])
        status = "unchanged"
        for field in dict.fromkeys((*left, *right)):
            route, aspect, label = field
            prior, latest = left.get(field), right.get(field)
            if (field in left and prior is None) or (field in right and latest is None):
                aspect = "unknown"
                status = "unknown"
            elif prior == latest:
                continue
            elif status != "unknown":
                status = "changed"
            rows.append({
                "unit": unit, "packet": number, "route": route, "aspect": aspect, "label": label,
                "previous": prior, "current": latest,
            })
        counts[status] += 1
    return {
        "kind": "changes",
        "compare_to": current["view"]["preparation_id"],
        "total": len(rows),
        "changed_packets": counts["changed"],
        "unchanged_packets": counts["unchanged"],
        "unknown_packets": counts["unknown"],
        "drawings": sum(row["aspect"] == "drawing" for row in rows),
        "quantities": sum(row["aspect"] == "quantity" for row in rows),
        "rows": page(rows, offset),
    }
