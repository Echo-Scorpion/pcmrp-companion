-- Phase 3: Dollar tolerances and snapshot freeze support.

-- Add dollar tolerance to per-class configs (nullable = not configured).
ALTER TABLE cycle_count_configs ADD COLUMN IF NOT EXISTS tolerance_dollar REAL;

-- Store dollar variance per line for reporting.
ALTER TABLE cycle_count_lines ADD COLUMN IF NOT EXISTS variance_dollar REAL;

-- Freeze snapshot qty at count creation (baseline for variance).
ALTER TABLE cycle_count_lines ADD COLUMN IF NOT EXISTS snapshot_qty REAL;
