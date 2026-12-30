-- Migration 019: keep PostgreSQL schedule imports aligned with the legacy
-- SQLite production-board model (top-level aerial orders only).

INSERT INTO schedule_config (key, value)
VALUES ('schedule_import_mode', 'legacy_aerial_only')
ON CONFLICT (key) DO NOTHING;

-- Break self-references before pruning non-aerial rows.
UPDATE schedule_orders
SET parent_order_id = NULL
WHERE COALESCE(order_type, 'aerial') <> 'aerial';

-- Remove dependent rows for non-aerial schedule orders that were created by
-- the expanded importer so PostgreSQL mirrors the old SQLite schedule layout.
DELETE FROM status_history
WHERE order_id IN (
    SELECT id FROM schedule_orders WHERE COALESCE(order_type, 'aerial') <> 'aerial'
);

DELETE FROM location_transfers
WHERE order_id IN (
    SELECT id FROM schedule_orders WHERE COALESCE(order_type, 'aerial') <> 'aerial'
);

DELETE FROM schedule_dependencies
WHERE predecessor_id IN (
    SELECT t.id
    FROM schedule_tasks t
    JOIN schedule_orders o ON o.id = t.order_id
    WHERE COALESCE(o.order_type, 'aerial') <> 'aerial'
)
OR successor_id IN (
    SELECT t.id
    FROM schedule_tasks t
    JOIN schedule_orders o ON o.id = t.order_id
    WHERE COALESCE(o.order_type, 'aerial') <> 'aerial'
);

DELETE FROM schedule_task_lead_overrides
WHERE task_id IN (
    SELECT t.id
    FROM schedule_tasks t
    JOIN schedule_orders o ON o.id = t.order_id
    WHERE COALESCE(o.order_type, 'aerial') <> 'aerial'
);

DELETE FROM schedule_tasks
WHERE order_id IN (
    SELECT id FROM schedule_orders WHERE COALESCE(order_type, 'aerial') <> 'aerial'
);

DELETE FROM schedule_order_items
WHERE order_id IN (
    SELECT id FROM schedule_orders WHERE COALESCE(order_type, 'aerial') <> 'aerial'
);

DELETE FROM schedule_orders
WHERE COALESCE(order_type, 'aerial') <> 'aerial';
