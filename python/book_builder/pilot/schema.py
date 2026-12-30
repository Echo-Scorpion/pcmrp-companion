"""Explicit, guarded bootstrap separate from runtime and legacy migrations."""

from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path
from uuid import UUID

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row

from book_builder.bridge_assertions import valid_sid
from book_builder.postgres_runtime import CONNECTION_LIMITS as _CONNECTION_LIMITS
from book_builder.postgres_runtime import connection_options, local_target_matches, restricted_runtime

_MIGRATION = Path(__file__).with_name("migrations") / "001_policy.sql"
_AREA_MIGRATION = _MIGRATION.with_name("002_inventory_areas.sql")


class InstanceMismatch(ValueError):
    """The target is not this explicitly enrolled synthetic instance."""


@dataclass(frozen=True)
class RuntimeDatabase:
    instance_id: UUID
    conninfo: str = field(repr=False)

    def connection_options(self):
        if not isinstance(self.instance_id, UUID) or not local_target_matches(
            self.conninfo, database=f"pcmrp_pilot_{self.instance_id.hex}", user=f"pilot_runtime_{self.instance_id.hex}"
        ):
            raise InstanceMismatch(
                "Runtime target must match the enrolled local synthetic database, role and transport"
            )
        return connection_options()

    def connect(self):
        connection = psycopg.connect(self.conninfo, **self.connection_options())
        try:
            self.validate_connection(connection)
            return connection
        except BaseException:
            connection.close()
            raise

    def pooled(self):
        # Opt-in lifetime, used by the service fixture/packaged worker. Existing
        # pilot callers keep their independent short-lived connections.
        from book_builder.database_leases import DatabaseLeases

        return DatabaseLeases(self)

    def validate_connection(self, connection):
        if not restricted_runtime(connection):
            raise InstanceMismatch("Runtime role has unexpected elevated rights")
        row = connection.execute("SELECT * FROM pilot.instance WHERE singleton").fetchone()
        if (
            not row
            or row["instance_id"] != self.instance_id
            or row["synthetic"] is not True
            or row["schema_version"] != 1
            or (row["migration_sha256"] != migration_digest() and row["migration_sha256"] != area_digest())
        ):
            raise InstanceMismatch("Synthetic policy instance or migration does not match")
        connection.commit()


def migration_digest() -> str:
    return sha256(_MIGRATION.read_bytes()).hexdigest()


def area_digest() -> str:
    # Older policy-only workers and backup tools must refuse this database.
    return sha256(_MIGRATION.read_bytes() + b"\0" + _AREA_MIGRATION.read_bytes()).hexdigest()


def prepare_area_schema(owner, instance_id: UUID):
    """Only during bootstrap, or before restoring into a new empty synthetic instance."""
    marked = owner.execute(
        "UPDATE pilot.instance SET migration_sha256=%s "
        "WHERE singleton AND synthetic AND instance_id=%s AND migration_sha256=%s "
        "AND current_database()=%s AND current_user=%s AND NOT EXISTS (SELECT FROM pilot.state) RETURNING singleton",
        (
            area_digest(),
            instance_id,
            migration_digest(),
            f"pcmrp_pilot_{instance_id.hex}",
            f"pilot_owner_{instance_id.hex}",
        ),
    ).fetchone()
    if not marked:
        raise InstanceMismatch("Inventory Areas require a fresh synthetic pilot")
    role = sql.Identifier(f"pilot_runtime_{instance_id.hex}")
    owner.execute(_AREA_MIGRATION.read_text(encoding="utf-8"))
    owner.execute(sql.SQL("GRANT SELECT ON pilot.area_trial, pilot.area_journal TO {}").format(role))
    owner.execute(sql.SQL("GRANT UPDATE(last_entry) ON pilot.area_trial TO {}").format(role))
    owner.execute(sql.SQL("GRANT INSERT ON pilot.area_journal TO {}").format(role))


