-- Migration 008: Drawing file rename queue (E10-S12)
--
-- Provides a PostgreSQL-backed queue for coordinating concurrent
-- rename operations with file-level locking.

CREATE TABLE IF NOT EXISTS rename_queue (
    id              SERIAL PRIMARY KEY,
    user_id         UUID REFERENCES users(id),
    status          TEXT NOT NULL DEFAULT 'pending',     -- pending, running, completed, failed
    operations      JSONB NOT NULL DEFAULT '[]',         -- [{from, to, type}]
    result          JSONB,                                -- {succeeded, failed, errors}
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at      TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ
);

-- Index for active jobs lookup
CREATE INDEX IF NOT EXISTS idx_rename_queue_status
    ON rename_queue (status) WHERE status IN ('pending', 'running');

-- Trigger for NOTIFY on rename_queue changes
DROP TRIGGER IF EXISTS trg_rename_queue_notify ON rename_queue;
CREATE TRIGGER trg_rename_queue_notify
    AFTER INSERT OR UPDATE ON rename_queue
    FOR EACH ROW EXECUTE FUNCTION notify_change('rename_queue_changed');
