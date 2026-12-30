-- Migration 003: Add tables that exist in SQLite but were missed in 001
--
-- Tables added:
--   sync_log            - FoxPro sync tracking
--   inventory_changes   - Inventory change history
--   mrp_snapshots       - MRP delta tracking
--   status_history      - Order status revert audit trail
--   sessions            - Session history (local only in SQLite, shared in PG)

-- ============================================================
-- sync_log
-- ============================================================
CREATE TABLE IF NOT EXISTS sync_log (
    id              SERIAL PRIMARY KEY,
    timestamp       TEXT NOT NULL,
    records_synced  INTEGER DEFAULT 0,
    success         BOOLEAN DEFAULT TRUE,
    message         TEXT DEFAULT ''
);

-- ============================================================
-- inventory_changes
-- ============================================================
CREATE TABLE IF NOT EXISTS inventory_changes (
    id              SERIAL PRIMARY KEY,
    part_number     TEXT NOT NULL,
    field           TEXT NOT NULL,
    old_value       REAL NOT NULL,
    new_value       REAL NOT NULL,
    delta           REAL NOT NULL,
    snapshot_time   TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_inv_changes_pn ON inventory_changes(part_number);
CREATE INDEX IF NOT EXISTS idx_inv_changes_time ON inventory_changes(snapshot_time);

-- ============================================================
-- mrp_snapshots
-- ============================================================
CREATE TABLE IF NOT EXISTS mrp_snapshots (
    id              SERIAL PRIMARY KEY,
    aerial_id       TEXT NOT NULL,
    snapshot_at     TIMESTAMPTZ DEFAULT NOW(),
    data            JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mrp_snap_aerial ON mrp_snapshots(aerial_id);

-- ============================================================
-- status_history
-- ============================================================
CREATE TABLE IF NOT EXISTS status_history (
    id              SERIAL PRIMARY KEY,
    order_id        INTEGER NOT NULL REFERENCES schedule_orders(id),
    from_status     TEXT NOT NULL,
    to_status       TEXT NOT NULL,
    reason          TEXT DEFAULT '',
    reverted_by     TEXT DEFAULT '',
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_status_history_order ON status_history(order_id, created_at);
