-- Migration 018: bring PostgreSQL schedule schema to SQLite parity

ALTER TABLE schedule_orders
    ADD COLUMN IF NOT EXISTS order_type TEXT DEFAULT 'aerial';

ALTER TABLE schedule_orders
    ADD COLUMN IF NOT EXISTS parent_order_id INTEGER;

ALTER TABLE schedule_orders
    ADD COLUMN IF NOT EXISTS hold_reason TEXT;

ALTER TABLE schedule_orders
    ADD COLUMN IF NOT EXISTS rework_days INTEGER DEFAULT 0;

ALTER TABLE schedule_tasks
    ADD COLUMN IF NOT EXISTS qty_required REAL DEFAULT 1;

ALTER TABLE schedule_tasks
    ADD COLUMN IF NOT EXISTS qty_completed REAL DEFAULT 0;

CREATE TABLE IF NOT EXISTS schedule_config (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO schedule_config (key, value)
VALUES
    ('max_wip', '12'),
    ('release_window_days', '7'),
    ('purchasing_horizon_weeks', '4'),
    ('release_queue_engine', 'v2'),
    ('purchase_queue_engine', 'v2'),
    ('auto_generate_tasks', 'true'),
    ('refresh_interval_seconds', '60'),
    ('paint_default_lead_days', '5'),
    ('powdercoat_default_lead_days', '7'),
    ('plating_default_lead_days', '10')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS internal_due_dates (
    sales_order TEXT PRIMARY KEY,
    due_date    TEXT NOT NULL,
    source      TEXT NOT NULL DEFAULT 'auto',
    notes       TEXT DEFAULT '',
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_internal_due_dates_due_date
    ON internal_due_dates(due_date);

CREATE OR REPLACE VIEW schedule_tasks_v AS
SELECT t.id, t.order_id, t.part_number, t.name,
       COALESCE(NULLIF(o.ticket_type, ''), t.type) AS type,
       t.resource_id, t.start_date, t.end_date, t.duration,
       t.progress, t.status, t.sort_order, t.created_at,
       t.qty_required, t.qty_completed
FROM schedule_tasks t
LEFT JOIN overrides o ON t.part_number = o.part_number;
