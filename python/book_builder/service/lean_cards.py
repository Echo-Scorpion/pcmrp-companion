"""Locked Kanban commands. These never post stock, submit orders or create planning demand."""

from psycopg.types.json import Jsonb
from pydantic import ValidationError

from .company_catalog import require_tags
from .kanban_access import policy
from .kanban_catalog import current
from .kanban_labels import label_status
from .kanban_links import card_links
from .kanban_values import KanbanDesign
from .lean_instructions import approved_versions
from .lean_kanban import CardChange, KanbanCard, RefillEvent, SaveCards, next_refill
from .lean_values import LeanCardResult, LeanConflict, LeanReceipt, stored
from .sop_scope import normalized
from .systems import require_system
from .users import authorize_permission


def _check_card(connection, actor, change, *, approving=False):
    card = change.card
    latest = current(connection, card.card_id)
    if int(change.expected_version) != (latest["version"] if latest else 0):
        raise LeanConflict("stale_lean")
    if latest and latest["state"] in ("requested", "reordered"):
        raise LeanConflict("lean_open_pull")
    if card.supplier or (latest and latest["card"].get("supplier")):
        # A redacted view must never overwrite the buyer's retained terms.
        authorize_permission(connection, actor, "purchasing")
    if not approving:
        if card.design and card.design.tags:
            previous = ((latest["card"].get("design") or {}).get("tags") or ()) if latest else ()
            require_tags(connection, card.design.tags, previous, area="kanban")
        pending = (
            latest["pending"]
            if latest
            else connection.execute(
                "SELECT 1 FROM companion_service.kanban_submissions s LEFT JOIN companion_service.kanban_decisions d "
                "USING(submission) WHERE card_id=%s AND d.submission IS NULL",
                (card.card_id,),
            ).fetchone()
        )
        if pending:
            raise LeanConflict("kanban_pending")
    # An unchanged reference survives disabling Procedures. A new or revived link needs a current approval.
    base = None
    if latest:
        prior = latest["card"]
        base = {
            "procedure_id": prior.get("procedure_id"),
            "second_procedure_id": prior.get("second_procedure_id"),
            "retired": latest["retired"],
            "qr_target": (prior.get("design") or {}).get("qr_target"),
        }
    return card_links(base, card)


def _check_links(connection, actor, linked):
    if linked:
        require_system(connection, actor, "procedures")
        if set(approved_versions(connection, linked)) != linked:
            raise LeanConflict("lean_not_approved")


def _publish(connection, card, base_version, author, note, submission=None):
    version = base_version + 1
    design = card.design or KanbanDesign()
    search = " ".join(
        filter(
            None,
            (
                card.card_id,
                card.part_number,
                card.description,
                card.used_for,
                card.source_kind,
                card.source,
                card.area,
                card.bin,
                card.second_bin,
                card.procedure_id,
                card.second_procedure_id,
                design.item_code,
                design.barcode,
                design.code128,
                design.custom_field_1,
                design.custom_field_2,
                *design.tags,
            ),
        )
    )
    connection.execute(
        "INSERT INTO companion_service.lean_cards(card_id,version,part_number,retired,search_key,card,actor_sid) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s)",
        (
            card.card_id,
            version,
            card.part_number,
            card.retired,
            search.casefold(),
            Jsonb(card.model_dump(mode="json")),
            author,
        ),
    )
    connection.execute(
        "INSERT INTO companion_service.kanban_publications(card_id,version,note,tags,submission) VALUES (%s,%s,%s,%s,%s)",
        (card.card_id, version, note, [normalized(tag) for tag in design.tags], submission),
    )
    return version