def set_synthetic_principal(
    *,
    owner_conninfo: str,
    bootstrap_token: UUID,
    database: RuntimeDatabase,
    sid: str,
    expected_revision: int,
    role: str,
    enabled: bool,
) -> None:
    """Controlled synthetic setup only. No runtime route or first-user enrollment."""
    if (
        role not in ("Administrator", "Operator")
        or type(enabled) is not bool
        or type(expected_revision) is not int
        or expected_revision < 1
    ):
        raise ValueError("Invalid synthetic principal change")
    with database.connect():
        pass
    owner_target = conninfo_to_dict(owner_conninfo)
    runtime_target = conninfo_to_dict(database.conninfo)
    if any(owner_target.get(key) != runtime_target.get(key) for key in ("host", "port")):
        raise InstanceMismatch("Principal setup must use the enrolled local cluster")
    if set(owner_target) - {"host", "port", "dbname", "user", "password", "connect_timeout", "sslmode"}:
        raise InstanceMismatch("Unexpected synthetic setup connection options")
    with psycopg.connect(
        make_conninfo(owner_conninfo, dbname=runtime_target["dbname"]),
        hostaddr="127.0.0.1",
        connect_timeout=5,
        options=_CONNECTION_LIMITS,
        row_factory=dict_row,
    ) as owner:
        owner.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        observed = owner.execute("SELECT current_setting('pcmrp.synthetic_bootstrap', true) AS token").fetchone()
        if observed["token"] != str(bootstrap_token):
            raise InstanceMismatch("Cluster is not enrolled for this synthetic setup")
        owner.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(f"pilot_owner_{database.instance_id.hex}")))
        owner.execute("SELECT singleton FROM pilot.state WHERE singleton FOR UPDATE")
        previous = owner.execute("SELECT * FROM pilot.principals WHERE sid = %s", (sid,)).fetchone()
        if not previous or previous["revision"] != expected_revision:
            raise ValueError("Synthetic principal revision changed")
        owner.execute(
            "UPDATE pilot.principals SET role = %s, enabled = %s, revision = revision + 1 WHERE sid = %s",
            (role, enabled, sid),
        )
        owner.execute(
            "INSERT INTO pilot.principal_audit (sid, revision, previous_role, role, previous_enabled, enabled) "
            "VALUES (%s, %s, %s, %s, %s, %s)",
            (sid, expected_revision + 1, previous["role"], role, previous["enabled"], enabled),
        )


