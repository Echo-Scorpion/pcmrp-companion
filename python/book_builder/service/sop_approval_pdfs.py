"""Supervisors can read one retained final approval, independently of issued copies."""

import base64
import json
from contextlib import ExitStack
from hashlib import sha256
from threading import BoundedSemaphore

from . import sop_sites, sop_sources
from .history_names import history_names
from .lean_instructions import _library_held, approved_versions, review_details
from .lean_procedures import ProcedureContent
from .lean_values import LeanConflict, stored
from .sop_access import blocked_ids
from .sop_approval_schema import has_approval_pdfs
from .sop_lifecycle import active, is_archived
from .sop_media import retained_bytes
from .sop_values import SopMedia
from .systems import employee_systems, require_system

_RENDERER = BoundedSemaphore(1)


def _source(db, key, revision):
    row = db.execute(
        "SELECT content FROM companion_service.lean_procedures WHERE procedure_id=%s AND revision=%s",
        (key, int(revision)),
    ).fetchone()
    return row["content"]


def _digest(content):
    # Hash the actual stored JSON, independent of future model defaults or key order.
    raw = json.dumps(content, sort_keys=True, separators=(",", ":"))
    return sha256(raw.encode()).hexdigest()


def source_digest(db, key, revision):
    return _digest(_source(db, key, revision))


def prepare(store, actor, command, command_id):
    # A retry goes through the normal authorized receipt check, even after replacement.
    # Never invoke a decoder while holding the service-wide write lock.
    from .sop_approval_render import render

    with ExitStack() as release:
        staged = _stage(store, actor, command, command_id, release)
        if staged is None:
            return None
        content, ordinal, digest, assets = staged
        try:
            files = render(content, command.revision, digest, assets)
        except LeanConflict:
            raise
        except Exception:
            # Never echo a parser exception containing instruction text or image data.
            raise LeanConflict("sop_output") from None
    return actor.sid, ordinal, digest, files


def _stage(store, actor, command, command_id, release):
    key = command.procedure_id
    with store.transaction(write=False) as db:
        role = require_system(db, actor, "procedures", supervise=True)
        if (
            not has_approval_pdfs(db)
            or db.execute(
                "SELECT 1 FROM companion_service.lean_commands WHERE actor_sid=%s AND command_id=%s",
                (actor.sid, command_id),
            ).fetchone()
        ):
            return None
        sop_sites.authorize(db, actor, role, command)
        sop_sources.authorize(db, actor, role, command)
        active(db, key)
        content, outcome, _, ordinal = review_details(db, actor, command)
        if outcome != "approved":
            return None
        # Reserve capacity before materializing up to 24 MiB of image inputs. A
        # busy renderer must not tie up the remaining service connections or
        # delay a receipt replay. The caller releases the slot on every exit.
        if not _RENDERER.acquire(blocking=False):
            raise LeanConflict("sop_copy_busy")
        release.callback(_RENDERER.release)
        digest = source_digest(db, key, command.revision)
        assets = {}
        for step in content.steps:
            for media in step.media:
                if not media.duration_ms and media.sha256 not in assets:
                    assets[media.sha256] = retained_bytes(db, media)
    return content, ordinal, digest, assets


def retain(db, content, revision, ordinal, prepared):
    # Authorization, reviewer order, source, links and decision were checked again
    # inside this transaction. The foreign key identifies the exact signed review.
    if not has_approval_pdfs(db):
        return
    key = content.procedure_id
    if prepared is None:
        raise LeanConflict("stale_lean")
    sid, expected, digest, files = prepared
    if ordinal != expected or source_digest(db, key, revision) != digest:
        raise LeanConflict("stale_lean")
    decision = db.execute(
        "SELECT actor_sid FROM companion_service.lean_reviews WHERE procedure_id=%s AND revision=%s "
        "AND ordinal=%s AND outcome='approved'",
        (key, int(revision), ordinal),
    ).fetchone()
    if not decision or decision["actor_sid"] != sid:
        raise LeanConflict("stale_lean")
    if {pdf.language for pdf in files} != set(content.languages()):
        raise LeanConflict("sop_output")
    for pdf in files:
        db.execute(
            "INSERT INTO companion_service.sop_approval_pdfs"
            "(procedure_id,revision,ordinal,language,volume,pages,sha256,source_sha256,bytes) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (key, int(revision), ordinal, pdf.language, pdf.volume, pdf.pages, pdf.sha256, digest, pdf.data),
        )


