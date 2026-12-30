"""Canonical queries stay bound to one source/policy selection across refresh."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier, Event
from uuid import UUID, uuid4

import pytest
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401
from pydantic import ValidationError
from tests.test_source_generation import INSTANCE

from book_builder.service.inventory import (
    FilterValuesQuery,
    InventoryCapacity,
    InventoryQuery,
    InventoryService,
    PartQuery,
    WhereUsedQuery,
)
from book_builder.service.policy import Classification, ClassifyParts, SetPartLead
from book_builder.service.store import Forbidden
from pcmrp import production_planning as engine
from pcmrp.source_capture import CaptureError
from pcmrp.source_generation import PreparedSourceGeneration


@pytest.fixture
def inventory(policies, policy_instance):  # noqa: F811
    _, sources, root, _ = policies
    sources.publish(generation(root, stock=-2), expected_generation=None)
    service = InventoryService(policy_instance, generations=root, source_instance=UUID(INSTANCE))
    try:
        yield service
    finally:
        service.close()


def test_queries_reuse_canonical_quantities_filters_evidence_and_source_policy(inventory, policies, monkeypatch):  # noqa: F811
    calls = []
    original = engine.capture_planning_snapshot

    def capture(*args, **kwargs):
        calls.append(1)
        return original(*args, **kwargs)

    monkeypatch.setattr(engine, "capture_planning_snapshot", capture)
    response = inventory.query(OPERATOR, InventoryQuery(search="comp"))
    row = response["result"]["items"][0]
    assert (row["to_make"], row["open_purchase_supply"], row["parttype"], row["lead_days"]) == (7, 5, "CNC Plasma", 12)
    detail = inventory.detail(OPERATOR, PartQuery(part_number="COMP"))
    assert detail["generation_id"] == response["generation_id"] and detail["policy_revision"] == "1"
    assert detail["result"]["net_needed"] == 7 and detail["result"]["inventory_deficit"] == 2
    purchase = next(row for row in detail["result"]["evidence"]["supply"] if row["kind"] == "purchase_line")
    assert purchase["timing_warnings"][0]["reason_codes"] == ["purchase_delivery_date_missing"]
    assert inventory.where_used(OPERATOR, WhereUsedQuery(part_number="comp"))["result"]["items"] == [
        {"part_number": "UTLN-TEST", "description": ""}
    ]
    values = inventory.filter_values(
        OPERATOR,
        FilterValuesQuery.model_validate_json(
            '{"column":"parttype","column_filters":{"parttype":{"type":"set","values":["FAB"]},"to_make":{"type":"numeric","min":2}}}'
        ),
    )
    assert values["result"] == {"items": ["CNC Plasma"], "total": 1}
    assert len(calls) == 1
    response["result"]["items"][0]["to_make"] = 900
    assert inventory.query(OPERATOR, InventoryQuery(search="COMP"))["result"]["items"][0]["to_make"] == 7


def test_type_change_reuses_unchanged_allocation_and_matches_cold_view(
    inventory,
    policies,  # noqa: F811
    policy_instance,
    monkeypatch,
):
    policy, _, root, _ = policies
    query = InventoryQuery(include_purchase_sizing=True, include_demand_breakdown=True)
    before = inventory.query(OPERATOR, query)
    result = policy.classify(
        ADMIN,
        ClassifyParts(
            command_id=uuid4(), expected_revision=1, parts=(Classification(part_number="COMP", ticket_type="FAB"),)
        ),
    )
    assert result.status == "applied"
    with monkeypatch.context() as patch:

        def unexpected(*args, **kwargs):
            pytest.fail("An ordinary type edit must not recapture the source or reallocate stock")

        patch.setattr(engine, "capture_planning_snapshot", unexpected)
        patch.setattr(engine, "plan_inventory", unexpected)
        after = inventory.query(OPERATOR, query)
        detail = inventory.detail(OPERATOR, PartQuery(part_number="COMP"))
    assert after["policy_revision"] == "2"
    assert after["result"]["planning"]["snapshot_id"] != before["result"]["planning"]["snapshot_id"]
    assert next(row for row in after["result"]["items"] if row["partno"] == "COMP")["parttype"] == "FAB"
    cold = InventoryService(policy_instance, generations=root, source_instance=UUID(INSTANCE))
    try:
        assert after == cold.query(OPERATOR, query)
        assert detail == cold.detail(OPERATOR, PartQuery(part_number="COMP"))
    finally:
        cold.close()


def test_policy_and_source_selection_cannot_mix_across_a_concurrent_commit(inventory, policies, monkeypatch):  # noqa: F811
    policy, sources, root, _ = policies
    prior = sources.current()
    next_generation = generation(root, stock=4)
    original_read = inventory.policy.read

    def read_then_publish(actor):
        selected = original_read(actor)
        sources.publish(next_generation, expected_generation=prior.generation.generation_id)
        policy.set_lead(ADMIN, SetPartLead(command_id=uuid4(), expected_revision=1, part_number="COMP", days=2.5))
        monkeypatch.setattr(inventory.policy, "read", original_read)
        return selected

    monkeypatch.setattr(inventory.policy, "read", read_then_publish)
    old = inventory.query(OPERATOR, InventoryQuery(search="COMP"))
    new = inventory.query(OPERATOR, InventoryQuery(search="COMP"))
    assert (old["result"]["items"][0]["to_make"], old["result"]["items"][0]["lead_days"]) == (7, 12)
    assert (new["result"]["items"][0]["to_make"], new["result"]["items"][0]["lead_days"]) == (1, 2.5)
    assert old["generation_id"] != new["generation_id"] and (old["policy_revision"], new["policy_revision"]) == (
        "1",
        "2",
    )


def test_cached_read_still_checks_current_role_and_business_day(inventory, policies, monkeypatch):  # noqa: F811
    _, _, _, owner = policies
    monkeypatch.setattr("book_builder.service.inventory.planning_as_of_date", lambda: "2026-10-08")
    first = inventory.query(OPERATOR, InventoryQuery())
    monkeypatch.setattr("book_builder.service.inventory.planning_as_of_date", lambda: "2026-10-09")
    second = inventory.query(OPERATOR, InventoryQuery())
    assert first["result"]["planning"]["as_of_date"] == "2026-10-08"
    assert second["result"]["planning"]["as_of_date"] == "2026-10-09"
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        inventory.query(OPERATOR, InventoryQuery())


def test_failed_new_generation_has_no_calculation_fallback(inventory, policies):  # noqa: F811
    _, sources, root, _ = policies
    old = inventory.query(OPERATOR, InventoryQuery())
    next_generation = generation(root, stock=5)
    sources.publish(next_generation, expected_generation=old["generation_id"])
    with (next_generation.directory / "snapshot.db").open("ab") as output:
        output.write(b"tampered")
    with pytest.raises(CaptureError):
        inventory.query(OPERATOR, InventoryQuery())


def test_briefly_overlapping_readers_reuse_one_view_on_a_type_edit(
    inventory,
    policies,  # noqa: F811
    monkeypatch,
):
    policy, _, _, _ = policies
    query = InventoryQuery(search="COMP")
    original = inventory._cached_view
    opening = inventory._views.open
    cold = Event()
    ready = Barrier(3)

    @contextmanager
    def overlap(*args, **kwargs):
        ready.wait(5)
        with original(*args, **kwargs) as view:
            yield view

    def track(*args, **kwargs):
        cold.set()
        return opening(*args, **kwargs)

    with ThreadPoolExecutor(2) as pool:
        with inventory._selection(OPERATOR) as selection, inventory._cached_view(*selection) as (previous, _):
            policy.classify(
                ADMIN,
                ClassifyParts(
                    command_id=uuid4(),
                    expected_revision=1,
                    parts=(Classification(part_number="COMP", ticket_type="FAB"),),
                ),
            )
            monkeypatch.setattr(inventory._views, "open", track)
            monkeypatch.setattr(inventory, "_cached_view", overlap)
            waiting = [pool.submit(inventory.query, OPERATOR, query) for _ in range(2)]
            ready.wait(5)
            assert not cold.wait(0.025)
            assert (
                previous.read("query", query.model_dump(mode="json"))["result"]["items"][0]["parttype"] == "CNC Plasma"
            )
        for reply in waiting:
            assert reply.result()["policy_revision"] == "2"
            assert reply.result()["result"]["items"][0]["parttype"] == "FAB"
        assert not cold.is_set()


def test_existing_read_continues_while_new_selection_builds_and_close_drains(inventory, policies, monkeypatch):  # noqa: F811
    policy, _, _, _ = policies
    entered, release = Event(), Event()
    old_view = inventory._cached_view

    @contextmanager
    def held_view(*selection):
        with old_view(*selection) as view:
            entered.set()
            assert release.wait(10)
            yield view

    monkeypatch.setattr(inventory, "_cached_view", held_view)
    with ThreadPoolExecutor(2) as pool:
        old = pool.submit(inventory.query, OPERATOR, InventoryQuery(search="COMP"))
        assert entered.wait(10)
        policy.set_lead(ADMIN, SetPartLead(command_id=uuid4(), expected_revision=1, part_number="COMP", days=2.5))
        monkeypatch.setattr(inventory, "_cached_view", old_view)
        current = inventory.query(OPERATOR, InventoryQuery(search="COMP"))
        assert current["policy_revision"] == "2"
        inventory.close()
        with pytest.raises(InventoryCapacity, match="draining"):
            inventory.query(OPERATOR, InventoryQuery())
        release.set()
        assert old.result()["policy_revision"] == "1"


@pytest.mark.parametrize(
    "query",
    [
        {"limit": 0},
        {"limit": 501},
        {"offset": -1},
        {"limit": True},
        {"search": "X" * 257},
        {"sort_field": "untrusted"},
        {"role": "Administrator"},
        {"drawings_path": "untrusted"},
        {"column_filters": {"partno": {"type": "numeric", "min": 1}}},
        {"column_filters": {"onhand": {"type": "set", "values": ["1"]}}},
        {"column_filters": {"onhand": {"type": "numeric", "min": 3, "max": 2}}},
    ],
)
def test_query_bounds_and_types_are_explicit(query):
    import json

    with pytest.raises(ValidationError):
        InventoryQuery.model_validate_json(json.dumps(query))


def test_mutated_nested_filter_is_revalidated_before_service_access(inventory):
    query = InventoryQuery()
    query.column_filters["not-a-column"] = {"type": "numeric", "min": 0}
    with pytest.warns(UserWarning, match="serializer warnings"), pytest.raises(ValidationError):
        inventory.query(OPERATOR, query)


def test_third_selection_closes_evicted_reader_and_shutdown_closes_rest(inventory, monkeypatch):
    import sqlite3

    readers = []
    original = PreparedSourceGeneration.open_reader

    @contextmanager
    def track(generation):
        with original(generation) as pair:
            # Retain the exact connection. SnapshotManager.conn deliberately
            # reopens after close for desktop lifecycle callers.
            readers.append(pair[0].snapshot.conn)
            yield pair

    monkeypatch.setattr(PreparedSourceGeneration, "open_reader", track)
    for day in ("2026-10-08", "2026-10-09", "2026-10-10"):
        monkeypatch.setattr("book_builder.service.inventory.planning_as_of_date", lambda day=day: day)
        inventory.query(OPERATOR, InventoryQuery())
    assert len(readers) == 3
    with pytest.raises(sqlite3.ProgrammingError, match="closed"):
        readers[0].execute("SELECT 1")
    assert readers[1].execute("SELECT 1").fetchone()[0] == 1
    inventory.close()
    for reader in readers:
        with pytest.raises(sqlite3.ProgrammingError, match="closed"):
            reader.execute("SELECT 1")


def test_request_capacity_and_drain_do_not_leave_waiting_reader_leases(inventory, monkeypatch):
    barrier, release = Barrier(5), Event()
    original = inventory.policy.read

    def hold(actor):
        barrier.wait(timeout=10)
        assert release.wait(10)
        return original(actor)

    monkeypatch.setattr(inventory.policy, "read", hold)
    with ThreadPoolExecutor(4) as pool:
        pending = [pool.submit(inventory.query, OPERATOR, InventoryQuery()) for _ in range(4)]
        barrier.wait(timeout=10)
        try:
            with pytest.raises(InventoryCapacity, match="capacity"):
                inventory.query(OPERATOR, InventoryQuery())
            inventory.close()
        finally:
            release.set()
        for request in pending:
            with pytest.raises(InventoryCapacity, match="draining"):
                request.result()
