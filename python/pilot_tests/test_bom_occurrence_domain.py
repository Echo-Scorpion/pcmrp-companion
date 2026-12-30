"""Portable checks over the public Engineering workspace and a disposable event journal."""

import json
import sqlite3
import sys
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID

import pytest
from psycopg.types.json import Jsonb

from book_builder.service import windows_accounts
from book_builder.service.bom_analysis_index import AnalysisIndex
from book_builder.service.bom_editor import source_structure
from book_builder.service.bom_workspace import BomProblem, read_workspace, workspace_change
from book_builder.service.bom_workspace_values import WorkspaceCommand, WorkspaceQuery, WorkspaceReadResponse

ACTOR = SimpleNamespace(sid="S-1-5-21-123-456-789-1305")
CONTEXT = dict(actor_sid=ACTOR.sid, instance_id="11111111-1111-4111-8111-111111111111")


class Source:
    """Two placements of the very same child BOM."""

    copy_parents = {"BRACKET": ["FRAME"], "WASHER": ["BRACKET"]}

    def __init__(self):
        self.analysis_index = AnalysisIndex()
        self.spare_unit = "EA"
        self.revision = "C"

    def get_part(self, part):
        if part in {"FRAME", "BRACKET", "WASHER", "SPARE"}:
            return {"REV_LEVEL": self.revision, "DESCRIPT": part}

    def stock_units(self, parts):
        return {n: (self.spare_unit if n == "SPARE" else "EA") for n in parts}

    def get_bom_components(self, part):
        return {
            "FRAME": [dict(ITEMNO=i, PARTNO="BRACKET", QTYPER=1) for i in ("1", "2")],
            "BRACKET": [dict(ITEMNO="30", PARTNO="WASHER", QTYPER=2, REFDESMEMO="Original line", EFFDTE="1/17/2026")],
        }.get(part, [])


class Journal:
    """Only adapt PostgreSQL parameter and JSON syntax at the database boundary."""

    def __init__(self):
        self.connection = sqlite3.connect(":memory:")
        self.connection.executescript("""
            ATTACH DATABASE ':memory:' AS companion_service;
            CREATE TABLE companion_service.principals (sid TEXT,account_name TEXT);
            CREATE TABLE companion_service.bom_workspace_events (
                event_id TEXT, parent_part_number TEXT, source_revision TEXT, revision INTEGER,
                action TEXT, status TEXT, actor_sid TEXT, details TEXT, saved_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
        """)
        self.connection.execute("INSERT INTO companion_service.principals VALUES (?,?)", (ACTOR.sid, "Review Engineer"))
        self.connection.row_factory = lambda cur, row: {
            col[0]: json.loads(value)
            if col[0] == "details"
            else datetime.fromisoformat(value)
            if col[0] == "at"
            else value
            for col, value in zip(cur.description, row, strict=True)
        }

    def execute(self, sql, params=()):
        if "to_regclass(" in sql:
            assert "companion_service.dispatch_current" in sql
            return self.connection.execute("SELECT 0 AS available")
        statement = (
            sql.replace("left(action,11)", "substr(action,1,11)")
            .replace("%s", "?")
            .replace("::int", "+0")
            .replace("clock_timestamp()", "CURRENT_TIMESTAMP")
        )
        values = []
        for item in params:
            if isinstance(item, list):
                statement = statement.replace("=ANY(?)", " IN (" + ",".join("?" for _ in item) + ")")
                values.extend(item)
            elif isinstance(item, Jsonb):
                values.append(json.dumps(item.obj))
            elif isinstance(item, UUID):
                values.append(str(item))
            else:
                values.append(item)
        return self.connection.execute(statement, values)


def test_missing_dispatch_view_keeps_named_instruction_preview_available(monkeypatch):
    from book_builder.service import bom_dispatch_evidence

    def unexpected(*_):
        pytest.fail("No Dispatch access or job query is needed for an absent pilot")

    systems = SimpleNamespace(employee_systems=unexpected, require_system=unexpected)
    monkeypatch.setitem(sys.modules, "book_builder.service.systems", systems)
    db = Journal()
    try:
        assert bom_dispatch_evidence.visible_jobs(db, ACTOR, "FRAME") is None
    finally:
        db.connection.close()


