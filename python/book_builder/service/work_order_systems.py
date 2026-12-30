"""Bind one actor-owned Individual sheet to one immutable My Work release and its Pick Lists journal."""

import re
from collections import Counter
from datetime import timedelta
from decimal import Decimal
from importlib import import_module

import psycopg

from .work_order_evidence import DispatchSnapshot, JobOperation, JobRelease, OperationEvidence
from .work_order_materials import read_materials

# A release has one immutable version-one event. A broken join is not proof of an unreleased packet.
_LINK = """
SELECT j.job_id,j.generation_id,j.quantity,j.released_at,j.required_on,
       e.version AS release_version,e.actor_sid,e.occurred_at,e.action->>'kind' AS kind
FROM companion_service.dispatch_jobs j
LEFT JOIN companion_service.dispatch_events e ON e.job_id=j.job_id AND e.version=1
WHERE j.packet_id=%s AND j.part_number=%s LIMIT 2
"""
_OPERATION = {
    "waiting": "waiting",
    "ready": "ready",
    "active": "in_progress",
    "paused": "paused",
    "blocked": "blocked",
    "finished": "complete",
}
_JOB = {
    "released": "released",
    "active": "in_progress",
    "blocked": "blocked",
    "paused": "paused",
    "awaiting_approval": "awaiting_approval",
    "approved": "approved",
    "correction_review": "correction_review",
}


def _match_release(actor, packet, document, artifact, root, row, snapshot, ledger, now):
    source, released = snapshot.source, ledger.released_at
    link = source.packet
    if (
        not link
        or link.job_id != packet.document_job_id
        or link.preparation_id != packet.preparation_id
        or link.artifact_id != artifact.artifact_id
        or link.page_count != artifact.page_count
        or link.sha256 != packet.artifact_sha256
        or not packet.revision
        or source.revision != packet.revision
        or source.part_number != packet.part_number
        or source.build_on != document.business_date
        or source.required_on != row["required_on"]
        or source.generation_id != document.generation_id
        or source.generation_id != row["generation_id"]
        or source.policy_revision != str(document.policy_revision)
        or Decimal(source.quantity) != packet.quantity
        or row["quantity"] != packet.quantity
        or row["release_version"] != 1
        or row["kind"] != "release"
        or row["actor_sid"] != actor.sid
        or snapshot.released_by.sid != actor.sid
        or row["released_at"] != released
        or row["occurred_at"] != released
        or released > now
        or (ledger.events and ledger.events[-1].at > now)
    ):
        raise ValueError("The release does not match the saved packet")
    # Dispatch links a unique assembly in the original PDF by direct BOM occurrences.
    # Recheck its exact decimal inputs independently of the paper's adjusted pull amounts.
    original = Counter((c.part_number, Decimal(str(c.qty_per))) for c in root.children)
    components = Counter((c.part_number, Decimal(c.per_assembly)) for c in source.components)
    line_ids = {c.line_id for c in source.components}
    if (
        not components
        or original != components
        or len(line_ids) != len(source.components)
        or any(not line_ids.issuperset(step.line_ids) for step in snapshot.route.operations)
        or any(
            Decimal(c.quantity) <= 0 or Decimal(c.quantity) != Decimal(c.per_assembly) * packet.quantity
            for c in source.components
        )
    ):
        raise ValueError("Released components do not match the packet")


def _release(row, snapshot, progress):
    operations = []
    for ordinal, (plan, step) in enumerate(zip(snapshot.route.operations, progress.operations, strict=True), 1):
        if step.operation_id != ordinal:
            raise ValueError("Operation sequence differs from the routing snapshot")
        operations.append(
            JobOperation(
                operation_id=str(ordinal), name=plan.name, work_center=plan.work_center, state=_OPERATION[step.status]
            )
        )
    return JobRelease(
        job_id=row["job_id"],
        release_id=f"{row['job_id']}/v{row['release_version']}",
        routing_revision=snapshot.route.revision,
        part_number=snapshot.source.part_number,
        revision=snapshot.source.revision,
        state=_JOB[progress.status],
        target=snapshot.source.quantity,
        operations=tuple(operations),
    )


