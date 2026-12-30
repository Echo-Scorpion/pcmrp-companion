"""Actual signed Inventory admission and durable mixed source/policy events."""

import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from threading import Event, Lock
from uuid import UUID

import jwt
import pytest
from pilot_tests.test_service_admission import signed_request, signing_key  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, change, policies  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401
from psycopg import sql
from tests.test_source_generation import INSTANCE

from book_builder.bridge_assertions import Rejected
from book_builder.pilot.admission import BoundRequest, PilotAdmission
from book_builder.service.admission import CONTRACT, MAX_BODY_BYTES, ServiceAdmission, ServiceRequest
from book_builder.service.events import ServiceEvents
from book_builder.service.store import Forbidden, StoreConflict


@pytest.fixture
def admitted(policies, policy_instance, signing_key):  # noqa: F811
    _, _, _, owner = policies
    owner.execute(
        (Path(__file__).parents[1] / "book_builder/service/migrations/003_assertions.sql").read_text(encoding="utf-8")
    )
    runtime = sql.Identifier(f"pilot_runtime_{policy_instance.instance_id.hex}")
    for grant in (
        "GRANT SELECT ON companion_service.assertions,companion_service.replay_guard TO {}",
        "GRANT UPDATE (latest_clock,clock_failed) ON companion_service.replay_guard TO {}",
        "GRANT INSERT,DELETE ON companion_service.assertions TO {}",
    ):
        owner.execute(sql.SQL(grant).format(runtime))
    return ServiceAdmission(signing_key.public_key(), policy_instance, source_instance=UUID(INSTANCE))


def request():
    return ServiceRequest("POST", "/inventory/query", b'{"search":"COMP"}', "application/json", CONTRACT, "")


def sign(key, admission, value, *, changes=None):
    now = int(time.time())
    return jwt.encode(
        {
            "iss": "urn:pcmrp:windows-service",
            "aud": admission.audience,
            "sub": ADMIN.sid,
            "jti": secrets.token_hex(16),
            "iat": now,
            "nbf": now,
            "exp": now + 10,
            **value.bindings(),
            **(changes or {}),
        },
        key,
        algorithm="RS256",
        headers={"kid": "service-rsa-1", "typ": "pcmrp-service+jwt"},
    )


def test_real_service_signature_replay_survives_recreation(admitted, policies, policy_instance, signing_key):  # noqa: F811
    value = request()
    token = sign(signing_key, admitted, value)
    actor = admitted.admit(token, value)
    assert actor.sid == ADMIN.sid
    other = ServiceAdmission(signing_key.public_key(), policy_instance, source_instance=UUID(INSTANCE))
    with pytest.raises(Rejected, match="assertion_replay"):
        other.admit(token, value)
    assert other.admit(sign(signing_key, other, value), value).sid == actor.sid


def test_concurrent_service_verifiers_reserve_exactly_once(admitted, signing_key):  # noqa: F811
    value = request()
    token = sign(signing_key, admitted, value)

    def attempt(_):
        try:
            return admitted.admit(token, value).sid
        except Rejected as error:
            return str(error)

    with ThreadPoolExecutor(2) as workers:
        assert sorted(workers.map(attempt, range(2))) == [ADMIN.sid, "assertion_replay"]


def test_grouped_reservations_use_one_clock_and_honor_time_replay_and_capacity(
    admitted,
    policies,  # noqa: F811
    signing_key,  # noqa: F811
    monkeypatch,
):
    from book_builder import assertion_replay
    from book_builder.service.admission import ISSUER

    value = request()

    def ticket():
        return admitted._signatures.verify(sign(signing_key, admitted, value), value.bindings())

    first, second, third = ticket(), ticket(), ticket()
    expired = replace(first, expires_at=1)
    future = replace(third, issued_at=third.issued_at + 3600)
    monkeypatch.setattr(assertion_replay, "SERVICE_REPLAY_CAPACITY", 2)
    with admitted._store.transaction(write=True) as connection:
        # A replay or an expired request cannot take the next employee's place.
        assert assertion_replay.reserve_assertions(
            connection, "companion_service", ISSUER, [expired, first, first, second, third, future]
        ) == ["assertion_time", None, "assertion_replay", None, "assertion_capacity", "assertion_time"]
        # An update for every entry would create several row versions within this transaction.
        assert (
            connection.execute(
                "SELECT n_tup_upd AS n FROM pg_stat_xact_user_tables "
                "WHERE schemaname='companion_service' AND relname='replay_guard'"
            ).fetchone()["n"]
            == 1
        )
    owner = policies[3]
    assert owner.execute("SELECT count(*) FROM companion_service.assertions").fetchone()[0] == 2
    owner.execute("UPDATE companion_service.assertions SET expires_at=1")
    with admitted._store.transaction(write=True) as connection:
        assert assertion_replay.reserve_assertions(connection, "companion_service", ISSUER, [third, third]) == [
            None,
            "assertion_replay",
        ]