def save(connection, actor, batch, *, expected_review=None):
    revision, settings = policy(connection)
    if expected_review is not None and expected_review != settings.approval_required:
        raise LeanConflict("kanban_policy")
    if (batch.expected_policy is not None and revision != batch.expected_policy) or (
        settings.approval_required and (batch.expected_policy is None or not batch.note)
    ):
        raise LeanConflict("kanban_policy")
    # The service state is locked. Validate every row before writing the first one.
    linked = {link for change in batch.rows for link in _check_card(connection, actor, change)}
    _check_links(connection, actor, linked)
    results = []
    for change in batch.rows:
        card = change.card
        if not int(change.expected_version) and (not card.design or not card.design.headings):
            # Snapshot today's wording only for new cards. Later edits never silently relabel an existing bin.
            design = (card.design or KanbanDesign()).model_copy(update={"headings": settings.headings})
            card = card.model_copy(update={"design": design})
        if settings.approval_required:
            version = connection.execute(
                "INSERT INTO companion_service.kanban_submissions(card_id,base_version,card,note,actor_sid) "
                "VALUES (%s,%s,%s,%s,%s) RETURNING submission",
                (
                    card.card_id,
                    int(change.expected_version),
                    Jsonb(card.model_dump(mode="json")),
                    batch.note,
                    actor.sid,
                ),
            ).fetchone()["submission"]
        else:
            version = _publish(connection, card, int(change.expected_version), actor.sid, batch.note)
        if expected_review is not None:
            results.append(
                LeanCardResult(
                    key=card.card_id,
                    previous=change.expected_version,
                    version=None if expected_review else str(version),
                    submission=str(version) if expected_review else None,
                )
            )
    single = len(batch.rows) == 1
    outcome = "kanban_submitted" if settings.approval_required else "saved"
    reference = card.card_id if single else str(len(batch.rows))
    if results:
        return LeanReceipt(
            contract="companion-v1",
            context=batch.expected_context,
            outcome=outcome,
            revision=str(version) if single else "0",
            reference=reference,
            card_results=tuple(results),
        )
    return outcome, version if single else 0, reference


def bulk(connection, actor, batch):
    changes = []
    units = set()
    purchase_units = set()
    patch = batch.patch.model_dump(mode="json", exclude_none=True)
    clear = patch.pop("clear_supplier", False)
    if patch.pop("clear_second_bin", False):
        patch["second_bin"] = None
    if patch.pop("clear_description", False):
        patch["description"] = None
    design_patch = {key: patch.pop(key) for key in list(patch) if key in KanbanDesign.model_fields}
    for item in batch.cards:
        row = current(connection, item.key)
        if not row or row["version"] != int(item.version) or row["retired"]:
            raise LeanConflict("stale_lean")
        data = row["card"] | patch
        units.add(data["stock_unit"].casefold())
        if len(units) > 1 and ("trigger" in patch or "refill" in patch):
            raise LeanConflict("kanban_patch")
        if "order_quantity" in patch:
            purchase_units.add((data.get("order_unit") or "").casefold())
            if len(purchase_units) > 1:
                raise LeanConflict("kanban_patch")
        previous = row["card"]
        changed_type = data["source_kind"] != previous["source_kind"]
        if changed_type and not patch.get("source"):
            raise LeanConflict("kanban_patch")
        leaving_buy = changed_type and previous["source_kind"] == "buy"
        if leaving_buy:
            data.pop("order_unit", None)
            data.pop("order_quantity", None)
        changed_supplier = leaving_buy or (
            data["source_kind"] == "buy" and (changed_type or data["source"] != previous["source"])
        )
        if changed_supplier or clear:
            design = dict(data.get("design") or {})
            if changed_supplier:
                design.pop("item_code", None)
            if not patch.get("supplier"):
                data.pop("supplier", None)
                if design.get("qr_target") in ("supplier", "supplier2"):
                    design["qr_target"] = "refill"
            data["design"] = design
        if design_patch:
            data["design"] = (data.get("design") or {}) | design_patch
        try:
            changes.append(CardChange(expected_version=item.version, card=stored(KanbanCard, data)))
        except ValidationError as error:
            raise LeanConflict("kanban_patch") from error
    command = SaveCards(
        expected_context=batch.expected_context,
        rows=tuple(changes),
        note=batch.note,
        expected_policy=batch.expected_policy,
    )
    if batch.expected_review is None:
        return save(connection, actor, command)
    return save(connection, actor, command, expected_review=batch.expected_review)


