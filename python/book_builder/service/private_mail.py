"""A service-owned queue for approved contact proofs and opted-in generic task notices."""

import asyncio
import hmac
from datetime import timedelta
from hashlib import sha256
from time import monotonic

import psycopg
from psycopg import sql

from . import private_mail_protection as protection
from . import private_mail_transport as transport
from .account_profile_mail import OutboxUnavailable, ProfileNotice, ProfileOutbox
from .account_profile_store import summary
from .employee_entry_mail import letter as entry_letter
from .employee_entry_store import cleanup as cleanup_entry
from .lean_task_delivery import PrivateNotice, PrivateRelay, current_notice
from .lean_values import LeanConflict
from .store import Forbidden, StoreConflict

_PROFILE = sql.Identifier("companion_service", "private_mail_jobs")
_ENTRY = sql.Identifier("companion_service", "entry_letters")


def _proof(db, job, code):
    row = db.execute(
        "SELECT destination,digest,previous_digest,session_tag FROM companion_service.account_proofs "
        "WHERE sid=%s AND challenge_id=%s AND purpose=%s AND attempts<5 AND expires_at>clock_timestamp() "
        "AND access_revision=%s AND profile_revision=%s",
        (
            job["sid"],
            job["challenge_id"],
            "remove" if job["purpose"] == "remove" else "contact",
            job["access_revision"],
            job["profile_revision"],
        ),
    ).fetchone()
    if not row:
        return None
    expected = row["previous_digest"] if job["purpose"] == "replace" else row["digest"]
    if not expected or not hmac.compare_digest(expected, sha256(code.encode("ascii")).digest()):
        return None
    if row["session_tag"]:
        sessions = db.execute(
            "SELECT digest FROM companion_service.live_sessions WHERE sid=%s",
            (job["sid"],),
        )
        if not any(sha256(item["digest"].encode("ascii")).hexdigest() == row["session_tag"] for item in sessions):
            return None
    return row["destination"]


