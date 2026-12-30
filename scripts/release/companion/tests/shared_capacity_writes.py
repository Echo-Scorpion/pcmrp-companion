"""Verify an Engineering preliminary under concurrent, authenticated use of the detached service."""

import asyncio
from time import monotonic
from uuid import uuid4

from book_builder.service.bom_values import EngineeringBomLine


async def exercise_save(work):
    writer, reader = work.actors[-2:]
    writer_context = work.contexts[writer]
    if writer_context["actor_sid"] == work.contexts[reader]["actor_sid"]:
        raise RuntimeError("The Engineering save needs two different employees")

    async def call(subject, label, route, body, *, identity=""):
        start = monotonic()
        status, result = await work.call(subject, label, route, body, identity=identity, phase="write")
        end = monotonic()
        if status != 200:
            raise RuntimeError(f"{label}: HTTP {status} {result.get('error', '')}")
        return result, (start, end)

    parent = {"parent_part_number": work.parts["assembly"]}
    opened, _ = await call(writer, "open BOM to edit", "/engineering/bom/open", parent)
    bom = opened["bom"]
    history_query = {"query": {"action": "history", **parent, "source_revision": bom["source_revision"], "limit": 10}}
    history, _ = await call(reader, "initial BOM history", "/engineering/bom/workspace", history_query)
    baseline = bom["draft"] or {"revision": 0, "lines": bom["source_lines"]}
    lines = [{key: row[key] for key in EngineeringBomLine.model_fields} for row in baseline["lines"]]
    if not lines:
        raise RuntimeError("The selected fixture assembly needs at least one component")
    command_id = str(uuid4())
    description = "Detached capacity check " + command_id[:8]
    lines[0]["reference"] = description
    payload = {
        **parent,
        "expected_context": writer_context,
        "expected_revision": baseline["revision"],
        "source_fingerprint": bom["source_fingerprint"],
        "lines": lines,
        "save_description": description,
    }
    (first, write_span), (_, read_span) = await asyncio.gather(
        call(writer, "save Engineering preliminary", "/engineering/bom/save", payload, identity=command_id),
        call(reader, "Inventory during BOM save", "/inventory/detail", {"part_number": work.parts["component"]}),
    )
    overlap = min(write_span[1], read_span[1]) - max(write_span[0], read_span[0])
    if overlap <= 0:
        raise RuntimeError("The two employee operations did not overlap")
    # Replay precisely the original command, as a client recovering a missed receipt would.
    replay, _ = await call(writer, "replay original save", "/engineering/bom/save", payload, identity=command_id)
    saved = first["bom"]["draft"]
    revision = baseline["revision"] + 1
    if (
        replay["bom"]["draft"] != saved
        or saved["revision"] != revision
        or saved["actor_sid"] != writer_context["actor_sid"]
    ):
        raise RuntimeError("Engineering replay returned a different revision or author")
    reopened, _ = await call(reader, "other employee reopens BOM", "/engineering/bom/open", parent)
    observed = reopened["bom"]["draft"]
    if observed != saved or observed["lines"][0]["reference"] != description:
        raise RuntimeError("The other employee could not read the saved component instruction")
    refreshed, _ = await call(reader, "verify BOM history", "/engineering/bom/workspace", history_query)
    after = refreshed["result"]
    matches = [row for row in after["rows"] if row["action"] == "save" and row["revision"] == revision]
    if (
        after["total"] != history["result"]["total"] + 1
        or len(matches) != 1
        or matches[0]["actor_sid"] != saved["actor_sid"]
    ):
        raise RuntimeError("The original command and replay did not produce exactly one history entry")
    return {
        "employee_operations_overlap_ms": round(overlap * 1000, 2),
        "revision_delta": revision - baseline["revision"],
        "history_entries_added": 1,
        "replay_returned_original": True,
        "other_employee_verified_saved_value": True,
    }
