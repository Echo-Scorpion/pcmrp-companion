"""Resolve a selected publication, pin or response without following a newer revision."""

import base64
import json
from hashlib import sha256
from uuid import UUID

from . import controlled_library, controlled_streams
from .api_contract import DocumentNotFound
from .controlled_values import (
    CHUNK_BYTES,
    PAGE_SIZE,
    ControlledActor,
    ControlledCard,
    ControlledContent,
    ControlledDefinition,
    ControlledDetail,
    ControlledEntry,
    ControlledItem,
    ControlledLink,
    ControlledPage,
    ControlledPublication,
)
from .store import StoreConflict

_COLUMNS = """
    p.code,p.revision,p.label,p.kind,p.title,p.scope,p.reason,p.actor_sid,p.actor_name,p.recorded_at,
    p.definition #> '{organization,document_type}' AS document_type,
    w.actor_sid AS withdrawn_sid,w.actor_name AS withdrawn_name,w.recorded_at AS withdrawn_at,
    w.reason AS withdrawal_reason,latest.revision AS latest_revision,latest.label AS latest_label
"""
_PUBLICATIONS = """
    FROM companion_service.controlled_publications p
    JOIN LATERAL (
        SELECT revision,label FROM companion_service.controlled_publications
        WHERE system_id=p.system_id AND code=p.code ORDER BY revision DESC LIMIT 1
    ) AS latest ON true
    LEFT JOIN companion_service.controlled_withdrawals w
    ON (w.system_id,w.code,w.revision)=(p.system_id,p.code,p.revision)
"""
_LINK_COLUMNS = """
    , l.link_id,l.scope AS link_scope,l.note AS link_note,l.actor_sid AS issued_sid,
    l.actor_name AS issued_name,l.recorded_at AS issued_at,
    e.version,e.stage,e.actor_sid AS updated_sid,e.actor_name AS updated_name,
    e.recorded_at AS updated_at,e.exceptions
"""
_LINKS = """
    JOIN companion_service.controlled_links l
    ON (l.system_id,l.code,l.revision)=(p.system_id,p.code,p.revision)
    LEFT JOIN LATERAL (
        SELECT version,stage,actor_sid,actor_name,recorded_at,exceptions,note,reason,answers FROM companion_service.controlled_entries
        WHERE link_id=l.link_id ORDER BY version DESC LIMIT 1
    ) AS e ON true
"""


def _actor(row, prefix=""):
    if prefix:
        if row[prefix + "_sid"] is None:
            return None
        return ControlledActor(sid=row[prefix + "_sid"], name=row[prefix + "_name"], at=row[prefix + "_at"].isoformat())
    return ControlledActor(sid=row["actor_sid"], name=row["actor_name"], at=row["recorded_at"].isoformat())


def _item(row, value=None):
    withdrawn = _actor(row, "withdrawn")
    status = "withdrawn" if withdrawn else "current" if row["revision"] == row["latest_revision"] else "superseded"
    publication = ControlledPublication(
        code=row["code"],
        revision=str(row["revision"]),
        label=row["label"],
        title=row["title"],
        kind=row["kind"],
        document_type=row.get("document_type"),
        scope=row["scope"],
        reason=row["reason"],
        approved=_actor(row),
        withdrawn=withdrawn,
        withdrawal_reason=row["withdrawal_reason"],
        latest_revision=str(row["latest_revision"]),
        latest_label=row["latest_label"],
        status=status,
    )
    link = None
    if row.get("link_id"):
        link = ControlledLink(
            link_id=str(row["link_id"]),
            scope=row["link_scope"],
            note=row["link_note"],
            issued=_actor(row, "issued"),
            version=str(row["version"] or 0),
            stage=row["stage"],
            updated=_actor(row, "updated"),
            exceptions=tuple(row["exceptions"] or ()),
        )
    card = None
    if "work_count" in row:
        value = value or definition(row)
        card = ControlledCard(
            organization=value.organization,
            review_due=bool(row["review_due"]),
            work_count=row["work_count"],
            file=value.file,
            pages=value.pages,
            source=value.source,
            reference=value.reference,
            source_version=value.source_version,
            field_count=len(value.fields),
            field_labels=tuple(field.label for field in value.fields[:3]),
        )
    return ControlledItem(publication=publication, link=link, card=card)


