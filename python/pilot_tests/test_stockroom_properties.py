"""Bounded invariants of the one-part, six-unit synthetic stockroom only."""

from contextlib import nullcontext
from copy import deepcopy
from decimal import Decimal
from itertools import product
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from book_builder.bridge_assertions import Actor
from book_builder.pilot.area_movements import PART, AreaBalances, MovementConflict
from book_builder.pilot.inventory_areas import AreaCommand, post_command, read_areas
from book_builder.pilot.policy import Forbidden
from book_builder.pilot.schema import InstanceMismatch, RuntimeDatabase, area_digest

MICRO = 1_000_000
LIMIT = 10_000_000 * MICRO


def millionths(value):
    scaled = Decimal(value) * MICRO
    assert scaled == int(scaled)
    return int(scaled)


def test_area_projection_roundtrips_every_accepted_zero_and_conserves_eligible_stock():
    shelves = ("-0", "0", "0.000001", "0.1", "2.999999", "3", "6", "9999999.999999")
    for a, b, held in product(shelves, shelves, ("-0.000000", "3", "9999999.999999")):
        opening = AreaBalances(Decimal(a), Decimal(b), Decimal(held))
        position = opening.position()
        assert AreaBalances.from_position(position) == opening
        assert all(value == "0" for value in position.model_dump().values() if not Decimal(value))
        physical = sum(map(millionths, (a, b, held)))
        assert millionths(position.total_on_hand) == physical
        eligible = millionths(position.planning_eligible_on_hand)
        assert eligible + millionths(held) == physical
        remainder = millionths(position.planning_available)
        shortage = millionths(position.to_make)
        assert eligible + shortage == 6 * MICRO + remainder
        assert min(remainder, shortage) == 0


def test_permuted_transfer_legs_are_atomic_reversible_and_cannot_borrow_held_stock():
    boundary = (0, 1, 5 * MICRO, 8 * MICRO, LIMIT - 2, LIMIT - 1)
    for stores, paint, amount, source, reverse in product(
        boundary, boundary, (1, 2, MICRO, 5 * MICRO, LIMIT - 1), ("STORES", "AREA2"), (False, True)
    ):
        opening = {"STORES": stores, "AREA2": paint, "AREA3": 3 * MICRO}
        current = AreaBalances(*(Decimal(q) / MICRO for q in opening.values()))
        destination = "STORES" if source == "AREA2" else "AREA2"
        units = Decimal(amount) / MICRO
        legs = [(source, -units), (destination, units)]
        # A transfer fits only inside both the source stock and the receiving shelf's free capacity.
        if amount > min(opening[source], LIMIT - 1 - opening[destination]):
            with pytest.raises(MovementConflict, match="insufficient_stock|area_limit"):
                current.move(dict(reversed(legs) if reverse else legs))
        else:
            result = current.move(dict(reversed(legs) if reverse else legs))
            moved = {key: millionths(value) for key, value in result.by_slot().items()}
            assert sum(moved.values()) == sum(opening.values())
            assert moved["AREA3"] == opening["AREA3"]
            assert opening[source] - moved[source] == amount
            assert result.move({destination: -units, source: units}) == current
        assert {key: millionths(value) for key, value in current.by_slot().items()} == opening


# Only replace the storage boundary. The real command, replay, authorization,
# history paging and canonical Planning code run unchanged. No live connection.
STOCKROOM = "S-1-5-21-11-12-13-101"
ADMIN = "S-1-5-21-11-12-13-102"
TRIAL = RuntimeDatabase(UUID(int=516), "")


