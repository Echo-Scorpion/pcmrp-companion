"""Real PostgreSQL commit/failure/replay boundary for service source refresh.

The existing disposable pilot fixture supplies guarded local connections only.
The shipped synthetic pilot runtime is not extended or pointed at real sources.
"""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg import sql
from tests.test_mrp_source_review import so1_balance
from tests.test_source_generation import INSTANCE, prepare, source_files

from book_builder.service.source_publication import PublicationConflict, SourcePublications
from pcmrp.source_capture import CaptureError

SCHEMA = Path(__file__).parents[1] / "book_builder/service/migrations/001_source.sql"


@pytest.fixture
def store(policy_instance, instance_owner, tmp_path):
    instance_owner.execute(SCHEMA.read_text(encoding="utf-8"))
    instance_owner.execute(
        "INSERT INTO companion_service.state (singleton,instance_id,source_instance_id) VALUES (true,%s,%s)",
        (policy_instance.instance_id, UUID(INSTANCE)),
    )
    runtime = sql.Identifier(f"pilot_runtime_{policy_instance.instance_id.hex}")
    for grant in (
        "GRANT USAGE ON SCHEMA companion_service TO {}",
        "GRANT SELECT ON ALL TABLES IN SCHEMA companion_service TO {}",
        "GRANT UPDATE (cursor,active_generation) ON companion_service.state TO {}",
        "GRANT INSERT ON companion_service.source_generations,companion_service.source_observations,"
        "companion_service.events TO {}",
    ):
        instance_owner.execute(sql.SQL(grant).format(runtime))
    root = tmp_path / "generations"
    root.mkdir()
    yield SourcePublications(policy_instance, generations=root, source_instance=UUID(INSTANCE)), root, instance_owner


def generation(root, *, stock, capture=None):
    data = source_files(root.parent / uuid4().hex, stock=stock)
    return prepare(root / uuid4().hex, data, capture=capture or uuid4().hex)


def counts(owner):
    return tuple(
        owner.execute("SELECT count(*) FROM companion_service." + table).fetchone()[0]
        for table in ("source_generations", "source_observations", "events")
    )


def test_generation_receipt_history_and_event_commit_together(store):
    service, root, owner = store
    assert service.current() is None
    first = generation(root, stock=-2)
    published = service.publish(first, expected_generation=None)
    assert published.cursor == 1 and published.observation_count == 0
    assert counts(owner) == (1, 0, 1)
    with first.open_reader() as (old_reader, _):
        second = generation(root, stock=4)
        changed = service.publish(second, expected_generation=first.generation_id)
        assert service.current() == changed
        assert changed.cursor == 2 and changed.observation_count == 1
        assert counts(owner) == (2, 1, 2)
        assert old_reader.get_part("COMP")["ONHAND"] == -2
    row = owner.execute(
        "SELECT part_number,field,old_value,new_value,delta FROM companion_service.source_observations"
    ).fetchone()
    assert row == ("COMP", "onhand", -2, 4, 6)
    with service.current().generation.open_reader() as (new_reader, _):
        assert new_reader.get_part("COMP")["ONHAND"] == 4


@pytest.mark.parametrize("target", ["source_generations", "source_observations", "events", "state"])
@pytest.mark.parametrize("autocommit", [False, True])
def test_failure_at_each_write_keeps_previous_generation_and_history(store, policy_instance, target, autocommit):
    service, root, owner = store
    if autocommit:

        class AutocommitDatabase:
            instance_id = policy_instance.instance_id

            def connect(self):
                connection = policy_instance.connect()
                connection.autocommit = True
                return connection

        service = SourcePublications(AutocommitDatabase(), generations=root, source_instance=UUID(INSTANCE))
    first = generation(root, stock=-2)
    before = service.publish(first, expected_generation=None)
    changed = source_files(root.parent / uuid4().hex, stock=-2, ordered=11, aggregate_on_order=9)
    next_generation = prepare(root / uuid4().hex, changed, capture=uuid4().hex)
    owner.execute(
        "CREATE FUNCTION companion_service.reject_write() RETURNS trigger LANGUAGE plpgsql AS $$ "
        "BEGIN RAISE EXCEPTION 'Synthetic publication write failure'; END $$"
    )
    owner.execute(
        sql.SQL(
            "CREATE TRIGGER reject_publication BEFORE INSERT OR UPDATE ON companion_service.{} "
            "FOR EACH ROW EXECUTE FUNCTION companion_service.reject_write()"
        ).format(sql.Identifier(target))
    )
    with pytest.raises(psycopg.errors.RaiseException, match="Synthetic publication"):
        service.publish(next_generation, expected_generation=first.generation_id)
    assert service.current() == before
    assert counts(owner) == (1, 0, 1)
    # Reopen from the committed pointer, with no reader or plan retained by the publisher.
    restarted = SourcePublications(policy_instance, generations=root, source_instance=UUID(INSTANCE))
    retained = restarted.current()
    assert retained == before
    assert so1_balance(retained.generation) == (5, 7)
    owner.execute(sql.SQL("DROP TRIGGER reject_publication ON companion_service.{}").format(sql.Identifier(target)))
    after = service.publish(next_generation, expected_generation=first.generation_id)
    assert after.cursor == 2 and counts(owner) == (2, 1, 2)
    assert so1_balance(restarted.current().generation) == (9, 3)


