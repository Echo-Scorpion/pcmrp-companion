"""Connection admission for the separately enrolled service database."""

import os
from dataclasses import dataclass, field
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from uuid import UUID

import psycopg

from book_builder.database_leases import DatabaseLeases
from book_builder.postgres_runtime import RESTRICTED_RUNTIME_SQL, connection_options, local_target_matches

from .policy_rows import VERIFIED_ROW_KEY
from .store import StoreConflict

MIGRATIONS = (
    "001_source.sql",
    "002_policy.sql",
    "003_assertions.sql",
    "004_enrollment.sql",
    "005_report_preparations.sql",
)
SCHEMA_VERSION = 5


class EnrollmentMismatch(StoreConflict):
    """The target is not this separately enrolled service. Never adopt it."""


@lru_cache(maxsize=2)
def _migration_paths(names: tuple[str, ...]):
    directory = Path(__file__).with_name("migrations")
    return tuple(directory / name for name in names)


def migration_files():
    # A legacy enrollment must execute exactly its selected migrations.
    return _migration_paths(MIGRATIONS)


def _read_migration(path):
    # Reopen and read through EOF on every checkout. Reuse the path names,
    # never timestamps or content. Avoid a size/position query per file.
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0))
    try:
        chunks = []
        while chunk := os.read(descriptor, 16384):
            chunks.append(chunk)
        return b"".join(chunks)
    finally:
        os.close(descriptor)


def schema_digest(version=None, *, migration_contents=None):
    version = SCHEMA_VERSION if version is None else version
    if type(version) is not int or version not in (4, 5) or version > len(MIGRATIONS):
        raise ValueError("Unsupported enrolled schema version")
    paths = migration_files()
    contents = tuple(_read_migration(path) for path in paths) if migration_contents is None else migration_contents
    if (
        not isinstance(contents, tuple)
        or len(contents) != len(paths)
        or any(type(value) is not bytes for value in contents)
    ):
        raise ValueError("Complete immutable migration contents required")
    return sha256(
        b"".join(
            path.name.encode() + b"\0" + content + b"\0"
            for path, content in zip(paths[:version], contents[:version], strict=True)
        )
    ).hexdigest()


@dataclass
class _VerifiedBaseline:
    # A single immutable pair is safe to replace between simultaneous checkouts.
    receipt: tuple[str | None, bytes | None] = (None, None)


@dataclass(frozen=True)
class ServiceRuntimeDatabase:
    instance_id: UUID
    source_instance: UUID
    conninfo: str = field(repr=False)
    _baseline: _VerifiedBaseline = field(default_factory=_VerifiedBaseline, init=False, compare=False, repr=False)

    def connection_options(self):
        if (
            not isinstance(self.instance_id, UUID)
            or not self.instance_id.int
            or not isinstance(self.source_instance, UUID)
            or not self.source_instance.int
            or not local_target_matches(
                self.conninfo,
                database=f"pcmrp_service_{self.instance_id.hex}",
                user=f"service_runtime_{self.instance_id.hex}",
            )
        ):
            raise EnrollmentMismatch("Runtime target differs from its enrolled service database and role")
        return connection_options()

    def validate_connection(self, connection):
        # Package I/O must finish before the first query opens a transaction.
        # A slow protected-file read must not consume the SQL idle timeout.
        expected_digest = schema_digest()
        # The entire eligibility check is one SELECT with one statement
        # snapshot. Avoid a separate BEGIN and COMMIT on every checkout.
        # Callers still own explicit transactions for reservations and writes.
        connection.autocommit = True
        try:
            self.check_enrollment(connection, version=SCHEMA_VERSION, digest=expected_digest, runtime=True)
        finally:
            connection.autocommit = False

    def check_enrollment(self, connection, *, version, digest, runtime=False):
        """Read-only identity/baseline check shared with explicit maintenance.

        Runtime admission always supplies the current pinned version/digest.
        This check never changes a schema or grants a runtime connection.
        """
        # Never cache the enrollment or rights. Reuse only the computed hash
        # of the exact baseline row. Maintenance always checks the full bytes.
        receipt = self._baseline.receipt if runtime else (None, None)
        rights = RESTRICTED_RUNTIME_SQL if runtime else "SELECT TRUE"
        row = connection.execute(
            f"SELECT ({rights}) AS restricted,e.instance_id,e.source_instance_id,e.schema_version,e.schema_sha256,"
            "e.baseline_policy_sha256,b.sha256,e.baseline_payload_sha256,b.row_key,"
            "CASE WHEN b.row_key=%s THEN %s::bytea ELSE sha256(convert_to(b.payload::text,'UTF8')) END AS payload_hash,"
            "s.instance_id AS state_instance,s.source_instance_id AS state_source "
            "FROM companion_service.enrollment e JOIN companion_service.state s ON s.singleton=e.singleton "
            f"CROSS JOIN (SELECT p.sha256,p.payload,{VERIFIED_ROW_KEY} AS row_key "
            "FROM companion_service.policy_versions p WHERE p.revision=1) b WHERE e.singleton",
            receipt,
        ).fetchone()
        if runtime and (not row or row["restricted"] is not True):
            raise EnrollmentMismatch("Service runtime has unexpected elevated rights")
        if (
            not row
            or row["instance_id"] != self.instance_id
            or row["state_instance"] != self.instance_id
            or row["source_instance_id"] != self.source_instance
            or row["state_source"] != self.source_instance
            or row["schema_version"] != version
            or row["schema_sha256"] != digest
            or row["baseline_policy_sha256"] != row["sha256"]
            or row["baseline_payload_sha256"] != row["payload_hash"]
        ):
            raise EnrollmentMismatch("Service enrollment, baseline or schema differs")
        if runtime and row["row_key"] is not None:
            self._baseline.receipt = row["row_key"], bytes(row["payload_hash"])

    def connect(self):
        connection = psycopg.connect(self.conninfo, **self.connection_options())
        try:
            self.validate_connection(connection)
            return connection
        except BaseException:
            connection.close()
            raise

    def pooled(self):
        return DatabaseLeases(self)
