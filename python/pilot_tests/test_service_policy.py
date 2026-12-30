"""Versioned real policy on an explicitly enrolled disposable PostgreSQL store."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest
from pilot_tests.test_source_publication import generation, store  # noqa: F401
from psycopg import sql
from psycopg.types.json import Jsonb
from pydantic import ValidationError
from tests.test_source_generation import INSTANCE

from book_builder.service.policy import ChangeTypeDefault, Classification, ClassifyParts, PolicyService, SetPartLead
from book_builder.service.policy_values import PolicyValues
from book_builder.service.store import Actor, Forbidden, StoreConflict
from book_builder.service.user_schema import create_users_extension
from pcmrp.lead_time import resolve_lead_time

ADMIN = Actor("S-1-5-21-1-2-3-1001", uuid4())
OPERATOR = Actor("S-1-5-21-1-2-3-1002", uuid4())


def baseline():
    return PolicyValues.model_validate(
        {
            "overrides": (
                {
                    "part_number": "COMP",
                    "ticket_type": "CNC Plasma",
                    "has_print": None,
                    "print_file": None,
                    "locate": "",
                    "notes": "retain this",
                    "is_raw_material": 0,
                },
            ),
            "part_types": tuple(
                {
                    "name": name,
                    "color": "#123456",
                    "description": None,
                    "sort_order": index,
                    "is_work_order": True,
                    "is_builtin": builtin,
                    "show_in_production_orders": True,
                    "show_in_shipout": False,
                    "default_lead_time_days": days,
                }
                for index, (name, builtin, days) in enumerate((("FAB", True, 0), ("CNC Plasma", False, 0)))
            ),
            "lead_overrides": (),
        }
    )


@pytest.fixture
def policies(store, policy_instance):  # noqa: F811
    source, root, owner = store
    owner.execute(
        (Path(__file__).parents[1] / "book_builder/service/migrations/002_policy.sql").read_text(encoding="utf-8")
    )
    values = baseline()
    owner.execute(
        "INSERT INTO companion_service.policy_versions VALUES (1,0,%s,%s)",
        (Jsonb(values.model_dump(mode="json")), values.digest),
    )
    owner.execute("UPDATE companion_service.state SET policy_revision=1")
    owner.execute(
        "INSERT INTO companion_service.principals VALUES (%s,'Administrator',true),(%s,'Operator',true)",
        (ADMIN.sid, OPERATOR.sid),
    )
    runtime = sql.Identifier(f"pilot_runtime_{policy_instance.instance_id.hex}")
    for grant in (
        "GRANT SELECT ON ALL TABLES IN SCHEMA companion_service TO {}",
        "GRANT UPDATE (policy_revision) ON companion_service.state TO {}",
        "GRANT INSERT ON companion_service.policy_versions,companion_service.policy_commands,companion_service.policy_audit TO {}",
    ):
        owner.execute(sql.SQL(grant).format(runtime))
    create_users_extension(owner, f"pilot_runtime_{policy_instance.instance_id.hex}")
    yield PolicyService(policy_instance, source_instance=UUID(INSTANCE)), source, root, owner


def change(*, revision=1, days=9):
    return ChangeTypeDefault(command_id=uuid4(), expected_revision=revision, name="CNC Plasma", days=days)


def counts(owner):
    return tuple(
        owner.execute("SELECT count(*) FROM companion_service." + name).fetchone()[0]
        for name in ("policy_versions", "policy_commands", "policy_audit", "events")
    )


def test_no_constructor_defaults_and_source_policy_share_one_cursor(policies):
    policy, source, root, owner = policies
    selected = policy.read(OPERATOR)
    assert selected.values == baseline() and selected.revision == 1 and selected.generation_id is None
    first = generation(root, stock=-2)
    source.publish(first, expected_generation=None)
    applied = policy.change_type_default(ADMIN, change())
    selected = policy.read(OPERATOR)
    assert (applied.status, applied.revision, applied.cursor) == ("applied", 2, 2)
    assert (selected.revision, selected.cursor, selected.generation_id) == (2, 2, first.generation_id)
    assert selected.values.part_types[1].default_lead_time_days == 9
    assert selected.values.overrides == baseline().overrides
    assert counts(owner) == (2, 1, 1, 2)
    assert owner.execute(
        "SELECT role,assertion_id,operation,before_revision,after_revision,outcome FROM companion_service.policy_audit"
    ).fetchone() == ("Administrator", ADMIN.assertion_id, "change_type_default", 1, 2, "applied")


def test_replay_retains_exact_result_and_checks_current_authorization(policies):
    policy, _, _, owner = policies
    command = change()
    first = policy.change_type_default(ADMIN, command)
    policy.change_type_default(ADMIN, change(revision=2, days=11))
    assert policy.change_type_default(replace(ADMIN, assertion_id=uuid4()), command) == first
    altered = change(revision=1, days=10).model_copy(update={"command_id": command.command_id})
    assert policy.change_type_default(ADMIN, altered).status == "changed_command"
    other_operation = SetPartLead(command_id=command.command_id, expected_revision=1, part_number="COMP", days=10)
    assert policy.set_lead(ADMIN, other_operation).status == "changed_command"
    assert counts(owner) == (3, 2, 2, 2)
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
    with pytest.raises(Forbidden):
        policy.change_type_default(ADMIN, command)


def test_stale_and_invalid_are_retained_without_policy_or_event_change(policies):
    policy, _, _, owner = policies
    stale = change(revision=2)
    before = policy.change_type_default(ADMIN, stale)
    assert before.status == "stale_revision"
    invalid = ClassifyParts(
        command_id=uuid4(), expected_revision=1, parts=(Classification(part_number="COMP", ticket_type="MISSING"),)
    )
    assert policy.classify(ADMIN, invalid).reason == "unknown_part_type"
    policy.change_type_default(ADMIN, change())
    assert policy.change_type_default(ADMIN, stale) == before
    assert policy.classify(ADMIN, invalid).status == "invalid_change"
    assert counts(owner) == (2, 3, 3, 1)


def test_classification_is_atomic_and_preserves_unedited_fields(policies):
    policy, _, _, owner = policies
    command = ClassifyParts(
        command_id=uuid4(),
        expected_revision=1,
        parts=(
            Classification(part_number=" comp ", ticket_type="FAB"),
            Classification(part_number="NEW", ticket_type="CNC Plasma"),
        ),
    )
    assert policy.classify(ADMIN, command).status == "applied"
    values = policy.read(ADMIN).values
    assert values.overrides[0].notes == "retain this" and values.overrides[0].ticket_type == "FAB"
    cleared = ClassifyParts(
        command_id=uuid4(), expected_revision=2, parts=(Classification(part_number="COMP", ticket_type=None),)
    )
    assert policy.classify(ADMIN, cleared).status == "applied"
    assert policy.read(ADMIN).values.overrides[0].ticket_type is None
    assert policy.read(ADMIN).values.overrides[0].notes == "retain this"
    duplicate = ClassifyParts(command_id=uuid4(), expected_revision=3, parts=command.parts + command.parts)
    assert policy.classify(ADMIN, duplicate).reason == "duplicate_part"
    assert counts(owner) == (3, 3, 3, 2)


def test_bulk_classification_rejects_whole_selection_and_replays_one_audited_change(policies):
    policy, _, _, owner = policies
    parts = (
        Classification(part_number=" comp ", ticket_type="FAB"),
        Classification(part_number="00142", ticket_type="FAB"),
    )
    command = ClassifyParts(command_id=uuid4(), expected_revision=1, parts=parts)
    invalid = ClassifyParts(
        command_id=uuid4(), expected_revision=1, parts=(*parts, Classification(part_number="TAIL", ticket_type="GONE"))
    )
    with pytest.raises(Forbidden):
        policy.classify(OPERATOR, command)
    assert policy.classify(ADMIN, invalid).reason == "unknown_part_type"
    assert policy.read(ADMIN).values == baseline()
    assert counts(owner) == (1, 1, 1, 0)

    applied = policy.classify(ADMIN, command)
    assert (applied.status, applied.revision, applied.cursor) == ("applied", 2, 1)
    assert policy.classify(ADMIN, command) == applied
    assert (
        policy.classify(ADMIN, ClassifyParts(command_id=uuid4(), expected_revision=1, parts=parts)).status
        == "stale_revision"
    )
    selected = policy.read(ADMIN).values
    assert {row.part_number: row.ticket_type for row in selected.overrides} == {"COMP": "FAB", "00142": "FAB"}
    assert next(row for row in selected.overrides if row.part_number == "COMP").notes == "retain this"
    assert counts(owner) == (2, 3, 3, 1)
    assert owner.execute(
        "SELECT request FROM companion_service.policy_audit WHERE command_id=%s", (command.command_id,)
    ).fetchone()[0] == command.model_dump(mode="json")


def test_fractional_lead_and_clear_remain_immutable(policies):
    policy, _, _, _ = policies
    old = policy.read(ADMIN)
    command = SetPartLead(command_id=uuid4(), expected_revision=1, part_number="COMP", days=2.5)
    assert policy.set_lead(ADMIN, command).status == "applied"
    selected = policy.read(ADMIN)
    assert selected.values.inputs().configuration.lead_overrides[0]["lead_days"] == 2.5
    assert old.values.lead_overrides == ()
    with pytest.raises(TypeError):
        selected.values.inputs().configuration.overrides["COMP"]["ticket_type"] = "CHANGED"
    policy.set_lead(ADMIN, SetPartLead(command_id=uuid4(), expected_revision=2, part_number="COMP", days=None))
    assert policy.read(ADMIN).values.lead_overrides == ()


def test_negative_zero_round_trips_through_jsonb_and_exact_replay(policies):
    policy, _, _, _ = policies
    command = SetPartLead(command_id=uuid4(), expected_revision=1, part_number="COMP", days=-0.0)
    first = policy.set_lead(ADMIN, command)
    retained = policy.read(ADMIN)
    assert retained.values.lead_overrides[0].lead_days == 0.0
    assert "-0.0" not in retained.values.encoded().decode()
    assert policy.set_lead(ADMIN, command) == first
    assert policy.set_lead(ADMIN, command.model_copy(update={"days": 0.0})) == first
    assert policy.change_type_default(ADMIN, change(revision=2)).status == "applied"


def test_policy_capacity_rejection_is_retained_after_a_later_edit(policies):
    policy, _, _, owner = policies
    payload = baseline().model_dump()
    payload["lead_overrides"] = tuple({"part_number": f"P{i}", "lead_days": 1.5} for i in range(20000))
    full = PolicyValues.model_validate(payload)
    owner.execute(
        "UPDATE companion_service.policy_versions SET payload=%s,sha256=%s WHERE revision=1",
        (Jsonb(full.model_dump(mode="json")), full.digest),
    )
    command = SetPartLead(command_id=uuid4(), expected_revision=1, part_number="NEXT", days=2)
    original = policy.set_lead(ADMIN, command)
    assert (original.status, original.reason) == ("invalid_change", "policy_limit")
    policy.set_lead(ADMIN, SetPartLead(command_id=uuid4(), expected_revision=1, part_number="P0", days=None))
    assert policy.set_lead(ADMIN, command) == original
    assert counts(owner) == (2, 2, 2, 1)
    assert "NEXT" not in {row.part_number for row in policy.read(ADMIN).values.lead_overrides}


def test_nullable_type_fields_survive_configuration_and_database_round_trip(policies):
    policy, _, _, owner = policies
    payload = baseline().model_dump()
    payload["part_types"][1]["sort_order"] = None
    payload["part_types"][1]["default_lead_time_days"] = None
    admitted = PolicyValues.model_validate(payload)
    assert PolicyValues.from_configuration(admitted.inputs().configuration) == admitted
    owner.execute(
        "UPDATE companion_service.policy_versions SET payload=%s,sha256=%s WHERE revision=1",
        (Jsonb(admitted.model_dump(mode="json")), admitted.digest),
    )
    retained = policy.read(ADMIN).values.inputs().configuration.part_types[1]
    assert retained["sort_order"] is None and retained["default_lead_time_days"] is None
    assert resolve_lead_time(part_override=None, pcmrp_lead=0, type_default=retained["default_lead_time_days"]) == (
        5,
        "global_default",
    )
    assert policy.change_type_default(ADMIN, change()).status == "applied"


def test_unauthorized_or_forged_actor_never_reads_or_writes(policies):
    policy, _, _, owner = policies
    for actor in (Actor("S-1-5-21-1-2-3-9999", uuid4()), {"sid": ADMIN.sid, "role": "Administrator"}):
        with pytest.raises((ValueError, Forbidden)):
            policy.read(actor)
    with pytest.raises(Forbidden):
        policy.change_type_default(OPERATOR, change())
    assert counts(owner) == (1, 0, 0, 0)


@pytest.mark.parametrize("table", ["policy_versions", "events", "state", "policy_commands", "policy_audit"])
@pytest.mark.parametrize("autocommit", [False, True])
def test_every_failed_write_rolls_back_policy_command_audit_and_event(policies, policy_instance, table, autocommit):
    policy, _, _, owner = policies

    class Database:
        instance_id = policy_instance.instance_id

        def connect(self):
            connection = policy_instance.connect()
            connection.autocommit = autocommit
            return connection

    policy = PolicyService(Database(), source_instance=UUID(INSTANCE))
    before = policy.read(ADMIN)
    owner.execute(
        "CREATE FUNCTION companion_service.reject_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic failure'; END $$"
    )
    owner.execute(
        sql.SQL(
            "CREATE TRIGGER reject_write BEFORE INSERT OR UPDATE ON companion_service.{} FOR EACH ROW EXECUTE FUNCTION companion_service.reject_write()"
        ).format(sql.Identifier(table))
    )
    command = change()
    with pytest.raises(psycopg.errors.RaiseException, match="Synthetic failure"):
        policy.change_type_default(ADMIN, command)
    assert policy.read(ADMIN) == before
    assert counts(owner) == (1, 0, 0, 0)
    owner.execute(sql.SQL("DROP TRIGGER reject_write ON companion_service.{}").format(sql.Identifier(table)))
    assert policy.change_type_default(ADMIN, command).status == "applied"


def test_two_independent_clients_preserve_stale_proposal(policies):
    policy, _, _, owner = policies
    with ThreadPoolExecutor(2) as pool:
        results = list(
            pool.map(lambda command: policy.change_type_default(ADMIN, command), [change(days=8), change(days=11)])
        )
    assert sorted(result.status for result in results) == ["applied", "stale_revision"]
    assert counts(owner) == (2, 2, 2, 1)


def test_lost_commit_ack_replay_does_not_duplicate(policies, policy_instance):
    policy, _, _, owner = policies

    class LostAck:
        instance_id = policy_instance.instance_id

        @contextmanager
        def connect(self):
            with policy_instance.connect() as connection:
                yield connection
            raise OSError("Synthetic lost acknowledgement")

    command = change()
    with pytest.raises(OSError):
        PolicyService(LostAck(), source_instance=UUID(INSTANCE)).change_type_default(ADMIN, command)
    assert policy.change_type_default(ADMIN, command).status == "applied"
    assert counts(owner) == (2, 1, 1, 1)


def test_tampered_or_missing_policy_has_no_default_fallback(policies):
    policy, _, _, owner = policies
    owner.execute("UPDATE companion_service.policy_versions SET sha256=%s", ("0" * 64,))
    with pytest.raises(StoreConflict, match="digest"):
        policy.read(ADMIN)
    with pytest.raises(StoreConflict):
        policy.change_type_default(ADMIN, change())
    assert counts(owner) == (1, 0, 0, 0)


def test_edit_reuses_validated_prior_policy_without_reparsing_it(policies, monkeypatch):
    policy, _, _, _ = policies
    previous = policy.read(ADMIN)
    calls = []
    parse = PolicyValues.model_validate_json

    def record(*args, **kwargs):
        calls.append(1)
        return parse(*args, **kwargs)

    monkeypatch.setattr(PolicyValues, "model_validate_json", record)
    assert policy.change_type_default(ADMIN, change()).status == "applied"
    assert not calls
    assert policy.read(ADMIN).values != previous.values


def test_warm_policy_reuses_values_but_refreshes_role_and_revision(policies):
    policy, _, _, owner = policies
    first = policy.read(ADMIN)
    owner.execute("UPDATE companion_service.principals SET role='Operator' WHERE sid=%s", (ADMIN.sid,))
    second = policy.read(ADMIN)
    assert second.role == "Operator"
    assert second.values is first.values
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
    with pytest.raises(Forbidden):
        policy.read(ADMIN)
    owner.execute(
        "UPDATE companion_service.principals SET enabled=true,role='Administrator' WHERE sid=%s", (ADMIN.sid,)
    )
    policy.change_type_default(ADMIN, change())
    changed = policy.read(ADMIN)
    assert changed.revision == 2 and changed.values != first.values
    assert changed.values.overrides[0] is first.values.overrides[0]
    assert policy.read(ADMIN).values is changed.values


@pytest.mark.parametrize("tamper", ["payload", "digest", "delete"])
def test_warm_policy_still_rejects_owner_corruption(policies, tamper):
    policy, _, _, owner = policies
    policy.read(ADMIN)
    if tamper == "payload":
        # Do not change revision or stored digest: a cache keyed only by either
        # would conceal this owner-only corruption of immutable history.
        owner.execute(
            "UPDATE companion_service.policy_versions SET payload=jsonb_set(payload,"
            "'{part_types,0,default_lead_time_days}', '99'::jsonb) WHERE revision=1"
        )
    elif tamper == "digest":
        owner.execute("UPDATE companion_service.policy_versions SET sha256=repeat('0',64) WHERE revision=1")
    else:
        owner.execute("ALTER TABLE companion_service.state DROP CONSTRAINT state_policy_revision_fkey")
        owner.execute("DELETE FROM companion_service.policy_versions WHERE revision=1")
    with pytest.raises(StoreConflict):
        policy.read(ADMIN)


@pytest.mark.parametrize("days", [True, "2", float("nan"), float("inf"), -1, 3651])
def test_commands_reject_coercion_and_invalid_days(days):
    with pytest.raises(ValidationError):
        SetPartLead(command_id=uuid4(), expected_revision=1, part_number="COMP", days=days)


def test_runtime_cannot_change_roles_or_rewrite_history(policies, policy_instance):
    for query in (
        "UPDATE companion_service.principals SET role='Administrator'",
        "DELETE FROM companion_service.policy_versions",
        "UPDATE companion_service.policy_versions SET sha256=repeat('0',64)",
        "DROP TABLE companion_service.policy_audit",
    ):
        with policy_instance.connect() as connection, pytest.raises(psycopg.errors.InsufficientPrivilege):
            connection.execute(query)
