"""The optional visitor endpoint cannot execute a desktop query or accept a user identity."""

import base64
import secrets
from dataclasses import dataclass, field
from hashlib import sha256
from threading import BoundedSemaphore, Lock
from time import monotonic

from . import sop_access, sop_media, sop_post_schema, sop_posts
from .employee_auth import verifier
from .lean_values import LeanConflict
from .sop_post_values import PublicGuide

# Limit work before taking a database lease. Expensive password verification and PDF
# rendering each use a separate lane and happen after releasing the read connection.
_READERS = BoundedSemaphore(4)
_CHECKS = BoundedSemaphore(2)
_PAPER = BoundedSemaphore(1)
_GUARD = Lock()
_FAILURES = {}
_MISSING = (404, {"error": "not_found"})


def _token_hash(value):
    return sha256(value.encode("ascii")).hexdigest()


def _row(db, token):
    if not sop_post_schema.available(db) or sop_access.approval_policy(db).sites:
        return None
    value = db.execute(
        "SELECT p.* FROM companion_service.sop_posts p WHERE p.token=%s AND p.expires_at>clock_timestamp() "
        "AND NOT EXISTS (SELECT 1 FROM companion_service.sop_posts later WHERE later.target=p.target "
        "AND later.version>p.version)",
        (token,),
    ).fetchone()
    if not value or not sop_posts.enabled_owner(db, value["actor_sid"]):
        return None
    return value


def _visitor(db, token, session):
    return bool(
        session
        and db.execute(
            "SELECT 1 FROM companion_service.sop_post_visitors WHERE token=%s AND visitor_hash=%s "
            "AND expires_at>clock_timestamp()",
            (token, _token_hash(session)),
        ).fetchone()
    )


def _limited(digest):
    now = monotonic()
    with _GUARD:
        for key in [k for k, (_, until) in _FAILURES.items() if now >= until]:
            del _FAILURES[key]
        if len(_FAILURES) >= 2048 and digest not in _FAILURES:
            return True
        count, until = _FAILURES.get(digest, (0, now + 60))
        if count >= 5:
            return True
        _FAILURES[digest] = (count + 1, until)
        return False


def _new_visitor(store, row, body):
    digest = _token_hash(body.token)
    if not _CHECKS.acquire(blocking=False):
        return "busy"
    try:
        if _limited(digest):
            return "busy"
        if not secrets.compare_digest(verifier(body.password, row["salt"]), row["verifier"]):
            return None
        session = secrets.token_urlsafe(32)
        with store.transaction(write=True) as db:
            store.state(db)
            if not _row(db, body.token):
                return None
            db.execute("DELETE FROM companion_service.sop_post_visitors WHERE expires_at<=clock_timestamp()")
            db.execute(
                "DELETE FROM companion_service.sop_post_visitors WHERE token=%s AND visitor_hash IN "
                "(SELECT visitor_hash FROM companion_service.sop_post_visitors WHERE token=%s "
                "ORDER BY expires_at DESC OFFSET 255)",
                (body.token, body.token),
            )
            db.execute(
                "INSERT INTO companion_service.sop_post_visitors(token,visitor_hash,expires_at) "
                "VALUES(%s,%s,least(%s,clock_timestamp()+interval '5 minutes'))",
                (body.token, _token_hash(session), row["expires_at"]),
            )
        with _GUARD:
            _FAILURES.pop(digest, None)
        return session
    finally:
        _CHECKS.release()


def _localized(content, language):
    """Expose the selected public words only, without identifiers for linked or controlled files."""
    translation = next((t for t in content.translations if t.language == language), None)
    steps = []
    for index, source in enumerate(content.steps):
        values = {"link": None, "document_source": None}
        if translation:
            words = translation.steps[index]
            values.update(
                {
                    key: getattr(words, key)
                    for key in (
                        "title",
                        "instruction",
                        "warning",
                        "expected",
                        "fields",
                        "instruction_marks",
                        "expected_marks",
                    )
                }
            )
            if source.check and words.choices:
                values["check"] = source.check.model_copy(update={"options": words.choices})
            if words.captions:
                captions = iter(words.captions)
                if source.photo:
                    values["photo"] = source.photo.model_copy(update={"alt": next(captions)})
                values["media"] = tuple(m.model_copy(update={"alt": next(captions)}) for m in source.media)
        steps.append(source.model_copy(update=values))
    return translation.title if translation else content.title, tuple(steps)


