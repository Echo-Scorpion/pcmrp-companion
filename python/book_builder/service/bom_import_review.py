"""Compare normalized worksheet occurrences without accepting or retaining workbook bytes."""

from .bom_compare import raw
from .bom_editor import _digest
from .bom_items import native_item_number
from .bom_values import EngineeringBomLine


def _text(value):
    return " ".join((value or "").split()).casefold()


def _item(line):
    original = line["item_number"]
    number = native_item_number(original)
    return str(number) if number is not None else _text(original)


def _position(line):
    return line["part_number"], _text(line["reference"]), line["effective_from"] or "", line["effective_to"] or ""


def _signature(line):
    return _position(line), line["quantity"], _item(line)


def _prior_imports(db, candidate, source_revision):
    """Only rows actually proposed for this destination. A staged handoff counts before application."""
    prior = {}
    for row in db.execute(
        """SELECT e.proposal_id, e.proposal FROM companion_service.bom_proposal_events e
            WHERE e.state='staged' AND e.proposal->>'kind'='import'
              AND e.proposal->'parents' @> jsonb_build_array(jsonb_build_object('parent_part_number',%s::text))
            ORDER BY e.saved_at DESC,e.proposal_id""",
        (candidate.parent_part_number,),
    ):
        proposal = row["proposal"]
        dest = next(p for p in proposal["parents"] if p["parent_part_number"] == candidate.parent_part_number)
        if proposal.get("import_series") != source_revision and (
            "import_series" in proposal or dest["source_fingerprint"] != candidate.source_fingerprint
        ):
            continue
        before = next(p for p in proposal["originals"] if p["parent_part_number"] == candidate.parent_part_number)
        existing = {v["line_id"] for v in before["lines"]}
        decisions = {v["line_id"]: v for v in proposal.get("import_rows", ())}
        for line in dest["lines"]:
            if line["line_id"] in existing:
                continue
            unit = decisions.get(line["line_id"], {}).get("unit") or dest.get("declared_units", {}).get(
                line["line_id"], ""
            )
            prior.setdefault(
                _signature(line),
                (line, unit, dest["expected_revision"], str(row["proposal_id"])),
            )
    return prior


def _index(entries):
    """pc/MRP can assign a number to a worksheet position that had none."""
    exact, positions = {}, {}
    for (position, quantity, item), value in entries:
        exact.setdefault((position, quantity, item), value)
        positions.setdefault((position, item), value)
        # A missing incoming number must still find edited usage. Never
        # combine two different, explicit item numbers.
        exact.setdefault((position, quantity, None), value)
        positions.setdefault((position, None), value)
    return exact, positions


def _compare(db, reader, incoming, header, current, *, legacy_append=False):
    previous, prior_positions = _index(_prior_imports(db, incoming, header["source_revision"]).items())
    exact, positions = _index((_signature(line), line) for line in current)
    sheet = {}
    units = reader.stock_units(list({line.part_number for line in incoming.lines}))
    rows = []
    for index, item in enumerate(incoming.lines, 2):
        line = item.model_dump()
        part = reader.get_part(item.part_number)
        unit = units.get(item.part_number) or (part or {}).get("UOM") or ""
        declared = incoming.declared_units.get(item.line_id, "")
        signature = _signature(line)
        position, quantity, item_number = signature
        key = (position, item_number)
        prior, same, edited = previous.get(signature), exact.get(signature), positions.get(key)
        if not item_number:
            key = (position, None)
            same = same or exact.get((position, quantity, None))
            prior = prior or previous.get((position, quantity, None))
            edited = edited or positions.get(key)
        repeated = sheet.get(signature)
        match = "new"
        basis, prior_unit, revision = {}, "", None
        if same:
            match, basis, revision = "exact", same, incoming.expected_revision
            prior_unit = same.get("unit", "")
        elif repeated:
            match, basis, prior_unit = "sheet_repeat", repeated[1], repeated[2]
        elif edited:
            # The saved BOM takes precedence over a never-applied proposal,
            # even if that proposal happens to contain the requested quantity.
            match, basis, revision = "edited", edited, incoming.expected_revision
            prior_unit = edited.get("unit", "")
        elif prior:
            match, (basis, prior_unit, revision, _) = "prior_import", prior
        elif prior := prior_positions.get(key):
            match, (basis, prior_unit, revision, _) = "edited", prior
            # Older clients can restage a correction only while the target
            # revision is unchanged. Reviewed imports still require a choice.
            if legacy_append and revision == incoming.expected_revision:
                match = "prior_import"
        if (declared and _text(declared) != _text(unit)) or (prior_unit and _text(prior_unit) != _text(unit)):
            match = "unit_changed"
        rows.append(
            dict(
                row=index,
                line_id=item.line_id,
                part_number=item.part_number,
                quantity=item.quantity,
                declared_unit=declared,
                unit=unit,
                category=reader.categories.get(item.part_number, ""),
                known=part is not None,
                match=match,
                prior_revision=revision,
                prior_item=basis.get("item_number", ""),
                prior_quantity=basis.get("quantity"),
                prior_unit=prior_unit,
                prior_proposal_id=prior[3] if prior else None,
                prior_row=repeated[0] if repeated else None,
            )
        )
        sheet.setdefault(signature, (index, line, declared or unit))
    return rows


