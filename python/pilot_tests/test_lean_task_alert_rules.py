"""Synthetic policy and delivery checks. No actual jobs or network routes."""

from contextlib import nullcontext
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest
from pydantic import ValidationError

from book_builder.service import lean_task_alerts as alerts
from book_builder.service import lean_task_delivery as delivery
from book_builder.service.lean_values import stored
from book_builder.service.store import Forbidden

INSTANCE = UUID("05e25226-78b1-4dc9-9926-561176bb6812")
CONTEXT = {"instance_id": str(INSTANCE), "actor_sid": "S-1-5-21-1-2-3-9"}
NOW = datetime(2026, 12, 25, 0, 10, tzinfo=UTC)
DAY = date(2026, 12, 24)


def test_opt_in_cannot_choose_an_address_credential_or_another_employee():
    body = dict(expected_context=CONTEXT, expected_revision="0", scope="mine")
    assert stored(alerts.TaskAlertChange, body).scope == "mine"
    for invalid in (
        {"scope": "everyone"},
        {"worker_sid": CONTEXT["actor_sid"]},
        {"destination": "other"},
        {"token": "not accepted"},
        {"expected_revision": "-1"},
    ):
        with pytest.raises(ValidationError):
            stored(alerts.TaskAlertChange, body | invalid)
    with pytest.raises(ValidationError):
        stored(alerts.TaskAlertQuery, dict(expected_context=CONTEXT, preview="team", worker_sid=CONTEXT["actor_sid"]))


def test_team_preview_and_opt_in_require_supervision_again(monkeypatch):
    guard = Mock(side_effect=Forbidden)
    monkeypatch.setattr(alerts, "require_system", guard)
    with pytest.raises(Forbidden):
        alerts.authorize(
            None,
            None,
            stored(
                alerts.TaskAlertChange,
                dict(
                    expected_context=CONTEXT,
                    scope="team",
                    expected_revision="0",
                ),
            ),
            "Operator",
        )
    guard.assert_called_once_with(None, None, "procedures", supervise=True)


def test_station_day_and_hold_eligibility_are_not_inferred_from_client_time():
    task = dict(
        task_id="T0000000000000001",
        due_on=DAY,
        missed=True,
        pending=True,
        action=None,
        operation_held=False,
        resolved=False,
        revision=1,
        current_revision=1,
    )
    key = alerts.occurrence(task, "mine")
    assert key.due_on == DAY and key.kind == "missed"
    assert alerts.occurrence(task | dict(missed=False), "mine") is None
    assert alerts.occurrence(task | dict(current_revision=2), "mine") is None
    for condition in [dict(pending=False), dict(operation_held=True), dict(action="failed")]:
        assert alerts.occurrence(task | condition, "mine") is None
    for condition in [dict(operation_held=True), dict(action="failed", missed=False)]:
        assert alerts.occurrence(task | condition, "team").kind == "held"
    assert alerts.occurrence(task | dict(action="failed", resolved=True), "team").kind == "missed"


def test_no_relay_or_wrong_instance_never_queries_or_calls_the_receiver():
    store = Mock()
    store.database.instance_id = INSTANCE
    fake = Mock()
    assert delivery.dispatch_once(store, None) == 0
    with pytest.raises(ValueError):
        delivery.dispatch_once(store, delivery.PrivateRelay(UUID(int=2), fake))
    store.transaction.assert_not_called()
    fake.assert_not_called()


def test_coalesces_new_station_days_and_holds_without_reissuing_a_receipt():
    earlier = alerts.Occurrence("T0000000000000001", DAY, "missed")
    later = alerts.Occurrence(earlier.task_id, DAY + timedelta(days=1), "missed")
    hold = alerts.Occurrence(earlier.task_id, DAY, "held")
    second = alerts.Occurrence("T0000000000000002", DAY, "missed")
    all_items = {earlier, later, hold, second}
    sent = dict(accepted_at=NOW, started_at=NOW)
    retry = dict(accepted_at=None, started_at=NOW, delivery_id=UUID(int=8))
    stale = dict(accepted_at=None, started_at=NOW - timedelta(hours=1), delivery_id=UUID(int=7))
    assert delivery._plan(all_items, {earlier: sent}) == (sorted([later, hold, second]), None)
    assert delivery._plan({earlier}, {earlier: sent}) == ([], None)
    assert delivery._plan(all_items, {earlier: sent, later: sent, hold: retry, second: stale}) == ([], stale)
    assert delivery._plan({earlier, hold}, {earlier: sent, hold: retry, second: stale}) == ([], retry)


