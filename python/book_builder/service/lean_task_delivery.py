"""One private, coalesced handoff per subscriber. No address or network client here."""

import asyncio
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import timedelta
from uuid import UUID, uuid4

import psycopg

from book_builder.bridge_assertions import Actor

from . import lean_task_alerts as alerts
from . import lean_task_store, skills_weekly, skills_weekly_schema, task_topic_schema, task_topics
from .api_contract import ServiceContext
from .lean_task_alert_schema import has_task_alerts
from .lean_values import LeanConflict
from .store import Forbidden, StoreConflict, authorize
from .systems import require_system

log = logging.getLogger(__name__)
_COOLDOWN = timedelta(minutes=15)


@dataclass(frozen=True, slots=True)
class PrivateNotice:
    delivery_id: UUID
    recipient_sid: str = field(repr=False)
    extended: bool = False

    @property
    def message(self):
        return alerts.TOPIC_MESSAGE if self.extended else alerts.MESSAGE


@dataclass(frozen=True, slots=True)
class PrivateRelay:
    """Host-supplied, bounded private queue. Deduplicate by ID and acknowledge that ID only.

    The SID is routing metadata for a private inbox in this instance, never message text.
    No fallback to a shared address. The adapter owns destination checks and authentication.
    """

    instance_id: UUID
    enqueue_private: Callable[[PrivateNotice], UUID] = field(repr=False)

    def __post_init__(self):
        if not isinstance(self.instance_id, UUID) or not self.instance_id.int or not callable(self.enqueue_private):
            raise ValueError("Invalid private task relay")


@dataclass(frozen=True)
class Batch:
    delivery_id: UUID
    sid: str = field(repr=False)
    revision: str
    extended: bool = False


def _extended(selection):
    return bool(selection.get("topics") or selection.get("weekly_summary"))


def _enabled(selection):
    return selection["scope"] != "off" or _extended(selection)


def _subscribers(store):
    with store.transaction() as db:
        store.state(db)
        if not has_task_alerts(db):
            return []
        extra = (
            (
                " OR EXISTS (SELECT 1 FROM companion_service.task_topic_choices t "
                "WHERE t.sid=current_choice.sid AND t.revision=current_choice.revision)"
            )
            if task_topic_schema.installed(db)
            else ""
        )
        if skills_weekly_schema.installed(db):
            extra += (
                " OR EXISTS (SELECT 1 FROM companion_service.skills_weekly_choices w "
                "WHERE w.sid=current_choice.sid AND w.revision=current_choice.revision)"
            )
        rows = db.execute(
            """
            SELECT sid FROM (
              SELECT DISTINCT ON (sid) sid,scope,revision FROM companion_service.task_alert_choices
              ORDER BY sid,revision DESC
            ) current_choice WHERE scope<>'off'
        """
            + extra
        )
        return [row["sid"] for row in rows]


def _accepted_week(db, sid, monday):
    return (
        db.execute(
            "SELECT 1 FROM companion_service.skills_weekly_items w "
            "JOIN companion_service.task_alert_acceptances a USING(delivery_id) WHERE w.sid=%s AND w.week_of=%s",
            (sid, monday),
        ).fetchone()
        is not None
    )


