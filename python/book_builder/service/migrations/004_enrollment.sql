-- New service enrollment, never adopted from a pilot or legacy database.
CREATE TABLE companion_service.enrollment (
    singleton boolean PRIMARY KEY CHECK (singleton),
    instance_id uuid NOT NULL,
    source_instance_id uuid NOT NULL,
    schema_version integer NOT NULL CHECK (schema_version = 4),
    schema_sha256 text NOT NULL CHECK (schema_sha256 ~ '^[a-f0-9]{64}$'),
    baseline_source_id text NOT NULL CHECK (length(baseline_source_id) BETWEEN 1 AND 128),
    baseline_capture_sha256 text NOT NULL CHECK (baseline_capture_sha256 ~ '^[a-f0-9]{64}$'),
    baseline_policy_sha256 text NOT NULL CHECK (baseline_policy_sha256 ~ '^[a-f0-9]{64}$'),
    baseline_payload_sha256 bytea NOT NULL CHECK (octet_length(baseline_payload_sha256) = 32),
    enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE companion_service.state ALTER COLUMN policy_revision SET NOT NULL;
