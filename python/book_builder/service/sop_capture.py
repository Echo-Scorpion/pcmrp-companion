"""Short-lived staff phone inboxes. This module cannot save, release or sign a procedure."""

import base64
from hashlib import sha256
from secrets import token_hex

from psycopg.types.json import Jsonb

from . import lean_instructions, sop_capture_parts, sop_lifecycle, sop_review, sop_sites
from . import sop_capture_values as values
from .lean_values import LeanConflict, LeanReceipt, stored, uncached_grid
from .skills_station import training_origin
from .sop_capture_schema import has_sop_capture
from .sop_site_values import root
from .systems import employee_systems


def endpoints(endpoint):
    return {
        "/lean/sop-capture": endpoint(
            "sopCapture", values.SopCaptureQuery, values.SopCaptureView, "procedures", desktop, True
        ),
        "/lean/sop-pair": endpoint("sopPair", values.SopPair, LeanReceipt, "procedures", pair, True),
        "/lean/sop-phone": endpoint("sopPhone", values.SopPhoneQuery, values.SopPhoneView, "procedures", phone, True),
        "/lean/sop-send": endpoint("sopSend", values.SopSend, LeanReceipt, "procedures", send, True),
    }


def _origin():
    origin = training_origin("PCMRP_CAPTURE_ORIGIN")
    return origin if origin and len(origin) <= 120 else None


def _digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def _binding(scope):
    return _digest(str(_origin()) + "\n" + scope.model_dump_json())


def _base(db, actor, role, scope, *, committed=False):
    # The existing service requires a current supervisor for each of these routes.
    # Contributor invitations only identify a draft. They confer no extra rights.
    sites = sop_sites.load(db)
    if sites:
        place = root(scope.folder)
        if place not in sites.allowed(actor.sid, True) or scope.procedure_id in sites.blocked(actor.sid, True):
            raise LeanConflict("sop_pair")
        if scope.procedure_id in sites.roots and sites.roots[scope.procedure_id] != {place}:
            raise LeanConflict("sop_pair")
    if not committed:
        latest = lean_instructions._latest(db, scope.procedure_id)
        if (latest.revision if latest else "0") != scope.expected_revision or (
            latest.status if latest else None
        ) != scope.expected_status:
            raise LeanConflict("sop_pair")
    if not scope.edit_revision:
        return None
    # Returning from the background must recheck the same rights as opening
    # the saved source before the phone reveals its in-memory copy again.
    sop_lifecycle.active(db, scope.procedure_id)
    content = lean_instructions._content(db, scope.procedure_id, scope.expected_revision)
    if scope.folder != content.folder or scope.language != content.language:
        raise LeanConflict("sop_pair")
    if any(s.document_source for s in content.steps) and "documents" not in employee_systems(db, actor, role).enabled:
        raise LeanConflict("sop_source_access")
    if not committed:
        if lean_instructions._library_held(db, scope.procedure_id):
            raise LeanConflict("lean_hold")
        if sop_review.changed_links(db, content):
            raise LeanConflict("sop_link")
    return content


def _active(db, actor, body):
    mobile = isinstance(body, values.SopPhoneQuery)
    ticket = _digest(body.ticket) if mobile else None
    key = values.pair_id(ticket) if mobile else body.pair_id
    row = db.execute(
        "SELECT i.*,c.scope_sha256,floor(extract(epoch FROM (i.expires_at-clock_timestamp())))::integer AS seconds, "
        "(SELECT p.manifest->0->>'saved_revision' FROM companion_service.sop_capture_parts p "
        "WHERE p.pair_id=i.pair_id AND p.manifest IS NOT NULL) AS saved_revision "
        "FROM companion_service.sop_capture_inbox i JOIN companion_service.sop_capture_claims c USING(pair_id,actor_sid) "
        "WHERE pair_id=%s AND actor_sid=%s",
        (key, actor.sid),
    ).fetchone()
    if (
        not row
        or row["seconds"] <= 0
        or "skills_witness" in row["destination"]
        or mobile
        and row["ticket_sha256"] != ticket
    ):
        raise LeanConflict("sop_pair")
    scope = stored(values.SopCaptureScope, row["destination"]) if mobile else body.scope
    if row["scope_sha256"] != _binding(scope):
        raise LeanConflict("sop_pair")
    return row, scope


def edit_pair(db, actor, role, body):
    """The bearer token selects one saved revision, never a general library read."""
    if not _origin() or not has_sop_capture(db):
        raise LeanConflict("sop_pair")
    request = values.SopPhoneQuery(expected_context=body.expected_context, ticket=body.ticket)
    row, scope = _active(db, actor, request)
    if not scope.edit_revision:
        raise LeanConflict("sop_pair")
    content = _base(db, actor, role, scope, committed=bool(row["saved_revision"]))
    return row["pair_id"], scope, content, row["saved_revision"]


def confirm_edit(db, key, revision):
    # A single terminal manifest lets either client confirm an interrupted
    # response. It expires with the same pair and contains no procedure data.
    saved = db.execute(
        "INSERT INTO companion_service.sop_capture_parts(pair_id,transfer_id,sequence,manifest) "
        "SELECT pair_id,%s,1,%s FROM companion_service.sop_capture_inbox "
        "WHERE pair_id=%s AND expires_at>clock_timestamp() ON CONFLICT DO NOTHING RETURNING pair_id",
        ("T" + key[1:], Jsonb([{"saved_revision": str(revision)}]), key),
    ).fetchone()
    if not saved:
        raise LeanConflict("sop_pair")


