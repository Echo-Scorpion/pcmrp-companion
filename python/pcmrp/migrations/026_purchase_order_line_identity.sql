-- Migration 026: purchase-order parity and durable PCMRP line identity

CREATE TABLE IF NOT EXISTS purchase_orders (
    id                  BIGSERIAL PRIMARY KEY,
    po_number           TEXT NOT NULL,
    source_line_id      TEXT,
    supplier            TEXT NOT NULL,
    part_number         TEXT NOT NULL,
    qty_ordered         DOUBLE PRECISION NOT NULL,
    qty_received        DOUBLE PRECISION DEFAULT 0,
    unit_price          DOUBLE PRECISION DEFAULT 0,
    expected_date       TEXT,
    actual_date         TEXT,
    status              TEXT DEFAULT 'draft',
    blanket_po_id       BIGINT,
    order_id            BIGINT REFERENCES schedule_orders(id) ON DELETE SET NULL,
    notes               TEXT DEFAULT '',
    created_at          TIMESTAMPTZ DEFAULT NOW(),
    updated_at          TIMESTAMPTZ DEFAULT NOW(),
    synced_from_pcmrp   BOOLEAN DEFAULT FALSE
);

ALTER TABLE purchase_orders
    ADD COLUMN IF NOT EXISTS source_line_id TEXT;
ALTER TABLE purchase_orders
    DROP CONSTRAINT IF EXISTS purchase_orders_po_number_part_number_key;

CREATE INDEX IF NOT EXISTS idx_po_part ON purchase_orders(part_number);
CREATE INDEX IF NOT EXISTS idx_po_status ON purchase_orders(status);
CREATE INDEX IF NOT EXISTS idx_po_blanket ON purchase_orders(blanket_po_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_po_local_identity
    ON purchase_orders(po_number, part_number)
    WHERE source_line_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_po_source_identity
    ON purchase_orders(po_number, source_line_id)
    WHERE source_line_id IS NOT NULL;
