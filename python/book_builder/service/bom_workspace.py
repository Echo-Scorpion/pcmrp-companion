"""Read and change the company's engineering workspace in a single enrolled service transaction."""

import json
from bisect import bisect_left
from datetime import UTC, datetime
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from pcmrp.search import SearchQuery

from .api_contract import ContextChanged, parse_body
from .bom_active import ACTIVE_BOMS
from .bom_compare import differences, merge_sources, raw
from .bom_editor import ServiceBomEditor, _digest, _display_lines, source_structure
from .bom_items import approved_lines, proposal_lines
from .bom_proposals import change_proposal
from .bom_release_compare import compare_observed_bom
from .bom_revision_history import RevisionLabels, actor_display_name, describe_event, historical_save_changes
from .bom_routing import expected_routing, historical_slots, merge_routing, routing_discrepancies, saved_edit, slots
from .bom_workspace_values import CandidateLines, WorkspaceCommand, WorkspaceQuery
from .drawing_review_values import DRAWING_READS, DRAWING_WRITES
from .store import StoreConflict, authorize
from .users import authorize_permission


class BomProblem(Exception):
    def __init__(self, status, code):
        self.status = status
        self.code = code


def reject(status=409, code="stale_bom"):
    raise BomProblem(status, code)


def revision(db, number, series, index=None, *, active_only=False):
    relation = ACTIVE_BOMS if index is None or active_only else "companion_service.preliminary_bom_revisions"
    query = f"SELECT * FROM {relation} WHERE parent_part_number=%s AND source_revision=%s"
    params = [number, series]
    if index is not None:
        query += " AND revision=%s"
        params.append(index)
    return db.execute(query + " ORDER BY revision DESC LIMIT 1", params).fetchone()


def structure(reader, db, number):
    result = source_structure(reader, number)
    if result is None:
        reject(404, "not_found")
    header, raw_lines = result
    header["source_lines"] = _display_lines(reader, db, raw_lines)
    latest = revision(db, number, header["source_revision"])
    return header, raw_lines, latest


def event(db, actor, number, series, version, action, status, details):
    principal = db.execute(
        "SELECT account_name FROM companion_service.principals WHERE sid=%s", (actor.sid,)
    ).fetchone()
    actor_name = actor_display_name(actor.sid, principal["account_name"] if principal else None)
    if actor_name != "Account name unavailable":
        details = details | {"actor_name": actor_name}
    db.execute(
        "INSERT INTO companion_service.bom_workspace_events "
        "(event_id,parent_part_number,source_revision,revision,action,status,actor_sid,details) "
        "VALUES(%s,%s,%s,%s,%s,%s,%s,%s)",
        (uuid4(), number, series, version, action, status, actor.sid, Jsonb(details)),
    )


def last_event(db, number, series, version, actions):
    return db.execute(
        "SELECT * FROM companion_service.bom_workspace_events WHERE parent_part_number=%s "
        "AND source_revision=%s AND revision=%s AND action=ANY(%s) ORDER BY saved_at DESC,event_id DESC LIMIT 1",
        (number, series, version, list(actions)),
    ).fetchone()


REVIEW = ("submit", "approve", "verify", "retire_bom", "recall_bom", "return_bom", "decline_bom")
IDENTITY = ("request_part", "retire_part", "recall_part")


def is_superseded(db, number, series, version):
    return db.execute(
        "SELECT EXISTS(SELECT 1 FROM companion_service.bom_workspace_events WHERE parent_part_number=%s "
        "AND source_revision=%s AND revision>%s AND action='approve') AS superseded",
        (number, series, version),
    ).fetchone()["superseded"]


def active_approval(db, number, series, labels=None):
    approved = db.execute(
        "SELECT revision,details FROM companion_service.bom_workspace_events WHERE parent_part_number=%s "
        "AND source_revision=%s AND action='approve' ORDER BY revision DESC,saved_at DESC LIMIT 1",
        (number, series),
    ).fetchone()
    if not approved:
        return None
    version = approved["revision"]
    last = last_event(db, number, series, version, REVIEW)
    if not last or last["status"] not in {"approved", "verified"}:
        return None
    row = db.execute(
        "SELECT source_fingerprint,jsonb_array_length(lines) AS line_count FROM "
        "companion_service.preliminary_bom_revisions WHERE parent_part_number=%s AND source_revision=%s AND revision=%s",
        (number, series, version),
    ).fetchone()
    return dict(
        revision=version,
        revision_label=(labels or RevisionLabels(db, [number])).current(number, series, version),
        source_revision=series,
        source_fingerprint=row["source_fingerprint"],
        part_kind=approved["details"].get("after_kind", approved["details"]["kind"]),
        effective_date=approved["details"]["effective_date"],
        serial_scope=approved["details"]["serial_scope"],
        line_count=row["line_count"],
        routing_edit=saved_edit(db, number, series, version),
        status=last["status"],
    )


def _assembly_candidate(number, parts, latest):
    part = parts.get(number) or {}
    return part.get("PART_ASSY") == "A" or bool(latest.get((number, part.get("REV_LEVEL") or "")))


def _master_page(reader, query, latest, requested):
    """Merge current workspace identities into the immutable source order before paging."""
    designs = getattr(reader, "design_numbers", ())
    if query.filter == "all":
        order = reader.parent_order
        candidates = requested.union(n for n, _ in latest)
        candidates.update(reader.parents_with_components(designs))
    elif query.filter == "assemblies":
        order = reader.assembly_order
        candidates = requested.union(designs)
        candidates.update(n for n, _ in latest if n in reader.parts)
        candidates = {n for n in candidates if _assembly_candidate(n, reader.parts, latest)}
    else:
        order = reader.inventory_order
        candidates = requested.union(designs)

    numbers, total = _number_window(order, candidates, query)
    parents = reader.parents_with_components(n for n in numbers if n in reader.parts)
    return numbers, total, parents


