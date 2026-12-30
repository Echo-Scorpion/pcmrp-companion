"""Authenticated document approvals, pinned operation instructions and form evidence."""

from hashlib import sha256
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from . import controlled_content, controlled_read, controlled_streams
from .api_contract import ContextChanged, DocumentNotFound, parse_body
from .company_catalog import require_document_type, require_tags
from .controlled_values import (
    CHUNK_BYTES,
    CONTROLLED_ROUTES,
    VERSIONED_SOURCES,
    WORD_MIME,
    ControlledApproval,
    ControlledConflict,
    ControlledContentQuery,
    ControlledDefinition,
    ControlledDocumentApproval,
    ControlledPin,
    ControlledQuery,
    ControlledReceipt,
    ControlledSelection,
    ControlledSubmission,
    ControlledUpload,
    ControlledUploadReceipt,
    ControlledWithdrawal,
)
from .systems import require_system
from .users import authorize_permission

_MODELS = {path: (request, response) for path, _, request, response in CONTROLLED_ROUTES}


def _latest(connection, system, code):
    return connection.execute(
        "SELECT p.revision,p.kind,p.definition->'organization'->'tags' AS tags,"
        "p.definition #>> '{organization,document_type,id}' AS type_id,w.revision AS withdrawn "
        "FROM companion_service.controlled_publications p "
        "LEFT JOIN companion_service.controlled_withdrawals w USING (system_id,code,revision) "
        "WHERE p.system_id=%s AND p.code=%s ORDER BY p.revision DESC LIMIT 1",
        (system, code),
    ).fetchone()


def _current(connection, system, command):
    row = _latest(connection, system, command.code)
    if not row or row["withdrawn"] or row["revision"] != int(command.revision):
        raise ControlledConflict("stale_publication")


def _approve(connection, identity, system, change, verified):
    current = _latest(connection, system, change.code)
    kind = change.kind if system == "documents" else "form"
    expected = int(change.expected_revision)
    if (current["revision"] if current else 0) != expected or (current and current["kind"] != kind):
        raise ControlledConflict("stale_publication")
    if connection.execute(
        "SELECT 1 FROM companion_service.controlled_publications WHERE system_id=%s AND code=%s AND label=%s",
        (system, change.code, change.label),
    ).fetchone():
        raise ControlledConflict("duplicate_label")

    if change.organization:
        require_tags(
            connection,
            change.organization.tags,
            (current["tags"] or ()) if current else (),
            conflict=ControlledConflict,
        )
    file = pages = source = reference = source_version = None
    fields = ()
    if isinstance(change, ControlledDocumentApproval):
        require_document_type(connection, change, current)
        source, reference, source_version = change.source, change.reference, change.source_version
        if change.reuse_revision:
            # A new approval can restore a previous file only from this same record.
            earlier = connection.execute(
                "SELECT definition FROM companion_service.controlled_publications "
                "WHERE system_id='documents' AND code=%s AND revision=%s AND file_sha256=%s",
                (change.code, int(change.reuse_revision), change.sha256),
            ).fetchone()
            if not earlier:
                raise ControlledConflict("invalid_original")
            retained = controlled_read.definition(earlier)
            # Never let a restored file acquire a different external identity.
            # Legacy versions with incomplete provenance require an explicit
            # value for each missing part, without rewriting the old approval.
            if retained.source in VERSIONED_SOURCES and (
                source != retained.source
                or (retained.reference and reference != retained.reference)
                or (retained.source_version and source_version != retained.source_version)
            ):
                raise ControlledConflict("source_mismatch")
            file, pages = retained.file, retained.pages
        else:
            storage = controlled_streams if isinstance(verified, controlled_streams.Transfer) else controlled_content
            file, pages = storage.retain(connection, identity[0], change, verified)
        if file.media_type == WORD_MIME and kind != "sop":
            raise ControlledConflict("invalid_original")
    else:
        fields = change.fields
    definition = ControlledDefinition(
        instructions=change.instructions,
        organization=change.organization,
        fields=fields,
        file=file,
        pages=pages,
        source=source,
        reference=reference,
        source_version=source_version,
    )
    connection.execute(
        "INSERT INTO companion_service.controlled_publications "
        "(system_id,code,revision,label,kind,title,scope,definition,file_sha256,reason,actor_sid,actor_name) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            system,
            change.code,
            expected + 1,
            change.label,
            kind,
            change.title,
            Jsonb(change.scope.keys_only()),
            Jsonb(definition.model_dump(mode="json")),
            file.sha256 if file else None,
            change.reason,
            *identity,
        ),
    )
    return {"code": change.code, "revision": str(expected + 1)}