@pytest.fixture
def occurrence_journal(monkeypatch):
    monkeypatch.setattr(windows_accounts, "name_for_sid", lambda sid: None)
    db, reader = Journal(), Source()
    header, parents = source_structure(reader, "FRAME", analysis_only=True)
    _, children = source_structure(reader, "BRACKET", analysis_only=True)

    def scope(parent):
        return dict(
            **header,
            parent_part_number="FRAME",
            revision=0,
            component="WASHER",
            occurrence_path=[parent.line_id, children[0].line_id],
            branch_revisions=[0],
        )

    def query(action, **fields):
        request = WorkspaceQuery.model_validate_json(json.dumps({"query": dict(action=action, **fields)}))
        result = read_workspace(db, reader, request.query, actor=ACTOR)
        return WorkspaceReadResponse.model_validate_json(
            json.dumps(dict(context=CONTEXT, contract="companion-v1", result=result))
        ).result

    def change(action, **fields):
        request = WorkspaceCommand.model_validate_json(
            json.dumps({"expected_context": CONTEXT, "command": dict(action=action, **fields)})
        )
        return workspace_change(db, reader, {}, ACTOR, request.command)

    try:
        yield reader, scope(parents[0]), scope(parents[1]), query, change
    finally:
        db.connection.close()


def test_named_operation_has_one_link_for_one_child_and_no_comment_change(occurrence_journal):
    _, left, right, query, change = occurrence_journal
    date = "2026-12-24"
    before = query("occurrence_review", scope=left, as_of=date)
    identity = dict(scope=left, expected_scope=before.scope_hash, reason="QA")
    link = dict(
        **identity, operation="Inspection", instruction_id="QA-7", instruction_version="C", fallback="Measure spacing"
    )
    saved = change("link_instruction", **link)
    with pytest.raises(BomProblem):
        change("link_instruction", **link)
    link.update(instruction_version="D", previous_id=saved["proposal_id"])
    change("link_instruction", **link)
    reviewed = query("occurrence_review", scope=left, as_of=date)
    assert reviewed.line.reference == "Original line"
    assert len(reviewed.history) == 2
    assert [i.instruction_version for i in reviewed.instructions] == ["D"]
    assert not query("occurrence_review", scope=right, as_of=date).instructions
    basis = {k: left[k] for k in ("parent_part_number", "source_revision", "source_fingerprint", "revision")}
    sheet = query("operation_sheet", **basis, as_of=date)
    assert [(r.positions, r.instruction.operation, r.instruction.fallback) for r in sheet.rows] == [
        ((1, 1), "Inspection", "Measure spacing")
    ]
    change("unlink_instruction", **identity, previous_id=reviewed.instructions[0].link_id)
    assert not query("operation_sheet", **basis, as_of=date).rows


def test_review_effectivity_units_and_explicit_withdrawal(occurrence_journal):
    reader, left, right, query, change = occurrence_journal
    date = "2026-12-24"
    original = query("occurrence_review", scope=left, as_of=date)
    identity = dict(scope=left, expected_scope=original.scope_hash, reason="Reviewed for left bracket")
    alternate = dict(
        **identity, substitute="SPARE", unit="EA", quantity=1, effective_from=date, effective_to="2027-01-02"
    )
    for invalid in (dict(scope=right), dict(quantity=-1), dict(unit="BOX"), dict(effective_from="2026-01-16")):
        with pytest.raises(BomProblem):
            change("propose_substitute", **(alternate | invalid))
    saved = change("propose_substitute", **alternate)
    decision = dict(**identity, proposal_id=saved["proposal_id"])

    def lookup(day):
        return query("component_substitutes", part_number="WASHER", as_of=day)

    assert not lookup(date).rows
    change("approve_substitute", **decision)
    assert [s.positions for s in lookup(date).rows] == [(1, 1)]
    assert lookup("2027-01-02").rows[0].alternative.review_reason == "Reviewed for left bracket"
    assert not lookup("2027-01-03").rows
    assert not query("occurrence_review", scope=right, as_of=date).substitutes
    duplicate = change("propose_substitute", **(alternate | {"effective_from": "2027-01-02"}))
    with pytest.raises(BomProblem):
        change("approve_substitute", **identity, proposal_id=duplicate["proposal_id"])
    reader.spare_unit = "SET"
    assert not lookup(date).rows and lookup(date).unresolved == 1
    change("withdraw_substitute", **decision)
    reader.spare_unit = "EA"
    assert not lookup(date).rows
    assert query("occurrence_review", scope=left, as_of=date).line == original.line


