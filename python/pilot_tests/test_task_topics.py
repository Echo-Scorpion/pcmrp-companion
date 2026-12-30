"""Synthetic subscriber and relay tests. Never call an external queue."""

import json
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest
from pydantic import ValidationError

from book_builder.service import lean_task_alerts as alerts
from book_builder.service import lean_task_delivery as delivery
from book_builder.service import task_topics
from book_builder.service.api_contract import ServiceContext
from book_builder.service.lean_values import stored

INSTANCE = UUID("05e25226-78b1-4dc9-9926-561176bb6812")
SID = "S-1-5-21-1-2-3-9"
CONTEXT = {"instance_id": str(INSTANCE), "actor_sid": SID}
BODY = dict(expected_context=CONTEXT, expected_revision="0", scope="off")
DAY = date(2026, 12, 25)
NOW = datetime(2026, 12, 25, 0, 0, tzinfo=UTC)


def test_topic_only_alerts_reuse_one_generic_notice_and_retry_the_exact_batch(monkeypatch):
    store = SimpleNamespace(database=SimpleNamespace(instance_id=INSTANCE))
    batch = delivery.Batch(UUID(int=67), SID, "1", extended=True)
    monkeypatch.setattr(delivery, "_subscribers", lambda _: [SID])
    monkeypatch.setattr(delivery, "_prepare", lambda *_: batch)
    monkeypatch.setattr(delivery, "_live", lambda *_: True)
    accepted = Mock()
    monkeypatch.setattr(delivery, "_accept", accepted)
    inbox = []

    def fake(notice):
        inbox.append(notice)
        if len(inbox) == 1:
            raise TimeoutError("proof lost")
        return notice.delivery_id

    relay = delivery.PrivateRelay(INSTANCE, fake)
    assert delivery.dispatch_once(store, relay) == 0
    assert delivery.dispatch_once(store, relay) == 1
    accepted.assert_called_once_with(store, batch.delivery_id)
    assert inbox[0] == inbox[1] and inbox[0].message == alerts.TOPIC_MESSAGE
    assert SID not in repr(inbox[0]) and SID not in inbox[0].message
    assert "Skills" in inbox[0].message and "Procedures" in inbox[0].message


def test_topic_defaults_keep_the_original_command_and_prevent_other_inboxes_or_implicit_consent():
    legacy = stored(alerts.TaskAlertChange, BODY)
    assert json.loads(legacy.model_dump_json()) == BODY
    topics = dict(training_only=True, topics=["training_due", "training_expired"], training_link="f" * 64)
    training = stored(alerts.TaskAlertChange, BODY | topics)
    assert training.training_only and training.topics == ("training_due", "training_expired")
    for invalid in [
        {"topics": ["approvals", "approvals"]},
        {"scope": "team"},
        {"scope": "mine"},
        {"topics": ["other"]},
        {"topics": ["returns"]},
        {"topics": ["reviews"]},
        {"topics": ["approvals"]},
        {"employee_id": "P1"},
        {"recipient_sid": SID},
        {"message": "send this"},
        {"to": "self"},
        {"training_link": "bad"},
        {"training_link": None},
        {"topics": []},
        {"training_only": False},
    ]:
        with pytest.raises(ValidationError):
            stored(alerts.TaskAlertChange, BODY | topics | invalid)
    for invalid in [
        {"training_only": True, "preview": "mine"},
        {"training_only": True, "preview": "team"},
        {"topics": ["returns"]},
        {"sid": SID},
    ]:
        with pytest.raises(ValidationError):
            stored(alerts.TaskAlertQuery, dict(expected_context=CONTEXT) | invalid)


def test_new_topics_remain_distinct_from_personal_missed_checks_and_retries():
    missed = alerts.Occurrence("T0000000000000012", DAY, "missed")
    review = alerts.Occurrence("b" * 64, DAY, "reviews")
    training = alerts.Occurrence("b" * 64, DAY, "training_expired")
    old = dict(accepted_at=NOW, started_at=NOW)
    retry = dict(accepted_at=None, started_at=NOW - timedelta(minutes=20))
    assert delivery._plan({missed, review, training}, {missed: old, training: retry}) == ([review], None)
    assert delivery._plan({review, training}, {review: old, training: retry}) == ([], retry)
    assert delivery._plan({review}, {review: old, training: retry}) == ([], None)
    assert delivery._enabled({"scope": "off", "topics": ["reviews"]})
    assert not delivery._enabled({"scope": "off", "topics": []})


def test_due_window_includes_independent_targets_and_today_but_not_cancelled_course_items_or_hidden_methods(
    monkeypatch,
):
    current = SimpleNamespace(sid=SID)
    rights = SimpleNamespace(enabled={"skills"}, supervised=set())
    db = Mock()
    db.execute.return_value.fetchall.return_value = [{"skill_id": "CANCELLED", "target_version": 1}]

    def target(skill, due, gaps=("unassessed",), *, expires=None, procedure=None):
        item = SimpleNamespace(skill_id=skill, due_on=due, procedure_id=procedure, archived=False)
        return SimpleNamespace(
            target=item,
            gaps=gaps,
            assessed_on=DAY - timedelta(days=3),
            expires_on=expires,
            version="1",
            current_revision=None,
        )

    rows = [
        target("INDIVIDUAL", DAY),
        target("CANCELLED", DAY),
        target("HIDDEN", DAY, procedure="INS-10"),
        target("COMPLETE", DAY, gaps=()),
        target("FAR", DAY + timedelta(days=8)),
        target("EXPIRED", None, ("expired",), expires=DAY - timedelta(days=1)),
        target("TODAY", None, (), expires=DAY),
        target("SOON", None, (), expires=DAY + timedelta(days=7)),
    ]
    monkeypatch.setattr(task_topics.skills_records, "_targets", lambda *_: tuple(rows))
    monkeypatch.setattr(task_topics, "_courses", lambda *_: ())
    result = task_topics.collect(
        db, current, "Operator", rights, ServiceContext(**CONTEXT), DAY, ("E-18", 0, "a" * 64), alerts.TRAINING_TOPICS
    )
    assert sorted((item.due_on, item.kind) for item in result) == [
        (DAY - timedelta(days=1), "training_expired"),
        (DAY, "training_due"),
        (DAY, "training_due"),
        (DAY + timedelta(days=7), "training_due"),
    ]


def test_restored_personal_preview_only_shows_courses_matching_both_account_links(monkeypatch):
    from pilot_tests.test_skills_training import COURSE

    db = Mock()
    db.execute.return_value.fetchall.return_value = [{"code": "A" * 12}]
    original = dict(
        archived=False,
        account_sid=SID,
        assigned_sid=SID,
        employee_version=1,
        code="A" * 12,
        course=COURSE,
        progress={
            "due_on": DAY.isoformat(),
            "results": [{"skill_id": "CARD", "remaining": 2}, {"skill_id": "GAUGE", "remaining": 2}],
        },
    )
    monkeypatch.setattr(task_topics.skills_manuals, "enabled", lambda *_: False)
    monkeypatch.setattr(task_topics.skills_records, "blocked_items", lambda *_: {})
    monkeypatch.setattr(
        task_topics.skills_records,
        "assignment_rows",
        lambda *a, **k: [
            original,
            original | {"assigned_sid": "other"},
            original | {"account_sid": "other"},
            original | {"archived": True},
        ],
    )
    profile = ("E-18", 2, "d" * 64)
    rows = list(task_topics._courses(db, SimpleNamespace(sid=SID), "Operator", profile, [], False, DAY))
    assert len(rows) == 1 and rows[0].kind == "training_due"
