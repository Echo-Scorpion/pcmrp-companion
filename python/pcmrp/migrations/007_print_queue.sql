-- Migration 007: Print queue coordination (E12-S4)
--
-- Enhances print_log for queue coordination with row-level locking.
-- Adds aerial_ids array, started_at/completed_at timestamps, and
-- changes status default from 'sent' to 'queued' for new queue entries.

ALTER TABLE print_log
    ADD COLUMN IF NOT EXISTS aerial_ids TEXT[] DEFAULT '{}';

ALTER TABLE print_log
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;

ALTER TABLE print_log
    ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

-- Change status default from 'sent' to 'printing' for queue entries
ALTER TABLE print_log ALTER COLUMN status SET DEFAULT 'printing';

-- Index for queue polling (SELECT FOR UPDATE SKIP LOCKED)
CREATE INDEX IF NOT EXISTS idx_print_log_queue
    ON print_log (status, started_at)
    WHERE status IN ('queued', 'printing');
