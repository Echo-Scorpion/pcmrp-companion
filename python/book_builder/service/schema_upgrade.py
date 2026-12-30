"""Explicit administrator maintenance from exact enrolled schema 4 to 5.

Never imported or invoked by runtime startup. The external host owner must stop
and drain the service first. An already open maintenance connection survives a
temporary connection gate; another client prevents DDL and is never terminated.
The prior gate is restored on normal/error exits. Process or connection loss
requires readback of retained state, not another blind installation attempt.
"""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.postgres_runtime import TARGET_KEYS, connection_options, local_target_matches, restricted_runtime

from .database import EnrollmentMismatch, ServiceRuntimeDatabase, migration_files, schema_digest
from .enrollment import _private_cluster, grant_report_runtime


@dataclass(frozen=True)
class SchemaChange:
    command_id: UUID
    instance_id: UUID
    previous_sha256: str
    next_sha256: str
    applied_at: datetime


def _target(control, name, owner_role):
    row = control.execute(
        "SELECT d.oid,d.datallowconn,r.rolname FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=%s",
        (name,),
    ).fetchone()
    if row is None or row[2] != owner_role:
        raise EnrollmentMismatch("Schema maintenance database ownership differs")
    return row


def _receipt(connection, runtime, command_id, previous, next_digest):
    row = connection.execute(
        "SELECT * FROM companion_service.schema_changes WHERE command_id=%s",
        (command_id,),
    ).fetchone()
    if (
        row is None
        or row["previous_version"] != 4
        or row["next_version"] != 5
        or row["previous_sha256"] != previous
        or row["next_sha256"] != next_digest
    ):
        raise EnrollmentMismatch("No matching completed schema maintenance command")
    return SchemaChange(command_id, runtime.instance_id, previous, next_digest, row["applied_at"])


def upgrade_service_database(
    owner_conninfo: str,
    *,
    bootstrap_token: UUID,
    runtime: ServiceRuntimeDatabase,
    command_id: UUID,
    previous_sha256: str,
    next_sha256: str,
    reconcile_only: bool = False,
) -> SchemaChange:
    # Capture once before contacting PostgreSQL. The checksum and eventual SQL
    # use these same immutable bytes even if a package file is later replaced.
    migrations = tuple(path.read_bytes() for path in migration_files())
    if (
        not isinstance(runtime, ServiceRuntimeDatabase)
        or type(reconcile_only) is not bool
        or any(not isinstance(value, UUID) or not value.int for value in (bootstrap_token, command_id))
        or previous_sha256 != schema_digest(4, migration_contents=migrations)
        or next_sha256 != schema_digest(5, migration_contents=migrations)
        or not local_target_matches(owner_conninfo, database="postgres", user="pcmrp_service_bootstrap")
    ):
        raise EnrollmentMismatch("Exact administrator schema transition required")
    runtime.connection_options()
    owner_target, runtime_target = (conninfo_to_dict(value) for value in (owner_conninfo, runtime.conninfo))
    if (
        set(owner_target) != TARGET_KEYS
        or set(runtime_target) != TARGET_KEYS
        or not 32 <= len(owner_target["password"]) <= 256
        or owner_target["connect_timeout"] != "5"
        or owner_target["port"] != runtime_target["port"]
    ):
        raise EnrollmentMismatch("Complete same-cluster maintenance enrollment required")
    name = "pcmrp_service_" + runtime.instance_id.hex
    role = "service_runtime_" + runtime.instance_id.hex
    owner_role = "service_owner_" + runtime.instance_id.hex
    with psycopg.connect(
        owner_conninfo,
        hostaddr="127.0.0.1",
        options=connection_options()["options"],
        connect_timeout=5,
        autocommit=True,
    ) as control:
        if not control.execute("SELECT pg_try_advisory_lock(177,0)").fetchone()[0]:
            raise EnrollmentMismatch("Another administrator owns service maintenance")
        _private_cluster(control, bootstrap_token)
        identity = _target(control, name, owner_role)
        if identity[1] is not True:
            raise EnrollmentMismatch("Database is already gated; inspect prior maintenance")
        with psycopg.connect(
            make_conninfo(owner_conninfo, dbname=name),
            **connection_options(),
            autocommit=True,
        ) as maintenance:
            current = maintenance.execute(
                "SELECT schema_version FROM companion_service.enrollment WHERE singleton"
            ).fetchone()
            if current is None or current["schema_version"] not in (4, 5):
                raise EnrollmentMismatch("Unsupported schema maintenance source")
            version = current["schema_version"]
            if reconcile_only and version != 5:
                raise EnrollmentMismatch("Schema maintenance has no committed transition to reconcile")
            # Authenticate the unchanged protected runtime credentials too;
            # impersonating its role on an administrator socket is insufficient.
            with psycopg.connect(runtime.conninfo, **connection_options()) as admitted:
                admitted.execute("SET TRANSACTION READ ONLY")
                if not restricted_runtime(admitted):
                    raise EnrollmentMismatch("Schema maintenance runtime rights differ")
                runtime.check_enrollment(
                    admitted,
                    version=version,
                    digest=previous_sha256 if version == 4 else next_sha256,
                )
            if version == 5:
                result = _receipt(maintenance, runtime, command_id, previous_sha256, next_sha256)
            else:
                gate_attempted = False
                try:
                    # Set intent first: a lost ALTER acknowledgement still
                    # reaches guarded restoration on this same live connection.
                    gate_attempted = True
                    control.execute(sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS false").format(sql.Identifier(name)))
                    if control.execute(
                        "SELECT 1 FROM pg_stat_activity WHERE datid=%s AND pid<>%s "
                        "AND backend_type='client backend' LIMIT 1",
                        (identity[0], maintenance.info.backend_pid),
                    ).fetchone():
                        raise EnrollmentMismatch("Schema maintenance requires a drained service database")
                    with maintenance.transaction():
                        maintenance.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(owner_role)))
                        maintenance.execute("LOCK TABLE companion_service.enrollment IN ACCESS EXCLUSIVE MODE")
                        runtime.check_enrollment(maintenance, version=4, digest=previous_sha256)
                        maintenance.execute(migrations[4].decode("utf-8"))
                        grant_report_runtime(maintenance, role)
                        maintenance.execute(
                            "UPDATE companion_service.enrollment SET schema_version=5,schema_sha256=%s WHERE singleton",
                            (next_sha256,),
                        )
                        maintenance.execute(
                            "INSERT INTO companion_service.schema_changes "
                            "(command_id,previous_version,next_version,previous_sha256,next_sha256) VALUES (%s,4,5,%s,%s)",
                            (command_id, previous_sha256, next_sha256),
                        )
                        runtime.check_enrollment(maintenance, version=5, digest=next_sha256)
                    result = _receipt(maintenance, runtime, command_id, previous_sha256, next_sha256)
                finally:
                    if gate_attempted:
                        observed = _target(control, name, owner_role)
                        if observed[0] != identity[0]:
                            raise EnrollmentMismatch("Gated database identity changed; no restoration")
                        if observed[1] is not True:
                            control.execute(
                                sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS true").format(sql.Identifier(name))
                            )
        with runtime.connect():
            pass
        return result
