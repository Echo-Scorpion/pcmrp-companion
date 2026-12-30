CREATE SCHEMA pilot;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

CREATE TABLE pilot.instance (
    singleton boolean PRIMARY KEY CHECK (singleton),
    instance_id uuid NOT NULL,
    synthetic boolean NOT NULL CHECK (synthetic),
    schema_version integer NOT NULL CHECK (schema_version = 1),
    migration_sha256 text NOT NULL
);

CREATE TABLE pilot.principals (
    sid text PRIMARY KEY,
    role text NOT NULL CHECK (role IN ('Administrator', 'Operator')),
    enabled boolean NOT NULL DEFAULT true,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0)
);

CREATE TABLE pilot.principal_audit (
    sid text NOT NULL REFERENCES pilot.principals(sid),
    revision bigint NOT NULL,
    previous_role text NOT NULL,
    role text NOT NULL,
    previous_enabled boolean NOT NULL,
    enabled boolean NOT NULL,
    database_actor text NOT NULL DEFAULT session_user,
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (sid, revision)
);

-- Every mutation takes this lock first and holds it through commit. A sequence
-- cannot establish event commit order, and does not roll back its allocation.
CREATE TABLE pilot.state (
    singleton boolean PRIMARY KEY CHECK (singleton),
    cursor bigint NOT NULL CHECK (cursor >= 0),
    revision bigint NOT NULL CHECK (revision > 0),
    days integer NOT NULL CHECK (days BETWEEN 0 AND 3650)
);

CREATE TABLE pilot.commands (
    actor_sid text NOT NULL REFERENCES pilot.principals(sid),
    operation text NOT NULL CHECK (operation = 'change_default'),
    command_id uuid NOT NULL,
    fingerprint text NOT NULL,
    outcome jsonb NOT NULL,
    PRIMARY KEY (actor_sid, operation, command_id)
);

-- Admission is committed before dispatch and is independent of command retry.
CREATE TABLE pilot.assertions (
    issuer text NOT NULL,
    assertion_id uuid NOT NULL,
    expires_at bigint NOT NULL,
    PRIMARY KEY (issuer, assertion_id)
);

CREATE TABLE pilot.replay_guard (
    singleton boolean PRIMARY KEY CHECK (singleton),
    latest_clock double precision NOT NULL CHECK (latest_clock >= 0),
    clock_failed boolean NOT NULL
);
INSERT INTO pilot.replay_guard VALUES (true, 0, false);

CREATE TABLE pilot.versions (
    revision bigint PRIMARY KEY CHECK (revision > 0),
    days integer NOT NULL CHECK (days BETWEEN 0 AND 3650),
    cursor bigint NOT NULL UNIQUE CHECK (cursor >= 0)
);

CREATE TABLE pilot.report_guard (singleton boolean PRIMARY KEY CHECK (singleton));
INSERT INTO pilot.report_guard VALUES (true);

CREATE TABLE pilot.reports (
    report_id uuid PRIMARY KEY,
    actor_sid text NOT NULL REFERENCES pilot.principals(sid),
    command_id uuid NOT NULL,
    policy_revision bigint NOT NULL REFERENCES pilot.versions(revision),
    capture jsonb NOT NULL,
    capture_sha256 text NOT NULL,
    state text NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'failed', 'uncertain')),
    state_revision bigint NOT NULL CHECK (state_revision > 0),
    attempt_id uuid,
    boot_id uuid,
    error text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (actor_sid, command_id)
);

CREATE TABLE pilot.report_history (
    report_id uuid NOT NULL REFERENCES pilot.reports(report_id),
    state_revision bigint NOT NULL,
    state text NOT NULL,
    attempt_id uuid,
    error text,
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (report_id, state_revision)
);

CREATE TABLE pilot.report_retries (
    actor_sid text NOT NULL REFERENCES pilot.principals(sid),
    command_id uuid NOT NULL,
    report_id uuid NOT NULL REFERENCES pilot.reports(report_id),
    expected_revision bigint NOT NULL CHECK (expected_revision > 0),
    outcome jsonb NOT NULL,
    PRIMARY KEY (actor_sid, command_id)
);

-- Small synthetic PDFs are part of this database's consistent backup. The
-- external artifact identifier is logical; callers never supply a file path.
CREATE TABLE pilot.report_artifacts (
    report_id uuid PRIMARY KEY REFERENCES pilot.reports(report_id),
    attempt_id uuid NOT NULL,
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 1048576),
    sha256 text NOT NULL,
    size integer NOT NULL CHECK (size = octet_length(content)),
    pages integer NOT NULL CHECK (pages BETWEEN 1 AND 4)
);

CREATE TABLE pilot.events (
    cursor bigint PRIMARY KEY CHECK (cursor > 0),
    revision bigint NOT NULL UNIQUE REFERENCES pilot.versions(revision),
    kind text NOT NULL CHECK (kind = 'classification_default_changed')
);

CREATE TABLE pilot.audit (
    actor_sid text NOT NULL,
    command_id uuid NOT NULL,
    assertion_id uuid NOT NULL,
    role text NOT NULL CHECK (role = 'Administrator'),
    old_revision bigint NOT NULL REFERENCES pilot.versions(revision),
    new_revision bigint NOT NULL REFERENCES pilot.versions(revision),
    old_days integer NOT NULL,
    new_days integer NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('applied', 'stale_revision')),
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (actor_sid, command_id)
);