def _review(db, sid, selection, now, instance, *, pending_only=False, weekly=None):
    # Reauthorize from the enrolled principal, never an expired desktop session or saved role.
    actor = Actor(sid, uuid4())
    if not _extended(selection):
        role = require_system(db, actor, "procedures")
        return alerts.eligible(db, actor, role, selection["scope"], now)
    role = authorize(db, actor)
    rights = alerts.employee_systems(db, actor, role)
    result = set()
    scope = selection["scope"]
    if "procedures" in rights.enabled and (scope != "team" or "procedures" in rights.supervised):
        result = alerts.eligible(db, actor, role, scope, now)
    active = set(selection.get("topics", ()))
    profile = None
    if active.intersection(alerts.TRAINING_TOPICS) and "skills" in rights.enabled:
        profile = task_topics.training_profile(db, actor)
        if not profile or profile[2] != selection["training_link"]:
            active.difference_update(alerts.TRAINING_TOPICS)
    context = ServiceContext(instance_id=str(instance), actor_sid=sid)
    today = now.astimezone().date()
    result.update(task_topics.collect(db, actor, role, rights, context, today, profile, active))
    if selection.get("weekly_summary") and "skills" in rights.supervised:
        day = skills_weekly.monday(today)
        # Accepted weeks need no dashboard scan on the minute-by-minute polling path.
        if not pending_only or not _accepted_week(db, sid, day):
            counts = skills_weekly.for_reminders(db, actor, role, context, today)
            if skills_weekly.actionable(counts):
                result.add(alerts.Occurrence("matrix_week", day, "matrix_week"))
                if weekly is not None:
                    weekly.update(counts)
    return result


def _claims(db, sid, items):
    days = [item.due_on for item in items]
    additional = (
        " UNION ALL SELECT source_token AS task_id,due_on,kind,delivery_id "
        "FROM companion_service.task_topic_items WHERE sid=%(sid)s AND due_on BETWEEN %(start)s AND %(end)s"
        if any(i.kind not in ("missed", "held", "matrix_week") for i in items)
        else ""
    )
    if any(i.kind == "matrix_week" for i in items):
        additional += (
            " UNION ALL SELECT 'matrix_week',week_of,'matrix_week',delivery_id "
            "FROM companion_service.skills_weekly_items WHERE sid=%(sid)s AND week_of BETWEEN %(start)s AND %(end)s"
        )
    rows = db.execute(
        """WITH relevant AS (
            SELECT task_id,due_on,kind,delivery_id FROM companion_service.task_alert_items
            WHERE sid=%(sid)s AND due_on BETWEEN %(start)s AND %(end)s
        """
        + additional
        + """
        )
        SELECT i.task_id,i.due_on,i.kind,i.delivery_id,a.accepted_at,
               last_try.attempt,last_try.started_at,b.revision::text AS revision
        FROM relevant i
        JOIN companion_service.task_alert_batches b USING(delivery_id)
        LEFT JOIN companion_service.task_alert_acceptances a USING(delivery_id)
        JOIN LATERAL (
           SELECT attempt,started_at FROM companion_service.task_alert_attempts
           WHERE delivery_id=i.delivery_id ORDER BY attempt DESC LIMIT 1
        ) last_try ON true
        """,
        {"sid": sid, "start": min(days), "end": max(days)},
    )
    return {alerts.Occurrence(row["task_id"], row["due_on"], row["kind"]): row for row in rows}


def _continue_feedback(db, sid, items, claims, revision):
    # One check covers every queued correction. Preference revisions are
    # append-only and contiguous. A stop permanently invalidates older claims.
    previous = {
        item: claims[item]
        for item in items
        if item.kind == "feedback" and item in claims and claims[item]["revision"] != revision
    }
    if not previous:
        return
    first = min(int(claim["revision"]) for claim in previous.values())
    stopped = db.execute(
        "SELECT coalesce(max(c.revision),0) AS last_stop FROM companion_service.task_alert_choices c "
        "WHERE c.sid=%s AND c.revision BETWEEN %s AND %s AND NOT EXISTS ("
        "SELECT 1 FROM companion_service.task_topic_choices t "
        "WHERE t.sid=c.sid AND t.revision=c.revision AND t.topic='feedback')",
        (sid, first, int(revision)),
    ).fetchone()["last_stop"]
    for item, claim in previous.items():
        if stopped < int(claim["revision"]) < int(revision):
            claims[item] = {**claim, "feedback_through": revision}