def test_service_reservations_fit_a_shift_and_stay_bounded(admitted, policies, signing_key):  # noqa: F811
    from book_builder import assertion_replay

    owner = policies[3]
    insert = (
        "INSERT INTO companion_service.assertions SELECT 'urn:pcmrp:windows-service',gen_random_uuid(),"
        "extract(epoch FROM clock_timestamp())::bigint+60 FROM generate_series(1,%s)"
    )
    owner.execute(insert, (1000,))
    value = request()
    used = sign(signing_key, admitted, value)
    assert admitted.admit(used, value).sid == ADMIN.sid
    with pytest.raises(Rejected, match="assertion_replay"):
        admitted.admit(used, value)
    owner.execute(insert, (assertion_replay.SERVICE_REPLAY_CAPACITY - 1001,))
    fresh = sign(signing_key, admitted, value)
    with pytest.raises(Rejected, match="assertion_capacity"):
        admitted.admit(fresh, value)
    owner.execute("UPDATE companion_service.assertions SET expires_at=1")
    assert admitted.admit(fresh, value).sid == ADMIN.sid
    assert owner.execute("SELECT count(*) FROM companion_service.assertions").fetchone()[0] == 1


@pytest.mark.parametrize(("interrupt", "during_checkout"), [(False, False), (True, False), (False, True)])
def test_waiting_assertions_commit_together_with_individual_receipts(
    admitted,
    policies,  # noqa: F811
    signing_key,  # noqa: F811
    monkeypatch,
    interrupt,
    during_checkout,
):
    """Arrivals during checkout can share one commit. Later arrivals need the next one."""
    value = request()
    first = sign(signing_key, admitted, value)
    duplicate = sign(signing_key, admitted, value)
    other = sign(signing_key, admitted, value, changes={"sub": OPERATOR.sid})
    signed = [duplicate, duplicate, other]
    original = admitted._store.transaction
    wait_for = admitted._turn.wait_for
    holding, release, arrivals = Event(), Event(), Event()
    lock = Lock()
    transactions = []

    def queued(predicate):
        # Called after enqueuing while the group condition is held.
        if len(admitted._waiting) == len(signed):
            arrivals.set()
        return wait_for(predicate)

    @contextmanager
    def controlled(**kwargs):
        with lock:
            number = len(transactions)
            transactions.append(number)
        with original(**kwargs) as connection:
            if number == 0 and during_checkout:
                holding.set()
                assert release.wait(5)
            yield connection
            if number == 0 and not during_checkout:
                holding.set()
                assert release.wait(5)
            elif number > 0 and interrupt:
                raise StoreConflict("Injected commit failure")

    def admit(token):
        try:
            return admitted.admit(token, value).sid
        except Rejected as exc:
            return str(exc)
        except StoreConflict:
            return "unavailable"

    with monkeypatch.context() as patch, ThreadPoolExecutor(4) as pool:
        patch.setattr(admitted._store, "transaction", controlled)
        patch.setattr(admitted._turn, "wait_for", queued)
        starter = pool.submit(admit, first)
        assert holding.wait(5)
        try:
            waiting = [pool.submit(admit, token) for token in signed]
            assert arrivals.wait(5)
            assert all(not future.done() for future in waiting)
        finally:
            release.set()
        assert starter.result() == ADMIN.sid
        results = [future.result() for future in waiting]
    assert transactions == ([0] if during_checkout else [0, 1])
    owner = policies[3]
    if interrupt:
        assert results == ["unavailable"] * 3
        assert owner.execute("SELECT count(*) FROM companion_service.assertions").fetchone()[0] == 1
        assert admit(duplicate) == ADMIN.sid and admit(other) == OPERATOR.sid
    else:
        assert sorted(results[:2]) == [ADMIN.sid, "assertion_replay"]
        assert results[2] == OPERATOR.sid
    assert owner.execute("SELECT count(*) FROM companion_service.assertions").fetchone()[0] == 3
    assert admit(duplicate) == admit(other) == "assertion_replay"


def test_pilot_assertion_cannot_cross_into_service(admitted, policies, policy_instance, signing_key):  # noqa: F811
    pilot = PilotAdmission(signing_key.public_key(), policy_instance)
    old_request = BoundRequest("GET", "/policy", b"", "", "pilot-v2", "")
    with pytest.raises(Rejected):
        admitted.admit(signed_request(signing_key, pilot, old_request), request())
    assert policies[3].execute("SELECT count(*) FROM companion_service.assertions").fetchone()[0] == 0


