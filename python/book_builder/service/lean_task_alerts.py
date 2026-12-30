"""Signed, recipient-only Track tasks preferences and a read-only preview."""

from dataclasses import dataclass
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import Field, model_validator

from . import lean_task_store, skills_weekly, skills_weekly_schema, sop_feedback, task_topic_schema, task_topics
from .api_contract import Cursor, Digest
from .lean_task_alert_schema import has_task_alerts
from .lean_values import LeanBody, LeanConflict, LeanResponse
from .policy_values import Model
from .store import Forbidden
from .systems import employee_systems, require_system

Scope = Literal["off", "mine", "team"]
Preview = Literal["mine", "team"]
Count = Annotated[int, Field(ge=0)]
MESSAGE = "Procedure checks need review. Sign in to Companion and open Track tasks. Check holds before starting work."
TOPIC_MESSAGE = (
    "You have reminders in Companion. Sign in and check Private alerts in Procedures or Training reminders in Skills. "
    "Check holds before starting work."
)
# Existing desktops reject unknown entries in both topic lists. Author feedback
# uses the same private delivery ledger but has a separate optional wire field.
Topic = Literal["approvals", "returns", "reviews", "training_due", "training_expired"]
Topics = Annotated[tuple[Topic, ...], Field(max_length=5)]
PROCEDURE_TOPICS = ("approvals", "returns", "reviews")
TRAINING_TOPICS = ("training_due", "training_expired")


class TaskTopicCount(Model):
    topic: Topic
    count: Count


class AuthorFeedbackPreview(Model):
    enabled: bool
    count: Count | None


class WeeklyTrainingSummary(Model):
    enabled: bool
    week_of: date
    matrices: Count
    planned: Count
    expiring: Count
    overdue: Count
    attention: Count


class TaskAlertQuery(LeanBody):
    preview: Preview | None = None
    training_only: Literal[True] | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def own_training_only(self):
        if self.training_only and self.preview:
            raise ValueError("Open Procedures to review task alerts")
        return self


class TaskAlertChange(LeanBody):
    expected_revision: Cursor
    scope: Scope
    topics: Topics | None = Field(default=None, exclude_if=lambda v: v is None)
    training_only: Literal[True] | None = Field(default=None, exclude_if=lambda v: v is None)
    training_link: Digest | None = Field(default=None, exclude_if=lambda v: v is None)
    weekly_summary: bool | None = Field(default=None, exclude_if=lambda v: v is None)
    author_feedback: bool | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def explicit_choices(self):
        if self.author_feedback is not None and self.training_only:
            raise ValueError("Change feedback reminders in Procedures")
        if self.weekly_summary is not None and not self.training_only:
            raise ValueError("Change weekly matrix summaries in Skills")
        selected = set(self.topics or ())
        if len(selected) != len(self.topics or ()):
            raise ValueError("Choose each reminder once")
        if self.training_only and (self.scope != "off" or self.topics is None or selected.difference(TRAINING_TOPICS)):
            raise ValueError("Training preferences cannot change task or approval alerts")
        if bool(selected.intersection(TRAINING_TOPICS)) != bool(self.training_link):
            raise ValueError("Confirm the current training profile")
        return self


class TaskAlertReport(LeanResponse):
    revision: Cursor
    scope: Scope
    preview: Preview
    relay_bound: bool = False
    checked_at: datetime
    first_on: date | None
    last_on: date | None
    missed: Count
    held: Count
    message: str
    last_accepted_at: datetime | None
    topics: Topics | None = Field(default=None, exclude_if=lambda v: v is None)
    available_topics: tuple[TaskTopicCount, ...] | None = Field(default=None, exclude_if=lambda v: v is None)
    topic_message: str | None = Field(default=None, exclude_if=lambda v: v is None)
    training_link: Digest | None = Field(default=None, exclude_if=lambda v: v is None)
    training_only: Literal[True] | None = Field(default=None, exclude_if=lambda v: v is None)
    weekly_summary: WeeklyTrainingSummary | None = Field(default=None, exclude_if=lambda v: v is None)
    author_feedback: AuthorFeedbackPreview | None = Field(default=None, exclude_if=lambda v: v is None)


@dataclass(frozen=True, order=True)
class Occurrence:
    task_id: str
    due_on: date
    kind: Literal["missed", "held", "matrix_week", "feedback"] | Topic