def _withdraw(connection, identity, system, change):
    # A superseded release can still have open work. Withdraw only the
    # selected approval, even if another approval arrived since it was read.
    withdrawn = connection.execute(
        "INSERT INTO companion_service.controlled_withdrawals "
        "(system_id,code,revision,reason,actor_sid,actor_name) "
        "SELECT system_id,code,revision,%s,%s,%s FROM companion_service.controlled_publications "
        "WHERE system_id=%s AND code=%s AND revision=%s "
        "ON CONFLICT (system_id,code,revision) DO NOTHING RETURNING revision",
        (change.reason, *identity, system, change.code, int(change.revision)),
    ).fetchone()
    if not withdrawn:
        raise ControlledConflict("stale_publication")
    return {"code": change.code, "revision": change.revision}


def _pin(connection, identity, system, change):
    _current(connection, system, change)
    change.scope.require_target(system)
    scope = change.scope.keys_only()
    args = (system, change.code, int(change.revision))
    publication = connection.execute(
        "SELECT scope FROM companion_service.controlled_publications WHERE system_id=%s AND code=%s AND revision=%s",
        args,
    ).fetchone()
    if any(scope.get(key) != value for key, value in publication["scope"].items()):
        raise ControlledConflict("scope_mismatch")
    # Adding or omitting descriptive details must not create a second open
    # attempt. A distinct, explicitly identified BOM occurrence is separate.
    work_id = change.scope.operation_identity()
    match = "l.scope=%s"
    values = (Jsonb(scope),)
    if work_id:
        match = "l.scope @> %s AND (l.scope->>'occurrence') IS NOT DISTINCT FROM %s::text"
        values = (Jsonb(work_id), change.scope.occurrence)
    existing = connection.execute(
        "SELECT l.scope FROM companion_service.controlled_links l "
        "WHERE l.system_id=%s AND l.code=%s AND l.revision=%s AND "
        + match
        + " AND NOT EXISTS (SELECT 1 FROM companion_service.controlled_entries e "
        "WHERE e.link_id=l.link_id AND e.stage='complete') LIMIT 1",
        (*args, *values),
    ).fetchone()
    if existing:
        if any(scope[k] != existing["scope"][k] for k in scope.keys() & existing["scope"].keys()):
            raise ControlledConflict("scope_mismatch")
        raise ControlledConflict("already_issued")
    link = uuid4()
    connection.execute(
        "INSERT INTO companion_service.controlled_links "
        "(link_id,system_id,code,revision,scope,note,actor_sid,actor_name) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
        (link, *args, Jsonb(scope), change.note, *identity),
    )
    return {"code": change.code, "revision": change.revision, "link_id": str(link), "version": "0"}


def _respond(connection, identity, change):
    link = UUID(change.link_id)
    issue = connection.execute(
        "SELECT p.code,p.revision,p.definition,w.revision AS withdrawn "
        "FROM companion_service.controlled_links l "
        "JOIN companion_service.controlled_publications p USING (system_id,code,revision) "
        "LEFT JOIN companion_service.controlled_withdrawals w USING (system_id,code,revision) "
        "WHERE l.system_id='forms' AND l.link_id=%s",
        (link,),
    ).fetchone()
    if not issue:
        raise DocumentNotFound
    last = connection.execute(
        "SELECT version,stage FROM companion_service.controlled_entries WHERE link_id=%s ORDER BY version DESC LIMIT 1",
        (link,),
    ).fetchone()
    current = last["version"] if last else 0
    change.validate_transition(current, last["stage"] if last else None, withdrawn=issue["withdrawn"] is not None)
    exceptions = change.validate_answers(controlled_read.definition(issue).fields)
    connection.execute(
        "INSERT INTO companion_service.controlled_entries "
        "(link_id,version,stage,answers,exceptions,note,reason,actor_sid,actor_name) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            link,
            current + 1,
            change.stage,
            Jsonb(change.model_dump(mode="json")["answers"]),
            exceptions,
            change.note,
            change.reason,
            *identity,
        ),
    )
    return {
        "code": issue["code"],
        "revision": str(issue["revision"]),
        "link_id": change.link_id,
        "version": str(current + 1),
    }


def _guard(connection, actor, system, change):
    supervise = not isinstance(change, ControlledSubmission) or change.stage == "correct"
    require_system(connection, actor, system, supervise=supervise)
    # A supervisor grant alone cannot confer Engineering BOM editing rights.
    if isinstance(change, (ControlledPin, ControlledApproval)) and change.scope.occurrence:
        authorize_permission(connection, actor, "edit_bom_drafts")


