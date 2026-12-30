"""Private, additive storage for managed originals, approvals and operation evidence."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

CONTROLLED_SQL = """
CREATE TABLE companion_service.controlled_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL
);

-- Incomplete uploads are private to the uploader and disposable. Only verified
-- originals enter controlled_files. No caller supplies a path, URL or filename.
CREATE TABLE companion_service.controlled_chunks (
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    upload_id uuid NOT NULL,
    file_sha256 text NOT NULL,
    byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 8388608),
    media_type text NOT NULL CHECK (media_type IN ('application/pdf','image/png','image/jpeg')),
    position integer NOT NULL CHECK (position >= 0 AND position % 184320 = 0 AND position < byte_length),
    content bytea NOT NULL CHECK (octet_length(content) = least(184320,byte_length-position)),
    received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (actor_sid,upload_id,position)
);
CREATE INDEX controlled_cleanup ON companion_service.controlled_chunks(received_at);

CREATE TABLE companion_service.controlled_files (
    sha256 text PRIMARY KEY CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 8388608),
    CHECK (encode(sha256(content),'hex')=sha256)
);
CREATE TABLE companion_service.controlled_publications (
    system_id text NOT NULL CHECK (system_id IN ('documents','forms')),
    code text NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    label text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('drawing','sop','checklist','form')),
    title text NOT NULL,
    scope jsonb NOT NULL,
    definition jsonb NOT NULL,
    file_sha256 text REFERENCES companion_service.controlled_files(sha256),
    reason text NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_name text,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (system_id,code,revision),
    UNIQUE (system_id,code,label),
    CHECK ((system_id='forms') = (kind='form')),
    CHECK ((system_id='forms') = (file_sha256 IS NULL))
);
CREATE INDEX controlled_publication_scope ON companion_service.controlled_publications USING gin(scope);
CREATE TABLE companion_service.controlled_withdrawals (
    system_id text NOT NULL,
    code text NOT NULL,
    revision bigint NOT NULL,
    reason text NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_name text,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (system_id,code,revision),
    FOREIGN KEY (system_id,code,revision) REFERENCES companion_service.controlled_publications
);
CREATE TABLE companion_service.controlled_links (
    link_id uuid PRIMARY KEY,
    system_id text NOT NULL,
    code text NOT NULL,
    revision bigint NOT NULL,
    scope jsonb NOT NULL,
    note text NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_name text,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (system_id,code,revision) REFERENCES companion_service.controlled_publications
);
CREATE INDEX controlled_link_version ON companion_service.controlled_links(system_id,code,revision);
CREATE INDEX controlled_link_scope ON companion_service.controlled_links USING gin(scope);
CREATE TABLE companion_service.controlled_entries (
    link_id uuid NOT NULL REFERENCES companion_service.controlled_links,
    version bigint NOT NULL CHECK (version > 0),
    stage text NOT NULL CHECK (stage IN ('draft','complete','correct')),
    answers jsonb NOT NULL,
    exceptions text[] NOT NULL,
    note text NOT NULL,
    reason text NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_name text,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (link_id,version),
    CHECK ((stage='correct') = (length(reason)>0))
);
CREATE TABLE companion_service.controlled_commands (
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL,
    request_sha256 text NOT NULL,
    receipt jsonb NOT NULL,
    PRIMARY KEY (actor_sid,command_id)
);
"""
CONTROLLED_DIGEST = sha256(CONTROLLED_SQL.encode()).hexdigest()
APPEND_ONLY = ("files", "publications", "withdrawals", "links", "entries", "commands")

# Keep the original enrollment receipt stable. The optional extension expands
# only the MIME check on *temporary* staging data. All previous originals,
# publication rows, owner-only schema rights and runtime grants stay intact.
_WORD_FORMAT = """
ALTER TABLE companion_service.controlled_chunks
  DROP CONSTRAINT controlled_chunks_media_type_check,
  ADD CONSTRAINT controlled_chunks_with_word CHECK (
    media_type IN ('application/pdf','image/png','image/jpeg',
                   'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  )
"""


def has_word_intake(connection):
    return (
        connection.execute(
            "SELECT 1 FROM pg_catalog.pg_constraint "
            "WHERE conrelid='companion_service.controlled_chunks'::regclass "
            "AND conname='controlled_chunks_with_word' AND contype='c' AND convalidated"
        ).fetchone()
        is not None
    )


def install_word_intake(connection):
    if has_word_intake(connection):
        return False
    receipt = connection.execute(
        "SELECT 1 FROM companion_service.controlled_schema WHERE singleton AND sql_sha256=%s", (CONTROLLED_DIGEST,)
    ).fetchone()
    if not receipt:
        raise EnrollmentMismatch("Unknown controlled document schema")
    connection.execute(_WORD_FORMAT)
    return True


def create_controlled_extension(connection, runtime_role):
    connection.execute(CONTROLLED_SQL)
    connection.execute("INSERT INTO companion_service.controlled_schema VALUES (true,%s)", (CONTROLLED_DIGEST,))
    install_word_intake(connection)
    for suffix in (*APPEND_ONLY, "chunks", "schema"):
        rights = "SELECT" if suffix == "schema" else "SELECT, INSERT"
        if suffix == "chunks":
            rights += ", DELETE"
        connection.execute(
            sql.SQL("GRANT {} ON companion_service.{} TO {}").format(
                sql.SQL(rights), sql.Identifier("controlled_" + suffix), sql.Identifier(runtime_role)
            )
        )


def verify_controlled_extension(connection):
    receipt = connection.execute(
        "SELECT sql_sha256 FROM companion_service.controlled_schema WHERE singleton"
    ).fetchone()
    valid = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_table_privilege(t,'INSERT')=(name<>'schema') AND "
        "has_any_column_privilege(t,'INSERT')=(name<>'schema') AND "
        "has_table_privilege(t,'DELETE')=(name='chunks') AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'TRUNCATE')) AS valid "
        "FROM (SELECT name, ('companion_service.controlled_' || name)::regclass AS t "
        "FROM unnest(%s::text[]) AS name) AS required",
        ([*APPEND_ONLY, "chunks", "schema"],),
    ).fetchone()
    if not receipt or receipt["sql_sha256"] != CONTROLLED_DIGEST or not valid["valid"]:
        raise EnrollmentMismatch("Controlled document schema or runtime permissions differ")