def occurrence(row, scope):
    # Keep the stored station day. A UTC date can be a different shift.
    if scope not in ("mine", "team") or not row["pending"] or row["current_revision"] != row["revision"]:
        return None
    if row["operation_held"] or (row["action"] == "failed" and not row["resolved"]):
        return Occurrence(row["task_id"], row["due_on"], "held") if scope == "team" else None
    if row["missed"]:
        return Occurrence(row["task_id"], row["due_on"], "missed")
    return None


def eligible(db, actor, role, scope, now):
    if scope == "off":
        return set()
    if scope == "team":
        require_system(db, actor, "procedures", supervise=True)
    rows = lean_task_store.alert_rows(db, actor, role, now, mine=scope == "mine")
    return {item for row in rows if (item := occurrence(row, scope))}


def choice(db, sid):
    if not has_task_alerts(db):
        raise LeanConflict("task_alerts_unavailable")
    saved = db.execute(
        "SELECT revision::text AS revision,scope FROM companion_service.task_alert_choices "
        "WHERE sid=%s ORDER BY revision DESC LIMIT 1",
        (sid,),
    ).fetchone() or {"revision": "0", "scope": "off"}
    if not task_topic_schema.installed(db):
        return saved
    if skills_weekly_schema.installed(db):
        saved["weekly_summary"] = (
            db.execute(
                "SELECT 1 FROM companion_service.skills_weekly_choices WHERE sid=%s AND revision=%s",
                (sid, int(saved["revision"])),
            ).fetchone()
            is not None
        )
    rows = db.execute(
        "SELECT topic,training_link FROM companion_service.task_topic_choices WHERE sid=%s AND revision=%s ORDER BY topic",
        (sid, int(saved["revision"])),
    ).fetchall()
    return saved | {
        "topics": tuple(row["topic"] for row in rows),
        "training_link": next((row["training_link"] for row in rows if row["training_link"]), None),
    }


def authorize(db, actor, body, _role):
    # The signed command handler also calls this before receipt lookup.
    if body.scope == "team" or body.author_feedback or set(body.topics or ()).intersection(PROCEDURE_TOPICS):
        require_system(db, actor, "procedures", supervise=True)
    if (body.topics is not None or body.author_feedback is not None) and not task_topic_schema.installed(db):
        raise LeanConflict("task_alerts_unavailable")
    if body.author_feedback is not None and not task_topic_schema.has_feedback(db):
        raise LeanConflict("task_alerts_unavailable")
    if body.weekly_summary is not None and not skills_weekly_schema.installed(db):
        raise LeanConflict("task_alerts_unavailable")
    if body.weekly_summary:
        role = require_system(db, actor, "skills", supervise=True)
        counts = skills_weekly.summary(
            db, actor, role, body.expected_context, lean_task_store.clock(db).astimezone().date()
        )
        if not counts["matrices"]:
            raise Forbidden("Weekly summaries require an active matrix owner")
    if body.training_link:
        require_system(db, actor, "skills")
        active = task_topics.training_profile(db, actor)
        if not active or body.training_link != active[2]:
            raise LeanConflict("stale_lean")


def configure(db, actor, command):
    authorize(db, actor, command, None)
    current = choice(db, actor.sid)
    if current["revision"] != command.expected_revision:
        raise LeanConflict("stale_lean")
    revision = int(current["revision"]) + 1
    scope = current["scope"] if command.training_only else command.scope
    topics = command.topics or ()
    link = command.training_link
    previous = current.get("topics", ())
    if command.training_only:
        # A learner can neither read nor change a Procedures subscription through Skills.
        topics += tuple(kind for kind in previous if kind in PROCEDURE_TOPICS)
    elif command.topics is None and (command.scope != "off" or command.author_feedback is not None):
        # An older task-only editor cannot silently opt out of another category.
        topics = tuple(kind for kind in previous if kind != "feedback")
        link = current.get("training_link")
    if command.author_feedback or (command.author_feedback is None and "feedback" in previous):
        topics += ("feedback",)
    db.execute(
        "INSERT INTO companion_service.task_alert_choices(sid,revision,scope) VALUES (%s,%s,%s)",
        (actor.sid, revision, scope),
    )
    # An old client changing its own reminders must not change matrix-owner consent.
    weekly = command.weekly_summary if command.weekly_summary is not None else current.get("weekly_summary")
    if weekly:
        db.execute(
            "INSERT INTO companion_service.skills_weekly_choices(sid,revision) VALUES (%s,%s)",
            (actor.sid, revision),
        )
    for topic in topics:
        db.execute(
            "INSERT INTO companion_service.task_topic_choices(sid,revision,topic,training_link) VALUES (%s,%s,%s,%s)",
            (actor.sid, revision, topic, link if topic in TRAINING_TOPICS else None),
        )
    return "sop_configured", revision, "Task alerts"


