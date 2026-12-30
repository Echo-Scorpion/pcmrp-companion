-- Migration 020: clean up legacy aerial-only schedule databases where
-- historical SQLite->PostgreSQL copies inserted synthetic SONO:PARTNO rows
-- before order_type existed in PostgreSQL. Those rows were later backfilled
-- to order_type='aerial' by default, so prune them by key shape as well.

-- Break parent links that point at rows about to be removed.
UPDATE schedule_orders
SET parent_order_id = NULL
WHERE EXISTS (
    SELECT 1
    FROM schedule_config
    WHERE key = 'schedule_import_mode'
      AND value = 'legacy_aerial_only'
)
AND parent_order_id IN (
    SELECT id
    FROM schedule_orders
    WHERE position(':' in aerial_id) > 0
);

DELETE FROM status_history
WHERE EXISTS (
    SELECT 1
    FROM schedule_config
    WHERE key = 'schedule_import_mode'
      AND value = 'legacy_aerial_only'
)
AND order_id IN (
    SELECT id
    FROM schedule_orders
    WHERE position(':' in aerial_id) > 0
);

DELETE FROM location_transfers
WHERE EXISTS (
    SELECT 1
    FROM schedule_config
    WHERE key = 'schedule_import_mode'
      AND value = 'legacy_aerial_only'
)
AND order_id IN (
    SELECT id
    FROM schedule_orders
    WHERE position(':' in aerial_id) > 0
);

DELETE FROM schedule_dependencies
WHERE EXISTS (
    SELECT 1
    FROM schedule_config
    WHERE key = 'schedule_import_mode'
      AND value = 'legacy_aerial_only'
)
AND (
predecessor_id IN (
    SELECT t.id
    FROM schedule_tasks t
    JOIN schedule_orders o ON o.id = t.order_id
    WHERE position(':' in o.aerial_id) > 0
)
OR successor_id IN (
    SELECT t.id
    FROM schedule_tasks t
    JOIN schedule_orders o ON o.id = t.order_id
    WHERE position(':' in o.aerial_id) > 0
));

DELETE FROM schedule_task_lead_overrides
WHERE EXISTS (
    SELECT 1
    FROM schedule_config
    WHERE key = 'schedule_import_mode'
      AND value = 'legacy_aerial_only'
)
AND task_id IN (
    SELECT t.id
    FROM schedule_tasks t
    JOIN schedule_orders o ON o.id = t.order_id
    WHERE position(':' in o.aerial_id) > 0
);

DELETE FROM schedule_tasks
WHERE EXISTS (
    SELECT 1
    FROM schedule_config
    WHERE key = 'schedule_import_mode'
      AND value = 'legacy_aerial_only'
)
AND order_id IN (
    SELECT id
    FROM schedule_orders
    WHERE position(':' in aerial_id) > 0
);

DELETE FROM schedule_order_items
WHERE EXISTS (
    SELECT 1
    FROM schedule_config
    WHERE key = 'schedule_import_mode'
      AND value = 'legacy_aerial_only'
)
AND order_id IN (
    SELECT id
    FROM schedule_orders
    WHERE position(':' in aerial_id) > 0
);

DELETE FROM schedule_orders
WHERE EXISTS (
    SELECT 1
    FROM schedule_config
    WHERE key = 'schedule_import_mode'
      AND value = 'legacy_aerial_only'
)
AND position(':' in aerial_id) > 0;