def test_final_check_reloads_preference_permission_and_live_batch_members(monkeypatch):
    store = SimpleNamespace(transaction=lambda: nullcontext(None), state=Mock())
    batch = delivery.Batch(UUID(int=17), CONTEXT["actor_sid"], "1")
    item = alerts.Occurrence("T0000000000000003", DAY, "missed")
    choice = {"scope": "mine", "revision": "1"}
    current = {item}
    claim = {"delivery_id": batch.delivery_id, "accepted_at": None, "revision": batch.revision}
    monkeypatch.setattr(alerts, "choice", lambda *_: choice)
    monkeypatch.setattr(delivery.lean_task_store, "clock", lambda *_: NOW)
    monkeypatch.setattr(delivery, "_review", lambda *_: current)
    monkeypatch.setattr(delivery, "_claims", lambda *_: {item: claim})
    assert delivery._live(store, batch)
    current.clear()
    assert not delivery._live(store, batch)
    current.add(item)
    choice["scope"] = "off"
    assert not delivery._live(store, batch)
    choice.update(scope="mine", revision="2")
    assert not delivery._live(store, batch)
    choice.update(revision="1")
    claim.update(accepted_at=NOW)
    assert not delivery._live(store, batch)
    claim.update(accepted_at=None, delivery_id=UUID(int=15))
    assert not delivery._live(store, batch)


def test_revocation_stop_and_wrong_acknowledgement_never_mark_a_batch_delivered(monkeypatch):
    sid = CONTEXT["actor_sid"]
    store = SimpleNamespace(database=SimpleNamespace(instance_id=INSTANCE))
    batch = delivery.Batch(UUID(int=7), sid, "4")
    accept = Mock()
    receiver = Mock(return_value=UUID(int=6))
    relay = delivery.PrivateRelay(INSTANCE, receiver)
    monkeypatch.setattr(delivery, "_subscribers", lambda _: [sid])
    monkeypatch.setattr(delivery, "_prepare", lambda *_: batch)
    monkeypatch.setattr(delivery, "_accept", accept)
    monkeypatch.setattr(delivery, "_live", Mock(side_effect=Forbidden))
    assert delivery.dispatch_once(store, relay) == 0
    monkeypatch.setattr(delivery, "_live", lambda *_: True)
    assert delivery.dispatch_once(store, relay, stopping=lambda: True) == 0
    receiver.assert_not_called()
    assert delivery.dispatch_once(store, relay) == 0
    receiver.assert_called_once()
    accept.assert_not_called()


def test_recovery_reuses_the_same_private_key_and_never_discloses_relay_errors(monkeypatch, caplog):
    seen = set()
    acknowledgements = []
    store = SimpleNamespace(database=SimpleNamespace(instance_id=INSTANCE))
    sid = CONTEXT["actor_sid"]
    batch = delivery.Batch(UUID(int=4), sid, "1")
    monkeypatch.setattr(delivery, "_subscribers", lambda _: [sid])
    monkeypatch.setattr(delivery, "_prepare", lambda *_: batch)
    monkeypatch.setattr(delivery, "_live", lambda *_: True)
    monkeypatch.setattr(delivery, "_accept", lambda _, key: acknowledgements.append(key))

    def fake(notice):
        assert notice.recipient_sid == sid
        assert notice.message == alerts.MESSAGE
        assert sid not in repr(notice)
        if notice.delivery_id not in seen:
            seen.add(notice.delivery_id)
            raise TimeoutError("private relay credential")
        return notice.delivery_id

    relay = delivery.PrivateRelay(INSTANCE, fake)
    assert delivery.dispatch_once(store, relay) == 0
    assert acknowledgements == [] and "private relay credential" not in caplog.text
    assert delivery.dispatch_once(store, relay) == 1
    assert seen == {batch.delivery_id} and acknowledgements == [batch.delivery_id]
    monkeypatch.setattr(delivery, "_live", lambda *_: False)
    assert delivery.dispatch_once(store, relay) == 0
    assert acknowledgements == [batch.delivery_id]