def _checked_claims(db, sid, items, selection):
    """An unrelated edit can leave weekly and author opt-ins in force.

    A stale claim still reserves its occurrence. Carry an independent choice
    forward only if every revision since reservation opted in.
    The original batch revision stays pinned for all other items in it.
    """
    claims = _claims(db, sid, items)
    if "feedback" in selection.get("topics", ()):
        _continue_feedback(db, sid, items, claims, selection["revision"])
    if not selection.get("weekly_summary"):
        return claims
    current = int(selection["revision"])
    for item in items:
        if item.kind != "matrix_week" or item not in claims:
            continue
        claim = claims[item]
        first = int(claim["revision"])
        if first >= current:
            continue
        # (sid, revision) is unique and configure() advances by exactly one.
        row = db.execute(
            "SELECT count(*) AS opted_in FROM companion_service.skills_weekly_choices "
            "WHERE sid=%s AND revision BETWEEN %s AND %s",
            (sid, first, current),
        ).fetchone()
        if row["opted_in"] == current - first + 1:
            claims[item] = {**claim, "weekly_through": selection["revision"]}
    return claims


def _matches_revision(item, claim, revision):
    return (
        claim["revision"] == revision
        or (item.kind == "matrix_week" and claim.get("weekly_through") == revision)
        or (item.kind == "feedback" and claim.get("feedback_through") == revision)
    )


def _plan(items, claims, revision=None):
    fresh = items - claims.keys()
    if fresh:
        return sorted(fresh), None
    pending = [
        claims[item]
        for item in items
        if claims[item]["accepted_at"] is None and (revision is None or _matches_revision(item, claims[item], revision))
    ]
    return [], min(pending, key=lambda row: row["started_at"], default=None)


def _cooling_down(db, sid, now):
    return (
        db.execute(
            "SELECT 1 FROM companion_service.task_alert_batches b "
            "JOIN companion_service.task_alert_attempts t USING(delivery_id) "
            "WHERE b.sid=%s AND t.started_at>%s LIMIT 1",
            (sid, now - _COOLDOWN),
        ).fetchone()
        is not None
    )


def _prepare(store, sid):
    with store.transaction() as db:
        store.state(db)
        selection = alerts.choice(db, sid)
        if not _enabled(selection):
            return None
        now = lean_task_store.clock(db)
        if _cooling_down(db, sid, now):
            return None
        items = _review(db, sid, selection, now, store.database.instance_id, pending_only=True)
        if not items:
            return None
        fresh, retry = _plan(items, _checked_claims(db, sid, items, selection), selection["revision"])
        if not fresh and not retry:
            return None
    # Reserve in the same order as signed task commands. Keep the slow board read and
    # the external handoff outside this lock. A second service cannot reserve the same work.
    with store.transaction(write=True) as db:
        store.state(db, lock=True)
        if selection != alerts.choice(db, sid):
            return None
        now = lean_task_store.clock(db)
        if _cooling_down(db, sid, now):
            return None
        fresh, retry = _plan(items, _checked_claims(db, sid, items, selection), selection["revision"])
        if fresh:
            token = uuid4()
            attempt = 1
            db.execute(
                "INSERT INTO companion_service.task_alert_batches(delivery_id,sid,revision) VALUES (%s,%s,%s)",
                (token, sid, int(selection["revision"])),
            )
            for item in fresh:
                if item.kind == "matrix_week":
                    db.execute(
                        "INSERT INTO companion_service.skills_weekly_items(delivery_id,sid,week_of) VALUES (%s,%s,%s)",
                        (token, sid, item.due_on),
                    )
            for header, rows in (
                (
                    "INSERT INTO companion_service.task_alert_items(delivery_id,sid,task_id,due_on,kind) ",
                    [x for x in fresh if x.kind in ("missed", "held")],
                ),
                (
                    "INSERT INTO companion_service.task_topic_items(delivery_id,sid,source_token,due_on,kind) ",
                    [x for x in fresh if x.kind not in ("missed", "held", "matrix_week")],
                ),
            ):
                if rows:
                    db.execute(
                        header + "SELECT %s,%s,* FROM unnest(%s::text[],%s::date[],%s::text[])",
                        (token, sid, [x.task_id for x in rows], [x.due_on for x in rows], [x.kind for x in rows]),
                    )
        elif retry:
            token = retry["delivery_id"]
            attempt = retry["attempt"] + 1
        else:
            return None
        db.execute(
            "INSERT INTO companion_service.task_alert_attempts(delivery_id,attempt,started_at) VALUES (%s,%s,%s)",
            (token, attempt, now),
        )
        return Batch(token, sid, selection["revision"], _extended(selection))


