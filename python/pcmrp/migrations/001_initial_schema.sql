-- Migration 001: Initial PostgreSQL schema
-- Ports all shared tables from overrides.db (SQLite) to PostgreSQL.
--
-- Isolation: READ COMMITTED (PostgreSQL default). All queries in this schema
-- assume READ COMMITTED. No SERIALIZABLE transactions are required.
--
-- Server requirement: max_connections >= 30
--   Breakdown: 3 users x max_size=3 pool (9) + 3 LISTEN threads (3)
--              + pgAdmin/backup (5) + headroom (13)

-- ============================================================
-- schema_migrations (self-tracking)
-- ============================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
    version     INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- overrides
-- ============================================================
CREATE TABLE IF NOT EXISTS overrides (
    part_number     TEXT PRIMARY KEY,
    ticket_type     TEXT,
    has_print       BOOLEAN,
    print_file      TEXT,
    locate          TEXT,
    notes           TEXT,
    is_raw_material BOOLEAN,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- shared_config (split from SQLite config; local_config stays SQLite)
-- ============================================================
CREATE TABLE IF NOT EXISTS shared_config (
    key     TEXT PRIMARY KEY,
    value   TEXT NOT NULL
);

-- ============================================================
-- part_types
-- ============================================================
CREATE TABLE IF NOT EXISTS part_types (
    name                        TEXT PRIMARY KEY,
    color                       TEXT NOT NULL DEFAULT '#9EA7AD',
    description                 TEXT DEFAULT '',
    sort_order                  INTEGER DEFAULT 99,
    is_work_order               BOOLEAN DEFAULT FALSE,
    is_builtin                  BOOLEAN DEFAULT FALSE,
    show_in_mrp                 BOOLEAN DEFAULT TRUE,
    show_in_production_orders   BOOLEAN DEFAULT FALSE,
    show_in_shipout             BOOLEAN DEFAULT FALSE,
    default_lead_time_days      INTEGER DEFAULT 0
);

-- Seed default part types
INSERT INTO part_types (name, color, description, sort_order, is_work_order, is_builtin, show_in_mrp, show_in_production_orders, show_in_shipout, default_lead_time_days)
VALUES
    ('WELD',         '#ED1C23', 'Weldment work orders',      1, TRUE,  TRUE, FALSE, TRUE,  FALSE, 15),
    ('FAB',          '#17AEEB', 'Fabrication work orders',    2, TRUE,  TRUE, FALSE, TRUE,  FALSE, 10),
    ('ASSEMBLY',     '#22C55E', 'Assembly work orders',       3, TRUE,  TRUE, FALSE, TRUE,  FALSE, 5),
    ('SUB_ASSEMBLY', '#A855F7', 'Sub-assembly work orders',   4, TRUE,  TRUE, FALSE, TRUE,  FALSE, 3),
    ('PURCHASED',    '#9EA7AD', 'Purchased parts',            5, FALSE, TRUE, TRUE,  FALSE, FALSE, 14),
    ('RAW_MATERIAL', '#F59E0B', 'Raw material / steel stock', 6, FALSE, TRUE, TRUE,  FALSE, FALSE, 7),
    ('SHIPOUT',      '#EC4899', 'Ship-out items',             7, FALSE, TRUE, TRUE,  FALSE, TRUE,  2),
    ('KIT',          '#17AEEB', 'Kit sales orders',           8, FALSE, TRUE, TRUE,  FALSE, FALSE, 5)
ON CONFLICT (name) DO NOTHING;

-- ============================================================
-- schedule_batches (referenced by schedule_orders)
-- ============================================================
CREATE TABLE IF NOT EXISTS schedule_batches (
    id              SERIAL PRIMARY KEY,
    name            TEXT NOT NULL,
    target_date     TEXT,
    status          TEXT DEFAULT 'open',
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    released_at     TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ
);

-- ============================================================
-- schedule_orders
-- ============================================================
CREATE TABLE IF NOT EXISTS schedule_orders (
    id              SERIAL PRIMARY KEY,
    aerial_id       TEXT NOT NULL UNIQUE,
    sales_order     TEXT,
    model           TEXT NOT NULL,
    description     TEXT,
    ship_date       TEXT,
    mrp_date        TEXT,
    status          TEXT DEFAULT 'planned',
    batch_id        INTEGER REFERENCES schedule_batches(id),
    priority        INTEGER DEFAULT 0,
    notes           TEXT DEFAULT '',
    issued_at       TEXT,
    completed_at    TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_schedule_orders_status ON schedule_orders(status);
CREATE INDEX IF NOT EXISTS idx_schedule_orders_batch ON schedule_orders(batch_id);
CREATE INDEX IF NOT EXISTS idx_schedule_orders_ship ON schedule_orders(ship_date);

-- ============================================================
-- schedule_resources
-- ============================================================
CREATE TABLE IF NOT EXISTS schedule_resources (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL,
    type        TEXT NOT NULL,
    capacity    REAL DEFAULT 1.0,
    color       TEXT
);

-- Seed default resources
INSERT INTO schedule_resources (name, type, capacity, color)
VALUES
    ('Plasma Table', 'machine', 1.0, '#FF3838'),
    ('Weld Bay 1',   'station', 1.0, '#FFB302'),
    ('Weld Bay 2',   'station', 1.0, '#FFB302'),
    ('Fab Bench',    'station', 2.0, '#2DCCFF'),
    ('Assembly Bay', 'station', 1.0, '#22C55E'),
    ('Paint Booth',  'station', 1.0, '#17AEEB'),
    ('QC Station',   'station', 1.0, '#9EA7AD')
ON CONFLICT DO NOTHING;

-- ============================================================
-- schedule_tasks
-- ============================================================
CREATE TABLE IF NOT EXISTS schedule_tasks (
    id              SERIAL PRIMARY KEY,
    order_id        INTEGER NOT NULL REFERENCES schedule_orders(id),
    part_number     TEXT,
    name            TEXT NOT NULL,
    type            TEXT NOT NULL,
    resource_id     INTEGER REFERENCES schedule_resources(id),
    start_date      TEXT,
    end_date        TEXT,
    duration        REAL,
    progress        REAL DEFAULT 0,
    status          TEXT DEFAULT 'pending',
    sort_order      INTEGER DEFAULT 0,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_schedule_tasks_order ON schedule_tasks(order_id);
CREATE INDEX IF NOT EXISTS idx_schedule_tasks_status ON schedule_tasks(status)
    WHERE status IN ('pending', 'in_progress');

-- ============================================================
-- schedule_dependencies
-- ============================================================
CREATE TABLE IF NOT EXISTS schedule_dependencies (
    id              SERIAL PRIMARY KEY,
    predecessor_id  INTEGER NOT NULL REFERENCES schedule_tasks(id),
    successor_id    INTEGER NOT NULL REFERENCES schedule_tasks(id),
    type            TEXT DEFAULT 'FS',
    lag             REAL DEFAULT 0
);

-- ============================================================
-- schedule_order_items
-- ============================================================
CREATE TABLE IF NOT EXISTS schedule_order_items (
    id              SERIAL PRIMARY KEY,
    order_id        INTEGER NOT NULL REFERENCES schedule_orders(id),
    part_number     TEXT NOT NULL,
    description     TEXT DEFAULT '',
    quantity        REAL DEFAULT 1,
    item_type       TEXT DEFAULT 'kit',
    lead_days       REAL DEFAULT 0,
    status          TEXT DEFAULT 'pending',
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(order_id, part_number)
);

CREATE INDEX IF NOT EXISTS idx_order_items_status ON schedule_order_items(status)
    WHERE status = 'pending';

-- ============================================================
-- schedule_task_lead_overrides
-- ============================================================
CREATE TABLE IF NOT EXISTS schedule_task_lead_overrides (
    task_id     INTEGER PRIMARY KEY REFERENCES schedule_tasks(id),
    lead_days   REAL NOT NULL,
    source      TEXT DEFAULT 'manual',
    updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- locations
-- ============================================================
CREATE TABLE IF NOT EXISTS locations (
    code            TEXT PRIMARY KEY,
    display_name    TEXT NOT NULL,
    is_external     BOOLEAN DEFAULT FALSE,
    expected_days   INTEGER DEFAULT 0,
    sort_order      INTEGER DEFAULT 99,
    color           TEXT DEFAULT '#9EA7AD'
);

-- Seed default locations
INSERT INTO locations (code, display_name, is_external, expected_days, sort_order, color)
VALUES
    ('STORES',      'Stores',         FALSE, 0, 1, '#9EA7AD'),
    ('PAINT',       'Paint Shop',     TRUE,  5, 2, '#17AEEB'),
    ('POWDERCOAT',  'Powder Coat',    TRUE,  7, 3, '#A855F7'),
    ('WELD',        'Weld Bay',       FALSE, 0, 4, '#ED1C23'),
    ('FAB',         'Fab Bench',      FALSE, 0, 5, '#FFB302'),
    ('ASSEMBLY',    'Assembly Area',  FALSE, 0, 6, '#22C55E'),
    ('QC',          'QC Station',     FALSE, 0, 7, '#2DCCFF'),
    ('SHIPPING',    'Shipping',       FALSE, 0, 8, '#EC4899')
ON CONFLICT (code) DO NOTHING;

-- ============================================================
-- location_transfers
-- ============================================================
CREATE TABLE IF NOT EXISTS location_transfers (
    id                  SERIAL PRIMARY KEY,
    order_id            INTEGER NOT NULL REFERENCES schedule_orders(id),
    part_number         TEXT NOT NULL,
    from_location       TEXT NOT NULL,
    to_location         TEXT NOT NULL,
    quantity            REAL NOT NULL DEFAULT 1,
    transferred_by      TEXT DEFAULT '',
    notes               TEXT DEFAULT '',
    status              TEXT DEFAULT 'out',
    transferred_at      TIMESTAMPTZ DEFAULT NOW(),
    expected_return_at  TIMESTAMPTZ,
    returned_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_xfer_order ON location_transfers(order_id, status);
CREATE INDEX IF NOT EXISTS idx_xfer_part ON location_transfers(part_number, status);
CREATE INDEX IF NOT EXISTS idx_xfer_location ON location_transfers(to_location, status);
CREATE INDEX IF NOT EXISTS idx_xfer_active ON location_transfers(status)
    WHERE status = 'out';

-- ============================================================
-- aerial_tracking
-- ============================================================
CREATE TABLE IF NOT EXISTS aerial_tracking (
    part_number         TEXT PRIMARY KEY,
    book_generated_at   TIMESTAMPTZ,
    mrp_generated_at    TIMESTAMPTZ
);

-- ============================================================
-- jobs (job queue with FOR UPDATE SKIP LOCKED pattern)
-- ============================================================
CREATE TABLE IF NOT EXISTS jobs (
    id              SERIAL PRIMARY KEY,
    type            TEXT NOT NULL,
    priority        INTEGER DEFAULT 0,
    status          TEXT DEFAULT 'pending',
    data            JSONB NOT NULL,
    result          JSONB,
    retry_count     INTEGER DEFAULT 0,
    max_retries     INTEGER DEFAULT 3,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW(),
    started_at      TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_jobs_queue
    ON jobs (status, priority DESC, created_at ASC)
    WHERE status = 'pending';

-- ============================================================
-- job_transitions
-- ============================================================
CREATE TABLE IF NOT EXISTS job_transitions (
    id          SERIAL PRIMARY KEY,
    job_id      INTEGER NOT NULL REFERENCES jobs(id),
    from_state  TEXT,
    to_state    TEXT NOT NULL,
    metadata    JSONB,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_job_transitions_job ON job_transitions(job_id, created_at);

-- ============================================================
-- override_history (new table for E6-S12 audit trail)
-- ============================================================
CREATE TABLE IF NOT EXISTS override_history (
    id              SERIAL PRIMARY KEY,
    part_number     TEXT NOT NULL,
    old_type        TEXT,
    new_type        TEXT NOT NULL,
    timestamp       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_id         TEXT DEFAULT 'system'
);

CREATE INDEX IF NOT EXISTS idx_override_history_pn ON override_history(part_number);
CREATE INDEX IF NOT EXISTS idx_override_history_time ON override_history(timestamp);

-- ============================================================
-- shortage_checklists
-- ============================================================
CREATE TABLE IF NOT EXISTS shortage_checklists (
    id          SERIAL PRIMARY KEY,
    aerial_ids  TEXT NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shortage_cl_aerials ON shortage_checklists(aerial_ids);

-- ============================================================
-- shortage_checklist_items
-- ============================================================
CREATE TABLE IF NOT EXISTS shortage_checklist_items (
    id              SERIAL PRIMARY KEY,
    checklist_id    INTEGER NOT NULL REFERENCES shortage_checklists(id) ON DELETE CASCADE,
    part_number     TEXT NOT NULL,
    description     TEXT DEFAULT '',
    qty_required    REAL DEFAULT 0,
    on_hand         REAL DEFAULT 0,
    net_needed      REAL DEFAULT 0,
    checked         BOOLEAN DEFAULT FALSE
);

-- ============================================================
-- users (new table for E11-S1 multi-user)
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name    TEXT NOT NULL,
    role            TEXT NOT NULL DEFAULT 'operator',
    print_settings  JSONB DEFAULT '{}',
    preferences     JSONB DEFAULT '{}',
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    last_seen_at    TIMESTAMPTZ
);

-- ============================================================
-- print_log (new table for E12-S4 print auditing)
-- ============================================================
CREATE TABLE IF NOT EXISTS print_log (
    id              SERIAL PRIMARY KEY,
    user_id         UUID REFERENCES users(id),
    document_type   TEXT NOT NULL,
    document_name   TEXT NOT NULL,
    printer_name    TEXT,
    copies          INTEGER DEFAULT 1,
    settings        JSONB DEFAULT '{}',
    status          TEXT DEFAULT 'sent',
    error_message   TEXT,
    printed_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_print_log_user ON print_log(user_id);
CREATE INDEX IF NOT EXISTS idx_print_log_time ON print_log(printed_at);
