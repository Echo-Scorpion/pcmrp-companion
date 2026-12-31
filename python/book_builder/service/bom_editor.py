"""Companion Preliminary revisions over the direct, unfiltered occurrences in a verified source BOM."""

import json
from collections import Counter
from contextlib import ExitStack
from datetime import date
from hashlib import sha256
from threading import Lock
from uuid import UUID

from psycopg.types.json import Jsonb

from .api_contract import ContextChanged, parse_body
from .bom_active import ACTIVE_BOMS, saved_through
from .bom_items import fill_new_item_numbers
from .bom_number_rule import ApprovedNumberRule
from .bom_release_evidence import ReleaseEvidence
from .bom_source import EngineeringSource
from .bom_values import (
    EngineeringBomDisplayLine,
    EngineeringBomLine,
    OpenEngineeringBom,
    SaveEngineeringBom,
)
from .policy import PolicyService
from .source_publication import SourcePublications
from .store import ServiceStore, StoreConflict, authorize
from .users import authorize_permission


def _digest(value):
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _source_occurrences(reader, number, revision):
    occurrences = Counter()
    lines = []
    raw_rows = list(reader.get_bom_components(number))
    for row in raw_rows:
        part = str(row["PARTNO"]).strip().upper()
        raw_item = row.get("ITEMNO")
        item = "" if raw_item is None else str(raw_item)
        occurrences[item, part] += 1
        identity = _digest([number, revision, item, part, occurrences[item, part]])
        lines.append(
            EngineeringBomLine(
                line_id="s-" + identity,
                part_number=part,
                item_number=item,
                quantity=row["QTYPER"],
                reference=row.get("REFDESMEMO") or "",
                effective_from=row.get("EFFDTE") or None,
                effective_to=row.get("EFFENDDTE") or None,
            )
        )
    fingerprint = _digest([number, revision, [line.model_dump() for line in lines]])
    if getattr(reader, "numeric_items", False):
        lines = [
            line
            for line, _ in sorted(
                zip(lines, raw_rows, strict=True),
                key=lambda pair: (int(pair[0].item_number or 0), pair[1]["physical_id"]),
            )
        ]
    return fingerprint, tuple(lines)


def source_structure(reader, number, *, analysis_only=False):
    parent = reader.get_part(number)
    if not parent:
        return None
    revision = str(parent.get("REV_LEVEL") or "")
    if analysis_only:
        fingerprint, lines = reader.analysis_index.occurrences(
            (number, revision), lambda: _source_occurrences(reader, number, revision)
        )
        # A design's basis is selected in this transaction. Never retain it
        # with the immutable occurrences, or consult unrelated routing records.
        return {"source_revision": revision, "source_fingerprint": parent.get("design_basis", fingerprint)}, lines
    fingerprint, lines = _source_occurrences(reader, number, revision)
    return {
        **({"new_design": True} if parent.get("new_design") else {}),
        "parent_part_number": number,
        "description": parent.get("DESCRIPT") or "",
        "unit": reader.stock_units([number]).get(number) or parent.get("UOM") or "",
        "part_kind": parent.get("PART_ASSY") or "",
        "part_category": reader.categories.get(number, ""),
        "source_comment": "",
        "source_routing": reader.routing(number),
        "source_revision": revision,
        "source_fingerprint": parent.get("design_basis", fingerprint),
    }, list(lines)


def _draft_children(connection, parts, *, presence_only=False):
    if not parts:
        return {}
    projection = "jsonb_array_length(lines)>0 AS has_children" if presence_only else "lines"
    rows = connection.execute(
        f"SELECT DISTINCT ON (parent_part_number,source_revision) parent_part_number,source_revision,{projection} "
        f"FROM {ACTIVE_BOMS} WHERE parent_part_number=ANY(%s) "
        "ORDER BY parent_part_number,source_revision,revision DESC",
        (list(parts),),
    )
    return {
        row["parent_part_number"]: row["has_children"]
        if presence_only
        else {line["part_number"] for line in row["lines"]}
        for row in rows
        if row["source_revision"] == (parts[row["parent_part_number"]].get("REV_LEVEL") or "")
    }