def _select(linked, detail=False):
    columns = _COLUMNS + (_LINK_COLUMNS if linked else "")
    if detail:
        columns += f""",p.definition,{controlled_library.DUE} AS review_due,
            (SELECT count(*) FROM companion_service.controlled_links usage
             WHERE (usage.system_id,usage.code,usage.revision)=(p.system_id,p.code,p.revision)) AS work_count"""
    return "SELECT " + columns + _PUBLICATIONS + (_LINKS if linked else "")


def list_items(connection, envelope, system, query):
    linked = query.view == "links"
    filters, params = controlled_library.conditions(system, query)
    summary = None
    if query.include_summary:
        source = _PUBLICATIONS + (_LINKS if linked else "") + filters
        summary = controlled_library.summary(connection, system, query, source, params)
    rows = connection.execute(
        _select(linked, query.include_summary)
        + filters
        + " AND "
        + controlled_library.selected_status(query)
        + " ORDER BY "
        + controlled_library.ordering(query)
        + " LIMIT %s OFFSET %s",
        (*params, PAGE_SIZE + 1, query.offset),
    ).fetchall()
    return ControlledPage(
        **envelope,
        items=tuple(_item(row) for row in rows[:PAGE_SIZE]),
        next_offset=query.offset + PAGE_SIZE if len(rows) > PAGE_SIZE else None,
        summary=summary,
    )


def definition(row):
    return ControlledDefinition.model_validate_json(json.dumps(row["definition"]))


def detail(connection, envelope, system, query):
    if query.link_id:
        row = connection.execute(
            _select(True, True) + " WHERE p.system_id=%s AND l.link_id=%s", (system, UUID(query.link_id))
        ).fetchone()
    else:
        row = connection.execute(
            _select(False, True)
            + " WHERE p.system_id=%s AND p.code=%s AND p.revision=coalesce(%s::bigint,latest.revision)",
            (system, query.code, query.revision),
        ).fetchone()
    if not row:
        raise DocumentNotFound
    value = definition(row)
    item = _item(row, value)
    entry = None
    if item.link and (query.version or item.link.version != "0"):
        saved = connection.execute(
            "SELECT * FROM companion_service.controlled_entries WHERE link_id=%s AND version=%s",
            (row["link_id"], int(query.version or item.link.version)),
        ).fetchone()
        if not saved:
            raise DocumentNotFound
        entry = ControlledEntry(
            version=str(saved["version"]),
            stage=saved["stage"],
            answers=tuple(saved["answers"]),
            exceptions=tuple(saved["exceptions"]),
            note=saved["note"],
            reason=saved["reason"],
            recorded=_actor(saved),
        )
    return ControlledDetail(
        **envelope, publication=item.publication, link=item.link, card=item.card, entry=entry, definition=value
    )


def content(connection, envelope, query):
    row = connection.execute(
        "SELECT p.definition,f.content FROM companion_service.controlled_publications p "
        "JOIN companion_service.controlled_files f ON f.sha256=p.file_sha256 "
        "WHERE p.system_id='documents' AND p.code=%s AND p.revision=%s AND f.sha256=%s",
        (query.code, int(query.revision), query.sha256),
    ).fetchone()
    if not row:
        raise DocumentNotFound
    file, original = definition(row).file, row["content"]
    if file.sha256 != query.sha256:
        raise StoreConflict("Managed original does not match its approved revision")
    if original is None:
        original = controlled_streams.read_part(connection, file, query.offset)
    elif sha256(original).hexdigest() != file.sha256 or len(original) != file.byte_length:
        raise StoreConflict("Managed original does not match its approved revision")
    elif query.offset is not None:
        if query.offset >= file.byte_length:
            raise DocumentNotFound
        original = original[query.offset : query.offset + CHUNK_BYTES]
    return ControlledContent(
        **envelope,
        offset=query.offset,
        code=query.code,
        revision=query.revision,
        file=file,
        data_base64=base64.b64encode(original).decode("ascii"),
    )