def _number_window(order, candidates, query):
    def sort_key(number):
        return number.casefold(), number

    # Positions are in the combined result. Every preceding addition shifts
    # the next one right, including several designs in the same source gap.
    added = {}
    for number in sorted(candidates, key=sort_key):
        index = bisect_left(order, sort_key(number), key=sort_key)
        if index == len(order) or order[index] != number:
            added[index + len(added)] = number
    total = len(order) + len(added)
    start = min(query.offset, total)
    stop = min(start + query.limit, total)
    if query.descending:
        start, stop = total - stop, total - start
    source_index = start - sum(position < start for position in added)
    page = []
    for position in range(start, stop):
        if position in added:
            page.append(added[position])
        else:
            page.append(order[source_index])
            source_index += 1
    if query.descending:
        page.reverse()
    return page, total


def _catalog_numbers(reader, query, latest, requested, page_first):
    if page_first and hasattr(reader, "inventory_order"):
        return _master_page(reader, query, latest, requested)
    source = reader.parents_with_components(reader.parts)
    numbers = set(reader.parts) if query.filter in {"inventory", "assemblies"} else source | {n for n, _ in latest}
    numbers.update(requested)
    if query.filter == "assemblies":
        numbers = {n for n in numbers if _assembly_candidate(n, reader.parts, latest)}
    total = len(numbers)
    if page_first:
        numbers = sorted(numbers, key=lambda n: (n.casefold(), n), reverse=query.descending)[
            query.offset : query.offset + query.limit
        ]
    return numbers, total, source


def catalog(db, reader, query):
    latest = {
        (r["parent_part_number"], r["source_revision"]): r["revision"]
        for r in db.execute(
            f"SELECT parent_part_number,source_revision,max(revision) AS revision FROM {ACTIVE_BOMS} "
            "GROUP BY parent_part_number,source_revision"
        )
    }
    events = {
        (r["parent_part_number"], r["source_revision"], r["revision"]): r
        for r in db.execute(
            "SELECT DISTINCT ON (parent_part_number,source_revision,revision) "
            "parent_part_number,source_revision,revision,action,status,details->>'description' AS description "
            "FROM companion_service.bom_workspace_events "
            "WHERE action=ANY(%s) ORDER BY parent_part_number,source_revision,revision,saved_at DESC,event_id DESC",
            (list(REVIEW + IDENTITY),),
        )
    }
    requested = {n for (n, _, _), event in events.items() if event["action"] == "request_part"}
    matcher = SearchQuery(query.query)
    # Only a filter can need off-page categories. A plain number-sorted
    # browser can even skip constructing the unrequested rows altogether.
    category_filter = query.category.strip().casefold()
    categories_needed = bool(
        query.category or (matcher.patterns and matcher.may_match_any_term(reader.possible_categories))
    )
    page_first = (
        not query.category
        and not matcher.patterns
        and not query.status
        and query.sort == "part_number"
        and query.filter in ("all", "inventory", "assemblies")
    )
    numbers, total, source = _catalog_numbers(reader, query, latest, requested, page_first)
    if categories_needed:
        reader.prepare_category_search()
    rows = []
    for number in numbers:
        part = reader.parts.get(number) or {}
        series = part.get("REV_LEVEL") or ""
        current = latest.get((number, series), 0)
        identity = events.get((number, "", 0), {})
        status = events.get((number, series, current), {}).get("status", "preliminary" if current else "source")
        if identity.get("status") in ("retired", "requested") and not (part and identity.get("status") == "requested"):
            status = identity["status"]
        description = part.get("DESCRIPT") or identity.get("description") or ""
        if query.filter == "drafts" and not current or query.filter == "source" and number not in source:
            continue
        if query.status and status != query.status:
            continue
        category = reader.categories.get(number, "") if categories_needed else None
        if query.category and category.casefold() != category_filter:
            continue
        if not matcher.matches(number, description, category):
            continue
        rows.append(
            dict(
                part_number=number,
                has_source=number in source,
                description=description,
                part_category=category,
                part_kind=part.get("PART_ASSY") or "",
                source_revision=series,
                draft_revision=current,
                status=status,
            )
        )
    if page_first:
        page = rows
    else:
        total = len(rows)
        rows.sort(key=lambda r: (r[query.sort].casefold(), r["part_number"]), reverse=query.descending)
        page = rows[query.offset : query.offset + query.limit]
    labels = RevisionLabels(db, [row["part_number"] for row in page if row["draft_revision"]])
    for row in page:
        if row["part_category"] is None:
            row["part_category"] = reader.categories.get(row["part_number"], "")
        row["revision_label"] = labels.current(row["part_number"], row["source_revision"], row["draft_revision"])
    return dict(action="discover", total=total, rows=page)


