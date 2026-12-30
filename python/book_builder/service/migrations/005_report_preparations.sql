-- Retained typed Report work. Runtime never applies DDL.
ALTER TABLE companion_service.enrollment DROP CONSTRAINT enrollment_schema_version_check;
ALTER TABLE companion_service.enrollment ADD CHECK (schema_version IN (4,5));

-- Administrator-only exact-command receipt; runtime has no write grant.
CREATE TABLE companion_service.schema_changes (
    command_id uuid PRIMARY KEY,
    previous_version integer NOT NULL UNIQUE CHECK (previous_version = 4),
    next_version integer NOT NULL CHECK (next_version = 5),
    previous_sha256 text NOT NULL CHECK (previous_sha256 ~ '^[a-f0-9]{64}$'),
    next_sha256 text NOT NULL CHECK (next_sha256 ~ '^[a-f0-9]{64}$'),
    applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Document work serializes here, independently of the Inventory commit lock.
CREATE TABLE companion_service.report_execution_guard (
    singleton boolean PRIMARY KEY CHECK (singleton)
);
INSERT INTO companion_service.report_execution_guard VALUES (true);

CREATE TABLE companion_service.report_jobs (
    job_id uuid PRIMARY KEY,
    operation text NOT NULL CHECK (operation IN ('table','prepare','generate')),
    actor_sid text NOT NULL REFERENCES companion_service.principals,
    command_id uuid NOT NULL,
    generation_id text NOT NULL REFERENCES companion_service.source_generations,
    policy_revision bigint NOT NULL REFERENCES companion_service.policy_versions,
    business_date date NOT NULL,
    related_preparation_id uuid REFERENCES companion_service.report_jobs,
    request bytea NOT NULL CHECK (octet_length(request) BETWEEN 1 AND 2097152),
    request_sha256 bytea NOT NULL CHECK (octet_length(request_sha256) = 32 AND request_sha256 = sha256(request)),
    state text NOT NULL CHECK (state IN ('queued','running','completed','failed','uncertain','cancelled')),
    state_revision bigint NOT NULL CHECK (state_revision > 0),
    attempt_id uuid,
    boot_id uuid,
    deadline timestamptz,
    result bytea CHECK (octet_length(result) BETWEEN 1 AND 16777216),
    result_sha256 bytea CHECK (octet_length(result_sha256) = 32 AND result_sha256 = sha256(result)),
    error text CHECK (error IN ('worker_lost','deadline_exceeded','preparation_failed','invalid_result','cleanup_unverified',
        'no_units','stale_table','invalid_rows','table_failed','table_limit','generation_failed',
        'preparation_unavailable','warnings_changed','source_now_stale','artifact_limit')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (actor_sid,command_id),
    CHECK ((operation='generate') = (related_preparation_id IS NOT NULL)),
    CHECK ((attempt_id IS NULL AND boot_id IS NULL AND deadline IS NULL)
        OR (attempt_id IS NOT NULL AND boot_id IS NOT NULL AND deadline IS NOT NULL)),
    CHECK ((result IS NULL) = (result_sha256 IS NULL)),
    CHECK (state <> 'completed' OR result IS NOT NULL),
    CHECK (state NOT IN ('running','completed','uncertain') OR attempt_id IS NOT NULL)
);
CREATE INDEX report_jobs_queue ON companion_service.report_jobs (created_at,job_id)
    WHERE state IN ('queued','running','uncertain');
CREATE UNIQUE INDEX report_jobs_one_active ON companion_service.report_jobs ((true))
    WHERE state IN ('running','uncertain');

CREATE TABLE companion_service.report_job_history (
    job_id uuid NOT NULL REFERENCES companion_service.report_jobs,
    state_revision bigint NOT NULL,
    state text NOT NULL,
    attempt_id uuid,
    boot_id uuid,
    error text,
    result_sha256 bytea,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (job_id,state_revision)
);
