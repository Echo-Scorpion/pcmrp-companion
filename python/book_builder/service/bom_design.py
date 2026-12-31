"""Independently numbered Engineering designs, before their first approved native release."""

import json
from collections import ChainMap

from pydantic import Field

from .bom_active import ACTIVE_BOMS, ACTIVE_DESIGN_EVENT, REVISION_LINEAGE, saved_through
from .bom_compare import raw
from .bom_editor import _digest
from .bom_items import proposal_lines
from .bom_routing import historical_slots, slots
from .bom_values import ComponentRequest, RoutingEdit
from .bom_workspace_values import CandidateLines


class DesignSource:
    """Extend only Engineering's view of inventory with its unreleased parent identities."""

    def __init__(self, reader, parts, categories):
        self.base = reader
        self.design_numbers = parts.keys()
        self.parts = ChainMap(parts, reader.parts)
        self.categories = ChainMap(categories, reader.categories)

    @property
    def possible_categories(self):
        return self.base.possible_categories.union(self.categories.maps[0].values())

    def __getattr__(self, attribute):
        return getattr(self.base, attribute)

    def get_part(self, number):
        return self.parts.maps[0].get(number) or self.base.get_part(number)

    def get_parts_batch(self, numbers):
        return {n: self.parts[n] for n in numbers if self.parts.get(n)}

    def stock_units(self, numbers):
        return self.base.stock_units(numbers) | {
            n: self.parts.maps[0][n]["UOM"] for n in numbers if n in self.parts.maps[0]
        }


def submitted_design_header(header, saved):
    """For a new part, release the master identity proposed in this immutable snapshot."""
    if header.get("new_design"):
        source = saved["source"]
        return header | {"description": source["description"], "unit": source["unit"]}
    return header


def with_design_parts(reader, db):
    base = getattr(reader, "base", reader)
    records = db.execute(
        "SELECT DISTINCT ON(parent_part_number) parent_part_number,details->>'description' AS description,"
        "details->>'unit' AS unit,details->>'category' AS category,details->>'basis' AS basis "
        "FROM companion_service.bom_workspace_events e WHERE action IN ('duplicate','describe_design','create_bom') "
        f"AND {ACTIVE_DESIGN_EVENT} "
        "ORDER BY parent_part_number,revision DESC"
    )
    parts, categories = {}, {}
    for r in records:
        n = r["parent_part_number"]
        if n in base.parts:
            continue
        parts[n] = dict(
            PARTNO=n,
            DESCRIPT=r["description"],
            REV_LEVEL="",
            UOM=r["unit"],
            PART_ASSY="A",
            new_design=True,
            design_basis=r["basis"],
        )
        categories[n] = r["category"]
    return DesignSource(base, parts, categories) if parts else base


def source_template(db, reader, header, source, rows):
    """Save the native columns the editor doesn't display, matched to their exact occurrences."""
    from .bom_release_file import _native_records, native_bom_rows

    fields, records = _native_records(reader, header["parent_part_number"])
    if "KEYID" not in fields:
        # Portable snapshots from older pc/MRP exports can be edited; native release
        # independently requires the full qualified VFP schema.
        return {}
    if header.get("new_design"):
        return copy_metadata(db, header["parent_part_number"], rows)
    design = native_bom_rows(
        header["parent_part_number"],
        header["description"],
        rows,
        source,
        records,
        reader.get_parts_batch({v["part_number"] for v in rows}),
        fields,
    )
    from .bom_release_file import AUX_FIELDS

    return {
        line["line_id"]: {k: values.get(k) or "" for k in AUX_FIELDS} | {"part_number": line["part_number"]}
        for line, values in zip(rows, design.proposed, strict=True)
    }


def copy_metadata(db, parent, rows):
    record = db.execute(
        "SELECT details->'native_occurrences' AS occurrences FROM companion_service.bom_workspace_events e "
        f"WHERE parent_part_number=%s AND action='duplicate' AND {ACTIVE_DESIGN_EVENT} ORDER BY revision DESC LIMIT 1",
        (parent,),
    ).fetchone()
    known = (record or {}).get("occurrences") or {}
    return {line["line_id"]: known[line["line_id"]] for line in rows if line["line_id"] in known}


def design_rows(db, header, lines, design):
    """Reapply copied native fields without inheriting the old parent's keys or description."""
    if not header.get("new_design"):
        return design
    from .bom_release_file import AUX_FIELDS

    meta = copy_metadata(db, header["parent_part_number"], lines)
    for line, values in zip(lines, design.proposed, strict=True):
        original = meta.get(line["line_id"])
        if original:
            for k in AUX_FIELDS:
                if k != "PARTDESC" or original["part_number"] == line["part_number"]:
                    values[k] = original[k]
    return design


