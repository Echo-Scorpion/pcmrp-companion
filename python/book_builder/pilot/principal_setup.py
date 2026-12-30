"""Controlled role maintenance for the existing synthetic tester, never an API route."""

import json
from pathlib import Path

from .bootstrap_enrollment import BOOTSTRAP_ROLE, DATABASE_PORT
from .enrollment_files import read_bytes, read_text, unique_object
from .maintenance_enrollment import read_maintenance
from .schema import set_synthetic_principal


def _enrolled(root: Path):
    return read_maintenance(root, port=DATABASE_PORT, role=BOOTSTRAP_ROLE)


def read_principal(root: Path) -> dict:
    """Inspect only the enrolled tester; never discover or enroll Windows accounts."""
    bootstrap, database = _enrolled(root)
    with database.connect() as connection:
        row = connection.execute(
            "SELECT role, enabled, revision FROM pilot.principals WHERE sid = %s",
            (bootstrap.administrator_sid,),
        ).fetchone()
    if not row:
        raise ValueError("Enrolled synthetic tester mapping is missing")
    return {
        "schema": "pilot-principal-state-1",
        "synthetic": True,
        "instanceId": str(database.instance_id),
        "sid": bootstrap.administrator_sid,
        **row,
    }


def change_principal(root: Path, *, expected_revision: int, role: str, enabled: bool) -> dict:
    """CAS plus audit through existing setup; failed/ambiguous calls require inspection.

    The host caller must hold the maintenance lock, verify protected enrollment
    and own process/database lifetime. This function neither starts services nor
    restores a role automatically, and accepts no caller-selected SID or DSN.
    """
    bootstrap, database = _enrolled(root)
    if bootstrap.stockroom_sid is not None and role != "Administrator":
        raise ValueError("The two-person pilot has fixed roles")
    set_synthetic_principal(
        owner_conninfo=bootstrap.owner_conninfo,
        bootstrap_token=bootstrap.bootstrap_token,
        database=database,
        sid=bootstrap.administrator_sid,
        expected_revision=expected_revision,
        role=role,
        enabled=enabled,
    )
    # This describes the committed CAS, not a second read that could observe a
    # later administrator change. An uncertain commit does not reach this return.
    return {
        "schema": "pilot-principal-change-1",
        "synthetic": True,
        "instanceId": str(database.instance_id),
        "sid": bootstrap.administrator_sid,
        "expectedRevision": expected_revision,
        "revision": expected_revision + 1,
        "role": role,
        "enabled": enabled,
    }


def execute_request(root: Path, directory: Path, operation: str) -> dict:
    """Bind a protected native intent to one enrolled tester, without retry.

    Failure retains the request and any committed audit. An absent result never
    proves rollback; inspect a fresh principal read before another change.
    """
    change = operation == "ChangePrincipal"
    if operation not in ("ReadPrincipal", "ChangePrincipal"):
        raise ValueError("Unknown principal operation")
    request = json.loads(read_bytes(directory / "principal.intent.json", 4096), object_pairs_hook=unique_object)
    keys = {"schema", "synthetic", "instanceId", "operation", "sid"}
    if change:
        keys |= {"expectedRevision", "role", "enabled"}
    bootstrap, _ = _enrolled(root)
    if (
        not isinstance(request, dict)
        or request.keys() != keys
        or request["schema"] != "pilot-principal-request-1"
        or request["synthetic"] is not True
        or request["instanceId"] != str(bootstrap.instance_id)
        or request["sid"] != bootstrap.administrator_sid
        or request["operation"] != operation
        or read_text(directory / "setup.launch", 36) != str(bootstrap.instance_id)
    ):
        raise ValueError("Principal request differs from its enrolled native invocation")
    if not change:
        return read_principal(root)
    revision = request["expectedRevision"]
    if (
        type(revision) is not int
        or not 1 <= revision < 2**63 - 1
        or request["role"] not in ("Administrator", "Operator")
        or type(request["enabled"]) is not bool
    ):
        raise ValueError("Invalid principal request change")
    return change_principal(root, expected_revision=revision, role=request["role"], enabled=request["enabled"])
