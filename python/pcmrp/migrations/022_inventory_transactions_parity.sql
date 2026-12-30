-- Migration 022: add shared inventory transaction ledger for Postgres parity

CREATE TABLE IF NOT EXISTS inventory_transactions (
    id              SERIAL PRIMARY KEY,
    part_number     TEXT NOT NULL,
    qty_change      REAL NOT NULL,
    location        TEXT DEFAULT 'STORES',
    source_type     TEXT NOT NULL,
    source_task_id  INTEGER REFERENCES schedule_tasks(id) ON DELETE SET NULL,
    order_id        INTEGER REFERENCES schedule_orders(id) ON DELETE SET NULL,
    actor           TEXT,
    notes           TEXT DEFAULT '',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    synced_to_pcmrp BOOLEAN DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_inv_txn_part ON inventory_transactions(part_number);
CREATE INDEX IF NOT EXISTS idx_inv_txn_sync ON inventory_transactions(synced_to_pcmrp, created_at);
CREATE INDEX IF NOT EXISTS idx_inv_txn_task ON inventory_transactions(source_task_id);