def history(db, query):
    from .ecn_corrections import bom_corrections

    params = (query.parent_part_number, query.all_revisions, query.source_revision)
    rows = db.execute(
        """
    WITH entries AS (
      SELECT d.source_revision,d.revision,'save' AS action,'preliminary' AS status,d.actor_sid,d.saved_at,
             coalesce(a.details,'{}'::jsonb) AS details
      FROM companion_service.preliminary_bom_revisions d
      LEFT JOIN companion_service.bom_workspace_events a ON a.parent_part_number=d.parent_part_number
          AND a.source_revision=d.source_revision AND a.revision=d.revision AND a.action='save_annotation'
      WHERE d.parent_part_number=%s AND (%s OR d.source_revision=%s)
      UNION ALL SELECT source_revision,revision,action,status,actor_sid,saved_at,details FROM companion_service.bom_workspace_events
      WHERE parent_part_number=%s AND action NOT IN ('save_annotation','routine_attempt','ecn_capture','number_offer') AND left(action,9)<>'part_ecn_'
          AND left(action,5)<>'copy_' AND left(action,11)<>'occurrence_'
          AND action NOT IN ('approve_drawing','publish_drawing','withdraw_drawing')
          AND (%s OR source_revision=%s OR action IN ('request_part','retire_part','recall_part'))
    ), page AS (
      SELECT entries.*,p.account_name FROM entries JOIN companion_service.principals p ON p.sid=actor_sid
      ORDER BY saved_at DESC,revision DESC,action LIMIT %s OFFSET %s
    ) SELECT page.*,counts.total FROM (SELECT count(*) AS total FROM entries) counts LEFT JOIN page ON true
      ORDER BY saved_at DESC,revision DESC,action
    """,
        (*params, *params, query.limit, query.offset),
    ).fetchall()
    entries = [r for r in rows if r["actor_sid"] is not None]
    parent = query.parent_part_number
    origins = {
        r["details"].get("from_part") or r["details"].get("copy_origin", {}).get("source_part_number") for r in entries
    }
    labels = RevisionLabels(db, {parent} | (origins - {None}))
    legacy = historical_save_changes(
        db,
        parent,
        [
            (r["source_revision"], r["revision"])
            for r in entries
            if r["action"] == "save" and "change_summary" not in r["details"]
        ],
    )

    def summary(r):
        data = r["details"]
        if "change_summary" in data:
            return data["change_summary"], data.get("change_details", [])
        if r["action"] == "save":
            return legacy[(r["source_revision"], r["revision"])]
        return describe_event(r["action"], data)

    from .ecn_declines import reviews_after_decline

    saved = revision(db, query.parent_part_number, query.source_revision)
    notes = bom_corrections(db, saved)
    check = reviews_after_decline(db, saved)
    return dict(
        action="history",
        **({"corrections": notes} if notes else {}),
        **({"decline_reviews": check} if check else {}),
        active_approval=active_approval(db, query.parent_part_number, query.source_revision, labels),
        total=rows[0]["total"] if rows else 0,
        rows=[
            dict(
                action=r["action"],
                status=r["status"],
                source_revision=r["source_revision"],
                revision=r["revision"],
                actor_sid=r["actor_sid"],
                actor_name=r["details"].get("actor_name") or actor_display_name(r["actor_sid"], r["account_name"]),
                revision_label=labels.at(parent, r["source_revision"], r["revision"], r["saved_at"]),
                change_summary=description,
                change_details=details,
                copied_revision_label=labels.at(
                    origin["source_part_number"],
                    origin["source_revision"],
                    origin["preliminary_revision"],
                    r["saved_at"],
                )
                if (origin := r["details"].get("copy_origin"))
                else "",
                origin_parent=r["details"].get("origin_parent"),
                origin_role=r["details"].get("origin_role"),
                origin_line_id=r["details"].get("origin_line_id"),
                saved_at=r["saved_at"].isoformat(),
                reason=r["details"].get("reason", ""),
                copy_origin=r["details"].get("copy_origin"),
                changed_slots=r["details"].get("changed_slots", []),
                release_outcome=r["details"].get("outcome"),
                operation_id=r["details"].get("operation_id"),
                effective_date=r["details"].get("effective_date"),
                serial_scope=r["details"].get("serial_scope", ""),
                lineage={
                    k: r["details"][k]
                    for k in (
                        "from_part",
                        "from_source_revision",
                        "from_revision",
                        "from_fingerprint",
                        "line_id",
                        "variant",
                    )
                }
                | {
                    "from_revision_label": labels.at(
                        r["details"]["from_part"],
                        r["details"]["from_source_revision"],
                        r["details"]["from_revision"],
                        r["saved_at"],
                    )
                }
                if "from_part" in r["details"]
                else None,
            )
            for r in entries
            for description, details in [summary(r)]
        ],
    )


def compare(db, reader, query):
    number, series = query.parent_part_number, query.source_revision

    def read(index):
        if index:
            row = revision(db, number, series, index)
            if not row:
                reject(404, "not_found")
            return (
                proposal_lines(row, reader.numeric_items),
                row["header_comment"] or "",
                historical_slots(db, number, series, row),
            )
        header, _, _ = structure(reader, db, number)
        if series == header["source_revision"]:
            return header["source_lines"], header["source_comment"], slots(header["source_routing"])
        retained = revision(db, number, series)
        if not retained:
            reject(404, "not_found")
        return (
            retained["source"]["source_lines"],
            retained["source"].get("source_comment", ""),
            slots(retained["source"].get("source_routing")),
        )

    before, left, before_routing = read(query.before_revision)
    after, right, after_routing = read(query.after_revision)
    return dict(
        action="compare",
        rows=differences(before, after),
        before_comment=left,
        after_comment=right,
        before_routing=before_routing,
        after_routing=after_routing,
    )


def resolve(db, reader, query):
    header, _, latest = structure(reader, db, query.parent_part_number)
    if header["source_revision"] != query.source_revision:
        reject()
    base = (
        revision(db, query.parent_part_number, query.source_revision, query.base_revision)
        if query.base_revision
        else None
    )
    if query.base_revision and base is None:
        reject(404, "not_found")
    source = header["source_lines"]
    official_comment = header["source_comment"]
    latest_lines = latest["lines"] if latest else source
    latest_comment = (latest["header_comment"] or "") if latest else official_comment
    base_lines = (
        [line.model_dump() for line in query.base_lines]
        if query.base_lines is not None
        else base["lines"]
        if base
        else source
    )
    base_comment = (
        query.base_comment
        if query.base_comment is not None
        else (base["header_comment"] or "")
        if base
        else official_comment
    )
    merged, comment, conflicts = merge_sources(
        base_lines,
        [line.model_dump() for line in query.lines],
        latest_lines,
        (base_comment, query.header_comment, latest_comment),
    )
    if latest and latest["source_fingerprint"] != header["source_fingerprint"]:
        merged, comment, overlap = merge_sources(
            latest["source"]["source_lines"],
            merged,
            source,
            (latest["source"].get("source_comment", ""), comment, official_comment),
        )
        conflicts.extend(overlap)
    return dict(
        action="merge",
        lines=merged,
        header_comment=comment,
        routing_edit=merge_routing(db, query, header, latest, conflicts),
        conflicts=conflicts,
        expected_revision=latest["revision"] if latest else 0,
        source_fingerprint=header["source_fingerprint"],
    )