def change_design(db, reader, actor, q):
    from uuid import uuid4

    from .bom_editor import ServiceBomEditor
    from .bom_release_file import InvalidItemNumber, Unrepresentable
    from .bom_workspace import check_basis, event, receipt, reject, structure

    header, source, current = structure(reader, db, q.parent_part_number)
    check_basis(header, current, q)
    if q.source_revision != header["source_revision"]:
        reject()
    description = q.description.strip()
    try:
        if not description or any(ord(c) < 32 for c in description) or len(description.encode("cp1252")) > 90:
            raise ValueError()
    except (ValueError, UnicodeError):
        reject(400, "invalid_design_identity")

    rows = proposal_lines(current, reader.numeric_items) if current else header["source_lines"]
    routing = (
        historical_slots(db, q.parent_part_number, q.source_revision, current)
        if current
        else slots(header["source_routing"])
    )
    comment = current["header_comment"] or "" if current else header["source_comment"]
    if q.action == "duplicate":
        from .assembly_copy_workspace import number_conflicts_for_bom
        from .part_ecn import check_category

        dest = q.new_part_number
        if q.part_type is not None:
            check_category(db, reader, actor, None, {"part_type": q.part_type})
        if number_conflicts_for_bom(db, reader, [dest]):
            reject(409, "bom_number_exists")
        if not rows or current and current["source_fingerprint"] != header["source_fingerprint"]:
            reject()
        if header["source_routing"]["state"] == "ambiguous":
            reject(409, "bom_native_group_ambiguous")
        start_revision = saved_through(db, dest, "") + 1
        basis = _digest(
            ["new-design", dest, q.parent_part_number, q.source_fingerprint, q.expected_revision, start_revision]
        )
        try:
            metadata = source_template(db, reader, header, source, rows)
        except InvalidItemNumber:
            reject(400, "bom_invalid_item_numbers")
        except (OSError, UnicodeError, Unrepresentable) as exc:
            from .bom_workspace import BomProblem

            raise BomProblem(409, "bom_native_export_unsupported") from exc
        details = dict(
            reason=f"Duplicated {q.parent_part_number} as an independent design",
            description=description,
            unit=header["unit"],
            category=header["part_category"] if q.part_type is None else q.part_type,
            assigned_type=q.part_type or "",
            basis=basis,
            from_part=q.parent_part_number,
            from_source_revision=q.source_revision,
            from_revision=q.expected_revision,
            from_fingerprint=q.source_fingerprint,
            line_id="",
            variant=dest,
            native_occurrences=metadata,
        )
        event(db, actor, dest, "", start_revision, "duplicate", "preliminary", details)
        reader = with_design_parts(reader, db)
        target, _, previous = structure(reader, db, dest)
    else:
        dest = q.parent_part_number
        if not header.get("new_design") or not current:
            reject(409, "invalid_bom_transition")
        details = dict(
            description=description,
            unit=header["unit"],
            category=header["part_category"],
            basis=header["source_fingerprint"],
            reason="Edited new assembly description",
        )
        event(db, actor, dest, "", saved_through(db, dest, "") + 1, "describe_design", "preliminary", details)
        target, previous = header | {"description": description}, current

    fields = dict(
        parent_part_number=dest,
        source_fingerprint=target["source_fingerprint"],
        expected_revision=(previous or {}).get("revision", 0),
        lines=[raw(r) for r in rows],
        header_comment=comment,
    )
    links = {row["part_number"]: row["component_request"] for row in rows if row.get("component_request")}
    if links:
        fields["component_requests"] = links
    if (
        routing is not None
        and target["source_routing"]["state"] == "available"
        and (
            q.action == "duplicate"
            and (any(routing) or header["source_routing"]["records"])
            or q.action == "describe_design"
            and current
            and routing != slots(target["source_routing"])
        )
    ):
        fields["routing_edit"] = dict(expected_fingerprint=target["source_routing"]["fingerprint"], slots=routing)
    candidate = DesignLines.model_validate_json(json.dumps(fields))
    status, result = ServiceBomEditor._append(
        db, reader, actor, uuid4(), _digest(fields), candidate, target, [], previous
    )
    if status != 200:
        reject(status, result["error"])
    from .bom_revision_history import RevisionLabels

    return receipt(
        q.action,
        "preliminary",
        [dest],
        revision=result["revision"],
        revision_label=RevisionLabels(db, [dest]).current(dest, target["source_revision"], result["revision"]),
    )


