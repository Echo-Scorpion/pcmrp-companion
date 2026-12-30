"""Owner-installed work domain settings, expiring mailbox proofs and access requests."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SQL = """
CREATE TABLE companion_service.entry_policy (
    revision bigint PRIMARY KEY CHECK(revision>0),
    domains text[] NOT NULL CHECK(cardinality(domains)<=32),
    manager text REFERENCES companion_service.principals,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK((revision=1)=(manager IS NULL))
);
INSERT INTO companion_service.entry_policy(revision,domains) VALUES (1,'{}');
CREATE TABLE companion_service.entry_cases (
    request_id uuid PRIMARY KEY,
    kind text NOT NULL CHECK(kind IN ('join','activate','recover')),
    address text CHECK(length(address) BETWEEN 3 AND 254),
    display_name text CHECK(length(display_name) BETWEEN 1 AND 128),
    policy bigint NOT NULL REFERENCES companion_service.entry_policy,
    identity_revision bigint NOT NULL,
    route bytea NOT NULL CHECK(octet_length(route)=32),
    manager_sid text REFERENCES companion_service.principals,
    manager_revision bigint,
    approval jsonb,
    by_request boolean NOT NULL DEFAULT false,
    sid text REFERENCES companion_service.principals,
    access_revision bigint,
    profile_revision bigint,
    credential_stamp bytea,
    digest bytea CHECK(octet_length(digest)=32),
    attempts smallint NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
    status text NOT NULL DEFAULT 'challenge' CHECK(status IN ('challenge','waiting','done','cancelled')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    verified_at timestamptz,
    CHECK(kind<>'join' OR sid IS NULL),
    CHECK(kind<>'recover' OR sid IS NOT NULL),
    CHECK((kind='activate')=(manager_sid IS NOT NULL AND manager_revision IS NOT NULL)),
    CHECK((kind='activate' AND status='challenge')=(approval IS NOT NULL)),
    CHECK(NOT by_request OR kind='activate'),
    CHECK((status='challenge')=(digest IS NOT NULL)),
    CHECK((status IN ('challenge','waiting'))=(address IS NOT NULL)),
    CHECK(status<>'waiting' OR kind='join')
);
CREATE UNIQUE INDEX current_entry_case ON companion_service.entry_cases(kind,lower(address)) WHERE address IS NOT NULL;
CREATE UNIQUE INDEX current_invitation_name ON companion_service.entry_cases(lower(approval->>'username'))
    WHERE approval IS NOT NULL;
CREATE INDEX pending_entry_cases ON companion_service.entry_cases(status,expires_at) WHERE address IS NOT NULL;
CREATE TABLE companion_service.entry_limits (
    destination bytea NOT NULL CHECK(octet_length(destination)=32),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX active_entry_limits ON companion_service.entry_limits(created_at);
CREATE TABLE companion_service.entry_commands (
    actor_sid text NOT NULL REFERENCES companion_service.principals,
    command_id uuid NOT NULL, assertion_id uuid NOT NULL,
    fingerprint bytea NOT NULL CHECK(octet_length(fingerprint)=32),
    request_id uuid, sid text REFERENCES companion_service.principals,
    outcome text NOT NULL CHECK(outcome IN ('configured','invited','declined','withdrawn','stale_request',
        'duplicate_username','unavailable','stale_policy','taken')),
    revision bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(actor_sid,command_id)
);
CREATE TABLE companion_service.entry_letters (
    delivery_id uuid PRIMARY KEY,
    request_id uuid NOT NULL REFERENCES companion_service.entry_cases,
    route bytea NOT NULL CHECK(octet_length(route)=32),
    notification boolean NOT NULL,
    sealed bytea CHECK(octet_length(sealed) BETWEEN 1 AND 4096),
    expires_at timestamptz NOT NULL,
    attempts smallint NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 4),
    due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    started_at timestamptz,
    state text NOT NULL DEFAULT 'queued' CHECK(state IN
        ('queued','attempting','accepted','discarded','rejected','uncertain')),
    CHECK((NOT notification AND state IN ('queued','attempting'))=(sealed IS NOT NULL))
);
CREATE INDEX entry_outbound_ready ON companion_service.entry_letters(due_at) WHERE state='queued';
CREATE TABLE companion_service.entry_schema (
    singleton boolean PRIMARY KEY CHECK(singleton), digest text NOT NULL
);
"""
DIGEST = sha256(SQL.encode()).hexdigest()
_COLUMNS = {
    "entry_policy": (),
    "entry_cases": (
        "sid",
        "approval",
        "address",
        "display_name",
        "status",
        "attempts",
        "digest",
        "expires_at",
        "verified_at",
    ),
    "entry_commands": (),
    "entry_letters": ("state", "attempts", "due_at", "sealed", "started_at"),
    "entry_limits": (),
}
_TABLES = ["entry_schema", *_COLUMNS]


def install_entry(db, role_name):
    names = ["companion_service." + name for name in _TABLES]
    count = db.execute("SELECT count(to_regclass(n)) AS total FROM unnest(%s::text[]) n", (names,)).fetchone()
    existing = count["total"] if isinstance(count, dict) else count[0]
    if existing:
        if existing != len(names):
            raise EnrollmentMismatch("Incomplete invitation and recovery schema")
        _receipt(db)
        return False
    db.execute(SQL)
    db.execute("INSERT INTO companion_service.entry_schema VALUES (true,%s)", (DIGEST,))
    role = sql.Identifier(role_name)
    db.execute(sql.SQL("GRANT SELECT ON companion_service.entry_schema TO {}").format(role))
    for name, columns in _COLUMNS.items():
        table = sql.Identifier("companion_service", name)
        db.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(table, role))
        if columns:
            db.execute(
                sql.SQL("GRANT UPDATE ({}) ON {} TO {}").format(
                    sql.SQL(",").join(map(sql.Identifier, columns)), table, role
                )
            )
    db.execute(sql.SQL("GRANT DELETE ON companion_service.entry_limits TO {}").format(role))
    return True


def _receipt(db):
    row = db.execute("SELECT digest FROM companion_service.entry_schema WHERE singleton").fetchone()
    if not row or (row["digest"] if isinstance(row, dict) else row[0]) != DIGEST:
        raise EnrollmentMismatch("Invitation and recovery schema receipt differs")


def verify_entry(db):
    _receipt(db)
    for name in _TABLES:
        row = db.execute(
            "SELECT bool_and(has_table_privilege(attrelid,'SELECT') AND "
            "has_table_privilege(attrelid,'INSERT')=%s AND has_table_privilege(attrelid,'DELETE')=%s "
            "AND NOT has_table_privilege(attrelid,'TRUNCATE') AND "
            "has_column_privilege(attrelid,attnum,'UPDATE')=(attname::text=ANY(%s::text[]))) AS valid "
            "FROM pg_attribute WHERE attrelid=%s::regclass AND attnum>0 AND NOT attisdropped",
            (name != "entry_schema", name == "entry_limits", list(_COLUMNS.get(name, ())), "companion_service." + name),
        ).fetchone()
        if not row or not (row["valid"] if isinstance(row, dict) else row[0]):
            raise EnrollmentMismatch("Invitation and recovery permissions differ")