def _actuals(ledger, progress, release, evidence):
    if progress.pending_version is not None or progress.status == "correction_review":
        return None
    # Report only the last shop operation. An open clock alone supplies no actual counts.
    latest = next(
        (
            event
            for event in reversed(ledger.events)
            if event.action.kind in ("start", "resume", "pause", "block", "report", "finish")
        ),
        None,
    )
    if latest is None:
        return None
    number = latest.action.operation_id
    if not any(e.action.kind in ("report", "finish") and e.action.operation_id == number for e in ledger.events):
        return None
    step = progress.operations[number - 1]
    if (
        Decimal(step.remaining) + Decimal(step.good) != Decimal(release.target)
        or Decimal(step.unresolved_scrap) + Decimal(step.replacements) != Decimal(step.scrap)
        or Decimal(step.in_process) + Decimal(step.unresolved_scrap) != Decimal(step.remaining)
    ):
        return None
    if Decimal(step.unresolved_scrap) > 0:
        decision, quantity = "pending", step.unresolved_scrap
    elif Decimal(step.replacements) > 0:
        decision, quantity = "approved", step.replacements
    else:
        decision, quantity = "not_required", "0"
    return OperationEvidence(
        **evidence,
        operation_id=str(number),
        confirmed_at=latest.at,
        good=step.good,
        scrap=step.scrap,
        in_process=step.in_process,
        replacement_quantity=quantity,
        replacement_decision=decision,
    )


class _PacketReader:
    """One lookup only. Both authorizations and all facts share one read-only repeatable snapshot."""

    def __init__(self, store, document, pdf, preparation, journal, guard):
        self.store, self.document, self.pdf, self.preparation = store, document, pdf, preparation
        self.journal, self.guard = journal, guard
        self._picks = None

    def read_dispatch(self, actor, packet):
        self._picks = None
        if (
            str(self.store.database.instance_id) != packet.instance_id
            or self.document.job_id.hex != packet.document_job_id
            or self.document.state != "completed"
            or self.document.operation != "generate"
            or sum(entry.part_number == packet.part_number for entry in self.pdf.packets) != 1
        ):
            return None
        try:
            with self.store.transaction() as db:
                self.store.state(db)
                # Match DispatchQueueQuery(packet_id=...) even if the owner used to supervise this job.
                self.guard(db, actor, "dispatch", supervise=True)
                now = self.journal.clock(db)
                stamp = {"observed_at": now, "valid_until": now + timedelta(minutes=1)}
                rows = db.execute(_LINK, (packet.document_job_id, packet.part_number)).fetchall()
                if not rows:
                    return DispatchSnapshot(packet=packet, release=None, progress=None, **stamp)
                [row] = rows
                if not re.fullmatch(r"WO-[0-9A-F]{16}", row["job_id"]):
                    return None
                snapshot, ledger = self.journal.load_job(db, row["job_id"], actor.sid, supervisor=True)
                index = packet.packet_number - 1
                root = self.preparation.packets[index].root
                _match_release(
                    actor, packet, self.document, self.pdf.packets[index].artifact, root, row, snapshot, ledger, now
                )
                progress = ledger.progress(now)
                release = _release(row, snapshot, progress)
                evidence = {
                    **stamp,
                    "job_id": release.job_id,
                    "release_id": release.release_id,
                    "routing_revision": release.routing_revision,
                    "corrections_approved": True,
                }
                result = DispatchSnapshot(
                    packet=packet, release=release, progress=_actuals(ledger, progress, release, evidence), **stamp
                )
                try:
                    self.guard(db, actor, "picking")
                    materials = read_materials(db, snapshot.source, root, ledger.released_at, evidence)
                    self._picks = actor, packet, release, materials
                except (
                    ImportError,
                    OSError,
                    ValueError,
                    LookupError,
                    TypeError,
                    AttributeError,
                    ArithmeticError,
                    RuntimeError,
                    psycopg.Error,
                ):
                    # Lack of a current Pick Lists grant or verifiable history cannot invalidate a release.
                    pass
                return result
        except (psycopg.Error, self.journal.DispatchConflict, ArithmeticError, AttributeError):
            return None

    def read_materials(self, actor, packet, job):
        if self._picks is None or self._picks[:3] != (actor, packet, job):
            return None
        return self._picks[3]


def packet_reader(store, document, pdf, preparation):
    """Keep document-only enrollments usable without requiring the optional employee modules."""
    try:
        from .systems import require_system

        journal = import_module(".dispatch_repository", __package__)
    except ImportError:
        return None
    return _PacketReader(store, document, pdf, preparation, journal, require_system)
