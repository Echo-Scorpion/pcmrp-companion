"""Owner-installed segmented originals. Keep the original enrollment and inline bytes intact."""

from hashlib import sha256

from psycopg import sql

from .controlled_schema import CONTROLLED_DIGEST
from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.controlled_media_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$'),
    staging_bytes bigint NOT NULL DEFAULT 274877906944 CHECK (staging_bytes > 0)
);
CREATE TABLE companion_service.controlled_streams (
    stream_id uuid PRIMARY KEY,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    upload_id uuid NOT NULL,
    file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[a-f0-9]{64}$'),
    byte_length bigint NOT NULL CHECK (byte_length BETWEEN 1 AND 9007199254740991),
    media_type text NOT NULL CHECK (length(media_type) BETWEEN 1 AND 100),
    UNIQUE(actor_sid,upload_id),
    UNIQUE(stream_id,file_sha256),
    UNIQUE(stream_id,byte_length)
);
CREATE TABLE companion_service.controlled_parts (
    stream_id uuid NOT NULL,
    byte_length bigint NOT NULL,
    position bigint NOT NULL CHECK (position>=0 AND position%184320=0 AND position<byte_length),
    content bytea NOT NULL CHECK (octet_length(content)=least(184320,byte_length-position)),
    checksum bytea GENERATED ALWAYS AS (sha256(content)) STORED,
    received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    pages smallint CHECK (pages BETWEEN 1 AND 64),
    CHECK ((pages IS NOT NULL)=(position+octet_length(content)=byte_length)),
    PRIMARY KEY(stream_id,position),
    FOREIGN KEY(stream_id,byte_length)
      REFERENCES companion_service.controlled_streams(stream_id,byte_length) ON DELETE CASCADE
);
ALTER TABLE companion_service.controlled_files
    ALTER COLUMN content DROP NOT NULL,
    ADD COLUMN stream_id uuid UNIQUE,
    ADD CONSTRAINT controlled_exact_storage CHECK ((stream_id IS NULL)<>(content IS NULL)),
    ADD CONSTRAINT controlled_retained_stream FOREIGN KEY(stream_id,sha256)
      REFERENCES companion_service.controlled_streams(stream_id,file_sha256) ON DELETE RESTRICT;
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()


def has_media(connection):
    row = connection.execute("SELECT to_regclass('companion_service.controlled_media_schema') AS name").fetchone()
    return (row["name"] if isinstance(row, dict) else row[0]) is not None


def install_media(connection, runtime_role):
    if has_media(connection):
        return False
    if not connection.execute(
        "SELECT 1 FROM companion_service.controlled_schema WHERE singleton AND sql_sha256=%s", (CONTROLLED_DIGEST,)
    ).fetchone():
        raise EnrollmentMismatch("Unknown controlled document schema")
    connection.execute(_SQL)
    connection.execute(
        "INSERT INTO companion_service.controlled_media_schema(singleton,sql_sha256) VALUES(true,%s)", (_DIGEST,)
    )
    for statement in (
        "GRANT SELECT ON companion_service.controlled_media_schema TO {}",
        "GRANT SELECT,INSERT,DELETE ON companion_service.controlled_streams TO {}",
        "GRANT SELECT,INSERT ON companion_service.controlled_parts TO {}",
    ):
        connection.execute(sql.SQL(statement).format(sql.Identifier(runtime_role)))
    return True


def verify_media(connection):
    if not has_media(connection):
        return
    receipt = connection.execute(
        "SELECT sql_sha256 FROM companion_service.controlled_media_schema WHERE singleton"
    ).fetchone()
    rights = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_table_privilege(t,'INSERT')=(name<>'media_schema') AND "
        "has_any_column_privilege(t,'INSERT')=(name<>'media_schema') AND "
        "has_table_privilege(t,'DELETE')=(name='streams') AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'TRUNCATE')) AS valid "
        "FROM (SELECT name, ('companion_service.controlled_' || name)::regclass AS t "
        "FROM unnest(%s::text[]) AS name) AS required",
        (["media_schema", "streams", "parts"],),
    ).fetchone()
    guards = connection.execute(
        "SELECT count(*) AS total FROM pg_catalog.pg_constraint "
        "WHERE conrelid='companion_service.controlled_files'::regclass AND convalidated "
        "AND (conname='controlled_exact_storage' AND contype='c' "
        "OR conname='controlled_retained_stream' AND contype='f' AND confdeltype='r')"
    ).fetchone()
    if not receipt or receipt["sql_sha256"] != _DIGEST or not rights["valid"] or guards["total"] != 2:
        raise EnrollmentMismatch("Document stream schema or permissions differ")
