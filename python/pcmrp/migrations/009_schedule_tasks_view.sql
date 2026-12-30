-- Migration 009: Create schedule_tasks_v VIEW for resolved part types
-- The view joins schedule_tasks with overrides so that all read queries
-- return the override ticket_type when one exists, falling back to the
-- stored task type otherwise.

CREATE OR REPLACE VIEW schedule_tasks_v AS
SELECT t.id, t.order_id, t.part_number, t.name,
       COALESCE(NULLIF(o.ticket_type, ''), t.type) AS type,
       t.resource_id, t.start_date, t.end_date, t.duration,
       t.progress, t.status, t.sort_order, t.created_at
FROM schedule_tasks t
LEFT JOIN overrides o ON t.part_number = o.part_number;
