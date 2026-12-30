"""References to approved originals. Never copy a document into instruction media or search."""

import json
from hashlib import sha256
from itertools import batched

from .controlled_values import MAX_ORIGINAL, WORD_MIME
from .lean_procedures import SaveProcedure
from .lean_values import LeanConflict, stored
from .sop_values import SopDocumentSource, SopSourceStatus
from .systems import employee_systems


def _sources(content):
    return {n: step.document_source for n, step in enumerate(content.steps, 1) if step.document_source}


def _snapshot(sources):
    if not sources:
        return None
    entries = [(n, source.model_dump(mode="json")) for n, source in sources.items()]
    return sha256(json.dumps(entries, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _redacted(content):
    steps = tuple(
        step.model_copy(update={"document_source": None}) if step.document_source else step for step in content.steps
    )
    return content.model_copy(update={"steps": steps})


def _review_needs_documents(db, key, revision):
    # A reviewer must also see what was removed from the previous approval.
    return (
        db.execute(
            """
        SELECT 1 FROM companion_service.lean_procedures p
        WHERE p.procedure_id=%(key)s AND p.revision IN (
            %(revision)s, (SELECT max(r.revision) FROM companion_service.lean_reviews r
            WHERE r.procedure_id=p.procedure_id AND r.outcome='approved' AND r.revision<%(revision)s)
        ) AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.content->'steps') step WHERE step ? 'document_source')
        LIMIT 1
        """,
            {"key": key, "revision": int(revision)},
        ).fetchone()
        is not None
    )


def authorize(db, actor, role, body):
    """Check live access before a write or recovery. Only fresh writes check currency."""
    if isinstance(body, SaveProcedure):
        if not (body.expected_source_snapshot or _sources(body.content)):
            return
    elif body.decision != "approve":
        return
    if "documents" in employee_systems(db, actor, role).enabled:
        return
    if isinstance(body, SaveProcedure) or _review_needs_documents(db, body.procedure_id, body.revision):
        raise LeanConflict("sop_source_access")


def _status(db, sources):
    if not sources:
        return ()
    # A withdrawn latest revision does not reinstate a previous publication.
    rows = db.execute(
        """
        SELECT p.code,p.revision,p.kind,p.file_sha256,p.definition#>>'{file,sha256}' AS digest,
               p.definition#>>'{file,media_type}' AS media_type,
               (p.definition#>>'{file,byte_length}')::bigint AS byte_length,
               (p.definition->>'pages')::integer AS pages, w.revision IS NOT NULL AS withdrawn,
               latest.revision AS latest, stop.revision IS NOT NULL AS stopped
        FROM unnest(%s::text[],%s::bigint[]) wanted(code,revision)
        JOIN companion_service.controlled_publications p
          ON p.system_id='documents' AND p.code=wanted.code AND p.revision=wanted.revision
        CROSS JOIN LATERAL (SELECT revision FROM companion_service.controlled_publications
            WHERE system_id='documents' AND code=p.code ORDER BY revision DESC LIMIT 1) latest
        LEFT JOIN companion_service.controlled_withdrawals w
          ON w.system_id='documents' AND w.code=p.code AND w.revision=p.revision
        LEFT JOIN companion_service.controlled_withdrawals stop
          ON stop.system_id='documents' AND stop.code=p.code AND stop.revision=latest.revision
        """,
        ([s.code for s in sources.values()], [int(s.revision) for s in sources.values()]),
    )
    records = {(r["code"], str(r["revision"])): r for r in rows}
    states = []
    for n, source in sources.items():
        row = records.get((source.code, source.revision))
        if (
            not row
            or source.sha256 != row["file_sha256"]
            or source.sha256 != row["digest"]
            or source.page > (row["pages"] or 0)
            or source.manual
            and (
                row["kind"] != "sop"
                or row["media_type"] not in {"application/pdf", WORD_MIME}
                or not 0 < (row["byte_length"] or 0) <= MAX_ORIGINAL
            )
        ):
            state = "unavailable"
        elif row["withdrawn"]:
            state = "withdrawn"
        elif row["latest"] != row["revision"]:
            state = "superseded"
        else:
            state = "current"
        current = str(row["latest"]) if row and not row["stopped"] else None
        states.append(SopSourceStatus(step=n, state=state, current_revision=current))
    return tuple(states)


def for_read(db, content, selected, access, *, current_revision=None, held=False):
    sources = _sources(content)
    supervisor = "procedures" in access.supervised
    public = {}
    manual = sources.get(1)
    ready = (
        manual
        and manual.manual
        and not held
        and "documents" in access.enabled
        and "procedures" in access.enabled
        and selected
        and selected.status == "approved"
        and selected.revision == current_revision
    )
    status = _status(db, sources) if ready or (supervisor and "documents" in access.enabled) else ()
    if ready and status and status[0].state == "current":
        from .sop_staff_manual import offer

        public["manual"] = manual.model_copy(update={"detail": None})
        public.update(offer(content.procedure_id))
    if supervisor and "documents" in access.enabled:
        return {
            **public,
            "content": content,
            "source_snapshot": _snapshot(sources),
            "source_status": status,
        }
    needs_access = supervisor and (
        bool(sources)
        or selected.status in ("draft", "reviewing")
        and _review_needs_documents(db, content.procedure_id, selected.revision)
    )
    return {**public, "content": _redacted(content) if sources else content, "source_review_required": needs_access}


def archive_snapshot(db, rows, access):
    """Compare all output decisions in the same read-only service transaction."""
    digest = sha256()
    manuals = {}
    for row in rows:
        raw = row["sources"] or ()
        if raw and "documents" not in access.enabled:
            raise LeanConflict("sop_source_access")
        sources = {n: stored(SopDocumentSource, source) for n, source in raw}
        original = ""
        for n, source in sources.items():
            if not source.manual:
                continue
            if n != 1 or row["held"] or "documents" not in access.supervised:
                raise LeanConflict("sop_source_access")
            original = source.sha256
            manuals[source.code, source.revision, original] = source
        # Procedure IDs and revisions are restricted ASCII. The other
        # variable fields are lowercase SHA-256 values or the empty string.
        columns = row["procedure_id"], row["revision"], str(int(row["held"])), _snapshot(sources) or "", original
        digest.update(("\t".join(columns) + "\n").encode("ascii"))

    # Reuse the source reader's exact approval, hash, file type and withdrawal
    # checks. That reader accepts the 40 step positions in one instruction.
    for group in batched(manuals.values(), 40, strict=False):
        _require_current(db, dict(enumerate(group, 1)))
    return digest.hexdigest()


def _require_current(db, sources):
    if any(status.state != "current" for status in _status(db, sources)):
        raise LeanConflict("sop_source")


def for_save(db, command, previous):
    content = command.content
    old = _sources(previous) if previous else {}
    new = _sources(content)
    if command.expected_source_snapshot and command.expected_source_snapshot != _snapshot(old):
        raise LeanConflict("stale_lean")
    if old and old != new and not command.expected_source_snapshot:
        # A redacted or older client can move an unchanged instruction or add
        # translations. It cannot silently detach, reorder or replace references.
        if not new and content.steps == _redacted(previous).steps:
            return content.model_copy(update={"steps": previous.steps})
        raise LeanConflict("sop_source_access")
    _require_current(db, {n: ref for n, ref in new.items() if old.get(n) != ref})
    return content


def check_approval(db, content):
    _require_current(db, _sources(content))
