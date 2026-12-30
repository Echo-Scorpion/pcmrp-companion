"""Bounded proofs for task schedules, escalation and retry decisions. No I/O."""

import itertools
from datetime import UTC, date, datetime, timedelta
from itertools import product
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from pydantic import ValidationError

from book_builder.service import lean_task_alert_schema as schema
from book_builder.service import lean_task_alerts as alerts
from book_builder.service import lean_task_delivery as delivery
from book_builder.service.lean_task_values import TaskSchedule, deadlines
from book_builder.service.lean_values import LeanConflict, stored

DAY = date(2027, 1, 1)
NOW = datetime(2027, 1, 2, 3, tzinfo=UTC)
SID = "S-1-5-21-1-2-3-9"
CONTEXT = {"instance_id": str(UUID("05e25226-78b1-4dc9-9926-561176bb6812")), "actor_sid": SID}
ONE_DAY = timedelta(days=1)


def test_calendar_matches_civil_day_membership_and_interval_limits():
    # Membership by civil date is independent of the advancing iterator.
    for repeat, every, length, start in product(
        ("once", "daily", "weekly", "weekdays", "monthly"),
        (1, 2, 7, 52),
        (None, -1, 0, 31, 400, 1827, 1828),
        (date(2000, 1, 31), date(2027, 1, 29), date(2028, 2, 29), date(2099, 12, 31), date(2100, 1, 30)),
    ):
        through = None if length is None else start + timedelta(days=length)
        args = dict(first_on=start, due_time="08:30", zone="UTC", repeat=repeat, every=every, through=through)
        invalid = (
            (every != 1 and repeat in ("once", "weekdays"))
            or (repeat == "weekdays" and start.isoweekday() > 5)
            or (repeat == "once" and length is not None)
            or (repeat != "once" and length not in (0, 31, 400, 1827))
        )
        if invalid:
            with pytest.raises(ValidationError):
                TaskSchedule(**args)
            continue
        expected = []
        for offset in range((length or 0) + 1):
            day = start + offset * ONE_DAY
            months = (day.year - start.year) * 12 + day.month - start.month
            anchor = day.day == start.day or (day.day < start.day and (day + ONE_DAY).day == 1)
            if (
                (repeat == "monthly" and months % every == 0 and anchor)
                or (repeat == "weekdays" and day.isoweekday() <= 5)
                or (repeat == "weekly" and offset % (every * 7) == 0)
                or (repeat == "daily" and offset % every == 0)
                or repeat == "once"
            ):
                expected.append(day)
        actual = list(deadlines(TaskSchedule(**args)))
        assert [instant.date() for instant in actual] == expected, args
        assert all(instant.strftime("%H:%M") == "08:30" for instant in actual)


def test_station_deadline_uses_first_real_instant_or_shifts_across_the_gap():
    stations = (
        "America/Chicago",
        "America/New_York",
        "America/Denver",
        "America/Los_Angeles",
        "America/Anchorage",
        "America/Phoenix",
        "Pacific/Honolulu",
        "UTC",
    )
    for zone, day in product(stations, (date(2027, 3, 14), date(2027, 11, 7))):
        # Read each actual UTC minute forward. No local-to-UTC conversion is
        # involved in this oracle, including during a skipped or repeated hour.
        start = datetime(day.year, day.month, day.day, tzinfo=UTC)
        first = {}
        for minute in range(15 * 60):
            instant = start + timedelta(minutes=minute)
            local = instant.astimezone(ZoneInfo(zone))
            if local.date() == day:
                first.setdefault(local.hour * 60 + local.minute, instant)
        for minute in range(4 * 60):
            wall = f"{minute // 60:02}:{minute % 60:02}"
            schedule = TaskSchedule(first_on=day, due_time=wall, zone=zone)
            [actual] = deadlines(schedule)
            expected = first[minute] if minute in first else first[minute + 60]
            assert actual.astimezone(UTC) == expected, (zone, day, wall)


