"""Owner-installed private queue. Only temporary proof ciphertext is stored with a job."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SQL = """
CREATE TABLE companion_service.private_mail_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), digest text NOT NULL
);
CREATE TABLE companion_service.private_mail_jobs (
    delivery_id uuid PRIMARY KEY,
    sid text NOT NULL REFERENCES companion_service.principals,
    purpose text NOT NULL CHECK (purpose IN ('invite','verify','replace','remove','task')),
    route bytea NOT NULL CHECK (octet_length(route)=32),
    profile_revision bigint NOT NULL CHECK (profile_revision>0),
    access_revision bigint NOT NULL CHECK (access_revision>0),
    challenge_id uuid,
    sealed bytea CHECK (octet_length(sealed) BETWEEN 1 AND 4096),
    expires_at timestamptz NOT NULL,
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 4),
    due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    started_at timestamptz,
    state text NOT NULL DEFAULT 'queued' CHECK (state IN
        ('queued','attempting','accepted','discarded','rejected','uncertain')),
    CHECK ((purpose IN ('verify','replace','remove'))=(challenge_id IS NOT NULL)),
    CHECK ((challenge_id IS NOT NULL AND state IN ('queued','attempting'))=(sealed IS NOT NULL))
);
CREATE INDEX private_mail_ready ON companion_service.private_mail_jobs (due_at) WHERE state='queued';
CREATE INDEX private_mail_active ON companion_service.private_mail_jobs (started_at) WHERE state='attempting';
"""
DIGEST = sha256(SQL.encode()).hexdigest()
EDITABLE = ("state", "attempts", "due_at", "sealed", "started_at")


def install_private_mail(connection, runtime_role):
    row = connection.execute(
        "SELECT num_nonnulls(to_regclass('companion_service.private_mail_schema'),"
        "to_regclass('companion_service.private_mail_jobs')) AS objects"
    ).fetchone()
    existing = row["objects"] if isinstance(row, dict) else row[0]
    if existing:
        if existing != 2:
            raise EnrollmentMismatch("Incomplete private delivery schema")
        receipt = connection.execute(
            "SELECT count(*)=1 AND bool_and(to_jsonb(m)->'singleton'='true'::jsonb AND to_jsonb(m)->>'digest'=%s) "
            "AS valid FROM companion_service.private_mail_schema m",
            (DIGEST,),
        ).fetchone()
        if not (receipt["valid"] if isinstance(receipt, dict) else receipt[0]):
            raise EnrollmentMismatch("Private delivery schema receipt missing or changed")
        return False
    connection.execute(SQL)
    connection.execute("INSERT INTO companion_service.private_mail_schema VALUES (true,%s)", (DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.private_mail_schema TO {}").format(role))
    connection.execute(
        sql.SQL("GRANT SELECT,INSERT,UPDATE ({}) ON companion_service.private_mail_jobs TO {}").format(
            sql.SQL(",").join(map(sql.Identifier, EDITABLE)), role
        )
    )
    return True


def verify_private_mail(connection):
    row = connection.execute(
        "SELECT digest,has_table_privilege('companion_service.private_mail_jobs','SELECT') "
        "AND has_table_privilege('companion_service.private_mail_jobs','INSERT') "
        "AND NOT has_table_privilege('companion_service.private_mail_jobs','DELETE,TRUNCATE') "
        "AND NOT has_any_column_privilege('companion_service.private_mail_schema','UPDATE,INSERT') "
        "AND NOT has_table_privilege('companion_service.private_mail_schema','DELETE,TRUNCATE') "
        "AND (SELECT bool_and(has_column_privilege(attrelid,attnum,'UPDATE')=(attname::text=ANY(%s::text[]))) "
        "FROM pg_attribute WHERE attrelid='companion_service.private_mail_jobs'::regclass "
        "AND attnum>0 AND NOT attisdropped) AS valid FROM companion_service.private_mail_schema WHERE singleton",
        (list(EDITABLE),),
    ).fetchone()
    if not row or row["digest"] != DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Private delivery schema or runtime permissions differ")
