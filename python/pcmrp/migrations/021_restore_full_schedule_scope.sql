-- Migration 021: restore the full Postgres schedule import scope.
--
-- The temporary legacy_aerial_only mode trimmed schedule child rows and
-- prevented PostgreSQL from matching the local SQLite schedule structure.
-- Keep future PostgreSQL auto-populates on the normal all-order-types path.

INSERT INTO schedule_config (key, value)
VALUES ('schedule_import_mode', 'all_order_types')
ON CONFLICT (key) DO UPDATE
SET value = EXCLUDED.value,
    updated_at = NOW();