def test_missed_and_held_checks_never_escape_their_scope_or_station_day():
    outcomes = (None, "started", "moved", "failed", "done", "cancelled")
    for action, flags in product(outcomes, product((False, True), repeat=4)):
        newer, late, held, resolved = flags
        if resolved and action != "failed":
            continue
        row = dict(
            task_id="T0000000000000001",
            due_on=DAY,
            pending=action not in ("done", "cancelled"),
            revision=1,
            current_revision=1 + int(newer),
            action=action,
            missed=late,
            operation_held=held,
            resolved=resolved,
        )
        result = {scope: alerts.occurrence(row, scope) for scope in ("off", "mine", "team")}
        visible = {scope: value for scope, value in result.items() if value is not None}
        if newer or action in ("done", "cancelled"):
            assert not visible, row
        elif held or (action == "failed" and not resolved):
            assert visible == {"team": alerts.Occurrence(row["task_id"], DAY, "held")}, row
        elif late:
            missed = alerts.Occurrence(row["task_id"], DAY, "missed")
            assert visible == {"team": missed, "mine": missed}, row
        else:
            assert not visible, row


def test_new_work_precedes_an_unaccepted_retry_and_acknowledgement_is_final():
    key = "T0000000000000001"
    items = (
        alerts.Occurrence(key, DAY, "missed"),
        alerts.Occurrence(key, DAY, "held"),
        alerts.Occurrence(key, DAY + ONE_DAY, "missed"),
        alerts.Occurrence("R1", DAY, "reviews"),
    )
    for states in product(("withdrawn", "new", "sent", "retry", "superseded"), repeat=len(items)):
        active, claims = set(), {}
        for index, (item, state) in enumerate(zip(items, states, strict=True)):
            if state != "withdrawn":
                active.add(item)
            if state != "new":
                claims[item] = dict(
                    accepted_at=NOW if state == "sent" else None,
                    started_at=NOW + timedelta(minutes=index),
                    revision="1" if state == "superseded" else "2",
                    delivery_id=UUID(int=index + 1),
                )
        fresh, retry = delivery._plan(active, claims, "2")
        assert fresh == sorted(items[i] for i, s in enumerate(states) if s == "new"), states
        assert retry == (claims[items[states.index("retry")]] if not fresh and "retry" in states else None), states
        # Simulate successive accepted batches and re-evaluate at every step.
        accepted = set()
        while fresh or retry:
            batch = fresh or [key for key, entry in claims.items() if entry == retry]
            assert batch and not accepted.intersection(batch)
            for entry in batch:
                accepted.add(entry)
                claims[entry] = dict(accepted_at=NOW)
            fresh, retry = delivery._plan(active, claims, "2")
        assert accepted == {items[i] for i, s in enumerate(states) if s in ("new", "retry")}


def test_weekly_retry_never_reactivates_a_mixed_batch_or_a_gap_in_consent(monkeypatch):
    week = alerts.Occurrence("matrix_week", DAY, "matrix_week")
    review = alerts.Occurrence("R1", DAY, "reviews")
    claims = Mock()
    monkeypatch.setattr(delivery, "_claims", claims)
    db = Mock()
    # All preference histories up to five edits since a single reservation.
    # The original notice also covered a now-superseded Procedures review.
    for count in range(1, 6):
        for steps, accepted in product(product((False, True), repeat=count), (False, True)):
            current = str(1 + count)
            selection = dict(revision=current, weekly_summary=steps[-1])
            claim = dict(accepted_at=NOW if accepted else None, revision="1", started_at=NOW, delivery_id=UUID(int=9))
            claims.return_value = {week: claim, review: claim}
            db.execute.reset_mock()
            db.execute.return_value.fetchone.return_value = {"opted_in": 1 + sum(steps)}
            items = {review, week} if steps[-1] else {review}
            checked = delivery._checked_claims(db, SID, items, selection)
            if steps[-1]:
                assert db.execute.call_args.args[1] == (SID, 1, 1 + count)
            else:
                db.execute.assert_not_called()
            fresh, retry = delivery._plan(items, checked, current)
            assert fresh == []
            assert bool(retry) == (not accepted and all(steps)), (steps, accepted)
            assert not delivery._matches_revision(review, checked[review], current)
            assert delivery._matches_revision(week, checked[week], current) == all(steps)
            assert claim["revision"] == checked[week]["revision"] == "1"