class CompanyMail:
    def __init__(self, store, route):
        if not isinstance(route, transport.MailRoute) or route.instance_id != store.database.instance_id:
            raise ValueError("Private delivery differs from service enrollment")
        self.store = store
        self.route = route
        self.outbox = ProfileOutbox(route.instance_id, self._stage, route.current, route)
        self.tasks = PrivateRelay(route.instance_id, self._task)
        self._next_prune = 0.0

    def _binding(self, delivery_id):
        return self.route.instance_id.bytes + delivery_id.bytes + self.route.binding

    def task_recipient(self, db, sid):
        row = summary(db, sid)
        return bool(self.route.current() and row and self.route.accepts(row["contact"]))

    def _stage(self, db, notice: ProfileNotice):
        row = summary(db, notice.recipient_sid)
        if not self.route.current() or not row or not self.route.accepts(notice.recipient):
            raise OutboxUnavailable
        sealed = protection.seal(notice.code, self._binding(notice.delivery_id)) if notice.code else None
        db.execute(
            "INSERT INTO companion_service.private_mail_jobs "
            "(delivery_id,sid,purpose,route,profile_revision,access_revision,challenge_id,sealed,expires_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (
                notice.delivery_id,
                notice.recipient_sid,
                notice.purpose,
                self.route.binding,
                row["revision"],
                row["access_revision"],
                notice.challenge_id,
                sealed,
                notice.expires_at,
            ),
        )
        return notice.delivery_id

    def _task(self, notice: PrivateNotice):
        with self.store.transaction(write=True) as db:
            self.store.state(db, lock=True)
            row = summary(db, notice.recipient_sid)
            if not self.route.current() or not row or not self.route.accepts(row["contact"]):
                raise OutboxUnavailable
            # The task scheduler may retry the same ID after losing a queue receipt.
            db.execute(
                "INSERT INTO companion_service.private_mail_jobs "
                "(delivery_id,sid,purpose,route,profile_revision,access_revision,expires_at) "
                "SELECT delivery_id,sid,'task',%s,%s,%s,clock_timestamp()+interval '1 hour' "
                "FROM companion_service.task_alert_batches WHERE delivery_id=%s AND sid=%s "
                "ON CONFLICT (delivery_id) DO NOTHING",
                (self.route.binding, row["revision"], row["access_revision"], notice.delivery_id, notice.recipient_sid),
            )
            if not db.execute(
                "SELECT 1 FROM companion_service.private_mail_jobs WHERE delivery_id=%s AND sid=%s "
                "AND purpose='task' AND route=%s",
                (notice.delivery_id, notice.recipient_sid, self.route.binding),
            ).fetchone():
                raise OutboxUnavailable
        return notice.delivery_id

    def _letter(self, job, code):
        if not self.route.current():
            return None
        with self.store.transaction() as db:
            self.store.state(db)
            if "notification" in job:
                return entry_letter(db, self.route, job, code)
            current = db.execute(
                "SELECT 1 FROM companion_service.private_mail_jobs WHERE delivery_id=%s AND state='attempting' "
                "AND attempts=%s AND expires_at>clock_timestamp()",
                (job["delivery_id"], job["attempts"]),
            ).fetchone()
            if not current:
                return None
            row = summary(db, job["sid"])
            if (
                not row
                or row["revision"] != job["profile_revision"]
                or row["access_revision"] != job["access_revision"]
            ):
                return None
            purpose = job["purpose"]
            if purpose == "task":
                if not self.route.accepts(row["contact"]):
                    return None
                message = current_notice(db, job["sid"], job["delivery_id"], self.route.instance_id)
                if not message:
                    return None
                return transport.Letter(job["delivery_id"], row["contact"], "Companion task reminder", message)
            if purpose == "invite":
                recipient = row["pending"]
            else:
                destination = _proof(db, job, code)
                if not destination or (purpose == "remove" and (row["last_admin"] or row["contact"] != destination)):
                    return None
                if not row["contact"] and row["pending"] != destination:
                    return None
                recipient = row["contact"] if purpose == "replace" else destination
            if not self.route.accepts(recipient):
                return None
            notice = ProfileNotice(
                job["delivery_id"], recipient, job["expires_at"], job["sid"], purpose, job["challenge_id"], code
            )
            return transport.Letter(notice.delivery_id, notice.recipient, notice.subject, notice.message)

    def _claim(self):
        # A quiet mailbox should not retain expired proof data until the next sign-in.
        # The enrollment lock is only necessary for housekeeping, not every queue poll.
        with self.store.transaction(write=True) as db:
            prune = monotonic() >= self._next_prune
            self.store.state(db, lock=prune)
            if prune:
                cleanup_entry(db, self.route)
                self._next_prune = monotonic() + 60
            # Prefer the oldest ready mail from either queue. A sequence of
            # access requests must not starve task reminders or vice versa.
            for table in (_PROFILE, _ENTRY):
                # A crashed attempt could have reached DATA. Never automatically repeat it.
                db.execute(
                    sql.SQL(
                        "UPDATE {} SET state='uncertain',sealed=NULL "
                        "WHERE state='attempting' AND started_at<clock_timestamp()-interval '5 minutes'"
                    ).format(table)
                )
                db.execute(
                    sql.SQL(
                        "UPDATE {} SET state='discarded',sealed=NULL "
                        "WHERE state='queued' AND (expires_at<=clock_timestamp() OR route<>%s)"
                    ).format(table),
                    (self.route.binding,),
                )
            jobs = db.execute(
                "SELECT entry FROM ((SELECT true AS entry,due_at,delivery_id FROM companion_service.entry_letters "
                "WHERE state='queued' AND due_at<=clock_timestamp() ORDER BY due_at,delivery_id LIMIT 1) UNION ALL "
                "(SELECT false AS entry,due_at,delivery_id FROM companion_service.private_mail_jobs "
                "WHERE state='queued' AND due_at<=clock_timestamp() ORDER BY due_at,delivery_id LIMIT 1)) ready "
                "ORDER BY due_at,delivery_id"
            ).fetchall()
            for ready in jobs:
                table = _ENTRY if ready["entry"] else _PROFILE
                job = db.execute(
                    sql.SQL(
                        "UPDATE {0} j SET state='attempting',attempts=attempts+1,started_at=clock_timestamp() "
                        "WHERE delivery_id=(SELECT delivery_id FROM {0} WHERE state='queued' "
                        "AND route=%s AND due_at<=clock_timestamp() AND expires_at>clock_timestamp() "
                        "ORDER BY due_at,delivery_id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING j.*"
                    ).format(table),
                    (self.route.binding,),
                ).fetchone()
                if job:
                    return job
            return None

    def _finish(self, job, result):
        retry = result == "retry" and job["attempts"] < 4
        state = "queued" if retry else "rejected" if result == "retry" else result
        with self.store.transaction(write=True) as db:
            self.store.state(db)
            db.execute(
                sql.SQL(
                    "UPDATE {} SET state=%s,sealed=CASE WHEN %s THEN sealed END,"
                    "due_at=clock_timestamp()+%s WHERE delivery_id=%s AND attempts=%s AND state='attempting'"
                ).format(_ENTRY if "notification" in job else _PROFILE),
                (state, retry, timedelta(seconds=30 * job["attempts"] ** 2), job["delivery_id"], job["attempts"]),
            )

    def run_one(self, stopping=lambda: False):
        if stopping():
            return False
        job = self._claim()
        if not job:
            return False
        try:
            code = protection.open_code(job["sealed"], self._binding(job["delivery_id"])) if job["sealed"] else None
            letter = self._letter(job, code)

            # No open database lease across TLS or SMTP. Recheck after the TLS
            # handshake and immediately before submitting the message body.
            refresh_task = False

            def live():
                nonlocal refresh_task
                if stopping():
                    return False
                current = self._letter(job, code)
                if current == letter:
                    return True
                # A still-authorized reminder can get a new body during the
                # handshake. Never submit the old one. Keep the same queue
                # ID only for a confirmed discard before sending any data.
                refresh_task = (
                    "notification" not in job
                    and job["purpose"] == "task"
                    and current is not None
                    and current.delivery_id == letter.delivery_id
                    and current.recipient == letter.recipient
                    and current.subject == letter.subject
                )
                return False

            outcome = transport.handoff(self.route, letter, live) if letter and not stopping() else "discarded"
            if outcome == "discarded" and refresh_task:
                outcome = "retry"
        except (Forbidden, LeanConflict, ValueError):
            outcome = "discarded"
        except Exception:
            # Keep diagnostics and provider details private, including on worker failure.
            outcome = "uncertain"
        self._finish(job, outcome)
        return True

    async def run(self, stop):
        while not stop.is_set():
            try:
                if await asyncio.to_thread(self.run_one, stop.is_set):
                    continue
            except (OSError, psycopg.Error, StoreConflict):
                pass
            try:
                await asyncio.wait_for(stop.wait(), timeout=5)
            except TimeoutError:
                pass