def proposal_list(db, q):
    from .bom_change_progress import progress

    rows = db.execute(
        """WITH current AS (SELECT DISTINCT ON(proposal_id) * FROM companion_service.bom_proposal_events
          ORDER BY proposal_id,saved_at DESC), filtered AS (SELECT * FROM current WHERE
          (%s::text IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(proposal->'parents') p WHERE p->>'parent_part_number'=%s))),
          page AS (SELECT * FROM filtered ORDER BY saved_at DESC,proposal_id LIMIT %s OFFSET %s)
          SELECT page.*,counts.total FROM (SELECT count(*) AS total FROM filtered) counts LEFT JOIN page ON true
          ORDER BY saved_at DESC,proposal_id""",
        (q.parent_part_number, q.parent_part_number, q.limit, q.offset),
    ).fetchall()
    audit = progress(db, rows)
    return dict(
        action="proposals",
        total=rows[0]["total"] if rows else 0,
        rows=[
            {
                **{k: r["proposal"][k] for k in ("kind", "reason", "effective_date", "parents", "warnings")},
                "proposal_id": str(r["proposal_id"]),
                "dispositions": r["proposal"].get("dispositions", []),
                "import_rows": r["proposal"].get("import_rows", []),
                **audit[r["proposal_id"]],
                "before": {p["parent_part_number"]: p["lines"] for p in r["proposal"]["originals"]},
                "state": r["state"],
                "actor_sid": r["actor_sid"],
                "saved_at": r["saved_at"].isoformat(),
            }
            for r in rows
            if r["actor_sid"] is not None
        ],
    )


def read_workspace(db, reader, q, *, actor=None, release_evidence=None, number_rule=None):
    if q.action == "number_rule":
        from .bom_number_offers import read_rule

        return read_rule(q, number_rule)
    if q.action == "production_review":
        from .bom_production_review import production_review

        return production_review(db, reader, actor, q, release_evidence)
    if q.action == "material_estimate":
        from .bom_pricing import material_estimate

        return material_estimate(db, reader, actor, q)
    if q.action == "supply_exposure":
        from .bom_exposure import supply_exposure

        return supply_exposure(reader, q)
    if q.action == "occurrence_review":
        from .bom_occurrence import read_occurrence

        return read_occurrence(db, reader, q, actor)
    if q.action in {"component_substitutes", "operation_sheet"}:
        from .bom_occurrence_reports import read_applicable

        return read_applicable(db, reader, q, actor)
    if q.action == "compare_designs":
        from .bom_design_comparison import compare_designs

        return compare_designs(db, reader, q)
    if q.action == "build_date":
        from .bom_build_date import build_date

        return build_date(db, reader, q)
    if q.action == "component_blockers":
        from .bom_component_trace import component_blockers

        return component_blockers(db, reader, q)
    if q.action == "import_preview":
        from .bom_import_review import preview_import

        return preview_import(db, reader, q.incoming, q.mode)
    if q.action in {"copy_source", "copy_detail", "copy_numbers", "assembly_copies"}:
        from .assembly_copy_workspace import read_copy

        return read_copy(db, reader, q)
    if q.action == "part_ecns":
        from .part_ecn import list_part_ecns

        return list_part_ecns(db, q)
    if q.action == "ecn_queue":
        from .engineering_ecn_queue import read_ecn_queue

        return read_ecn_queue(db, q, reader)
    if q.action in {"review_queue", "review_detail"}:
        from .bom_review_queue import read_queue

        return read_queue(db, reader, q)
    if q.action == "release_file":
        from .bom_release_file import build_release_file

        return build_release_file(reader, db, q)
    if q.action == "discover":
        return catalog(db, reader, q)
    if q.action == "history":
        return history(db, q)
    if q.action == "compare":
        return compare(db, reader, q)
    if q.action == "merge":
        return resolve(db, reader, q)
    return proposal_list(db, q)


def check_basis(header, latest, fields):
    if (
        fields.expected_revision != (latest["revision"] if latest else 0)
        or fields.source_fingerprint != header["source_fingerprint"]
    ):
        reject()


def append(db, reader, actor, candidate):
    header, source, latest = structure(reader, db, candidate.parent_part_number)
    status, row = ServiceBomEditor._append(
        db, reader, actor, uuid4(), _digest(candidate.model_dump()), candidate, header, source, latest
    )
    if status != 200:
        reject(status, row["error"])
    return header, row


def receipt(action, status, parents, **extra):
    return dict(action=action, status=status, parents=parents, **extra)