def test_private_handoff_requires_a_current_member_token_and_consent(monkeypatch):
    item = alerts.Occurrence("T0000000000000001", DAY, "missed")
    token = UUID(int=3)
    monkeypatch.setattr(delivery.lean_task_store, "clock", lambda _: NOW)
    choice, review, claims = Mock(), Mock(), Mock()
    monkeypatch.setattr(alerts, "choice", choice)
    monkeypatch.setattr(delivery, "_review", review)
    monkeypatch.setattr(delivery, "_claims", claims)
    for scope, applicable, current, same_token, extra in product(
        ("off", "mine", "team"), (False, True), (False, True), (False, True), (False, True)
    ):
        choice.return_value = dict(scope=scope, revision="2", topics=("reviews",) if extra else ())
        review.return_value = {item} if applicable else set()
        claims.return_value = {
            item: dict(revision="2" if current else "1", delivery_id=token if same_token else UUID(int=4))
        }
        notice = delivery.current_notice(None, SID, token, None)
        if (scope != "off" or extra) and applicable and current and same_token:
            assert notice == (alerts.TOPIC_MESSAGE if extra else alerts.MESSAGE)
        else:
            assert notice is None


def test_alert_upgrade_waits_for_calendar_and_defers_existing_installations_to_topics(monkeypatch):
    # Only exercise installer control flow. Booleans model marker presence,
    # and tuple/dict cursor shapes cover both enrollment and runtime callers.
    def marker(present, mapping):
        name = "existing" if present else None
        return SimpleNamespace(fetchone=lambda: {"name": name} if mapping else (name,))

    for existing, calendar, mapping, topic_change, weekly_change in product((False, True), repeat=5):
        topic = Mock(return_value=topic_change)
        weekly = Mock(return_value=weekly_change)
        monkeypatch.setattr(schema.task_topic_schema, "install", topic)
        monkeypatch.setattr(schema.skills_weekly_schema, "install", weekly)
        db = Mock()
        probes = [marker(existing, mapping)]
        if not existing:
            probes.append(marker(calendar, mapping))
        db.execute.side_effect = itertools.chain(probes, itertools.repeat(None))
        changed = schema.install_task_alerts(db, "fixture")
        assert changed == ((topic_change or weekly_change) if existing else calendar)
        if existing or calendar:
            # A change to one schema must never short-circuit the other installer.
            topic.assert_called_once_with(db, "fixture")
            weekly.assert_called_once_with(db, "fixture")
        else:
            topic.assert_not_called()
            weekly.assert_not_called()
        if existing or not calendar:
            assert db.execute.call_count == len(probes)
        else:
            assert db.execute.call_count > len(probes)


def test_training_updates_preserve_every_procedure_subscription_and_reject_stale_revisions(monkeypatch):
    saved = Mock()
    monkeypatch.setattr(alerts, "choice", saved)
    monkeypatch.setattr(alerts.task_topic_schema, "installed", lambda _: True)
    monkeypatch.setattr(alerts, "require_system", lambda *_: None)
    link = "a" * 64
    monkeypatch.setattr(alerts.task_topics, "training_profile", lambda *_: (None, None, link))
    for scope, procedures, training, stale in product(
        ("off", "mine", "team"), product((False, True), repeat=4), product((False, True), repeat=2), (False, True)
    ):
        known = (*alerts.PROCEDURE_TOPICS, "feedback")
        retained = [topic for keep, topic in zip(procedures, known, strict=True) if keep]
        requested = [topic for keep, topic in zip(training, alerts.TRAINING_TOPICS, strict=True) if keep]
        saved.return_value = dict(scope=scope, revision="3", topics=(*retained, "training_due"))
        change = stored(
            alerts.TaskAlertChange,
            dict(
                expected_context=CONTEXT,
                training_only=True,
                expected_revision="2" if stale else "3",
                scope="off",
                topics=requested,
                training_link=link if requested else None,
            ),
        )
        db = Mock()
        if stale:
            with pytest.raises(LeanConflict):
                alerts.configure(db, SimpleNamespace(sid=SID), change)
            db.execute.assert_not_called()
            continue
        result = alerts.configure(db, SimpleNamespace(sid=SID), change)
        assert result[1] == 4
        header, *rows = [call.args[1] for call in db.execute.call_args_list]
        assert header == (SID, 4, scope)
        assert sorted(rows) == sorted(
            [(SID, 4, key, None) for key in retained] + [(SID, 4, key, link) for key in requested]
        )
