-- Migration 004: Add BOM explosion guard columns to aerial_tracking (E10-S10)
--
-- Adds generated_by (UUID reference to users) and generated_at (TIMESTAMPTZ)
-- so we can detect concurrent book generation within a 60-second window.

ALTER TABLE aerial_tracking
    ADD COLUMN IF NOT EXISTS generated_by UUID REFERENCES users(id),
    ADD COLUMN IF NOT EXISTS generated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_aerial_tracking_generated
    ON aerial_tracking (generated_at)
    WHERE generated_at IS NOT NULL;