class StockroomRows:
    def __init__(self):
        self.rows = []

    def cursor(self, *, name):
        return nullcontext(self)

    def __iter__(self):
        return iter(deepcopy(self.rows))

    def execute(self, statement, params=()):
        result = None
        if statement.startswith("SELECT singleton"):
            result = {"singleton": True}
        elif statement.startswith("SELECT migration_sha256"):
            result = {"migration_sha256": area_digest()}
        elif statement.startswith("SELECT t.*"):
            result = {
                "stockroom_sid": STOCKROOM,
                "administrator_sid": ADMIN,
                "fixture": "PILOT-STOCK-1/v1",
                "enabled": True,
                "role": "Administrator" if params[0] == ADMIN else "Operator",
                "last_entry": len(self.rows),
            }
        elif statement.startswith("SELECT entry"):
            result = next((row for row in self.rows if row["command_id"] == params[0]), None)
        elif statement.startswith("INSERT"):
            index, key, entry, pending = params
            self.rows.append(
                dict(
                    ordinal=index,
                    command_id=key,
                    entry=deepcopy(entry.obj),
                    pending_count=deepcopy(pending.obj) if pending else None,
                )
            )
        elif not statement.startswith(("SET ", "UPDATE ", "SELECT ordinal")):
            raise RuntimeError("Unexpected storage operation")
        return SimpleNamespace(fetchone=lambda: deepcopy(result))


def synthetic_trial(monkeypatch):
    rows = StockroomRows()
    monkeypatch.setattr(RuntimeDatabase, "connect", lambda _: nullcontext(rows))
    return rows


def send(sid, revision, operation, key=None):
    actor = Actor(sid, uuid4())
    command = AreaCommand.model_validate(
        {
            "expected_context": {"instance_id": str(TRIAL.instance_id), "actor_sid": sid},
            "expected_revision": str(revision),
            "part_number": PART,
            "operation": {"reason": "Synthetic shelf check", **operation},
        }
    )
    return post_command(TRIAL, actor, key or uuid4(), command)


def view(sid=STOCKROOM, before=None):
    return read_areas(TRIAL, Actor(sid, uuid4()), before=before)


def test_two_person_count_state_machine_survives_replay_conflict_and_dismissal(monkeypatch):
    for area, delta, decision in product(("STORES", "AREA2"), (-1, 1, 0), ("approve", "dismiss", "intervening")):
        synthetic_trial(monkeypatch)
        opening = view()
        base = AreaBalances.from_position(opening.position).by_slot()
        amount = Decimal(0) if delta == -1 else base[area] + Decimal(delta) / MICRO
        key = uuid4()
        count = {"action": "count", "area": area, "quantity": str(amount)}
        with pytest.raises(Forbidden):
            send(ADMIN, 1, count)
        result = send(STOCKROOM, 1, count, key)
        assert result[0] == 200
        assert send(STOCKROOM, 1, count, key) == result
        assert send(STOCKROOM, 1, {**count, "reason": "Changed"}, key)[1]["status"] == "changed_command"
        pending = view(ADMIN)
        assert pending.position == opening.position
        assert (pending.entries_checked, pending.revision) == ("1", "2")
        assert pending.history[0].actor_sid == STOCKROOM
        if not delta:
            assert result[1]["status"] == "matched" and pending.count is None
            continue
        assert result[1]["status"] == "counted"
        assert pending.count.count_id == str(key)
        assert Decimal(pending.count.variance) == amount - base[area]
        assert AreaBalances.from_position(pending.count.proposed).by_slot() == {**base, area: amount}
        assert send(STOCKROOM, 1, count)[1]["status"] == "stale_revision"
        assert send(STOCKROOM, 2, count)[1]["status"] == "count_pending"
        approve = {"action": "approve", "count_id": str(key)}
        with pytest.raises(Forbidden):
            send(STOCKROOM, 2, approve)
        before = view(ADMIN)
        assert before.count == pending.count and before.position == opening.position
        assert before.entries_checked == "3" and before.revision == "2"
        if decision == "intervening":
            transfer = {"action": "transfer", "source": "STORES", "destination": "AREA2", "quantity": "1"}
            assert send(STOCKROOM, 2, transfer)[0] == 200
            before = view(ADMIN)
            assert before.count == pending.count and before.revision == "3"
            for rev, expected in [(2, "stale_revision"), (3, "count_conflict")]:
                assert send(ADMIN, rev, approve)[1]["status"] == expected
                unchanged = view()
                assert unchanged.position == before.position and unchanged.count == before.count
        review = approve if decision == "approve" else {**approve, "action": "dismiss"}
        review_id = uuid4()
        saved = send(ADMIN, before.revision, review, review_id)
        assert saved[0] == 200
        assert saved[1]["status"] == ("adjusted" if decision == "approve" else "dismissed")
        assert send(ADMIN, before.revision, review, review_id) == saved
        assert send(STOCKROOM, 1, count, key) == result
        after = view()
        assert after.position == (pending.count.proposed if decision == "approve" else before.position)
        assert after.count is None and int(after.revision) == int(before.revision) + 1
        assert after.history[0].actor_sid == ADMIN
        assert after.history[0].before == before.position and after.history[0].after == after.position
        assert int(after.entries_checked) == (7 if decision == "intervening" else 4)
        history = []
        page = after
        while True:
            assert page.position == after.position and page.count is None
            history.extend(page.history)
            if page.next_before is None:
                break
            page = view(before=int(page.next_before))
        assert len(history) == len({row.command_id for row in history}) == int(after.entries_checked)
        assert history[-1].command_id == str(key)
        assert all(new.before == old.after for new, old in zip(history, history[1:], strict=False))