def review(db, reader, state, actor, q):
    from .bom_direct_release import capture_status, has_unresolved, parent_lock

    if not parent_lock(db, q.parent_part_number) or (q.action != "submit" and has_unresolved(db, q.parent_part_number)):
        reject(409, "invalid_bom_transition")
    number, series = q.parent_part_number, q.source_revision
    header, source_lines, latest = structure(reader, db, number)
    if header.get("new_design") and q.serial_scope:
        reject(409, "invalid_bom_transition")
    if q.action in ("submit", "approve"):
        native = capture_status(db, reader, number, header, source_lines)
        if native and native["state"] == "awaiting_capture":
            reject(409, "bom_capture_pending")
    if q.action != "submit" and latest and latest["revision"] != q.expected_revision:
        latest = revision(db, number, series, q.expected_revision, active_only=True)
    if q.action in {"approve", "verify"} and is_superseded(db, number, series, q.expected_revision):
        reject(409, "invalid_bom_transition")
    if not latest or latest["revision"] != q.expected_revision or series != header["source_revision"]:
        reject()
    version = latest["revision"]
    from .bom_design import first_bom_intent

    first_bom = first_bom_intent(db, number, series, version)
    if first_bom and q.action in {"submit", "approve"}:
        from .part_ecn import source_master

        if q.serial_scope or source_master(reader, number)[1] != first_bom["fingerprint"]:
            reject()
    if first_bom and (first_bom["before"]["part_kind"] == "P" or first_bom["assigned_type"]) and q.action == "verify":
        # The first-BOM release includes its master/classification; only a journaled, independent native read proves both.
        reject(409, "invalid_bom_transition")
    if q.action in {"submit", "approve"} and (header.get("new_design") or first_bom) and not latest["lines"]:
        reject(409, "invalid_bom_transition")
    if q.action in {"submit", "approve"}:
        from .bom_component_ecns import current_requirements

        if any(current_requirements(db, reader, latest["lines"]).values()):
            reject(409, "invalid_bom_component")
    if q.action in {"submit", "approve"} and (
        q.source_fingerprint != header["source_fingerprint"]
        or latest["source_fingerprint"] != header["source_fingerprint"]
    ):
        reject()
    if header["source_fingerprint"] != q.source_fingerprint:
        reject()
    previous = last_event(db, number, series, version, REVIEW)
    previous_status = previous["status"] if previous else "preliminary"
    if q.submission_id is not None and (
        q.action != "approve"
        or previous_status != "submitted"
        or str(previous["event_id"]) != q.submission_id
        or previous["details"]["effective_date"] != q.effective_date.isoformat()
        or previous["details"].get("serial_scope", "") != q.serial_scope
    ):
        reject()
    transitions = {
        "submit": ({"preliminary"}, "submitted"),
        "approve": ({"submitted"}, "approved"),
        "verify": ({"approved"}, "verified"),
        "retire_bom": ({"preliminary", "submitted", "approved", "verified"}, "retired"),
        "recall_bom": ({"retired"}, "preliminary"),
    }
    allowed, status = transitions[q.action]
    if previous_status not in allowed:
        reject(409, "invalid_bom_transition")
    details = dict(
        reason=q.reason,
        effective_date=q.effective_date.isoformat(),
        serial_scope=q.serial_scope,
        generation=str(state["active_generation"]),
        kind=header["part_kind"],
    )
    if q.action in {"submit", "approve"}:
        from .ecn_declines import reviews_after_decline

        check = reviews_after_decline(db, latest)
        if (q.reviewed_declines or ()) != tuple(item["submission_id"] for item in check):
            reject(409, "ecn_decline_review")
        if check:
            details["reviewed_declines"] = q.reviewed_declines
    if q.action == "approve":
        from .ecn_corrections import bom_corrections, require_closed

        corrections = bom_corrections(db, latest)
        require_closed(corrections)
        if corrections:
            details["corrections"] = corrections
        if first_bom:
            details["after_kind"] = "A"
        from .bom_design import submitted_design_header
        from .bom_release_file import expected_native_metadata

        header = submitted_design_header(header, latest)
        expected = expected_routing(header["source_routing"], saved_edit(db, number, series, version))
        if expected is not None:
            details["routing_expected"] = expected
        proposed = proposal_lines(latest, reader.numeric_items)
        digest = expected_native_metadata(reader, header, header["source_lines"], proposed, db=db)
        assigned = {
            line["line_id"]: line["item_number"]
            for old, line in zip(latest["lines"], proposed, strict=True)
            if old["item_number"] != line["item_number"]
        }
        if assigned:
            details["assigned_item_numbers"] = assigned
            details["change_summary"] = "Approved the proposed BOM and assigned missing pc/MRP item numbers"
            assignments = [line for line in proposed if line["line_id"] in assigned]
            details["change_details"] = [
                f"Assigned item {line['item_number']} to {line['part_number']}" for line in assignments[:12]
            ]
            if len(assignments) > 12:
                details["change_details"].append(f"{len(assignments) - 12} more item numbers assigned")
        if digest is not None:
            details["native_metadata_sha256"] = digest
    if q.action == "verify":
        from .ecn_capture import manual_evidence

        details["observation"] = manual_evidence(header)
        if state["verified_at"] is None or state["verified_at"] <= previous["saved_at"]:
            reject(409, "bom_readback_pending")
        mismatch = compare_observed_bom(
            approved_lines(latest, previous),
            header["source_lines"],
            expected_parent=number,
            observed_parent=number,
            expected_revision=series,
            observed_revision=header["source_revision"],
            expected_kind=previous["details"]["kind"],
            observed_kind=header["part_kind"],
            numeric_items=reader.numeric_items,
        )
        mismatch += routing_discrepancies(previous["details"].get("routing_expected"), header["source_routing"])
        expected_metadata = previous["details"].get("native_metadata_sha256")
        if expected_metadata is not None:
            from .bom_release_file import observed_native_metadata

            actual_metadata = observed_native_metadata(reader, header, header["source_lines"])
            if expected_metadata != actual_metadata:
                mismatch += ("native_metadata",)
            details["native_metadata_sha256"] = actual_metadata
        if mismatch:
            event(
                db,
                actor,
                number,
                series,
                version,
                "readback_mismatch",
                "approved",
                details | {"discrepancies": list(mismatch)},
            )
            return receipt(q.action, "readback_mismatch", [number], warnings=mismatch)
    if q.action in ("approve", "verify") and (
        q.serial_scope != previous["details"]["serial_scope"]
        or q.effective_date.isoformat() != previous["details"]["effective_date"]
    ):
        reject(409, "invalid_bom_transition")
    event(db, actor, number, series, version, q.action, status, details)
    return receipt(
        q.action,
        status,
        [number],
        revision=version,
        revision_label=RevisionLabels(db, [number]).current(number, series, version),
    )


def require_unused_component(db, reader, number):
    """Check every effective date and both BOMs that can currently reach the shop."""
    if reader._reader.snapshot.conn.execute(
        "SELECT 1 FROM bom WHERE upper(trim(partno))=? LIMIT 1", (number,)
    ).fetchone():
        reject(409, "bom_in_use")
    contains = Jsonb([{"part_number": number}])
    references = db.execute(
        f"""
        WITH latest AS (
            SELECT DISTINCT ON (parent_part_number, source_revision) *
            FROM {ACTIVE_BOMS}
            ORDER BY parent_part_number, source_revision, revision DESC
        )
        SELECT parent_part_number, source_revision, revision, false AS approval
        FROM latest WHERE lines @> %s
        UNION
        SELECT r.parent_part_number, r.source_revision, r.revision, true AS approval
        FROM companion_service.preliminary_bom_revisions r
        JOIN companion_service.bom_workspace_events e USING (parent_part_number, source_revision, revision)
        WHERE e.action='approve' AND r.lines @> %s
        """,
        (contains, contains),
    )
    for row in references:
        parent = reader.get_part(row["parent_part_number"])
        if parent and (parent.get("REV_LEVEL") or "") == row["source_revision"]:
            if not row["approval"]:
                reject(409, "bom_in_use")
            approved = active_approval(db, row["parent_part_number"], row["source_revision"])
            if approved and approved["revision"] == row["revision"]:
                reject(409, "bom_in_use")


