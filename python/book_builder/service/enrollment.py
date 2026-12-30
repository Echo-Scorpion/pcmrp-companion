"""Administrator-only creation in an explicitly enrolled private service cluster.

Not imported by request handling and never invoked by runtime startup. A failed
installation retains its resources; no adoption, repair or automatic retry.
"""

import re
from typing import Annotated
from uuid import UUID

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.types.json import Jsonb
from pydantic import Field

from book_builder.bridge_assertions import valid_sid
from book_builder.postgres_runtime import CONNECTION_LIMITS, TARGET_KEYS, local_target_matches

from .database import SCHEMA_VERSION, EnrollmentMismatch, ServiceRuntimeDatabase, migration_files, schema_digest
from .policy_values import Identity, Model, PolicyValues
from .user_schema import create_users_extension


class Baseline(Model):
    source_id: Annotated[Identity, Field(max_length=128)]
    capture_sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    values: PolicyValues


def grant_report_runtime(connection, role):
    """Exact new Report rights shared by enrollment and explicit maintenance."""
    for grant in (
        "GRANT SELECT ON companion_service.schema_changes,companion_service.report_execution_guard,"
        "companion_service.report_jobs,companion_service.report_job_history TO {}",
        "GRANT INSERT ON companion_service.report_jobs,companion_service.report_job_history TO {}",
        "GRANT UPDATE (singleton) ON companion_service.report_execution_guard TO {}",
        "GRANT UPDATE (state,state_revision,attempt_id,boot_id,deadline,result,result_sha256,error) "
        "ON companion_service.report_jobs TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(role)))


def _private_cluster(owner, token):
    observed = owner.execute("SELECT current_setting('pcmrp.service_bootstrap', true)").fetchone()[0]
    if observed != str(token):
        raise EnrollmentMismatch("Cluster is not enrolled for service installation")
    rows = owner.execute("SELECT d.datname,r.rolname FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba").fetchall()
    for name, role in rows:
        if name in {"postgres", "template0", "template1"} and role == "pcmrp_service_bootstrap":
            continue
        match = re.fullmatch(r"pcmrp_service_([a-f0-9]{32})", name)
        if not match or role != "service_owner_" + match[1]:
            raise EnrollmentMismatch("Private service cluster contains an unrelated database")


def create_service_database(
    owner_conninfo: str,
    *,
    bootstrap_token: UUID,
    instance_id: UUID,
    source_instance: UUID,
    administrator_sid: str,
    runtime_password: str,
    baseline: Baseline,
) -> ServiceRuntimeDatabase:
    # Validate all supplied identity/baseline data before contacting PostgreSQL.
    if (
        any(not isinstance(value, UUID) or not value.int for value in (bootstrap_token, instance_id, source_instance))
        or not valid_sid(administrator_sid)
        or not isinstance(runtime_password, str)
        or not 32 <= len(runtime_password) <= 256
        or not isinstance(baseline, Baseline)
        or not local_target_matches(owner_conninfo, database="postgres", user="pcmrp_service_bootstrap")
    ):
        raise EnrollmentMismatch("Explicit private-cluster enrollment and policy baseline required")
    target = conninfo_to_dict(owner_conninfo)
    if set(target) != TARGET_KEYS or len(target["password"]) < 32 or target["connect_timeout"] != "5":
        raise EnrollmentMismatch("Complete protected bootstrap connection required")
    baseline = Baseline.model_validate_json(baseline.model_dump_json())
    name, role, owner_role = (
        prefix + instance_id.hex for prefix in ("pcmrp_service_", "service_runtime_", "service_owner_")
    )
    runtime = ServiceRuntimeDatabase(
        instance_id, source_instance, make_conninfo(owner_conninfo, dbname=name, user=role, password=runtime_password)
    )
    with psycopg.connect(
        owner_conninfo, hostaddr="127.0.0.1", options=CONNECTION_LIMITS, connect_timeout=5, autocommit=True
    ) as owner:
        # Session lock spans CREATE DATABASE (which cannot run in a transaction).
        owner.execute("SELECT pg_advisory_lock(177,0)")
        _private_cluster(owner, bootstrap_token)
        if (
            owner.execute("SELECT 1 FROM pg_database WHERE datname=%s", (name,)).fetchone()
            or owner.execute("SELECT 1 FROM pg_roles WHERE rolname=ANY(%s)", ([role, owner_role],)).fetchone()
        ):
            raise EnrollmentMismatch("Service installation already exists; no adoption or reseeding")
        # Only the verified private cluster's standard databases are affected.
        # A legacy or synthetic pilot cluster is rejected above before writes.
        for standard in ("postgres", "template1"):
            owner.execute(
                sql.SQL("REVOKE CONNECT,TEMPORARY ON DATABASE {} FROM PUBLIC").format(sql.Identifier(standard))
            )
        owner.execute(
            sql.SQL("CREATE ROLE {} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS").format(
                sql.Identifier(owner_role)
            )
        )
        owner.execute(
            sql.SQL("CREATE DATABASE {} OWNER {} TEMPLATE template0 ALLOW_CONNECTIONS false").format(
                sql.Identifier(name), sql.Identifier(owner_role)
            )
        )
        owner.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(name)))
        # A lost CREATE acknowledgment must leave no publicly connectable
        # database. Only open bootstrap access after PUBLIC has been removed.
        owner.execute(sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS true").format(sql.Identifier(name)))
        owner.execute(
            sql.SQL(
                "CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD {}"
            ).format(sql.Identifier(role), sql.Literal(runtime_password))
        )
        with psycopg.connect(
            make_conninfo(owner_conninfo, dbname=name),
            hostaddr="127.0.0.1",
            options=CONNECTION_LIMITS,
            connect_timeout=5,
        ) as enrolled:
            enrolled.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(owner_role)))
            for path in migration_files():
                enrolled.execute(path.read_text(encoding="utf-8"))
            enrolled.execute(
                "INSERT INTO companion_service.policy_versions VALUES (1,0,%s,%s)",
                (Jsonb(baseline.values.model_dump(mode="json")), baseline.values.digest),
            )
            enrolled.execute(
                "INSERT INTO companion_service.enrollment (singleton,instance_id,source_instance_id,schema_version,"
                "schema_sha256,baseline_source_id,baseline_capture_sha256,baseline_policy_sha256,baseline_payload_sha256) "
                "SELECT true,%s,%s,%s,%s,%s,%s,%s,sha256(convert_to(payload::text,'UTF8')) "
                "FROM companion_service.policy_versions WHERE revision=1",
                (
                    instance_id,
                    source_instance,
                    SCHEMA_VERSION,
                    schema_digest(),
                    baseline.source_id,
                    baseline.capture_sha256,
                    baseline.values.digest,
                ),
            )
            enrolled.execute(
                "INSERT INTO companion_service.state (singleton,instance_id,source_instance_id,policy_revision) VALUES (true,%s,%s,1)",
                (instance_id, source_instance),
            )
            enrolled.execute(
                "INSERT INTO companion_service.principals (sid,role) VALUES (%s,'Administrator')", (administrator_sid,)
            )
            grants = (
                "GRANT CONNECT ON DATABASE " + sql.Identifier(name).as_string(enrolled) + " TO {}",
                "GRANT USAGE ON SCHEMA companion_service TO {}",
                "GRANT SELECT ON ALL TABLES IN SCHEMA companion_service TO {}",
                "GRANT UPDATE (cursor,active_generation,policy_revision) ON companion_service.state TO {}",
                "GRANT UPDATE (latest_clock,clock_failed) ON companion_service.replay_guard TO {}",
                "GRANT INSERT,DELETE ON companion_service.assertions TO {}",
                "GRANT INSERT ON companion_service.source_generations,companion_service.source_observations,"
                "companion_service.events,companion_service.policy_versions,companion_service.policy_commands,"
                "companion_service.policy_audit TO {}",
            )
            for grant in grants:
                enrolled.execute(sql.SQL(grant).format(sql.Identifier(role)))
            grant_report_runtime(enrolled, role)
            create_users_extension(enrolled, role)
    # A successful return includes actual runtime admission, not just DDL success.
    with runtime.connect():
        pass
    return runtime