def create_synthetic_instance(
    owner_conninfo: str,
    *,
    bootstrap_token: UUID,
    instance_id: UUID,
    administrator_sid: str,
    runtime_password: str,
    stockroom_sid: str | None = None,
) -> RuntimeDatabase:
    """Create a new database on an explicitly enrolled disposable cluster.

    This is not a runtime startup action. The expected bootstrap token must have
    been set by the local cluster owner. Existing databases are never migrated.
    Failure retains the new resources for inspection rather than guessing which
    role/database can be deleted. No operational connection variable is read.
    """
    if stockroom_sid is not None and (
        not valid_sid(stockroom_sid) or not valid_sid(administrator_sid) or stockroom_sid == administrator_sid
    ):
        raise InstanceMismatch("The synthetic stockroom needs two distinct Windows identities")
    target = conninfo_to_dict(owner_conninfo)
    if (
        set(target) - {"host", "port", "dbname", "user", "password", "connect_timeout", "sslmode"}
        or target.get("host") != "127.0.0.1"
        or not target.get("port", "").isdigit()
        or target.get("dbname") != "postgres"
        or not isinstance(bootstrap_token, UUID)
        or not isinstance(instance_id, UUID)
        or len(runtime_password) < 32
    ):
        raise InstanceMismatch("Explicit local synthetic bootstrap required")
    name = f"pcmrp_pilot_{instance_id.hex}"
    role = f"pilot_runtime_{instance_id.hex}"
    schema_owner = f"pilot_owner_{instance_id.hex}"
    with psycopg.connect(owner_conninfo, hostaddr="127.0.0.1", options="", autocommit=True, connect_timeout=5) as owner:
        observed = owner.execute("SELECT current_setting('pcmrp.synthetic_bootstrap', true)").fetchone()[0]
        if observed != str(bootstrap_token):
            raise InstanceMismatch("Cluster is not enrolled for this synthetic bootstrap")
        # Reject default PUBLIC access on this isolated cluster. Revocation only
        # from the runtime role would still leave PUBLIC CONNECT/TEMP privileges.
        for database in owner.execute("SELECT datname FROM pg_database WHERE datallowconn").fetchall():
            owner.execute(
                sql.SQL("REVOKE CONNECT, TEMPORARY ON DATABASE {} FROM PUBLIC").format(sql.Identifier(database[0]))
            )
        owner.execute(
            sql.SQL("CREATE ROLE {} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS").format(
                sql.Identifier(schema_owner)
            )
        )
        owner.execute(
            sql.SQL("CREATE DATABASE {} OWNER {} TEMPLATE template0").format(
                sql.Identifier(name), sql.Identifier(schema_owner)
            )
        )
        owner.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(name)))
        owner.execute(
            sql.SQL(
                "CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD {}"
            ).format(sql.Identifier(role), sql.Literal(runtime_password))
        )
        owner.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(sql.Identifier(name), sql.Identifier(role)))
    with psycopg.connect(make_conninfo(owner_conninfo, dbname=name), hostaddr="127.0.0.1", options="") as owner:
        owner.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(schema_owner)))
        owner.execute("SELECT pg_advisory_xact_lock(170, 1)")
        owner.execute(_MIGRATION.read_text(encoding="utf-8"))
        owner.execute("INSERT INTO pilot.instance VALUES (true, %s, true, 1, %s)", (instance_id, migration_digest()))
        owner.execute("INSERT INTO pilot.principals (sid, role) VALUES (%s, 'Administrator')", (administrator_sid,))
        if stockroom_sid is not None:
            prepare_area_schema(owner, instance_id)
            owner.execute("INSERT INTO pilot.principals (sid, role) VALUES (%s, 'Operator')", (stockroom_sid,))
            owner.execute(
                "INSERT INTO pilot.area_trial VALUES (true, 'PILOT-STOCK-1/v1', %s, %s, 0)",
                (administrator_sid, stockroom_sid),
            )
        owner.execute("INSERT INTO pilot.state VALUES (true, 0, 1, 15)")
        owner.execute("INSERT INTO pilot.versions VALUES (1, 15, 0)")
        owner.execute(sql.SQL("GRANT USAGE ON SCHEMA pilot TO {}").format(sql.Identifier(role)))
        owner.execute(sql.SQL("GRANT SELECT ON ALL TABLES IN SCHEMA pilot TO {}").format(sql.Identifier(role)))
        owner.execute(
            sql.SQL("GRANT UPDATE (days, revision, cursor) ON pilot.state TO {}").format(sql.Identifier(role))
        )
        owner.execute(
            sql.SQL("GRANT UPDATE (latest_clock, clock_failed) ON pilot.replay_guard TO {}").format(
                sql.Identifier(role)
            )
        )
        owner.execute(sql.SQL("GRANT DELETE ON pilot.assertions TO {}").format(sql.Identifier(role)))
        owner.execute(sql.SQL("GRANT UPDATE ON pilot.report_guard TO {}").format(sql.Identifier(role)))
        owner.execute(
            sql.SQL("GRANT UPDATE (state, state_revision, attempt_id, boot_id, error) ON pilot.reports TO {}").format(
                sql.Identifier(role)
            )
        )
        owner.execute(
            sql.SQL(
                "GRANT INSERT ON pilot.reports, pilot.report_history, pilot.report_artifacts, pilot.report_retries TO {}"
            ).format(sql.Identifier(role))
        )
        owner.execute(
            sql.SQL(
                "GRANT INSERT ON pilot.commands, pilot.versions, pilot.audit, pilot.events, pilot.assertions TO {}"
            ).format(sql.Identifier(role))
        )
    return RuntimeDatabase(
        instance_id, make_conninfo(owner_conninfo, dbname=name, user=role, password=runtime_password)
    )