def _replay(connection, key, fingerprint):
    row = connection.execute(
        "SELECT request_sha256,receipt FROM companion_service.controlled_commands WHERE actor_sid=%s AND command_id=%s",
        key,
    ).fetchone()
    if row and row["request_sha256"] != fingerprint:
        raise ControlledConflict("changed_command")
    return row["receipt"] if row else None


def _record(connection, actor, system, change, envelope, verified):
    if isinstance(change, ControlledUpload):
        resume_at = None
        if change.file.streamed:
            resume_at = controlled_streams.stage(connection, actor.sid, change, verified)
        else:
            controlled_content.stage_chunk(connection, actor.sid, change)
        return ControlledUploadReceipt(
            resume_at=resume_at,
            **envelope,
            upload_id=change.upload_id,
            received=min(change.offset + CHUNK_BYTES, change.file.byte_length),
        )
    employee = connection.execute(
        "SELECT account_name FROM companion_service.principals WHERE sid=%s", (actor.sid,)
    ).fetchone()
    identity = actor.sid, employee["account_name"]
    if isinstance(change, ControlledApproval):
        receipt = _approve(connection, identity, system, change, verified)
    elif isinstance(change, ControlledWithdrawal):
        receipt = _withdraw(connection, identity, system, change)
    elif isinstance(change, ControlledPin):
        receipt = _pin(connection, identity, system, change)
    else:
        receipt = _respond(connection, identity, change)
    return ControlledReceipt(**envelope, **receipt)


def _write(store, actor, system, request, change, envelope):
    key = actor.sid, UUID(request.command_id)
    # Keep replay compatible with existing approvals that have no source version.
    exclude = (
        {"source_version"} if isinstance(change, ControlledDocumentApproval) and not change.source_version else None
    )
    fingerprint = sha256((request.path + "\n" + change.model_dump_json(exclude=exclude)).encode()).hexdigest()
    verified = None
    last_chunk = isinstance(change, ControlledUpload) and change.offset + CHUNK_BYTES >= change.file.byte_length
    if last_chunk or (isinstance(change, ControlledDocumentApproval) and change.upload_id):
        with store.transaction() as connection:
            store.state(connection)
            _guard(connection, actor, system, change)
            if previous := _replay(connection, key, fingerprint):
                return previous
            if last_chunk and change.file.streamed:
                verified = controlled_streams.verify_last(connection, actor.sid, change)
            elif last_chunk:
                file, content = change.file, controlled_content.candidate(connection, actor.sid, change)
            else:
                verified = controlled_streams.completed(connection, actor.sid, change)
                if verified is None:
                    file, content = controlled_content.assembled(connection, actor.sid, change)
        if verified is None:
            verified = file, controlled_content.validate_original(file, content), content

    with store.transaction(write=True) as connection:
        store.state(connection, lock=True)
        _guard(connection, actor, system, change)
        if previous := _replay(connection, key, fingerprint):
            return previous
        receipt = _record(connection, actor, system, change, envelope, verified).model_dump(mode="json")
        connection.execute(
            "INSERT INTO companion_service.controlled_commands VALUES (%s,%s,%s,%s)",
            (*key, fingerprint, Jsonb(receipt)),
        )
        return receipt


def execute_controlled(store, actor, context, request):
    model, _ = _MODELS[request.path]
    value = parse_body(request.body, model)
    if value.expected_context != context:
        raise ContextChanged
    envelope = {"contract": "companion-v1", "context": context}
    system = "forms" if request.path.startswith("/forms/") else "documents"
    if isinstance(value, (ControlledQuery, ControlledSelection, ControlledContentQuery)):
        with store.transaction() as connection:
            store.state(connection)
            # Every export page and saved version rechecks the supervisor
            # grant, even if it changed after opening the Excel preview.
            exporting = isinstance(value, (ControlledQuery, ControlledSelection)) and value.for_export
            require_system(connection, actor, system, supervise=exporting)
            if isinstance(value, ControlledQuery):
                response = controlled_read.list_items(connection, envelope, system, value)
            elif isinstance(value, ControlledSelection):
                response = controlled_read.detail(connection, envelope, system, value)
            else:
                response = controlled_read.content(connection, envelope, value)
            return 200, response.model_dump(mode="json")
    try:
        return 200, _write(store, actor, system, request, value, envelope)
    except ControlledConflict as error:
        return 409, {"error": str(error)}
