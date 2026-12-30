-- Migration 017: shared inventory state + manual adjustment history

CREATE TABLE IF NOT EXISTS inventory_state (
    part_number     TEXT PRIMARY KEY,
    stores_qty      REAL NOT NULL DEFAULT 0,
    paint_qty       REAL NOT NULL DEFAULT 0,
    on_order_qty    REAL NOT NULL DEFAULT 0,
    updated_by      TEXT DEFAULT '',
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_inventory_state_updated ON inventory_state(updated_at);

CREATE TABLE IF NOT EXISTS inventory_adjustment_history (
    history_id      TEXT PRIMARY KEY,
    type            TEXT NOT NULL,
    part_number     TEXT NOT NULL,
    actor           TEXT NOT NULL,
    reason_code     TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    before_state    TEXT NOT NULL,
    after_state     TEXT NOT NULL,
    field_name      TEXT,
    location        TEXT,
    correlation_id  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_iah_part ON inventory_adjustment_history(part_number);
CREATE INDEX IF NOT EXISTS idx_iah_created ON inventory_adjustment_history(created_at);

CREATE OR REPLACE FUNCTION notify_inventory_state_change() RETURNS TRIGGER AS $$
DECLARE
    payload JSONB;
    key_value TEXT;
BEGIN
    IF TG_OP = 'DELETE' THEN
        key_value := OLD.part_number;
    ELSE
        key_value := NEW.part_number;
    END IF;

    payload := jsonb_build_object(
        'op', lower(TG_OP),
        'table', TG_TABLE_NAME,
        'key', key_value
    );

    PERFORM pg_notify('inventory_state_changed', payload::TEXT);

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_inventory_state_notify ON inventory_state;
CREATE TRIGGER trg_inventory_state_notify
    AFTER INSERT OR UPDATE OR DELETE ON inventory_state
    FOR EACH ROW EXECUTE FUNCTION notify_inventory_state_change();
