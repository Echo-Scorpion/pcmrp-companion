"""Public read/change seam agreed in the service foundation manifest."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import psycopg
import pytest


def _wait_for_lock(connection, name):
    import time

    deadline = time.monotonic() + 1.5
    while time.monotonic() < deadline:
        if connection.execute(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
            "AND wait_event_type = 'Lock' AND wait_event = %s",
            (name,),
        ).fetchone()[0]:
            return
        time.sleep(0.01)
    pytest.fail(f"Synthetic worker did not reach expected {name} lock")


def test_committed_default_is_visible_from_an_independent_service(policy_instance):
    from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService

    actor = Actor(sid="S-1-5-21-1-2-3-1001", assertion_id=uuid4())
    first = PolicyService(policy_instance)
    second = PolicyService(policy_instance)
    before = first.read(actor)
    assert (before.classification, before.days, before.revision, before.cursor) == ("PILOT_FAB", 15, 1, 0)
    result = first.change(actor, ChangeDefault(command_id=uuid4(), expected_revision=1, days=16))
    assert result.status == "applied"
    assert (result.policy.days, result.policy.revision, result.policy.cursor) == (16, 2, 1)
    assert second.read(actor) == result.policy


def test_lost_response_replays_the_original_result_after_a_later_change(policy_instance):
    from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService

    actor = Actor(sid="S-1-5-21-1-2-3-1001", assertion_id=uuid4())
    service = PolicyService(policy_instance)
    command = ChangeDefault(command_id=uuid4(), expected_revision=1, days=16)
    original = service.change(actor, command)
    service.change(actor, ChangeDefault(command_id=uuid4(), expected_revision=2, days=17))
    restarted = PolicyService(policy_instance)
    retry_actor = Actor(actor.sid, uuid4())
    assert restarted.change(retry_actor, command) == original
    changed = restarted.change(retry_actor, ChangeDefault(command.command_id, 2, 20))
    assert changed.status == "changed_command"
    assert restarted.read(actor).days == 17


def test_change_retains_old_value_audit_and_ordered_event_together(policy_instance):
    from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    service = PolicyService(policy_instance)
    change = ChangeDefault(uuid4(), 1, 16)
    result = service.change(actor, change)
    assert service.read(actor, revision=1).days == 15
    assert service.read(actor, revision=2) == result.policy
    batch = service.events(actor, after=0)
    assert batch.resync is False
    assert [(event.cursor, event.revision, event.days) for event in batch.events] == [(1, 2, 16)]
    audit = service.audit(actor)
    assert len(audit) == 1
    assert (audit[0].actor_sid, audit[0].role, audit[0].command_id, audit[0].assertion_id) == (
        actor.sid,
        "Administrator",
        change.command_id,
        actor.assertion_id,
    )
    assert (audit[0].old_revision, audit[0].new_revision, audit[0].old_days, audit[0].new_days) == (1, 2, 15, 16)
    assert audit[0].outcome == "applied"
    assert audit[0].at.tzinfo is not None
    assert service.change(Actor(actor.sid, uuid4()), change) == result
    assert len(service.audit(actor)) == 1


def test_competing_connections_have_one_winner_and_one_retained_conflict(policy_instance):
    from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    barrier = Barrier(2)
    commands = [ChangeDefault(uuid4(), 1, days) for days in (16, 17)]

    def submit(command):
        barrier.wait(timeout=3)
        return PolicyService(policy_instance).change(actor, command)

    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(submit, commands))
    assert sorted(result.status for result in results) == ["applied", "stale_revision"]
    service = PolicyService(policy_instance)
    assert service.read(actor).revision == 2
    assert len(service.events(actor, after=0).events) == 1
    assert sorted(entry.outcome for entry in service.audit(actor)) == ["applied", "stale_revision"]
    service.change(actor, ChangeDefault(uuid4(), 2, 18))
    for command, original in zip(commands, results, strict=True):
        assert service.change(Actor(actor.sid, uuid4()), command) == original


def test_failed_event_insert_rolls_back_policy_history_audit_and_command(policy_instance, instance_owner):
    from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    service = PolicyService(policy_instance)
    command = ChangeDefault(uuid4(), 1, 16)
    instance_owner.execute("""
        CREATE FUNCTION pilot.inject_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic event insert failure'; END $$;
        CREATE TRIGGER fail_event BEFORE INSERT ON pilot.events FOR EACH ROW EXECUTE FUNCTION pilot.inject_failure();
    """)
    with pytest.raises(psycopg.errors.RaiseException):
        service.change(actor, command)
    assert (service.read(actor).days, service.read(actor).revision, service.read(actor).cursor) == (15, 1, 0)
    assert service.events(actor, after=0).events == ()
    assert service.audit(actor) == ()
    with pytest.raises(ValueError, match="Unknown policy revision"):
        service.read(actor, revision=2)
    instance_owner.execute("DROP TRIGGER fail_event ON pilot.events")
    assert service.change(actor, command).status == "applied"
    assert len(service.events(actor, after=0).events) == len(service.audit(actor)) == 1


def test_commit_order_is_serialized_while_reads_stay_available(policy_instance, instance_owner):
    from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    service = PolicyService(policy_instance)
    instance_owner.execute("""
        CREATE FUNCTION pilot.hold_commit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(170, 2); RETURN NEW; END $$;
        CREATE TRIGGER hold_event BEFORE INSERT ON pilot.events FOR EACH ROW EXECUTE FUNCTION pilot.hold_commit();
    """)
    instance_owner.execute("SELECT pg_advisory_lock(170, 2)")
    with ThreadPoolExecutor(max_workers=2) as workers:
        try:
            first = workers.submit(service.change, actor, ChangeDefault(uuid4(), 1, 16))
            _wait_for_lock(instance_owner, "advisory")
            second = workers.submit(service.change, actor, ChangeDefault(uuid4(), 2, 17))
            _wait_for_lock(instance_owner, "transactionid")
            assert service.read(actor).days == 15
            assert service.events(actor, after=0).events == ()
            assert not first.done() and not second.done()
        finally:
            instance_owner.execute("SELECT pg_advisory_unlock(170, 2)")
        assert first.result(timeout=5).policy.cursor == 1
        assert second.result(timeout=5).policy.cursor == 2
    assert [(item.cursor, item.days) for item in service.events(actor, after=0).events] == [(1, 16), (2, 17)]


@pytest.mark.timeout(60)
def test_database_restart_and_new_python_process_preserve_command_and_event(restart_scenario):
    import json
    import subprocess
    import sys
    from dataclasses import asdict

    from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService

    policy_instance, local_postgres = restart_scenario
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    service = PolicyService(policy_instance)
    command = ChangeDefault(uuid4(), 1, 16)
    original = service.change(actor, command)
    local_postgres.restart()
    assert service.read(actor) == original.policy
    program = """
