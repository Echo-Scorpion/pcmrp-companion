-- Phase 5: Snapshot freeze, event triggers, audit log, schedule support.

ALTER TABLE cycle_count_lines ADD COLUMN IF NOT EXISTS assigned_counter TEXT;
ALTER TABLE cycle_counts ADD COLUMN IF NOT EXISTS trigger_type TEXT;

CREATE TABLE IF NOT EXISTS cycle_count_audit_log (
    id SERIAL PRIMARY KEY,
    count_id INT NOT NULL,
    line_id INT NOT NULL,
    part_number TEXT NOT NULL,
    field_written TEXT NOT NULL,
    old_value REAL,
    new_value REAL,
    written_at TIMESTAMPTZ DEFAULT NOW()
);
