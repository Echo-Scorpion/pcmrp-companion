-- Match the existing SQLite schedule-v3 generation tracking contract.
-- Leave historical orders unknown; do not infer generation or print history.
ALTER TABLE schedule_orders ADD COLUMN IF NOT EXISTS book_generated_at TEXT;
ALTER TABLE schedule_orders ADD COLUMN IF NOT EXISTS mrp_generated_at TEXT;