class DesignLines(CandidateLines):
    routing_edit: RoutingEdit | None = None
    component_requests: dict[str, ComponentRequest] = Field(default_factory=dict)


def create_design(db, reader, actor, q):
    """Reserve an entirely new assembly and start its first empty Preliminary."""
    from uuid import uuid4

    from .bom_editor import ServiceBomEditor
    from .bom_revision_history import RevisionLabels
    from .bom_workspace import event, receipt, reject, structure
    from .part_ecn import check_available_number, check_category, latest_part_ecn, source_master, validate_text

    dest = validate_text(q.new_part_number, 31, True)
    current, fingerprint = source_master(reader, dest)
    if q.existing_source_fingerprint is not None:
        if not current or fingerprint != q.existing_source_fingerprint:
            reject()
        if current["description"] != q.description or current["unit"] != q.unit:
            reject(409, "stale_bom")
        if (
            reader.parents_with_components([dest])
            or db.execute(f"SELECT 1 FROM {ACTIVE_BOMS} WHERE parent_part_number=%s LIMIT 1", (dest,)).fetchone()
        ):
            reject(409, "bom_number_exists")
        part_ecn = latest_part_ecn(db, dest)
        if part_ecn and part_ecn["status"] in ("submitted", "approved"):
            reject(409, "invalid_bom_transition")
        category = q.part_type or current["part_type"]
        check_category(db, reader, actor, current, {"part_type": category})
        designs = reader
        target, _, _ = structure(designs, db, dest)
        event(
            db,
            actor,
            dest,
            target["source_revision"],
            saved_through(db, dest, target["source_revision"]) + 1,
            "create_first_bom",
            "preliminary",
            dict(
                before=current,
                fingerprint=fingerprint,
                assigned_type=category if category != current["part_type"] else "",
                reason="Started the first BOM for an inventory part",
            ),
        )
    else:
        description = validate_text(q.description, 90, True)
        unit = validate_text(q.unit, 6, True)
        check_available_number(db, reader, dest)
        check_category(db, reader, actor, None, {"part_type": q.part_type})
        start_revision = saved_through(db, dest, "") + 1
        details = dict(
            description=description,
            unit=unit,
            category=q.part_type,
            assigned_type=q.part_type,
            basis=_digest(["new-assembly", dest, start_revision]),
            reason="Created a new assembly BOM",
        )
        event(db, actor, dest, "", start_revision, "create_bom", "preliminary", details)
        designs = with_design_parts(reader, db)
        target, _, _ = structure(designs, db, dest)
    candidate = DesignLines(
        parent_part_number=dest, source_fingerprint=target["source_fingerprint"], expected_revision=0, lines=()
    )
    status, result = ServiceBomEditor._append(
        db, designs, actor, uuid4(), _digest(candidate.model_dump()), candidate, target, [], None
    )
    if status != 200:
        reject(status, result["error"])
    revision = result["revision"]
    return receipt(
        q.action,
        "preliminary",
        [dest],
        revision=revision,
        revision_label=RevisionLabels(db, [dest]).current(dest, target["source_revision"], revision),
    )


def assigned_design_type(db, number):
    row = db.execute(
        "SELECT details->>'assigned_type' AS name FROM companion_service.bom_workspace_events e "
        "WHERE parent_part_number=%s AND action IN ('create_bom','duplicate') "
        f"AND {ACTIVE_DESIGN_EVENT} ORDER BY revision DESC LIMIT 1",
        (number,),
    ).fetchone()
    return row["name"] if row else None


def first_bom_intent(db, number, series, version):
    """The precise master reviewed for the first structural release, never a later BOM edit."""
    if not version:
        return None
    row = db.execute(
        f"""WITH RECURSIVE candidates AS (
               SELECT revision,details FROM companion_service.bom_workspace_events
                WHERE parent_part_number=%(part)s AND source_revision=%(series)s
                  AND action='create_first_bom' AND revision<=%(revision)s
                  AND NOT EXISTS (
                      SELECT 1 FROM companion_service.bom_workspace_events v
                       WHERE v.parent_part_number=%(part)s AND v.source_revision=%(series)s
                         AND v.action='verify' AND v.revision<%(revision)s
                  )
           ), {REVISION_LINEAGE}
           SELECT details FROM candidates JOIN lineage USING (revision)
            ORDER BY revision DESC LIMIT 1""",
        {"part": number, "series": series, "revision": version},
    ).fetchone()
    return row["details"] if row else None
