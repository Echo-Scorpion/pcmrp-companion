-- Explicit new-service enrollment only. Never run by a runtime constructor or
-- against the selected legacy Companion store. Grants belong to installation.
CREATE SCHEMA companion_service;

-- Shared commit-order lock for subsequent service mutations/events as well.
CREATE TABLE companion_service.state (
    singleton boolean PRIMARY KEY CHECK (singleton),
    instance_id uuid NOT NULL,
    source_instance_id uuid NOT NULL,
    cursor bigint NOT NULL DEFAULT 0 CHECK (cursor >= 0),
    active_generation text
);

CREATE TABLE companion_service.source_generations (
    generation_id text PRIMARY KEY CHECK (generation_id ~ '^[a-f0-9]{64}$'),
    storage_key uuid NOT NULL UNIQUE,
    capture_id text NOT NULL UNIQUE CHECK (capture_id ~ '^[a-f0-9]{32}$'),
    snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
    receipt_sha256 text NOT NULL CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
    captured_at text NOT NULL,
    prior_generation text REFERENCES companion_service.source_generations,
    cursor bigint NOT NULL UNIQUE CHECK (cursor > 0),
    observation_count integer NOT NULL CHECK (observation_count >= 0),
    published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE companion_service.state ADD FOREIGN KEY (active_generation)
    REFERENCES companion_service.source_generations;

CREATE TABLE companion_service.source_observations (
    generation_id text NOT NULL REFERENCES companion_service.source_generations,
    part_number text NOT NULL,
    field text NOT NULL CHECK (field IN ('onhand','onorder','avail','area2qty')),
    old_value double precision NOT NULL,
    new_value double precision NOT NULL,
    delta double precision NOT NULL,
    PRIMARY KEY (generation_id, part_number, field)
);

CREATE TABLE companion_service.events (
    cursor bigint PRIMARY KEY CHECK (cursor > 0),
    kind text NOT NULL CHECK (kind = 'source_published'),
    generation_id text NOT NULL REFERENCES companion_service.source_generations
);