def authorize(db, actor, role, body):
    """Check before command lookup. Losing scope also stops previously confirmed submissions."""
    if not isinstance(body, (values.SopCaptureQuery, values.SopPair, values.SopPhoneQuery)):
        return
    if not _origin() or not has_sop_capture(db):
        if isinstance(body, values.SopCaptureQuery) and not body.pair_id:
            return
        raise LeanConflict("sop_pair")
    if isinstance(body, values.SopPair):
        known = db.execute(
            "SELECT c.actor_sid,c.scope_sha256,coalesce(i.expires_at>clock_timestamp(),false) AS active "
            "FROM companion_service.sop_capture_claims c LEFT JOIN companion_service.sop_capture_inbox i USING(pair_id) WHERE c.pair_id=%s",
            (body.pair_id,),
        ).fetchone()
        if known and (known["actor_sid"] != actor.sid or known["scope_sha256"] != _binding(body.scope)):
            raise LeanConflict("sop_pair")
        if body.action == "close":
            # An author may discard their own bytes even if the draft changed while the phone was open.
            if not known:
                raise LeanConflict("sop_pair")
            return
        if known and not known["active"]:
            raise LeanConflict("sop_pair")
        scope = body.scope
    elif isinstance(body, values.SopCaptureQuery) and not body.pair_id:
        scope = body.scope
    else:
        row, scope = _active(db, actor, body)
        if scope.edit_revision:
            if isinstance(body, values.SopSend) or getattr(body, "sha256", None):
                raise LeanConflict("sop_pair")
            _base(db, actor, role, scope, committed=bool(row["saved_revision"]))
            return
    _base(db, actor, role, scope)


def pair(db, actor, body):
    if body.action == "close":
        db.execute(
            "DELETE FROM companion_service.sop_capture_inbox WHERE pair_id=%s AND actor_sid=%s",
            (body.pair_id, actor.sid),
        )
        return "saved", 2, body.pair_id
    # Retain only a non-reusable public ID and command binding. A second opening
    # cannot reactivate a previously issued ticket, even once its bytes have expired.
    issued = db.execute(
        "INSERT INTO companion_service.sop_capture_claims(pair_id,actor_sid,scope_sha256) VALUES (%s,%s,%s) "
        "ON CONFLICT DO NOTHING RETURNING pair_id",
        (body.pair_id, actor.sid, _binding(body.scope)),
    ).fetchone()
    if not issued:
        raise LeanConflict("sop_pair")
    db.execute(
        "DELETE FROM companion_service.sop_capture_inbox WHERE expires_at<=clock_timestamp() "
        "OR (actor_sid=%s AND NOT (destination ? 'skills_witness'))",
        (actor.sid,),
    )
    saved = db.execute(
        "INSERT INTO companion_service.sop_capture_inbox(pair_id,actor_sid,ticket_sha256,destination) VALUES (%s,%s,%s,%s) "
        "ON CONFLICT DO NOTHING RETURNING pair_id",
        (body.pair_id, actor.sid, body.ticket_sha256, Jsonb(body.scope.model_dump(mode="json"))),
    ).fetchone()
    if not saved:
        raise LeanConflict("sop_pair")
    return "saved", 1, body.pair_id


def _state(db, row):
    if row["saved_revision"]:
        return {
            "state": "ready",
            "saved_revision": row["saved_revision"],
            "expires_at": row["expires_at"].isoformat(),
            "remaining_seconds": row["seconds"],
        }, None
    transfer = db.execute(
        "SELECT manifest FROM companion_service.sop_capture_parts WHERE pair_id=%s ORDER BY sequence DESC LIMIT 1",
        (row["pair_id"],),
    ).fetchone()
    packet = transfer["manifest"] if transfer else None
    return {
        "state": "ready" if packet else "sending" if transfer else "waiting",
        "expires_at": row["expires_at"].isoformat(),
        "remaining_seconds": row["seconds"],
    }, packet


def desktop(db, actor, query, role):
    if not query.pair_id:
        origin = _origin()
        if not origin or not has_sop_capture(db):
            return {"state": "unavailable"}
        token = token_hex(16).upper()
        digest = _digest(token)
        return {
            "state": "offer",
            "pair_id": values.pair_id(digest),
            "ticket_sha256": digest,
            "qr": uncached_grid(origin + "/capture/#pair=" + token),
        }
    row, _ = _active(db, actor, query)
    status, packet = _state(db, row)
    status["pair_id"] = row["pair_id"]
    if query.sha256:
        if not packet:
            raise LeanConflict("sop_capture")
        piece = db.execute(
            "SELECT size,bytes FROM companion_service.sop_capture_parts WHERE pair_id=%s AND sha256=%s AND part=%s",
            (row["pair_id"], query.sha256, query.part),
        ).fetchone()
        if not piece:
            raise LeanConflict("sop_capture")
        status["piece"] = values.SopCapturePiece(
            sha256=query.sha256,
            size=piece["size"],
            part=query.part,
            data=base64.b64encode(piece["bytes"]).decode("ascii"),
        )
    elif packet:
        status["rows"] = tuple(stored(values.SopCaptureRow, item) for item in packet)
    return status


def phone(db, actor, query, role):
    row, scope = _active(db, actor, query)
    status, _ = _state(db, row)
    return status | dict(
        code=row["pair_id"][-4:],
        language=scope.language,
        step=scope.step,
        spaces=scope.spaces,
        max_bytes=scope.max_bytes,
        word_space=scope.word_space,
        edit_revision=scope.edit_revision,
    )


def send(db, actor, command):
    row, scope = _active(db, actor, command)
    sop_capture_parts.receive(db, row["pair_id"], scope, command)
    return "saved", command.sequence, command.transfer_id
