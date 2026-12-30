"""Explicit operator recovery from this service boot's verified empty Job."""

from pathlib import Path
from uuid import UUID

from .host_worker import enrolled_database
from .report_attempt import ReportAttempt
from .report_jobs import ReportJobs
from .service_evidence import read_terminal_cleanup


class StoppedServiceCleanup:
    """The outer service Job contains Python and all its Report descendants.

    This is trusted local supervisor evidence, never a client-supplied claim.
    The host installer must protect the enrollment and runtime paths. A missing
    helper receipt is covered only by this exact boot's terminal empty Job;
    missing outer evidence still requires separate host recovery.
    """

    def __init__(self, root: Path, instance: UUID):
        self._evidence = read_terminal_cleanup(root, instance, "app")
        self.receipt_sha256 = self._evidence.receipt_sha256

    def cleanup_verified(self, attempt: ReportAttempt) -> bool:
        return attempt.instance_id == self._evidence.instance_id and attempt.boot_id == self._evidence.boot_id

    @property
    def boot_token(self) -> str:
        return self._evidence.boot_id.hex


def recover_report(root: Path) -> dict:
    """Recognize terminal cleanup while holding the existing exclusive lease.

    No renderer, retry or artifact publication is invoked. Validate all local
    evidence before acquiring the lease or changing any durable Report state.
    """
    database = enrolled_database(root)
    evidence = StoppedServiceCleanup(root, database.instance_id)
    with ReportJobs(database).worker() as worker:
        changed = worker.reconcile(evidence)
        status = "reconciled" if changed else "cleanup-required" if worker.cleanup_required else "no-change"
    return {
        "schema": "pilot-service-recovery-1",
        "instanceId": str(database.instance_id),
        "bootToken": evidence.boot_token,
        "supervisorSha256": evidence.receipt_sha256,
        "status": status,
    }
