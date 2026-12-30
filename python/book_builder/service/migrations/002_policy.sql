-- Explicit new-service migration; enrollment supplies the selected baseline.
-- No built-in defaults, local history, principal or initial revision is seeded.
CREATE TABLE companion_service.principals (
    sid text PRIMARY KEY,
    role text NOT NULL CHECK (role IN ('Administrator','Operator')),
    enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE companion_service.policy_versions (
    revision bigint PRIMARY KEY CHECK (revision > 0),
    cursor bigint NOT NULL UNIQUE CHECK (cursor >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$')
);
ALTER TABLE companion_service.state ADD COLUMN policy_revision bigint
    REFERENCES companion_service.policy_versions;

ALTER TABLE companion_service.events DROP CONSTRAINT events_kind_check;
ALTER TABLE companion_service.events ALTER COLUMN generation_id DROP NOT NULL;
ALTER TABLE companion_service.events ADD COLUMN policy_revision bigint
    REFERENCES companion_service.policy_versions;
ALTER TABLE companion_service.events ADD CHECK (
    (kind = 'source_published' AND generation_id IS NOT NULL AND policy_revision IS NULL)
    OR (kind = 'policy_changed' AND generation_id IS NULL AND policy_revision IS NOT NULL)
);

CREATE TABLE companion_service.policy_commands (
    actor_sid text NOT NULL,
    command_id uuid NOT NULL,
    operation text NOT NULL,
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
    status text NOT NULL CHECK (status IN ('applied','stale_revision','invalid_change')),
    revision bigint NOT NULL REFERENCES companion_service.policy_versions,
    cursor bigint NOT NULL CHECK (cursor >= 0),
    reason text,
    PRIMARY KEY (actor_sid,command_id)
);
CREATE TABLE companion_service.policy_audit (
    actor_sid text NOT NULL,
    command_id uuid NOT NULL,
    assertion_id uuid NOT NULL,
    role text NOT NULL CHECK (role = 'Administrator'),
    operation text NOT NULL,
    request jsonb NOT NULL,
    before_revision bigint NOT NULL REFERENCES companion_service.policy_versions,
    after_revision bigint NOT NULL REFERENCES companion_service.policy_versions,
    outcome text NOT NULL CHECK (outcome IN ('applied','stale_revision','invalid_change')),
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (actor_sid,command_id),
    FOREIGN KEY (actor_sid,command_id) REFERENCES companion_service.policy_commands
        DEFERRABLE INITIALLY DEFERRED
);