def review(connection, actor, command):
    submission = int(command.submission)
    row = connection.execute(
        "SELECT s.* FROM companion_service.kanban_submissions s LEFT JOIN companion_service.kanban_decisions d "
        "USING(submission) WHERE s.submission=%s AND d.submission IS NULL",
        (submission,),
    ).fetchone()
    if not row:
        raise LeanConflict("stale_lean")
    author = row["actor_sid"]
    if (actor.sid == author) != (command.decision == "withdraw"):
        raise LeanConflict("kanban_review")
    card = stored(KanbanCard, row["card"])
    if command.decision == "approve":
        change = CardChange(expected_version=str(row["base_version"]), card=card)
        linked = _check_card(connection, actor, change, approving=True)
        _check_links(connection, actor, linked)
    connection.execute(
        "INSERT INTO companion_service.kanban_decisions(submission,decision,note,actor_sid) VALUES (%s,%s,%s,%s)",
        (submission, command.decision, command.note, actor.sid),
    )
    if command.decision == "approve":
        version = _publish(connection, card, row["base_version"], author, row["note"], submission)
        return "kanban_approved", version, row["card_id"]
    outcome = "kanban_returned" if command.decision == "return" else "kanban_withdrawn"
    return outcome, submission, row["card_id"]


def confirm(connection, actor, batch):
    outcomes = {
        "place": "labels_confirmed",
        "queue": "kanban_queued",
        "unqueue": "kanban_unqueued",
        "printed": "kanban_printed",
    }
    for index, item in enumerate(batch.cards):
        row = current(connection, item.key)
        if not row or row["version"] != int(item.version) or row["retired"]:
            raise LeanConflict("stale_lean")
        if batch.expected_prints and int(batch.expected_prints[index]) != (row["print_id"] or 0):
            raise LeanConflict("stale_lean")
        first_placement = None
        if batch.action in ("place", "printed"):
            status = label_status(row, batch.action, batch.layout)
            if batch.action == "place" and status == "placed":
                first_placement = connection.execute(
                    "INSERT INTO companion_service.lean_labels(card_id,version,actor_sid) VALUES (%s,%s,%s) "
                    "ON CONFLICT (card_id,version) DO NOTHING RETURNING confirmed_at",
                    (item.key, int(item.version), actor.sid),
                ).fetchone()
        elif batch.action == "unqueue":
            if row["print_status"] != "queued":
                raise LeanConflict("lean_transition")
            previous = connection.execute(
                "SELECT status FROM companion_service.kanban_prints WHERE card_id=%s AND version=%s "
                "AND status <> 'queued' ORDER BY print_id DESC LIMIT 1",
                (item.key, int(item.version)),
            ).fetchone()
            if previous:
                status = previous["status"]
            else:
                placed = connection.execute(
                    "SELECT 1 FROM companion_service.lean_labels WHERE card_id=%s AND version=%s",
                    (item.key, int(item.version)),
                ).fetchone()
                status = "placed" if placed else "due"
        else:  # queue
            if row["print_status"] == "queued":
                continue
            status = "queued"
        # The original placement table remains readable by older clients. Share the exact
        # timestamp only on the first placement so a pre-upgrade event survives a reprint.
        confirmed_at = first_placement["confirmed_at"] if first_placement else None
        connection.execute(
            "INSERT INTO companion_service.kanban_prints(card_id,version,action,status,size,layout,actor_sid,recorded_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,COALESCE(%s::timestamptz,clock_timestamp()))",
            (item.key, int(item.version), batch.action, status, batch.size, batch.layout, actor.sid, confirmed_at),
        )
    return outcomes[batch.action], 0, str(len(batch.cards))


def refill(connection, actor, command):
    row = current(connection, command.card_id)
    if not row or row["retired"] or row["version"] != int(command.version):
        raise LeanConflict("stale_lean")
    previous = stored(RefillEvent, row["details"]) if row["details"] else None
    card = stored(KanbanCard, row["card"])
    line = None
    if command.line:
        from .kanban_supply import checked_line

        line = checked_line(connection, card, command.line)
    event = next_refill(command, previous, line, card=card)
    reference = f"{command.card_id}/{command.version}/{event.request}"
    if event == previous:
        return "existing", event.event, reference
    connection.execute(
        "INSERT INTO companion_service.lean_refills(card_id,version,event,state,details,actor_sid) "
        "VALUES (%s,%s,%s,%s,%s,%s)",
        (
            command.card_id,
            int(command.version),
            int(event.event),
            event.state,
            Jsonb(event.model_dump(mode="json")),
            actor.sid,
        ),
    )
    outcome = "partly_refilled" if command.action == "refill" and event.state != "refilled" else event.state
    return outcome, event.event, reference