def _expandable(reader, connection, numbers, parts):
    children = reader.parents_with_components(numbers)
    children.update(
        number for number, present in _draft_children(connection, parts, presence_only=True).items() if present
    )
    return children


def _display_lines(reader, connection, lines, *, require_known=False, components=None):
    numbers = list({line.part_number for line in lines})
    parts = reader.get_parts_batch(numbers)
    if components:
        parts = parts | {number: item.part for number, item in components.items() if item.requirement}
    if require_known and len(parts) != len(numbers):
        return None
    units = reader.stock_units(numbers)
    children = _expandable(reader, connection, numbers, parts)
    result = []
    for line in lines:
        part = parts.get(line.part_number, {})
        pending = (components or {}).get(line.part_number)
        category = reader.categories.get(line.part_number, "")
        request = {}
        if pending:
            category = pending.category
            request = {"component_request": pending.request, "component_requirement": pending.requirement}
        result.append(
            EngineeringBomDisplayLine(
                **line.model_dump(),
                **request,
                description=part.get("DESCRIPT") or "",
                unit=units.get(line.part_number) or part.get("UOM") or "",
                has_children=line.part_number in children,
                part_category=category,
                part_kind=part.get("PART_ASSY") or "",
            ).model_dump(exclude_unset=True)
        )
    return result


def _links_to_parent(reader, connection, parent, lines):
    """Walk each reachable child once; guard both the source and other Preliminary BOMs."""
    frontier = {line.part_number for line in lines}
    visited = set()
    while frontier:
        if parent in frontier:
            return True
        visited.update(frontier)
        draft = _draft_children(connection, reader.get_parts_batch(list(frontier)))
        following = {child for children in draft.values() for child in children}
        for rows in reader.get_bom_components_batch(list(frontier)).values():
            following.update(str(row["PARTNO"]).strip().upper() for row in rows)
        frontier = following - visited
    return False


def _valid_dates(lines, source, previous):
    # Preserve a legacy date spelling, including blank/unknown source facts, when
    # editing an unrelated field. New or edited bounds must be valid calendar dates.
    known = {line.line_id: (line.effective_from, line.effective_to) for line in source}
    if previous:
        known.update({line["line_id"]: (line["effective_from"], line["effective_to"]) for line in previous["lines"]})
    for line in lines:
        bounds = (line.effective_from, line.effective_to)
        if known.get(line.line_id) == bounds:
            continue
        try:
            first, last = (date.fromisoformat(value) if value is not None else None for value in bounds)
        except ValueError:
            return False
        if (first and last and first > last) or any(
            d and d.isoformat() != text for d, text in zip((first, last), bounds, strict=True)
        ):
            return False
    return True


def _draft(row, connection, number, series, *, as_saved=False):
    from .bom_revision_history import RevisionLabels
    from .bom_routing import saved_edit

    return {key: row[key] for key in ("revision", "source_fingerprint", "actor_sid", "lines")} | {
        "revision_label": RevisionLabels(connection, [number]).at(
            number,
            series,
            row["revision"],
            row["saved_at"] if as_saved else None,
        ),
        "saved_at": row["saved_at"].isoformat(),
        "header_comment": row.get("header_comment") or "",
        "routing_edit": saved_edit(connection, number, series, row["revision"]),
    }


