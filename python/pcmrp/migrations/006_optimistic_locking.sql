-- Migration 006: Optimistic locking (E12-S1)
--
-- Adds version column to schedule_orders and overrides tables.
-- All updates must check version to prevent concurrent write conflicts.

ALTER TABLE schedule_orders
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE overrides
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
