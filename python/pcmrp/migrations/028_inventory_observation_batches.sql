-- Observation intent must survive source-cache publication and process failure.
CREATE TABLE IF NOT EXISTS inventory_observation_batches (
    batch_id TEXT PRIMARY KEY,
    origin_id TEXT NOT NULL,
    replica_id TEXT NOT NULL,
    prior_publication_id TEXT,
    snapshot_time TEXT NOT NULL,
    changes_json TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','applied','abandoned')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TEXT,
    acknowledged_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_observation_batches_pending
    ON inventory_observation_batches(origin_id,state,created_at);