class ServiceBomEditor:
    def __init__(
        self,
        database,
        *,
        generations,
        source_instance,
        source_check_file=None,
        versions_from=None,
        material_impact=None,
        release_evidence: ReleaseEvidence | None = None,
        number_rule: ApprovedNumberRule | None = None,
    ):
        self.material_impact = material_impact
        self.release_evidence = release_evidence
        self.number_rule = number_rule
        self.source_check_file = source_check_file
        self.store = ServiceStore(database, source_instance=source_instance)
        self.sources = SourcePublications(database, generations=generations, source_instance=source_instance)
        self.policy = PolicyService(
            database, source_instance=source_instance, sources=self.sources, versions_from=versions_from
        )
        self._lock = Lock()
        self._generation = None
        self._reader = None
        self.release_writer = None
        self._resources = ExitStack()

    def close(self):
        with self._lock:
            self._resources.close()
            self._reader = None
            self._generation = None

    def _load_reader(self, generation_id):
        if self._generation != generation_id:
            retained = self.sources.retained(generation_id)
            if retained is None:
                raise StoreConflict("BOM source has not been published")
            with ExitStack() as new:
                reader, purchases = new.enter_context(retained.generation.open_reader())
                catalog = EngineeringSource(reader, retained.generation.directory / "source" / "BOM.DBF")
                catalog.purchases = purchases
                catalog.source_check_file = self.source_check_file
                self._resources.close()
                self._resources = new.pop_all()
                self._reader = catalog
                self._generation = generation_id
        return self._reader

    def execute(self, actor, context, request):
        if request.path not in ("/engineering/bom/save", "/engineering/bom/open"):
            from .bom_workspace import execute_workspace

            return execute_workspace(self, actor, context, request)
        write = request.path == "/engineering/bom/save"
        command = parse_body(request.body, SaveEngineeringBom if write else OpenEngineeringBom)
        if write and command.expected_context != context:
            raise ContextChanged
        result = self._open_or_save(actor, context, request, command, write=write)
        if result is None and not write:
            # Nothing has been shown or edited. Reselect once after releasing
            # the previous reader lock and reauthorize in fresh transactions.
            result = self._open_or_save(actor, context, request, command, write=False, reselect=True)
        return result if result is not None else (409, {"error": "stale_bom"})

    def _open_or_save(self, actor, context, request, command, *, write, reselect=False):
        """Return None only when publication won the race to select the active reader."""
        envelope = {"contract": "companion-v1", "context": context.model_dump()}
        # Source files are protected for the lifetime of the retained reader.
        # Verify once per published generation, outside the database mutation lock.
        with self._lock:
            # A retained reader is only a hint. An ordinary open can check its
            # generation, employee and policy in the same read-only transaction
            # as the draft below. Always authorize before opening a new source.
            generation_id = self._generation
            if write or reselect or generation_id is None:
                with self.store.transaction() as connection:
                    authorize(connection, actor)
                    if write:
                        authorize_permission(connection, actor, "edit_bom_drafts")
                    generation_id = self.store.state(connection)["active_generation"]
            reader = self._load_reader(generation_id) if generation_id else None
            if reader is None:
                raise StoreConflict("BOM source has not been published")
            with self.store.transaction(write=write) as connection:
                if not write:
                    state, _role = self.store.authorized_state(connection, actor)
                else:
                    state = self.store.state(connection, lock=True)
                    authorize_permission(connection, actor, "edit_bom_drafts")
                    key, digest = (
                        UUID(request.command_id),
                        _digest(
                            command.model_dump(
                                exclude=({"header_comment"} if command.header_comment is None else set())
                                | (set() if command.declined_through is not None else {"declined_through"})
                                | (set() if command.save_description else {"save_description"})
                                | (set() if command.unit_confirmations else {"unit_confirmations"})
                                | (
                                    set()
                                    if "component_requests" in command.model_fields_set
                                    else {"component_requests"}
                                )
                                | (set() if command.copy_origins else {"copy_origins"})
                                | (set() if "routing_edit" in command.model_fields_set else {"routing_edit"})
                            )
                        ),
                    )
                    replay = connection.execute(
                        "SELECT * FROM companion_service.preliminary_bom_revisions WHERE actor_sid=%s AND command_id=%s",
                        (actor.sid, key),
                    ).fetchone()
                    if replay:
                        if replay["input_sha256"] != digest:
                            return 409, {"error": "changed_command"}
                        return 200, envelope | {
                            "bom": replay["source"]
                            | {
                                "review_queue_available": True,
                                "draft": _draft(
                                    replay,
                                    connection,
                                    command.parent_part_number,
                                    replay["source_revision"],
                                    as_saved=True,
                                ),
                            }
                        }
                if state["active_generation"] != generation_id:
                    return None
                reader.select_policy(self.policy._read_values(connection, state["policy_revision"]))
                from .bom_design import with_design_parts

                reader = with_design_parts(reader, connection)
                source = source_structure(reader, command.parent_part_number)
                if source is None:
                    return 404, {"error": "not_found"}
                header, lines = source
                header["source_lines"] = _display_lines(reader, connection, lines)
                from .bom_direct_release import capture_status

                header["native_release"] = capture_status(connection, reader, command.parent_part_number, header, lines)
                if header["native_release"]:
                    from .bom_revision_history import RevisionLabels

                    native = header["native_release"]
                    native["revision_label"] = RevisionLabels(connection, [command.parent_part_number]).current(
                        command.parent_part_number,
                        header["source_revision"],
                        native["revision"],
                    )
                previous = connection.execute(
                    f"SELECT revision,source_fingerprint,saved_at,actor_sid,lines,header_comment FROM {ACTIVE_BOMS} "
                    "WHERE parent_part_number=%s AND source_revision=%s ORDER BY revision DESC LIMIT 1",
                    (command.parent_part_number, header["source_revision"]),
                ).fetchone()
                if not write:
                    high = saved_through(connection, command.parent_part_number, header["source_revision"])
                    if high > (previous["revision"] if previous else 0):
                        header["declined_through"] = high
                if write:
                    status, previous = self._append(
                        connection, reader, actor, key, digest, command, header, lines, previous
                    )
                    if status != 200:
                        return status, previous
                draft = (
                    _draft(previous, connection, command.parent_part_number, header["source_revision"])
                    if previous
                    else None
                )
                if draft and not write:
                    if reader.numeric_items and any(not line["item_number"] for line in draft["lines"]):
                        original = header
                        if draft["source_fingerprint"] != header["source_fingerprint"]:
                            original = connection.execute(
                                "SELECT source FROM companion_service.preliminary_bom_revisions "
                                "WHERE parent_part_number=%s AND source_revision=%s AND revision=%s",
                                (command.parent_part_number, header["source_revision"], draft["revision"]),
                            ).fetchone()["source"]
                        draft["lines"] = fill_new_item_numbers(draft["lines"], original["source_lines"])
                    # Child relationships can change after this revision. Refresh the navigation
                    # hint without altering the engineer's saved values or the command receipt.
                    numbers = {line["part_number"] for line in draft["lines"]}
                    children = _expandable(reader, connection, numbers, reader.get_parts_batch(numbers))
                    from .bom_component_ecns import current_requirements

                    requirements = current_requirements(connection, reader, draft["lines"])
                    for line in draft["lines"]:
                        number = line["part_number"]
                        line["has_children"] = number in children
                        if number in requirements:
                            line["component_requirement"] = requirements[number]
                            if requirements[number]:
                                continue
                        line["part_category"] = reader.categories.get(number, "")
                        line["part_kind"] = (reader.get_part(number) or {}).get("PART_ASSY") or ""
                return 200, envelope | {"bom": header | {"draft": draft, "review_queue_available": True}}

    @staticmethod
    def _append(connection, reader, actor, key, digest, command, header, source_lines, previous):
        from .bom_direct_release import capture_status, has_unresolved, parent_lock

        if not parent_lock(connection, command.parent_part_number) or has_unresolved(
            connection, command.parent_part_number
        ):
            return 409, {"error": "bom_capture_pending"}
        release = (
            header.get("native_release")
            if "native_release" in header
            else capture_status(connection, reader, command.parent_part_number, header, source_lines)
        )
        if release and release["state"] == "awaiting_capture":
            return 409, {"error": "bom_capture_pending"}
        if command.source_fingerprint != header["source_fingerprint"] or command.expected_revision != (
            previous["revision"] if previous else 0
        ):
            return 409, {"error": "stale_bom"}
        from .bom_workspace import IDENTITY, REVIEW, last_event

        parent = command.parent_part_number
        high = saved_through(connection, parent, header["source_revision"])
        closed = high if high > command.expected_revision else None
        if isinstance(command, SaveEngineeringBom) and command.declined_through != closed:
            return 409, {"error": "stale_bom"}
        lifecycle = last_event(connection, parent, "", 0, IDENTITY)
        status = (
            last_event(connection, parent, header["source_revision"], previous["revision"], REVIEW)
            if previous
            else None
        )
        if (lifecycle and lifecycle["status"] == "retired") or (status and status["status"] == "retired"):
            return 409, {"error": "invalid_bom_transition"}
        # A declined first BOM no longer authorizes the change from Part to
        # Assembly. New BOM records a fresh decision before appending its draft.
        if (
            closed
            and not previous
            and not source_lines
            and header["part_kind"] == "P"
            and not header.get("new_design")
            and not last_event(connection, parent, header["source_revision"], high + 1, ("create_first_bom",))
        ):
            return 409, {"error": "invalid_bom_transition"}
        old = {
            line["line_id"]: line["part_number"] for line in (previous["lines"] if previous else header["source_lines"])
        }
        new_parts = {line.part_number for line in command.lines if old.get(line.line_id) != line.part_number}
        if new_parts:
            retired = connection.execute(
                "SELECT DISTINCT ON(parent_part_number) status FROM companion_service.bom_workspace_events "
                "WHERE parent_part_number=ANY(%s) AND action=ANY(%s) "
                "ORDER BY parent_part_number,saved_at DESC,event_id DESC",
                (list(new_parts), list(IDENTITY)),
            )
            if any(row["status"] == "retired" for row in retired):
                return 409, {"error": "invalid_bom_transition"}
        from .bom_component_ecns import selected_components

        components = selected_components(connection, reader, command, previous)
        if components is None:
            return 409, {"error": "invalid_bom_component"}
        enriched = _display_lines(reader, connection, command.lines, require_known=True, components=components)
        if enriched is None or not _valid_dates(command.lines, source_lines, previous):
            return 400, {"error": "invalid_bom_component"}
        if reader.numeric_items:
            enriched = fill_new_item_numbers(enriched, header["source_lines"])
        old_rows = {line["line_id"]: line for line in (previous["lines"] if previous else header["source_lines"])}
        substituted = [
            (old_rows[r["line_id"]], r)
            for r in enriched
            if r["line_id"] in old_rows and old_rows[r["line_id"]]["part_number"] != r["part_number"]
        ]
        stock_units = reader.stock_units(sorted({a["part_number"] for a, _ in substituted}))
        for before, after in substituted:
            old_unit = stock_units.get(before["part_number"]) or before.get("unit", "")
            if old_unit.casefold() != after["unit"].casefold():
                acknowledgement = command.unit_confirmations.get(after["line_id"])
                if not acknowledgement or (
                    acknowledgement.from_unit.casefold(),
                    acknowledgement.to_unit.casefold(),
                    acknowledgement.quantity,
                ) != (old_unit.casefold(), after["unit"].casefold(), after["quantity"]):
                    return 400, {"error": "bom_unit_confirmation"}
        if _links_to_parent(reader, connection, command.parent_part_number, command.lines):
            return 400, {"error": "recursive_bom"}
        from .bom_routing import saved_edit, slots
        from .bom_workspace import event, revision

        explicit_routing = "routing_edit" in getattr(command, "model_fields_set", set())
        if release and release["revision"] == command.expected_revision:
            # Native comments now come from the actual refreshed source, even for old clients.
            explicit_routing = True
        routing = getattr(command, "routing_edit", None)
        official = header["source_routing"]
        if (
            explicit_routing
            and routing
            and (official["state"] != "available" or routing.expected_fingerprint != official["fingerprint"])
        ):
            return 409, {"error": "stale_bom"}

        origins = getattr(command, "copy_origins", ())
        for origin in origins:
            if origin.source_part_number == parent:
                return 400, {"error": "invalid_bom_component"}
            if origin.preliminary_revision:
                # A reviewer can decline the source while the copy form is open.
                # Keep that decision serialized with validation and the destination save.
                if not parent_lock(connection, origin.source_part_number):
                    return 409, {"error": "stale_bom"}
                original = revision(
                    connection,
                    origin.source_part_number,
                    origin.source_revision,
                    origin.preliminary_revision,
                    active_only=True,
                )
                if not original or original["source_fingerprint"] != origin.source_fingerprint:
                    return 409, {"error": "stale_bom"}
                copied_ids = {line["line_id"] for line in original["lines"]}
            else:
                original = source_structure(reader, origin.source_part_number)
                if (
                    not original
                    or original[0]["source_revision"] != origin.source_revision
                    or original[0]["source_fingerprint"] != origin.source_fingerprint
                ):
                    return 409, {"error": "stale_bom"}
                copied_ids = {line.line_id for line in original[1]}
            surviving = {line.line_id for line in command.lines}
            if origin.target_line_ids is not None and not set(origin.target_line_ids).issubset(surviving):
                return 400, {"error": "invalid_bom_component"}
            if not set(origin.selected_line_ids).issubset(copied_ids):
                return 409, {"error": "stale_bom"}
        inherited_comment = command.header_comment
        if closed:
            # The SQL compatibility trigger and historical routing look back at
            # physical saves. Explicitly seed the new branch from what was reopened.
            if inherited_comment is None:
                inherited_comment = (previous or {}).get("header_comment") or (
                    "" if previous else header.get("source_comment", "")
                )
            if not explicit_routing:
                from .bom_values import RoutingEdit

                inherited = saved_edit(connection, parent, header["source_revision"], command.expected_revision)
                routing = RoutingEdit.model_validate_json(json.dumps(inherited)) if inherited else None
                explicit_routing = True
        row = connection.execute(
            "INSERT INTO companion_service.preliminary_bom_revisions "
            "(parent_part_number,source_revision,revision,source_fingerprint,source,lines,actor_sid,command_id,input_sha256,header_comment,unit_confirmations) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING revision,source_fingerprint,saved_at,actor_sid,lines,header_comment",
            (
                command.parent_part_number,
                header["source_revision"],
                high + 1,
                command.source_fingerprint,
                Jsonb(header),
                Jsonb(enriched),
                actor.sid,
                key,
                digest,
                inherited_comment,
                Jsonb({k: v.model_dump(mode="json") for k, v in command.unit_confirmations.items()}),
            ),
        ).fetchone()
        if explicit_routing:
            previous_edit = saved_edit(connection, parent, header["source_revision"], command.expected_revision)
            before = previous_edit["slots"] if previous_edit else slots(official)
            target = list(routing.slots) if routing else slots(official)
            event(
                connection,
                actor,
                parent,
                header["source_revision"],
                row["revision"],
                "routing_comments",
                "preliminary",
                {
                    "routing_edit": routing.model_dump(mode="json") if routing else None,
                    "base_slots": slots(official),
                    "changed_slots": [
                        i + 1 for i in range(20) if (before or [None] * 20)[i] != (target or [None] * 20)[i]
                    ],
                    "reason": "Edited native BOM comments" if routing else "Restored the current native BOM comments",
                },
            )
        for origin in origins:
            event(
                connection,
                actor,
                parent,
                header["source_revision"],
                row["revision"],
                "copy",
                "preliminary",
                {
                    "reason": f"Copied {len(origin.selected_line_ids)} occurrences from {origin.source_part_number}",
                    "copy_origin": origin.model_dump(mode="json"),
                },
            )
        from .bom_revision_history import saved_changes

        summary, details = saved_changes(row | {"source": header}, previous)
        if explicit_routing and before != target:
            summary = "pc/MRP comments changed" if not details else summary + ", pc/MRP comments changed"
            details = (*details, "Changed pc/MRP BOM comments")
        event(
            connection,
            actor,
            parent,
            header["source_revision"],
            row["revision"],
            "save_annotation",
            "preliminary",
            dict(
                reason=getattr(command, "save_description", "").strip(), change_summary=summary, change_details=details
            ),
        )
        return 200, row