def _file(guide, raw, mime, name=None):
    return guide.model_copy(
        update={
            "data": base64.b64encode(raw).decode("ascii"),
            "sha256": sha256(raw).hexdigest(),
            "mime": mime,
            "name": name,
            "steps": (),
        }
    )


@dataclass(frozen=True)
class _ReadResult:
    """Keep approved layout and image bytes outside the public response model."""

    guide: PublicGuide
    assets: dict[str, bytes] = field(default_factory=dict)
    steps_per_page: int | None = None


def _read(db, body, session):
    row = _row(db, body.token)
    if not row or (row["verifier"] and not _visitor(db, body.token, session)):
        return None
    if row["folder"]:
        if body.view != "folder":
            return None
        items = sop_posts.listing(db, row["folder"])
        return _ReadResult(PublicGuide(status="folder", title=row["folder"], items=tuple(items)))
    if body.view == "folder":
        return None
    key = row["target"][4:]
    value = sop_posts.live(db, key)
    if not value:
        return None
    revision, content = value
    if body.revision and revision != body.revision:
        return None
    languages = content.languages()
    language = body.language or content.language
    if language not in languages:
        return None
    title, steps = _localized(content, language)
    guide = PublicGuide(
        status=body.view,
        procedure_id=key,
        title=title,
        revision=revision,
        language=language,
        languages=languages,
        printable=sop_access.reader_print(db, False),
        watermark=content.paper.watermark if content.paper else None,
    )
    if body.view == "status":
        return _ReadResult(guide)
    if body.view == "media":
        for step in steps:
            for media in step.media:
                if media.sha256 == body.sha256:
                    return _ReadResult(_file(guide, sop_media.retained_bytes(db, media), media.mime))
        return None
    assets = {}
    if body.view == "pdf":
        if not guide.printable:
            return None
        for step in steps:
            for media in step.media:
                if not media.duration_ms and media.sha256 not in assets:
                    assets[media.sha256] = sop_media.retained_bytes(db, media)
    return _ReadResult(
        guide.model_copy(update={"steps": steps, "full_images": bool(content.paper and content.paper.full_images)}),
        assets,
        content.paper.steps_per_page if content.paper else None,
    )


def _reply(guide):
    return 200, guide.model_dump(mode="json", exclude_none=True)


def _render(store, body, session, result):
    from .sop_post_pdf import render

    guide = result.guide
    raw = render(guide, result.assets, result.steps_per_page)
    # A slow render cannot deliver a withdrawn guide or an expired visitor grant.
    with store.transaction() as db:
        store.state(db)
        fresh = _read(db, body.model_copy(update={"view": "status", "revision": guide.revision}), session)
        if not fresh or not fresh.guide.printable or not sop_posts.origin():
            return None
    name = f"{guide.procedure_id}-rev-{guide.revision}-{guide.language}.pdf"
    return _file(guide, raw, "application/pdf", name)


def _response(store, body):
    with store.transaction() as db:
        store.state(db)
        row = _row(db, body.token)
        if not row or bool(row["folder"]) != (body.view == "folder"):
            return _MISSING
        protected = bool(row["verifier"] and not _visitor(db, body.token, body.session))
    session = body.session
    if protected:
        session = _new_visitor(store, row, body) if body.password else None
        if not session or session == "busy":
            return _reply(PublicGuide(status="busy" if session else "password"))
    with store.transaction() as db:
        store.state(db)
        value = _read(db, body, session)
        if not value:
            return _MISSING
        guide = value.guide
    if body.view == "pdf":
        guide = _render(store, body, session, value)
        if not guide:
            return _MISSING
    if protected:
        guide = guide.model_copy(update={"session": session})
    return _reply(guide)


def execute_post(store, body):
    if not sop_posts.origin():
        return _MISSING
    if not _READERS.acquire(blocking=False):
        return _reply(PublicGuide(status="busy"))
    try:
        if body.view != "pdf":
            return _response(store, body)
        if not _PAPER.acquire(blocking=False):
            return _reply(PublicGuide(status="busy"))
        try:
            return _response(store, body)
        finally:
            _PAPER.release()
    except LeanConflict:
        return _MISSING
    finally:
        _READERS.release()
