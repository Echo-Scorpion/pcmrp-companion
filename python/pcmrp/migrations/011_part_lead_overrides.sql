CREATE TABLE IF NOT EXISTS part_lead_overrides (
    part_number TEXT PRIMARY KEY,
    lead_days   REAL NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
