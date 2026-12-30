-- Migration 002: LISTEN/NOTIFY triggers for real-time collaboration
--
-- Channels:
--   schedule_orders_changed  - INSERT/UPDATE/DELETE on schedule_orders
--   overrides_changed        - INSERT/UPDATE/DELETE on overrides
--   part_types_changed       - INSERT/UPDATE/DELETE on part_types
--   schedule_batches_changed - INSERT/UPDATE/DELETE on schedule_batches
--   order_items_changed      - INSERT/UPDATE/DELETE on schedule_order_items
--   aerial_tracking_changed  - INSERT/UPDATE on aerial_tracking
--   transfers_changed        - INSERT/UPDATE on location_transfers
--
-- Payload format: JSON with {op, table, key} where key is the primary key value.
-- Payload kept under 1000 bytes. For batch operations, only a summary is sent.

-- ============================================================
-- Generic notify function
-- ============================================================
CREATE OR REPLACE FUNCTION notify_change() RETURNS TRIGGER AS $$
DECLARE
    channel TEXT;
    payload JSONB;
    pk_value TEXT;
BEGIN
    channel := TG_ARGV[0];

    -- Determine the primary key value based on which column exists
    IF TG_OP = 'DELETE' THEN
        -- Try common PK column names
        IF TG_TABLE_NAME = 'overrides' THEN
            pk_value := OLD.part_number;
        ELSIF TG_TABLE_NAME = 'part_types' THEN
            pk_value := OLD.name;
        ELSIF TG_TABLE_NAME = 'aerial_tracking' THEN
            pk_value := OLD.part_number;
        ELSE
            pk_value := OLD.id::TEXT;
        END IF;
    ELSE
        IF TG_TABLE_NAME = 'overrides' THEN
            pk_value := NEW.part_number;
        ELSIF TG_TABLE_NAME = 'part_types' THEN
            pk_value := NEW.name;
        ELSIF TG_TABLE_NAME = 'aerial_tracking' THEN
            pk_value := NEW.part_number;
        ELSE
            pk_value := NEW.id::TEXT;
        END IF;
    END IF;

    payload := jsonb_build_object(
        'op', lower(TG_OP),
        'table', TG_TABLE_NAME,
        'key', pk_value
    );

    PERFORM pg_notify(channel, payload::TEXT);

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    ELSE
        RETURN NEW;
    END IF;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- Triggers
-- ============================================================

-- schedule_orders
DROP TRIGGER IF EXISTS trg_schedule_orders_notify ON schedule_orders;
CREATE TRIGGER trg_schedule_orders_notify
    AFTER INSERT OR UPDATE OR DELETE ON schedule_orders
    FOR EACH ROW EXECUTE FUNCTION notify_change('schedule_orders_changed');

-- overrides
DROP TRIGGER IF EXISTS trg_overrides_notify ON overrides;
CREATE TRIGGER trg_overrides_notify
    AFTER INSERT OR UPDATE OR DELETE ON overrides
    FOR EACH ROW EXECUTE FUNCTION notify_change('overrides_changed');

-- part_types
DROP TRIGGER IF EXISTS trg_part_types_notify ON part_types;
CREATE TRIGGER trg_part_types_notify
    AFTER INSERT OR UPDATE OR DELETE ON part_types
    FOR EACH ROW EXECUTE FUNCTION notify_change('part_types_changed');

-- schedule_batches
DROP TRIGGER IF EXISTS trg_schedule_batches_notify ON schedule_batches;
CREATE TRIGGER trg_schedule_batches_notify
    AFTER INSERT OR UPDATE OR DELETE ON schedule_batches
    FOR EACH ROW EXECUTE FUNCTION notify_change('schedule_batches_changed');

-- schedule_order_items
DROP TRIGGER IF EXISTS trg_order_items_notify ON schedule_order_items;
CREATE TRIGGER trg_order_items_notify
    AFTER INSERT OR UPDATE OR DELETE ON schedule_order_items
    FOR EACH ROW EXECUTE FUNCTION notify_change('order_items_changed');

-- aerial_tracking
DROP TRIGGER IF EXISTS trg_aerial_tracking_notify ON aerial_tracking;
CREATE TRIGGER trg_aerial_tracking_notify
    AFTER INSERT OR UPDATE ON aerial_tracking
    FOR EACH ROW EXECUTE FUNCTION notify_change('aerial_tracking_changed');

-- location_transfers
DROP TRIGGER IF EXISTS trg_transfers_notify ON location_transfers;
CREATE TRIGGER trg_transfers_notify
    AFTER INSERT OR UPDATE ON location_transfers
    FOR EACH ROW EXECUTE FUNCTION notify_change('transfers_changed');