def test_concurrent_publishers_accept_only_one_expected_predecessor(store):
    service, root, owner = store
    first = generation(root, stock=-2)
    service.publish(first, expected_generation=None)
    proposals = [generation(root, stock=value) for value in (4, 6)]
    with ThreadPoolExecutor(2) as pool:
        pending = [pool.submit(service.publish, item, expected_generation=first.generation_id) for item in proposals]
        succeeded, failed = [], []
        for future in pending:
            try:
                succeeded.append(future.result())
            except PublicationConflict as error:
                failed.append(str(error))
    assert len(succeeded) == 1 and failed == ["Active generation changed"]
    assert counts(owner) == (2, 1, 2)
    assert service.current() == succeeded[0]


def test_exact_retry_after_lost_ack_does_not_duplicate_or_rewind(store, policy_instance):
    service, root, owner = store
    first = generation(root, stock=-2)
    service.publish(first, expected_generation=None)
    second = generation(root, stock=4)

    class LostCommitAck:
        instance_id = policy_instance.instance_id

        @contextmanager
        def connect(self):
            with policy_instance.connect() as connection:
                yield connection
            # Raising only after the second publication avoids obstructing its
            # read-only predecessor lookup. The actual transaction committed.
            if counts(owner)[0] == 2:
                raise OSError("Synthetic lost commit acknowledgement")

    interrupted = SourcePublications(LostCommitAck(), generations=root, source_instance=UUID(INSTANCE))
    with pytest.raises(OSError, match="lost commit"):
        interrupted.publish(second, expected_generation=first.generation_id)
    receipt = service.publish(second, expected_generation=first.generation_id)
    assert receipt.cursor == 2 and counts(owner) == (2, 1, 2)
    third = generation(root, stock=7)
    service.publish(third, expected_generation=second.generation_id)
    assert service.publish(second, expected_generation=first.generation_id) == receipt
    assert service.current().generation == third
    assert counts(owner) == (3, 2, 3)
    with pytest.raises(PublicationConflict, match="another request"):
        service.publish(second, expected_generation=None)


def test_rebuilding_same_capture_does_not_create_another_publication(store):
    service, root, owner = store
    capture = uuid4().hex
    first = generation(root, stock=-2, capture=capture)
    service.publish(first, expected_generation=None)
    rebuilt = generation(root, stock=-2, capture=capture)
    assert rebuilt.generation_id != first.generation_id
    with pytest.raises(PublicationConflict, match="Capture already"):
        service.publish(rebuilt, expected_generation=first.generation_id)
    assert counts(owner) == (1, 0, 1)


@pytest.mark.parametrize(
    "fault", ["file", "descriptor", "missing-previous", "root", "source-instance", "service-instance"]
)
def test_unverified_or_wrong_enrollment_cannot_publish(store, policy_instance, fault):
    service, root, owner = store
    first = generation(root, stock=-2)
    expected = None
    if fault == "file":
        with (first.directory / "snapshot.db").open("ab") as stream:
            stream.write(b"?")
    elif fault == "descriptor":
        first = replace(first, snapshot_sha256="0" * 64)
    elif fault == "missing-previous":
        expected = "0" * 64
    elif fault == "root":
        other = root / "another-root"
        other.mkdir()
        service = SourcePublications(policy_instance, generations=other, source_instance=UUID(INSTANCE))
    elif fault == "source-instance":
        service = SourcePublications(policy_instance, generations=root, source_instance=uuid4())
    else:
        owner.execute("UPDATE companion_service.state SET instance_id=%s", (uuid4(),))
    with pytest.raises((CaptureError, PublicationConflict)):
        service.publish(first, expected_generation=expected)
    assert counts(owner) == (0, 0, 0)


def test_runtime_has_no_delete_or_rewrite_rights_for_retained_receipts(store, policy_instance):
    for statement in (
        "DELETE FROM companion_service.source_generations",
        "UPDATE companion_service.source_observations SET delta=0",
        "UPDATE companion_service.events SET cursor=99",
        "UPDATE companion_service.state SET source_instance_id=instance_id",
        "DROP SCHEMA companion_service CASCADE",
    ):
        with policy_instance.connect() as connection, pytest.raises(psycopg.errors.InsufficientPrivilege):
            connection.execute(statement)


def test_non_idle_adapter_cannot_wrap_publication_in_another_transaction(store, policy_instance):
    _, root, owner = store
    first = generation(root, stock=-2)

    class BusyDatabase:
        instance_id = policy_instance.instance_id

        def connect(self):
            connection = policy_instance.connect()
            connection.execute("SELECT 1")
            return connection

    service = SourcePublications(BusyDatabase(), generations=root, source_instance=UUID(INSTANCE))
    with pytest.raises(PublicationConflict, match="idle database lease"):
        service.publish(first, expected_generation=None)
    assert counts(owner) == (0, 0, 0)


def test_admitted_path_alias_has_the_same_exact_replay_identity(store):
    service, root, owner = store
    first = generation(root, stock=-2)
    alias = replace(first, directory=root / ".." / root.name / first.directory.name)
    original = service.publish(alias, expected_generation=None)
    assert service.publish(alias, expected_generation=None) == original
    assert service.publish(first, expected_generation=None) == original
    assert counts(owner) == (1, 0, 1)
