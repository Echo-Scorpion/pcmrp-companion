"""Translate an immutable assembly-copy approval into one practice-only native command."""

import json
from uuid import UUID, uuid5

from .assembly_copy import copy_identity, replacement_sources
from .bom_direct_release import _row
from .bom_editor import _digest
from .bom_release_file import _raw_lines, native_bom_rows
from .bom_workspace import BomProblem, reject

# Include the source master identities and native rows, not just their visible
# columns. A reclassified component, alternate, placement or note can change
# even while the employee still has the same review open.
MAX_PLAN_BYTES = 3_500_000


def _identity(reader, number):
    identity = copy_identity(reader, number)
    if not identity or number in reader.normalized_master_units:
        reject(409, "bom_native_export_unsupported")
    return identity


def _native_lines(source, lines, records, fields):
    masters = {line["part_number"]: dict(DESCRIPT=line["description"], PART_ASSY=line["part_kind"]) for line in lines}
    return native_bom_rows(
        source["part_number"],
        source["description"],
        lines,
        _raw_lines(source["lines"]),
        records,
        masters,
        fields,
    )


def _new_design(operation, branch, source, records, fields):
    number = branch["new_part_number"]
    # Older finished assemblies can have an explicitly blank stock unit.
    # Preserve the approved spelling, including empty, without guessing EA.
    if not isinstance(branch["unit"], str) or branch["unit"] != source["unit"] or not branch["lines"]:
        reject(409, "bom_native_export_unsupported")
    design = _native_lines(source, branch["lines"], records, fields)
    copied = [
        _row(fields, row | {"BOMNO": number, "BOMDESCRI": branch["description"], "KEYID": ""})
        for row in design.proposed
    ]
    return dict(
        parent=number,
        branch_id=str(uuid5(operation, number)),
        source=source["part_number"],
        expected=dict(kind="A", revision="", rows=[], header=None),
        new_master=dict(description=branch["description"], unit=branch["unit"]),
        desired=dict(rows=copied, header=source["comments"] or None),
    )


def _payload(reader, record, operation, target):
    reader = getattr(reader, "base", reader)
    summary, plan = record["summary"], record["plan"]
    sources = {a["part_number"]: a for a in plan["source"]["assemblies"]}
    for additional in replacement_sources(reader, plan):
        sources.update((a["part_number"], a) for a in additional["assemblies"])
    fields, groups = reader.copy_records(sources)
    if "KEYID" not in fields:
        reject(409, "bom_native_export_unsupported")
    copied = set(record["numbers"])
    parts = set(sources)
    originals = []
    for number, source in sorted(sources.items()):
        if source["comments"] is None:
            reject(409, "bom_native_export_unsupported")
        design = _native_lines(source, source["lines"], groups[number], fields)
        parts.update(line["part_number"] for line in source["lines"])
        originals.append(
            dict(
                number=number,
                rows=[_row(fields, row) for row in design.originals],
                header=source["comments"] or None,
            )
        )
    branches = []
    for branch in plan["branches"]:
        original = branch["source_part_number"]
        parts.update(line["part_number"] for line in branch["lines"] if line["part_number"] not in copied)
        branches.append(_new_design(operation, branch, sources[original], groups[original], fields))
    if [b["parent"] for b in branches] != record["numbers"] or copied.intersection(parts):
        reject(409, "bom_number_exists")
    return dict(
        target_id=target,
        proposal_id=summary["proposal_id"],
        submission_id=summary["submission_id"],
        content_hash=summary["content_hash"],
        masters=[_identity(reader, n) for n in sorted(parts)],
        sources=originals,
        branches=branches,
    )


def native_plan(reader, record, operation, target):
    try:
        body = _payload(reader, record, operation, target)
        if len(json.dumps(body, ensure_ascii=True, allow_nan=False)) > MAX_PLAN_BYTES:
            reject(400, "bom_native_export_unsupported")
        return body
    except (OSError, ValueError, ArithmeticError, TypeError, KeyError) as exc:
        raise BomProblem(409, "bom_native_export_unsupported") from exc


def matches_copy(payload, observed):
    if not isinstance(observed, dict) or len(observed) != len(payload["branches"]):
        return False
    for branch in payload["branches"]:
        identity = UUID(branch["branch_id"])
        rows = [row | {"KEYID": uuid5(identity, str(i)).hex.upper()} for i, row in enumerate(branch["desired"]["rows"])]
        expected = branch["expected"] | branch["desired"] | {"rows": rows, "new_master": branch["new_master"]}
        if _digest(expected) != _digest(observed.get(branch["parent"])):
            return False
    return True