def _attachments(db, actor, role, query, items):
    """Resolve only files bound to the signed source. Documents keep their own access check."""
    source = _source(db, query.procedure_id, query.revision)
    if items and {pdf["source_sha256"] for pdf in items} != {_digest(source)}:
        raise LeanConflict("sop_copy_pdf")
    content = stored(ProcedureContent, source)
    want = query.media_sha256
    documents = query.include_attachments and "documents" in employee_systems(db, actor, role).enabled
    entries = []
    for index, step in enumerate(content.steps):
        media = step.media
        if step.photo:
            raw = base64.b64decode(step.photo.data, validate=True)
            photo = SopMedia(
                sha256=sha256(raw).hexdigest(),
                mime=step.photo.mime,
                alt=step.photo.alt,
                role=step.photo_role or "show",
                size=len(raw),
            )
            if want == photo.sha256:
                return {"media_data": step.photo.data}
            media = (photo, *media)
        if want:
            for file in step.media:
                if file.sha256 == want:
                    return {"media_data": base64.b64encode(retained_bytes(db, file)).decode("ascii")}
            continue
        link = step.document_source if documents else None
        if media or link:
            captions = {v.language: v.steps[index].captions for v in content.translations if v.steps[index].captions}
            entries.append(dict(step=index + 1, media=media, captions=captions, document_source=link))
    if want:
        raise LeanConflict("lean_missing")
    return {"attachments": tuple(entries)}


def read(db, actor, query, role):
    key = query.procedure_id
    revision = int(query.revision)
    if key in blocked_ids(db, actor.sid, True):
        raise LeanConflict("lean_missing")
    review = db.execute(
        "SELECT r.actor_sid,r.reviewed_at,r.ordinal,"
        "(SELECT max(a.revision)::text FROM companion_service.lean_reviews a "
        " WHERE a.procedure_id=r.procedure_id AND a.outcome='approved' AND a.revision<r.revision) AS previous_revision,"
        "(SELECT min(a.revision)::text FROM companion_service.lean_reviews a "
        " WHERE a.procedure_id=r.procedure_id AND a.outcome='approved' AND a.revision>r.revision) AS next_revision "
        "FROM companion_service.lean_reviews r WHERE r.procedure_id=%s AND r.revision=%s AND r.outcome='approved'",
        (key, revision),
    ).fetchone()
    if not review:
        raise LeanConflict("lean_missing")
    sid = review["actor_sid"]
    live = approved_versions(db, [key]).get(key)
    result = dict(
        procedure_id=key,
        revision=query.revision,
        previous_revision=review["previous_revision"],
        next_revision=review["next_revision"],
        approved_at=review["reviewed_at"],
        approved_by=history_names(db, [sid]).get(sid),
        state=dict(current=live.current if live else None, held=_library_held(db, key), archived=is_archived(db, key)),
        items=(),
    )
    # Older approvals and pre-upgrade installations have signatures but no stored PDF.
    if has_approval_pdfs(db):
        selection = query.file
        fields = ",bytes" if selection else ""
        condition = " AND language=%s AND volume=%s" if selection else ""
        values = (selection.language, selection.volume) if selection else ()
        items = db.execute(
            "SELECT language,volume,pages,octet_length(bytes) AS size,sha256,source_sha256"
            + fields
            + " FROM companion_service.sop_approval_pdfs WHERE procedure_id=%s AND revision=%s "
            "AND ordinal=%s" + condition + " ORDER BY language,volume",
            (key, revision, review["ordinal"], *values),
        ).fetchall()
        result["items"] = tuple(items)
    if query.file:
        if len(result["items"]) != 1:
            raise LeanConflict("lean_missing")
        item = result["items"][0]
        data = item.pop("bytes")
        if sha256(data).hexdigest() != item["sha256"] or source_digest(db, key, revision) != item["source_sha256"]:
            raise LeanConflict("sop_copy_pdf")
        result["data"] = base64.b64encode(data).decode("ascii")
    elif query.include_attachments or query.media_sha256:
        result.update(_attachments(db, actor, role, query, result["items"]))
    return result
