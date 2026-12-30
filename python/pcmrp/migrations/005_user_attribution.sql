-- Migration 005: User attribution on mutations (E11-S5)
--
-- Adds updated_by UUID column to key tables and migrates override_history.user_id
-- from TEXT 'system' to UUID. Maps 'system' to well-known UUID 00000000-...

-- Add updated_by to schedule_orders
ALTER TABLE schedule_orders
    ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES users(id);

-- Add updated_by to overrides
ALTER TABLE overrides
    ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES users(id);

-- Add default_module to users (for E11-S3)
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS default_module TEXT DEFAULT 'last_used';

-- Add is_active to users if missing (for E11-S1)
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;

-- Migrate override_history.user_id from TEXT to UUID
-- Step 1: Add new UUID column
ALTER TABLE override_history
    ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES users(id);

-- Step 2: Map 'system' to well-known UUID
UPDATE override_history
SET updated_by = '00000000-0000-0000-0000-000000000000'::uuid
WHERE user_id = 'system' AND updated_by IS NULL;

-- Note: user_id TEXT column kept for backward compatibility during transition.
-- Future cleanup can drop it once all code uses updated_by.