def identity(db, reader, actor, q, number_rule=None):
    part = reader.get_part(q.part_number)
    last = last_event(db, q.part_number, "", 0, IDENTITY)
    evidence = {}
    if q.action == "request_part":
        from .bom_number_offers import check_request

        evidence = check_request(db, reader, actor, q, number_rule)
        status = "requested"
    elif q.number_offer_id:
        reject(409, "bom_number_offer_unavailable")
    elif q.action == "retire_part":
        if not part or last and last["status"] == "retired":
            reject(409, "invalid_bom_transition")
        require_unused_component(db, reader, q.part_number)
        status = "retired"
    else:
        if not last or last["status"] != "retired":
            reject(409, "invalid_bom_transition")
        status = "source"
    event(
        db,
        actor,
        q.part_number,
        "",
        0,
        q.action,
        status,
        dict(
            reason=q.reason,
            description=q.description,
            origin_parent=q.origin_parent,
            origin_line_id=q.origin_line_id,
            origin_role=q.origin_role,
            **evidence,
        ),
    )
    return receipt(q.action, status, [q.part_number])


def branch(db, reader, actor, q):
    parent, _, latest = structure(reader, db, q.parent_part_number)
    check_basis(parent, latest, q)
    if parent["source_revision"] != q.source_revision:
        reject()
    rows = [raw(line) for line in (latest["lines"] if latest else parent["source_lines"])]
    selected = next((line for line in rows if line["line_id"] == q.line_id), None)
    if selected is None:
        reject()
    child, _, _ = structure(reader, db, selected["part_number"])
    if child["source_fingerprint"] != q.component_fingerprint:
        reject()
    original = (
        revision(db, selected["part_number"], child["source_revision"], q.component_revision, active_only=True)
        if q.component_revision
        else None
    )
    if q.component_revision and not original:
        reject()
    variant, _, exists = structure(reader, db, q.variant_part_number)
    if exists or variant["source_lines"] or q.variant_part_number in {selected["part_number"], q.parent_part_number}:
        reject(409, "invalid_bom_transition")
    require_unused_component(db, reader, q.variant_part_number)
    copied = original["lines"] if original else child["source_lines"]
    if q.selected_line_ids is not None:
        selected_ids = set(q.selected_line_ids)
        if len(selected_ids) != len(q.selected_line_ids) or selected_ids - {line["line_id"] for line in copied}:
            reject()
        copied = [line for line in copied if line["line_id"] in selected_ids]

    def candidate(number, header, expected, lines, comment):
        return CandidateLines.model_validate_json(
            json.dumps(
                dict(
                    parent_part_number=number,
                    source_fingerprint=header["source_fingerprint"],
                    expected_revision=expected,
                    lines=lines,
                    header_comment=comment,
                )
            )
        )

    _, variant_row = append(
        db,
        reader,
        actor,
        candidate(
            q.variant_part_number,
            variant,
            0,
            [raw(v) for v in copied],
            original["header_comment"] or "" if original else child["source_comment"],
        ),
    )
    old_part = selected["part_number"]
    selected["part_number"] = q.variant_part_number
    _, parent_row = append(
        db,
        reader,
        actor,
        candidate(
            q.parent_part_number,
            parent,
            q.expected_revision,
            rows,
            latest["header_comment"] or "" if latest else parent["source_comment"],
        ),
    )
    details = dict(
        reason=q.reason,
        from_part=old_part,
        from_source_revision=child["source_revision"],
        from_revision=q.component_revision,
        from_fingerprint=q.component_fingerprint,
        serial_scope=q.parent_part_number,
        line_id=q.line_id,
        variant=q.variant_part_number,
    )
    event(
        db,
        actor,
        q.variant_part_number,
        variant["source_revision"],
        variant_row["revision"],
        "clone",
        "preliminary",
        details,
    )
    event(
        db,
        actor,
        q.parent_part_number,
        q.source_revision,
        parent_row["revision"],
        "link_variant",
        "preliminary",
        details,
    )
    return receipt(q.action, "preliminary", [q.parent_part_number, q.variant_part_number])


def workspace_change(db, reader, state, actor, q, *, number_rule=None):
    if q.action == "offer_number":
        from .bom_number_offers import offer_number

        return offer_number(db, reader, actor, q, number_rule)
    if q.action in {
        "link_instruction",
        "unlink_instruction",
        "propose_substitute",
        "approve_substitute",
        "decline_substitute",
        "withdraw_substitute",
    }:
        from .bom_occurrence import change_occurrence

        return change_occurrence(db, reader, actor, q)
    if q.action in {"decline_part", "decline_bom"}:
        from .ecn_declines import decline_bom, decline_part

        return (decline_bom if q.action == "decline_bom" else decline_part)(db, actor, q)
    if q.action in {"return_bom", "resolve_correction"}:
        from .ecn_corrections import resolve_correction, return_bom

        return (return_bom if q.action == "return_bom" else resolve_correction)(db, actor, q)
    if q.action in {"submit_copy", "approve_copy", "return_copy", "decline_copy"}:
        from .assembly_copy_workspace import review_copy

        return review_copy(db, reader, actor, q)
    if q.action in {"save_copy", "discard_copy"}:
        from .assembly_copy_workspace import save_copy

        return save_copy(db, reader, actor, q)
    if q.action in {"save_part", "submit_part", "approve_part", "return_part"}:
        from .part_ecn import change_part

        return change_part(db, reader, actor, q)
    if q.action == "create_bom":
        from .bom_design import create_design

        return create_design(db, reader, actor, q)
    if q.action in REVIEW:
        return review(db, reader, state, actor, q)
    if q.action in IDENTITY:
        return identity(db, reader, actor, q, number_rule)
    if q.action in ("duplicate", "describe_design"):
        from .bom_design import change_design

        return change_design(db, reader, actor, q)
    if q.action == "clone":
        return branch(db, reader, actor, q)
    return change_proposal(db, reader, actor, q)


