"""Synthetic approved series only. Exercise the same occurrence scope and conflict SQL as requests."""

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest

from book_builder.service import assembly_copy_workspace, windows_accounts
from book_builder.service.bom_number_rule import ApprovedNumberRule
from book_builder.service.bom_workspace import BomProblem, read_workspace, workspace_change
from book_builder.service.bom_workspace_values import WorkspaceCommand, WorkspaceQuery, WorkspaceWriteResponse
from pilot_tests.test_bom_occurrence_domain import ACTOR, CONTEXT, Journal

SECOND = SimpleNamespace(sid="S-1-5-21-123-456-789-1306")
SCOPE = dict(origin_role="variant", origin_parent="FRAME", origin_line_id="left")
RULE = ApprovedNumberRule(
    reference="Test variants v3",
    roles=("variant",),
    reservation_seconds=90,
    candidates=lambda scope: ["existing", "orphan", "routing", "COPY", " v-1 ", "V-2", "V-3"],
)


class NumberJournal(Journal):
    now = datetime(2026, 12, 24, 12, tzinfo=UTC)

    def __init__(self):
        super().__init__()
        self.connection.create_function("test_time", 0, lambda: self.now.isoformat())
        self.connection.create_function("pg_try_advisory_xact_lock", 2, lambda *_args: True)
        self.connection.create_function("hashtext", 1, lambda value: value)
        self.connection.execute("CREATE TABLE companion_service.preliminary_bom_revisions (parent_part_number TEXT)")

    def execute(self, sql, params=()):
        if sql == "SELECT clock_timestamp() AS at":
            return self.connection.execute("SELECT test_time() AS at")
        return super().execute(
            sql.replace("::timestamptz", "")
            .replace("clock_timestamp()", "test_time()")
            .replace("left(action,5)", "substr(action,1,5)")
            .replace("left(action,9)", "substr(action,1,9)"),
            params,
        )


@pytest.fixture
def journal(monkeypatch):
    db = NumberJournal()
    reader = SimpleNamespace(
        parts={"EXISTING": {}},
        copy_parents={"ORPHAN": ["FRAME"]},
        get_part=lambda part: None,
        parents_with_components=lambda numbers: (),
        routing=lambda part: dict(records=int(part == "ROUTING")),
    )
    monkeypatch.setattr(windows_accounts, "name_for_sid", lambda _sid: None)
    monkeypatch.setattr(assembly_copy_workspace, "reserved_numbers", lambda *_args: {"COPY"})

    def run(action="offer_number", *, actor=ACTOR, rule=RULE, **kwargs):
        context = CONTEXT | {"actor_sid": actor.sid}
        fields = dict(action=action)
        if action == "offer_number":
            fields.update(rule_reference=RULE.reference, **SCOPE)
        elif action == "request_part":
            fields.update(reason="Test change", **SCOPE)
        fields.update(kwargs)
        if action in ("copy_numbers", "number_rule"):
            request = WorkspaceQuery.model_validate_json(json.dumps(dict(query=fields)))
            return read_workspace(db, reader, request.query, actor=actor, number_rule=rule)
        request = WorkspaceCommand.model_validate_json(json.dumps(dict(expected_context=context, command=fields)))
        result = workspace_change(db, reader, {}, actor, request.command, number_rule=rule)
        WorkspaceWriteResponse.model_validate_json(
            json.dumps(dict(contract="companion-v1", context=context, result=result))
        )
        return result

    yield db, reader, run
    db.connection.close()


def test_inactive_or_unapproved_rules_cannot_supply_a_number(journal):
    db, _, run = journal
    assert not run("number_rule", origin_role="variant", rule=None)["reference"]
    assert not run("number_rule", origin_role="component")["reference"]
    assert run("number_rule", origin_role="variant")["reference"] == RULE.reference
    for args in [dict(rule=None), dict(origin_role="component"), dict(rule_reference="Test variants v2")]:
        with pytest.raises(BomProblem) as problem:
            run(**args)
        assert problem.value.code == "bom_number_offer_unavailable"
    assert not db.connection.execute("SELECT * FROM companion_service.bom_workspace_events").fetchall()
    assert run("request_part", part_number="MANUAL-1", rule=None)["status"] == "requested"


def test_invalid_candidates_never_create_a_hold_or_change_old_manual_command_digests(journal):
    db, _, run = journal
    with pytest.raises(ValueError):
        replace(RULE, reference=" ")
    with pytest.raises(ValueError):
        replace(RULE, reservation_seconds=0)
    rule = replace(RULE, candidates=lambda _scope: [" ", "A" * 32, "X📦", "ROUTING"])
    with pytest.raises(BomProblem) as problem:
        run(rule=rule)
    assert problem.value.code == "bom_number_offer_unavailable"
    assert not db.connection.execute("SELECT * FROM companion_service.bom_workspace_events").fetchall()
    manual = WorkspaceCommand.model_validate_json(
        json.dumps(
            {
                "expected_context": CONTEXT,
                "command": {"action": "request_part", "reason": "Tracking", "part_number": "MANUAL"},
            }
        )
    )
    assert "number_offer_id" not in manual.model_dump(mode="json")["command"]


def test_reservations_are_scoped_rechecked_expiring_and_do_not_create_external_requests(journal):
    db, reader, run = journal
    left = run()["number_offer"]
    assert left["part_number"] == "V-1"
    assert datetime.fromisoformat(left["expires_at"]) == db.now + timedelta(seconds=90)
    assert run()["number_offer"] == left
    right = run(actor=SECOND)["number_offer"]
    assert right["part_number"] == "V-2"
    assert run("copy_numbers", numbers=["V-1", "V-2", "V-3"])["conflicts"] == ["V-1", "V-2"]
    assert not db.connection.execute(
        "SELECT * FROM companion_service.bom_workspace_events WHERE action='request_part'"
    ).fetchall()
    for change in [
        dict(actor=SECOND),
        dict(origin_line_id="right"),
        dict(origin_role="parent"),
        dict(origin_parent="OTHER"),
        dict(part_number="V-3"),
        dict(rule=None),
    ]:
        with pytest.raises(BomProblem) as problem:
            run("request_part", number_offer_id=left["offer_id"], **({"part_number": "V-1"} | change))
        assert problem.value.code == "bom_number_offer_unavailable"
    with pytest.raises(BomProblem) as problem:
        run("request_part", part_number="V-1")
    assert problem.value.code == "bom_number_exists"
    assert run("request_part", part_number="V-1", number_offer_id=left["offer_id"])["status"] == "requested"
    with pytest.raises(BomProblem):
        run("request_part", part_number="V-1", number_offer_id=left["offer_id"])
    reader.parts["V-2"] = {}
    with pytest.raises(BomProblem) as problem:
        run("request_part", actor=SECOND, part_number="V-2", number_offer_id=right["offer_id"])
    assert problem.value.code == "bom_number_exists"
    del reader.parts["V-2"]
    db.now += timedelta(seconds=90)
    assert run("copy_numbers", numbers=["V-1", "V-2"])["conflicts"] == ["V-1"]
    with pytest.raises(BomProblem) as problem:
        run("request_part", actor=SECOND, part_number="V-2", number_offer_id=right["offer_id"])
    assert problem.value.code == "bom_number_offer_unavailable"
    assert run("request_part", part_number="V-2")["status"] == "requested"