def preview_import(db, reader, incoming, mode):
    from .bom_workspace import check_basis, reject, structure

    header, _, latest = structure(reader, db, incoming.parent_part_number)
    check_basis(header, latest, incoming)
    current = latest["lines"] if latest else header["source_lines"]
    ids = {v["line_id"] for v in current}
    if not incoming.lines or incoming.unit_confirmations or any(line.line_id in ids for line in incoming.lines):
        reject(400, "invalid_bom_component")
    rows = _compare(db, reader, incoming, header, current)
    comparison = _digest([incoming.model_dump(mode="json"), mode, header["source_revision"], rows])
    return dict(action="import_preview", rows=rows, comparison=comparison)


def prepare_import(db, reader, command):
    from .bom_workspace import reject, structure

    review = command.import_review
    incoming = command.parents[0]
    preview = preview_import(db, reader, incoming, review.mode)
    if preview["comparison"] != review.comparison:
        reject()
    header, _, latest = structure(reader, db, incoming.parent_part_number)
    existing = latest["lines"] if latest else header["source_lines"]
    decisions = []
    choices = dict(review.choices)
    accepted = set()
    for row in preview["rows"]:
        key = row["line_id"]
        if not row["known"] or row["part_number"] == incoming.parent_part_number:
            reject(400, "invalid_bom_component")
        decision = review.mode
        if review.mode == "append" and row["match"] != "new":
            decision = choices.pop(key, None)
            if not decision:
                reject(409, "bom_repeat_unconfirmed")
        if decision != "skip":
            accepted.add(key)
        decisions.append(row | {"decision": decision})
    if choices or not accepted:
        reject(409, "bom_repeat_unconfirmed")
    keep = [EngineeringBomLine.model_validate(raw(v)) for v in existing] if review.mode == "append" else []
    lines = keep + [v for v in incoming.lines if v.line_id in accepted]
    changed = incoming.model_copy(
        update=dict(
            lines=tuple(lines),
            header_comment=(latest["header_comment"] or "") if latest else header["source_comment"],
            declared_units={k: v for k, v in incoming.declared_units.items() if k in accepted},
            declared_categories={k: v for k, v in incoming.declared_categories.items() if k in accepted},
        )
    )
    return command.model_copy(update={"parents": (changed,)}), decisions, header["source_revision"]


def check_legacy_append(db, reader, candidate, header, before):
    """Older clients can append new positions. Repetitions need a reviewed import."""
    from .bom_workspace import reject

    previous = {v["line_id"] for v in before}
    if not previous.issubset({line.line_id for line in candidate.lines}):
        return
    added = tuple(line for line in candidate.lines if line.line_id not in previous)
    if added:
        rows = _compare(db, reader, candidate.model_copy(update={"lines": added}), header, before, legacy_append=True)
        # An older client can resubmit one corrected parent in a staged multi-parent set.
        # Two such stages cannot both apply against the same destination revision.
        if any(row["match"] not in ("new", "prior_import") for row in rows):
            reject(409, "bom_repeat_unconfirmed")


def check_import_units(reader, rows):
    from .bom_workspace import reject

    units = reader.stock_units(list({row["part_number"] for row in rows}))
    for row in rows:
        number = row["part_number"]
        unit = units.get(number) or (reader.get_part(number) or {}).get("UOM") or ""
        if row["decision"] != "skip" and _text(unit) != _text(row["unit"]):
            reject()