def approve_ecns(db, editor, reader, state, actor, batch):
    """Caller holds the service write lock. A failed decision rolls back every event and delivery request."""
    from .bom_routine_delivery import request_delivery

    identities, numbers = [], []
    for item in batch.approvals:
        # The discriminated input permits only approvals. Reuse the individual decisions' source,
        # permission, submission, supersession and correction checks under the same state lock.
        decision = workspace_change(db, reader, state, actor, item)
        if decision["status"] != "approved" or decision["revision"] != item.expected_revision:
            reject(409, "invalid_bom_transition")
        identities.append(item.proposal_id if item.action == "approve_part" else item.submission_id)
        numbers.extend(decision["parents"])
    if len(set(identities)) != len(identities):
        reject(409, "invalid_bom_transition")
    # No direct writes. The existing routine policy alone decides whether an approved BOM is queued.
    queued = [
        item.parent_part_number
        for item in batch.approvals
        if item.action == "approve" and request_delivery(db, editor, actor, item)
    ]
    return receipt("approve_ecns", "approved", numbers, approval_ids=identities, queued_boms=queued)


def execute_workspace(editor, actor, context, request):
    from .bom_analysis import analysis
    from .bom_analysis_values import ANALYSIS_ROUTES

    write = request.path == "/engineering/bom/command"
    if write:
        body = parse_body(request.body, WorkspaceCommand)
        if body.expected_context != context:
            raise ContextChanged
        q = body.command
        key = UUID(request.command_id)
        # Earlier workstations' retained command receipts predate the optional submission guard.
        serialized = body.model_dump(mode="json")
        if q.action == "return_part" and not q.corrections:
            serialized["command"].pop("corrections", None)
        if q.action == "stage" and not q.replacement_review:
            serialized["command"].pop("replacement_review", None)
        if q.action == "stage" and not q.import_review:
            serialized["command"].pop("import_review", None)
        if q.action == "save_part":
            for field in ("supplier_reference", "decision", "rebase_from"):
                if serialized["command"][field] is None:
                    serialized["command"].pop(field)
        for decision in serialized["command"].get("approvals", [serialized["command"]]):
            if decision.get("reviewed_declines") is None:
                decision.pop("reviewed_declines", None)
        if serialized["command"].get("submission_id") is None:
            serialized["command"].pop("submission_id", None)
        if q.action == "duplicate" and serialized["command"].get("part_type") is None:
            serialized["command"].pop("part_type", None)
        if q.action == "create_bom" and q.existing_source_fingerprint is None:
            serialized["command"].pop("existing_source_fingerprint", None)
        digest = _digest(serialized)
        permission = (
            "release_boms"
            if q.action
            in {
                "release",
                "release_part",
                *DRAWING_WRITES,
                "approve_part",
                "approve_ecns",
                "decline_part",
                "decline_bom",
                "decline_copy",
                "return_bom",
                "resolve_correction",
                "return_part",
                "approve_copy",
                "return_copy",
                "release_copy",
                "verify_copy",
                "approve",
                "approve_substitute",
                "decline_substitute",
                "withdraw_substitute",
                "verify",
                "retire_bom",
                "recall_bom",
                "retire_part",
                "recall_part",
                "apply",
                "reverse",
            }
            else "edit_bom_drafts"
        )
    elif request.path == "/engineering/bom/workspace":
        q = parse_body(request.body, WorkspaceQuery).query
    else:
        model = next((t for path, _, t, _ in ANALYSIS_ROUTES if path == request.path), None)
        if model is None:
            return 404, {"error": "not_found"}
        q = parse_body(request.body, model)
    envelope = {"contract": "companion-v1", "context": context.model_dump()}
    drawing = getattr(q, "action", None) in DRAWING_READS | DRAWING_WRITES
    probe = False
    proposal = None
    destination = (None, None)
    with editor.store.transaction() as db:
        authorize(db, actor)
        if request.path == "/engineering/bom/workspace" and q.action == "ecn_activity":
            from .engineering_ecn_queue import queue_activity

            editor.store.state(db)
            return 200, envelope | {"result": {"action": q.action, "activity": queue_activity(db)}}
        if request.path == "/engineering/bom/workspace" and q.action in {
            "part_detail",
            "review_detail",
            "history",
            "copy_detail",
        }:
            from .part_ecn import category_change, latest_part_ecn
            from .store import Forbidden

            try:
                authorize_permission(db, actor, "release_boms")
                if q.action == "part_detail":
                    proposal = None if q.for_copy else latest_part_ecn(db, q.part_number, q.proposal_id)
                    if proposal and category_change(proposal["before"], proposal["proposed"]):
                        authorize_permission(db, actor, "assign_part_types")
                    probe = bool(proposal and proposal["status"] in ("submitted", "approved"))
                else:
                    probe = True
            except Forbidden:
                pass
        if request.path == "/engineering/bom/workspace" and q.action == "release_file":
            authorize_permission(db, actor, "release_boms")
        if write:
            authorize_permission(db, actor, permission)
            if drawing:
                # A lost acknowledgement is recoverable even when the library has rotated.
                replay = db.execute(
                    "SELECT input_sha256,receipt FROM companion_service.bom_workspace_commands "
                    "WHERE actor_sid=%s AND command_id=%s",
                    (actor.sid, key),
                ).fetchone()
                if replay:
                    if replay["input_sha256"] != digest:
                        return 409, {"error": "changed_command"}
                    return 200, envelope | {"result": replay["receipt"]}
        generation = editor.store.state(db)["active_generation"]
    if drawing:
        from .drawing_review import compare_copies, decide, read_review

        library = getattr(editor, "drawing_library", None)
        evidence = library.drawing_review(actor, q) if library else None
        if not evidence:
            return 409, {"error": "bom_release_unavailable"}
    if probe and q.action == "copy_detail":
        from .assembly_copy_release import practice_target

        copy_target = practice_target(editor.release_writer)
    elif probe:
        from .bom_direct_release import probe_workspace_destination

        destination = probe_workspace_destination(editor.release_writer, q, proposal)
    if write and q.action in {"release_copy", "verify_copy"}:
        from .assembly_copy_release import release_copy

        try:
            return 200, envelope | {"result": release_copy(editor, actor, context, q, key, digest)}
        except BomProblem as problem:
            return problem.status, {"error": problem.code}
    if write and q.action in {"release", "release_part"}:
        from .bom_direct_release import release
        from .part_ecn_release import release_part

        queued = None
        try:
            if q.action == "release_part":
                result = release_part(editor, actor, context, q, key, digest)
            else:
                from .bom_routine_delivery import accept_explicit_send

                with editor.store.transaction(write=True) as db:
                    authorize_permission(db, actor, "release_boms")
                    binding, queued = accept_explicit_send(db, editor, actor, q, key, digest)
                if queued:
                    from pcmrp.production_planning import planning_as_of_date

                    if q.effective_date.isoformat() > planning_as_of_date():
                        return 200, envelope | {"result": queued}
                result = release(editor, actor, context, q, key, digest, routine=binding)
            return 200, envelope | {"result": result}
        except BomProblem as problem:
            if queued and problem.code == "bom_release_unavailable":
                return 200, envelope | {"result": queued}
            return problem.status, {"error": problem.code}
    with editor._lock:
        reader = editor._load_reader(generation) if generation else None
        if reader is None:
            raise StoreConflict("BOM source has not been published")
        if getattr(q, "action", None) in {
            "part_detail",
            "part_review",
            "save_part",
            "create_bom",
            "review_detail",
            "return_part",
            "copy_source",
            "copy_detail",
            "save_copy",
            "submit_copy",
            "approve_copy",
            "approve_ecns",
        }:
            _ = reader.master_units
        try:
            with editor.store.transaction(write=write) as db:
                state = editor.store.state(db, lock=write)
                authorize(db, actor)
                if request.path == "/engineering/bom/workspace" and q.action == "release_file":
                    authorize_permission(db, actor, "release_boms")
                if write:
                    authorize_permission(db, actor, permission)
                    replay = db.execute(
                        "SELECT input_sha256,receipt FROM companion_service.bom_workspace_commands "
                        "WHERE actor_sid=%s AND command_id=%s",
                        (actor.sid, key),
                    ).fetchone()
                    if replay:
                        if replay["input_sha256"] != digest:
                            reject(409, "changed_command")
                        return 200, envelope | {"result": replay["receipt"]}
                if state["active_generation"] != generation:
                    reject()
                if (
                    request.path == "/engineering/bom/workspace"
                    and q.action == "component_substitutes"
                    and q.generation_id
                    and q.generation_id != str(generation)
                ):
                    reject()
                reader.select_policy(editor.policy._read_values(db, state["policy_revision"]))
                from .bom_design import with_design_parts

                reader = with_design_parts(reader, db)
                if drawing:
                    if not library.current_review(evidence):
                        reject()
                    if q.action == "drawing_review":
                        return 200, envelope | {"result": read_review(db, reader, actor, q, evidence)}
                    if q.action == "drawing_copies":
                        return 200, envelope | {"result": compare_copies(db, reader, q, evidence)}
                if write:
                    if q.action == "verify":
                        from .source_check import read_source_check

                        observed = read_source_check(
                            editor.source_check_file,
                            UUID(context.instance_id),
                            editor.store.source_instance,
                            generation,
                            str(state["cursor"]),
                        )
                        if observed.outcome in {"published", "unchanged"} and observed.last_success_at:
                            verified_at = datetime.fromisoformat(observed.last_success_at)
                        else:
                            capture = db.execute(
                                "SELECT captured_at FROM companion_service.source_generations WHERE generation_id=%s",
                                (generation,),
                            ).fetchone()
                            verified_at = (
                                datetime.fromisoformat(capture["captured_at"])
                                if capture and observed.outcome != "failed"
                                else None
                            )
                        state = state | {
                            "verified_at": verified_at if verified_at and verified_at <= datetime.now(UTC) else None
                        }
                    if drawing:
                        result = decide(db, reader, actor, q, evidence)
                    elif q.action == "approve_ecns":
                        result = approve_ecns(db, editor, reader, state, actor, q)
                    else:
                        result = workspace_change(
                            db, reader, state, actor, q, number_rule=getattr(editor, "number_rule", None)
                        )
                    if q.action == "approve":
                        from .bom_routine_delivery import request_delivery

                        request_delivery(db, editor, actor, q)
                    db.execute(
                        "INSERT INTO companion_service.bom_workspace_commands(actor_sid,command_id,input_sha256,receipt) VALUES(%s,%s,%s,%s)",
                        (actor.sid, key, digest, Jsonb(result)),
                    )
                elif request.path == "/engineering/bom/workspace":
                    if q.action == "part_review":
                        from .part_review import part_review

                        authorize_permission(db, actor, "edit_bom_drafts")
                        return 200, envelope | {"result": part_review(db, reader, actor, q)}
                    if q.action == "part_detail":
                        from .part_ecn import part_detail

                        return 200, envelope | {"result": part_detail(db, reader, actor, q, destination)}
                    result = read_workspace(
                        db,
                        reader,
                        q,
                        actor=actor,
                        release_evidence=getattr(editor, "release_evidence", None),
                        number_rule=getattr(editor, "number_rule", None),
                    )
                    if probe and q.action == "copy_detail" and copy_target:
                        from .assembly_copy_release import display_target

                        display_target(db, actor, result, copy_target)
                    if q.action in {"history", "review_detail"}:
                        from .bom_direct_release import workspace_destination

                        result.update(workspace_destination(editor, db, actor, q, result, destination[1]))
                else:
                    status, result = analysis(reader, db, state, actor, q, material_impact=editor.material_impact)
                    return (status, result) if status != 200 else (status, envelope | result)
                return 200, envelope | {"result": result}
        except BomProblem as problem:
            return problem.status, {"error": problem.code}