def test_controlled_instruction_binds_to_one_released_operation_and_visible_station(occurrence_journal, monkeypatch):
    from book_builder.service import bom_dispatch_evidence

    reader, left, right, query, change = occurrence_journal
    date = "2026-12-24"
    basis = {k: left[k] for k in ("parent_part_number", "source_revision", "source_fingerprint", "revision")}
    first, second = [
        dict(**basis, occurrence_path=[scope["occurrence_path"][0]], component="BRACKET") for scope in (left, right)
    ]
    released = dict(
        job_id="WO-0011223344556677",
        status="active",
        released_at=datetime(2026, 12, 22, tzinfo=UTC),
        approved_at=None,
        source={
            "part_number": "FRAME",
            "revision": "C",
            "bom_fingerprint": basis["source_fingerprint"],
            "build_on": date,
            "required_on": "2026-12-28",
            "quantity": "10",
            "unit": "EA",
            "generation_id": "e" * 64,
            "demand": {"sales_order": "SO-12"},
            "components": [
                dict(
                    line_id=first["occurrence_path"][0],
                    part_number="BRACKET",
                    item_number="1",
                    per_assembly="1",
                    quantity="10",
                    unit="EA",
                    instruction="",
                )
            ],
        },
        route={
            "revision": "QC-2",
            "operations": [
                dict(name="Inspect", work_center=station, line_ids=ids, worker_sids=["private SID"])
                for station, ids in (
                    ("Bench A", first["occurrence_path"]),
                    ("Bench B", first["occurrence_path"]),
                    ("Bench C", []),
                )
            ],
        },
        operations=[dict(operation_id=n) for n in (1, 2, 3)],
    )
    visible = [released]

    def authorized(_db, actor, parent, **_filters):
        assert actor == ACTOR and parent == "FRAME"
        return visible

    monkeypatch.setattr(bom_dispatch_evidence, "visible_jobs", authorized)

    def view(scope=first):
        return query("occurrence_review", scope=scope, as_of=date)

    initial = view()
    assert not view(second).routing_options and not view(left).routing_options
    assert [(r.operation_id, r.work_center) for r in initial.routing_options] == [(1, "Bench A"), (2, "Bench B")]
    assert "private SID" not in initial.model_dump_json()
    identity = dict(scope=first, expected_scope=initial.scope_hash, reason="Confirm this inspection")
    link = dict(**identity, operation="Inspect", instruction_id="QA-7", instruction_version="B", fallback="Read gauge")
    step1, step2 = (option.model_dump(mode="json") for option in initial.routing_options)
    a = change("link_instruction", **link, routing=step1)
    change("link_instruction", **(link | {"instruction_id": "QA-8"}), routing=step2)
    change("link_instruction", **link)
    assert len(view().instructions) == 3
    assert not view(second).instructions
    with pytest.raises(BomProblem):
        change("link_instruction", **link, routing=step2, previous_id=a["proposal_id"])
    for wrong in ({"work_center": "Another"}, {"job_id": "WO-9988776655443322"}, {"routing_revision": "QC-3"}):
        with pytest.raises(BomProblem):
            change("link_instruction", **link, routing=step1 | wrong, previous_id=a["proposal_id"])
    with pytest.raises(BomProblem):
        change("link_instruction", **(link | {"operation": "Weld"}), routing=step1, previous_id=a["proposal_id"])

    def sheet():
        return query("operation_sheet", **basis, as_of=date)

    def on_job():
        header, _ = source_structure(reader, "FRAME", analysis_only=True)
        return query(
            "production_review",
            parent_part_number="FRAME",
            revision=0,
            **header,
            effective_date=date,
            release_id=released["job_id"],
        )

    assert [row.instruction.instruction_id for row in sheet().rows] == ["QA-7", "QA-8", "QA-7"]
    # Only the two verified links belong to this job. A later source change
    # must not hide them or cause the similarly named textual preview to follow.
    reader.revision = "D"
    (match,) = on_job().rows
    assert match.captured_revision == "C"
    assert [item.instruction.instruction_id for item in match.operation_links] == ["QA-7", "QA-8"]
    assert match.operation_links[1].instruction.routing.work_center == "Bench B"
    assert match.operation_links[1].path == ("FRAME", "BRACKET")
    assert "private SID" not in match.model_dump_json()
    reader.revision = "C"
    assert "Bench B" in view().history[1].description
    visible.clear()
    assert not on_job().rows
    assert len(view().history) == len(view().instructions) == len(sheet().rows) == 1
    assert "Bench" not in view().model_dump_json() and "WO-" not in sheet().model_dump_json()
    with pytest.raises(BomProblem):
        change("unlink_instruction", **identity, previous_id=a["proposal_id"])
    visible.append(released)
    change("unlink_instruction", **identity, previous_id=a["proposal_id"])
    assert [r.instruction.routing.operation_id for r in sheet().rows if r.instruction.routing] == [2]
    assert [ref.instruction.routing.operation_id for ref in on_job().rows[0].operation_links] == [2]
    released["source"]["components"][0]["unit"] = "BOX"
    assert not on_job().rows[0].operation_links
    assert not view().routing_options and len(sheet().rows) == 1
    released["source"]["components"][0]["unit"] = "EA"
    released["route"]["operations"][1]["work_center"] = "Unrelated"
    assert not on_job().rows[0].operation_links
    released["route"]["operations"][1]["work_center"] = "Bench B"
    released["source"]["bom_fingerprint"] = "d" * 64
    assert not on_job().rows[0].operation_links
    assert not view().routing_options and len(sheet().rows) == 1
    assert source_structure(reader, "FRAME", analysis_only=True)[0]["source_fingerprint"] == basis["source_fingerprint"]
