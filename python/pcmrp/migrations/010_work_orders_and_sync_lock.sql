-- Migration 010: Work order tables, morning queue completions, sync lock, NOTIFY triggers

-- Work Order Tables

CREATE TABLE work_order_bundles (
    bundle_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    created_by TEXT DEFAULT ''
);

CREATE TABLE work_order_items (
    work_order_id TEXT PRIMARY KEY,
    order_ref TEXT,
    aerial_id TEXT,
    unit_part_number TEXT,
    demand_part_number TEXT,
    book_run_id TEXT,
    description TEXT DEFAULT '',
    source_type TEXT DEFAULT 'manual',
    qty_requested INTEGER DEFAULT 1,
    qty_queued INTEGER DEFAULT 1,
    qty_printed INTEGER DEFAULT 0,
    handoff_status TEXT DEFAULT 'queued',
    bundle_id TEXT REFERENCES work_order_bundles(bundle_id),
    sort_order INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE work_order_audit (
    id SERIAL PRIMARY KEY,
    correlation_id TEXT,
    operation TEXT NOT NULL,
    actor TEXT DEFAULT '',
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    work_order_id TEXT,
    bundle_id TEXT,
    before_state TEXT,
    after_state TEXT
);

CREATE TABLE work_order_print_jobs (
    job_id TEXT PRIMARY KEY,
    printer_name TEXT,
    staple_enabled BOOLEAN DEFAULT FALSE,
    status TEXT DEFAULT 'submitted',
    work_order_ids JSONB,
    correlation_id TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_work_order_items_bundle ON work_order_items(bundle_id);
CREATE INDEX idx_work_order_items_source ON work_order_items(source_type, handoff_status, sort_order);

-- Morning Queue Completions

CREATE TABLE morning_queue_completions (
    item_id TEXT NOT NULL,
    role TEXT NOT NULL,
    completed BOOLEAN DEFAULT TRUE,
    completed_at TIMESTAMPTZ,
    actor TEXT DEFAULT '',
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (item_id, role)
);

-- Sync Lock

-- locked_by is TEXT (not UUID FK) to allow sentinel values like "system:scheduler"
CREATE TABLE sync_lock (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    locked_by TEXT,
    locked_at TIMESTAMPTZ,
    lock_type TEXT DEFAULT 'push_overrides'
);
INSERT INTO sync_lock (id) VALUES (1);

-- NOTIFY Triggers

CREATE OR REPLACE FUNCTION notify_work_orders_changed() RETURNS trigger AS $$
BEGIN PERFORM pg_notify('work_orders_changed', ''); RETURN NULL; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER work_orders_changed_trigger
    AFTER INSERT OR UPDATE OR DELETE ON work_order_items
    FOR EACH STATEMENT EXECUTE FUNCTION notify_work_orders_changed();

CREATE OR REPLACE FUNCTION notify_morning_queue_changed() RETURNS trigger AS $$
BEGIN PERFORM pg_notify('morning_queue_changed', ''); RETURN NULL; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER morning_queue_changed_trigger
    AFTER INSERT OR UPDATE OR DELETE ON morning_queue_completions
    FOR EACH STATEMENT EXECUTE FUNCTION notify_morning_queue_changed();