@pytest.mark.parametrize(
    "changed",
    [
        {"body": b'{"search":"OTHER"}'},
        {"path": "/inventory/detail"},
        {"contract": "pilot-v2"},
        {"body": b"x" * (MAX_BODY_BYTES + 1)},
        {"method": "DELETE"},
        {"path": "/inventory/query?role=Administrator"},
        {"command_id": "00000000-0000-0000-0000-000000000001"},
        {"cursor": "1"},
    ],
)
def test_altered_or_unapproved_surface_has_no_admission_effect(admitted, policies, signing_key, changed):  # noqa: F811
    original = request()
    with pytest.raises(Rejected):
        admitted.admit(sign(signing_key, admitted, original), replace(original, **changed))
    assert policies[3].execute("SELECT count(*) FROM companion_service.assertions").fetchone()[0] == 0


def test_service_clock_rollback_latches_on_committed_rejection(admitted, policies, signing_key):  # noqa: F811
    value = request()
    owner = policies[3]
    owner.execute("UPDATE companion_service.replay_guard SET latest_clock=extract(epoch FROM clock_timestamp())+60")
    with pytest.raises(Rejected, match="assertion_clock"):
        admitted.admit(sign(signing_key, admitted, value), value)
    owner.execute("UPDATE companion_service.replay_guard SET latest_clock=0")
    with pytest.raises(Rejected, match="assertion_clock"):
        admitted.admit(sign(signing_key, admitted, value), value)


def test_service_replay_commit_is_atomic_with_autocommit_adapter(admitted, policies, policy_instance, signing_key):  # noqa: F811
    class Database:
        instance_id = policy_instance.instance_id

        def connect(self):
            connection = policy_instance.connect()
            connection.autocommit = True
            return connection

    service = ServiceAdmission(signing_key.public_key(), Database(), source_instance=UUID(INSTANCE))
    value = request()
    token = sign(signing_key, service, value)
    service.admit(token, value)
    with pytest.raises(Rejected, match="assertion_replay"):
        service.admit(token, value)
    assert policies[3].execute("SELECT count(*) FROM companion_service.assertions").fetchone()[0] == 1


def test_events_reconnect_in_shared_commit_order_and_recheck_role(policies, policy_instance):  # noqa: F811
    policy, sources, root, owner = policies
    events = ServiceEvents(policy_instance, source_instance=UUID(INSTANCE))
    assert events.read(OPERATOR, after=None).resync
    first = generation(root, stock=-2)
    sources.publish(first, expected_generation=None)
    policy.change_type_default(ADMIN, change())
    second = generation(root, stock=4)
    sources.publish(second, expected_generation=first.generation_id)
    batch = events.read(OPERATOR, after=0)
    assert batch.cursor == batch.next_cursor == 3 and not batch.resync
    assert [row.kind for row in batch.events] == ["source_published", "policy_changed", "source_published"]
    assert batch.events[1].policy_revision == 2
    assert events.read(OPERATOR, after=3).events == ()
    assert events.read(OPERATOR, after=4).resync
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        events.read(OPERATOR, after=3)


def test_event_gap_requires_resync_and_partial_batch_resumes_at_delivered_cursor(policies, policy_instance):  # noqa: F811
    _, _, _, owner = policies
    # Explicit synthetic history; each event references the enrolled immutable
    # revision. This isolates pagination without making 130 unrelated edits.
    owner.execute(
        "INSERT INTO companion_service.events (cursor,kind,policy_revision) SELECT n,'policy_changed',1 FROM generate_series(1,130) n"
    )
    owner.execute("UPDATE companion_service.state SET cursor=130")
    events = ServiceEvents(policy_instance, source_instance=UUID(INSTANCE))
    first = events.read(OPERATOR, after=0)
    assert len(first.events) == 128 and first.next_cursor == 128 and first.cursor == 130
    last = events.read(OPERATOR, after=first.next_cursor)
    assert [row.cursor for row in last.events] == [129, 130] and last.next_cursor == 130
    owner.execute("DELETE FROM companion_service.events WHERE cursor=129")
    gap = events.read(OPERATOR, after=128)
    assert gap.resync and gap.events == ()


def test_page_and_poll_check_the_current_role_and_state_in_one_read(policies, policy_instance, monkeypatch):  # noqa: F811
    import psycopg

    policy, _, _, owner = policies
    events = ServiceEvents(policy_instance, source_instance=UUID(INSTANCE))
    calls = []
    execute = psycopg.Connection.execute

    def record(connection, statement, *args, **kwargs):
        if isinstance(statement, str) and statement.startswith("SELECT"):
            if "companion_service.principals" in statement or "companion_service.state" in statement:
                calls.append(statement)
        return execute(connection, statement, *args, **kwargs)

    monkeypatch.setattr(psycopg.Connection, "execute", record)
    for read in (lambda: policy.read(OPERATOR), lambda: events.read(OPERATOR, after=0)):
        calls.clear()
        assert read().cursor == 0
        assert len(calls) == 1 and "principals" in calls[0] and "companion_service.state" in calls[0]

    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        policy.read(OPERATOR)
    with pytest.raises(Forbidden):
        events.read(OPERATOR, after=0)
    # A different person still sees the correct current revision.
    assert policy.read(ADMIN).cursor == 0
