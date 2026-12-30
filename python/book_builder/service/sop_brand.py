"""Signed company mark for new procedure drafts. Approved copies retain their own mark."""

from psycopg.types.json import Jsonb

from .api_contract import Cursor
from .lean_values import LeanBody, LeanConflict, LeanResponse, LeanText
from .sop_brand_schema import has_sop_brand
from .sop_values import SopBrand
from .store import Forbidden


class SopBrandQuery(LeanBody):
    """Only the signed account and instance are needed."""


class SopBrandPolicy(LeanResponse):
    available: bool
    revision: Cursor
    brand: SopBrand | None


class SopBrandChange(LeanBody):
    expected_revision: Cursor
    brand: SopBrand | None
    note: LeanText


def authorize(role, body):
    # The service already requires Procedures supervisor access. Recheck the
    # administrative role for the write, including exact command replays.
    if isinstance(body, SopBrandChange) and role != "Administrator":
        raise Forbidden("Only an administrator can change the company mark")


def _current(db):
    if not has_sop_brand(db):
        return {"available": False, "revision": "0", "brand": None}
    row = db.execute(
        "SELECT revision::text AS revision,brand FROM companion_service.sop_brand_changes "
        "ORDER BY revision DESC LIMIT 1"
    ).fetchone()
    return {"available": True, **(row or {"revision": "0", "brand": None})}


def report(db, _actor, _query, _role):
    return _current(db)


def configure(db, actor, command):
    # The signed command holds the service state lock. Null selects the
    # installed badge. An empty object explicitly suppresses that badge.
    before = _current(db)
    if not before["available"] or before["revision"] != command.expected_revision:
        raise LeanConflict("stale_lean")
    revision = int(before["revision"]) + 1
    mark = None if command.brand is None else Jsonb(command.brand.model_dump(mode="json"))
    db.execute(
        "INSERT INTO companion_service.sop_brand_changes(revision,brand,note,actor_sid) VALUES (%s,%s,%s,%s)",
        (revision, mark, command.note, actor.sid),
    )
    return "sop_configured", revision, "Brand"