import json, sys
from dataclasses import asdict
from uuid import UUID, uuid4
from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService
from book_builder.pilot.schema import RuntimeDatabase
p = json.load(sys.stdin)
service = PolicyService(RuntimeDatabase(UUID(p['instance']), p['connection']))
actor = Actor(p['sid'], uuid4())
result = service.change(actor, ChangeDefault(UUID(p['command']), 1, 16))
print(json.dumps({'result': asdict(result), 'events': len(service.events(actor, after=0).events),
                  'audit': len(service.audit(actor))}))
"""
    completed = subprocess.run(
        [sys.executable, "-c", program],
        input=json.dumps(
            {
                "instance": str(policy_instance.instance_id),
                "connection": policy_instance.conninfo,
                "sid": actor.sid,
                "command": str(command.command_id),
            }
        ),
        text=True,
        capture_output=True,
        timeout=10,
        check=True,
    )
    assert json.loads(completed.stdout) == {"result": asdict(original), "events": 1, "audit": 1}


def test_missing_event_history_requires_canonical_resync(policy_instance, instance_owner):
    from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    service = PolicyService(policy_instance)
    service.change(actor, ChangeDefault(uuid4(), 1, 16))
    service.change(actor, ChangeDefault(uuid4(), 2, 17))
    instance_owner.execute("DELETE FROM pilot.events WHERE cursor = 1")
    for cursor in (None, 0, 99):
        batch = service.events(actor, after=cursor)
        assert batch.resync is True
        assert (batch.policy.days, batch.policy.revision, batch.policy.cursor) == (17, 3, 2)
        assert batch.events == ()
    replay = service.events(actor, after=1)
    assert replay.resync is False
    assert [(item.cursor, item.days) for item in replay.events] == [(2, 17)]
    instance_owner.execute("DELETE FROM pilot.events")
    assert service.events(actor, after=1).resync is True
    assert service.events(actor, after=2).resync is False


def test_invalid_commands_never_coerce_values_or_change_any_durable_result(policy_instance):
    from book_builder.pilot.policy import Actor, ChangeDefault, InvalidRequest, PolicyService

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    service = PolicyService(policy_instance)
    before = service.read(actor)
    for value in (True, "16", 16.5, -1, 3651, None):
        with pytest.raises(InvalidRequest):
            service.change(actor, ChangeDefault(uuid4(), 1, value))
    for revision in (True, "1", 0, -1, 1.5):
        with pytest.raises(InvalidRequest):
            service.change(actor, ChangeDefault(uuid4(), revision, 16))
    with pytest.raises(InvalidRequest):
        service.change(actor, ChangeDefault("not-a-command-id", 1, 16))
    assert service.read(actor) == before
    assert service.events(actor, after=0).events == ()
    assert service.audit(actor) == ()


def test_current_registry_controls_reads_writes_and_replays(policy_instance, local_postgres):
    from book_builder.pilot.policy import Actor, ChangeDefault, Forbidden, PolicyService
    from book_builder.pilot.schema import set_synthetic_principal

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    service = PolicyService(policy_instance)
    command = ChangeDefault(uuid4(), 1, 16)
    original = service.change(actor, command)
    unknown = Actor("S-1-5-21-1-2-3-1999", uuid4())
    with pytest.raises(Forbidden):
        service.read(unknown)
    with pytest.raises(Forbidden):
        service.change(unknown, ChangeDefault(uuid4(), 2, 20))
    setup = dict(
        owner_conninfo=local_postgres.conninfo,
        bootstrap_token=local_postgres.bootstrap_token,
        database=policy_instance,
        sid=actor.sid,
    )
    set_synthetic_principal(**setup, expected_revision=1, role="Operator", enabled=True)
    assert service.read(actor) == original.policy
    with pytest.raises(Forbidden):
        service.change(actor, command)
    with pytest.raises(Forbidden):
        service.change(actor, ChangeDefault(uuid4(), 2, 20))
    with pytest.raises(Forbidden):
        service.audit(actor)
    set_synthetic_principal(**setup, expected_revision=2, role="Operator", enabled=False)
    for call in (lambda: service.read(actor), lambda: service.events(actor, after=0)):
        with pytest.raises(Forbidden):
            call()
    set_synthetic_principal(**setup, expected_revision=3, role="Administrator", enabled=True)
    assert service.change(Actor(actor.sid, uuid4()), command) == original
    assert len(service.audit(actor)) == 1


def test_waiting_writer_observes_demotion_even_with_repeatable_read_server_default(
    policy_instance, instance_owner, local_postgres
):
    from psycopg import sql

    from book_builder.pilot.policy import Actor, ChangeDefault, Forbidden, PolicyService
    from book_builder.pilot.schema import set_synthetic_principal

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    service = PolicyService(policy_instance)
    instance_owner.execute(
        sql.SQL("ALTER ROLE {} SET default_transaction_isolation = 'repeatable read'").format(
            sql.Identifier(f"pilot_runtime_{policy_instance.instance_id.hex}")
        )
    )
    instance_owner.execute("""
        CREATE FUNCTION pilot.hold_demotion() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(170, 3); RETURN NEW; END $$;
        CREATE TRIGGER hold_demotion BEFORE UPDATE ON pilot.principals FOR EACH ROW EXECUTE FUNCTION pilot.hold_demotion();
    """)
    instance_owner.execute("SELECT pg_advisory_lock(170, 3)")
    with ThreadPoolExecutor(max_workers=2) as workers:
        try:
            demotion = workers.submit(
                set_synthetic_principal,
                owner_conninfo=local_postgres.conninfo,
                bootstrap_token=local_postgres.bootstrap_token,
                database=policy_instance,
                sid=actor.sid,
                expected_revision=1,
                role="Operator",
                enabled=True,
            )
            _wait_for_lock(instance_owner, "advisory")
            change = workers.submit(service.change, actor, ChangeDefault(uuid4(), 1, 16))
            _wait_for_lock(instance_owner, "transactionid")
        finally:
            instance_owner.execute("SELECT pg_advisory_unlock(170, 3)")
        demotion.result(timeout=5)
        with pytest.raises(Forbidden):
            change.result(timeout=5)
    assert service.read(actor).days == 15
    assert service.events(actor, after=0).events == ()