def _live(store, batch):
    with store.transaction() as db:
        store.state(db)
        choice = alerts.choice(db, batch.sid)
        if not _enabled(choice) or batch.revision != choice["revision"]:
            return False
        instance = store.database.instance_id if _extended(choice) else None
        items = _review(db, batch.sid, choice, lean_task_store.clock(db), instance)
        if not items:
            return False
        claims = _checked_claims(db, batch.sid, items, choice)
        # A generic notice still applies if only a subset of the batch needs review.
        return any(
            item in items
            and entry["accepted_at"] is None
            and entry["delivery_id"] == batch.delivery_id
            and _matches_revision(item, entry, choice["revision"])
            for item, entry in claims.items()
        )


def current_notice(db, sid, delivery_id, instance):
    """Final private mail check. A queue receipt never replaces live consent."""
    selection = alerts.choice(db, sid)
    if not _enabled(selection):
        return None
    now = lean_task_store.clock(db)
    weekly = {}
    items = _review(db, sid, selection, now, instance, weekly=weekly)
    if not items:
        return None
    active = {
        item.kind
        for item, claim in _checked_claims(db, sid, items, selection).items()
        if item in items
        and claim["delivery_id"] == delivery_id
        and _matches_revision(item, claim, selection["revision"])
    }
    if not active:
        return None
    general = alerts.TOPIC_MESSAGE if selection.get("topics") else alerts.MESSAGE
    if "matrix_week" not in active:
        return general
    message = skills_weekly.message(weekly, now.astimezone().date())
    return message if len(active) == 1 else message + "\n\n" + general


def _accept(store, token):
    with store.transaction(write=True) as db:
        store.state(db, lock=True)
        db.execute(
            "INSERT INTO companion_service.task_alert_acceptances(delivery_id) VALUES (%s) ON CONFLICT DO NOTHING",
            (token,),
        )


def dispatch_once(store, relay, *, stopping=lambda: False):
    """One service pass. Desktop requests can preview, but cannot invoke this method."""
    if relay is None:
        return 0
    if not isinstance(relay, PrivateRelay) or relay.instance_id != store.database.instance_id:
        raise ValueError("Private task relay differs from service enrollment")
    count = 0
    for sid in _subscribers(store):
        if stopping():
            break
        try:
            batch = _prepare(store, sid)
            if not batch or stopping() or not _live(store, batch) or stopping():
                continue
        except (Forbidden, LeanConflict):
            continue
        try:
            receipt = relay.enqueue_private(PrivateNotice(batch.delivery_id, batch.sid, batch.extended))
        except Exception:  # Never forward adapter exceptions, destinations, or credentials to logs.
            log.warning("Private task relay unavailable. Deferred for a later authorized attempt.")
            continue
        if isinstance(receipt, UUID) and receipt == batch.delivery_id:
            _accept(store, batch.delivery_id)
            count += 1
    return count


async def run_delivery(store, relay, stop):
    if relay is None:
        return
    while not stop.is_set():
        try:
            await asyncio.to_thread(dispatch_once, store, relay, stopping=stop.is_set)
        except (OSError, psycopg.Error, StoreConflict, TimeoutError):
            log.warning("Task alerts deferred after a service interruption.")
        try:
            await asyncio.wait_for(stop.wait(), timeout=60)
        except TimeoutError:
            pass