def test_nil_approval_and_dismissal_targets_are_replay_only_for_historical_declines(monkeypatch):
    for action, revision in product(("approve", "dismiss"), (1, 2)):
        journal = synthetic_trial(monkeypatch)
        nil = {"action": action, "count_id": str(UUID(int=0))}
        with pytest.raises(ValidationError):
            send(ADMIN, revision, nil)
        assert view().entries_checked == "0"
        status, result = send(ADMIN, revision, {**nil, "count_id": str(uuid4())})
        assert status == 409
        assert result["status"] == ("unknown_count" if revision == 1 else "stale_revision")
        old = journal.rows[0]["entry"]
        old["operation"]["count_id"] = nil["count_id"]
        for user in (STOCKROOM, ADMIN):
            replay = view(user)
            assert replay.history[0].status == result["status"] and replay.revision == "1"
            assert replay.history[0].before == replay.history[0].after == replay.position
        old["status"] = "adjusted" if action == "approve" else "dismissed"
        with pytest.raises(InstanceMismatch):
            view()


def test_reconciliation_rejects_damaged_older_rows_before_another_write(monkeypatch):
    journal = synthetic_trial(monkeypatch)
    observation = {"action": "count", "area": "STORES", "quantity": "3.5"}
    key = uuid4()
    assert send(STOCKROOM, 1, observation, key)[0] == 200
    assert send(ADMIN, 2, {"action": "approve", "count_id": str(key)})[0] == 200
    assert (
        send(STOCKROOM, 3, {"action": "transfer", "source": "STORES", "destination": "AREA2", "quantity": "1"})[0]
        == 200
    )
    retained = deepcopy(journal.rows[0])
    # The corrupted row is outside the latest two-row page.
    corruptions = [
        (("ordinal",), 2),
        (("entry", "before", "inspection"), "4"),
        (("entry", "after", "stores"), "3.5"),
        (("entry", "actor_sid"), ADMIN),
        (("entry", "revision"), "3"),
        (("pending_count", "counted"), "3"),
        (("pending_count", "variance"), "4.5"),
        (("pending_count", "proposed", "to_make"), "0"),
    ]
    for field, choices in (
        ("at", ("2026-02-30T12:00:00+00:00", "2026-02-28T12:00:00Z", "2026-02-28T12:00:00", "not a time")),
        ("command_id", (str(UUID(int=0)), str(key).replace("-", ""), "invalid")),
        ("assertion_id", (str(UUID(int=0)), str(uuid4()).replace("-", ""), "invalid")),
    ):
        corruptions.extend((("entry", field), value) for value in choices)
    for path, value in corruptions:
        journal.rows[0] = deepcopy(retained)
        parent = journal.rows[0]
        for field in path[:-1]:
            parent = parent[field]
        parent[path[-1]] = value
        with pytest.raises(InstanceMismatch):
            view()
        with pytest.raises(InstanceMismatch):
            send(STOCKROOM, 4, observation)
        assert len(journal.rows) == 3
    journal.rows[0] = retained
    assert view().position.to_make == "0.5"