def report(db, actor, query, role):
    current = choice(db, actor.sid)
    if query.training_only and "topics" not in current:
        raise LeanConflict("task_alerts_unavailable")
    rights = employee_systems(db, actor, role)
    # A former supervisor can still open the panel to turn alerts off.
    preview = query.preview or (
        "team"
        if not query.training_only and current["scope"] == "team" and "procedures" in rights.supervised
        else "mine"
    )
    now = lean_task_store.clock(db)
    items = set() if query.training_only else eligible(db, actor, role, preview, now)
    days = [item.due_on for item in items]
    extra = {}
    if "topics" in current:
        available, profile = task_topics.options(db, actor, rights, training_only=query.training_only)
        candidates = task_topics.collect(
            db, actor, role, rights, query.expected_context, now.astimezone().date(), profile, available
        )
        selected = tuple(
            k
            for k in available
            if k in current["topics"]
            and (k not in TRAINING_TOPICS or profile and profile[2] == current["training_link"])
        )
        extra = dict(
            topics=selected,
            available_topics=tuple(
                TaskTopicCount(topic=k, count=sum(item.kind == k for item in candidates)) for k in available
            ),
            training_link=profile[2] if profile else None,
            training_only=query.training_only,
            topic_message=TOPIC_MESSAGE,
        )
        if not query.training_only:
            enabled = "feedback" in current["topics"]
            supervisor = "procedures" in rights.supervised
            if (enabled or supervisor) and task_topic_schema.has_feedback(db):
                # A former supervisor may stop an existing choice without seeing a count.
                extra["author_feedback"] = AuthorFeedbackPreview(
                    enabled=enabled,
                    count=sop_feedback.author_count(db, actor, rights) if supervisor else None,
                )
    if (
        query.training_only
        and "weekly_summary" in current
        and (current["weekly_summary"] or "skills" in rights.supervised)
    ):
        today = now.astimezone().date()
        counts = skills_weekly.for_reminders(db, actor, role, query.expected_context, today)
        if counts["matrices"] or current["weekly_summary"]:
            extra["weekly_summary"] = WeeklyTrainingSummary(
                enabled=current["weekly_summary"], week_of=skills_weekly.monday(today), **counts
            )
    training_filter = ""
    args = (actor.sid,)
    if query.training_only:
        training_filter = (
            " AND (EXISTS (SELECT 1 FROM companion_service.task_topic_items m "
            "JOIN companion_service.task_topic_choices t ON t.sid=m.sid AND t.topic=m.kind "
            "WHERE m.delivery_id=b.delivery_id AND t.revision=b.revision AND t.training_link=%s)"
        )
        if "weekly_summary" in extra:
            training_filter += (
                " OR EXISTS (SELECT 1 FROM companion_service.skills_weekly_items w WHERE w.delivery_id=b.delivery_id)"
            )
        training_filter += ")"
        args += (extra["training_link"],)
    elif "weekly_summary" in current:
        # A weekly-only handoff is not a Procedures notification.
        training_filter = (
            " AND (EXISTS (SELECT 1 FROM companion_service.task_alert_items x WHERE x.delivery_id=b.delivery_id)"
            " OR EXISTS (SELECT 1 FROM companion_service.task_topic_items t WHERE t.delivery_id=b.delivery_id))"
        )
    accepted = db.execute(
        "SELECT max(a.accepted_at) AS last FROM companion_service.task_alert_batches b "
        "JOIN companion_service.task_alert_acceptances a USING(delivery_id) WHERE b.sid=%s" + training_filter,
        args,
    ).fetchone()["last"]
    missed = sum(item.kind == "missed" for item in items)
    return {
        **extra,
        "revision": current["revision"],
        "scope": "off" if query.training_only else current["scope"],
        "preview": preview,
        "checked_at": now,
        "first_on": min(days, default=None),
        "last_on": max(days, default=None),
        "missed": missed,
        "held": len(items) - missed,
        "message": MESSAGE,
        "last_accepted_at": accepted,
    }
