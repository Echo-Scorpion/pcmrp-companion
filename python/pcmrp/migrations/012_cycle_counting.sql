-- Cycle counting tables for inventory accuracy tracking.

CREATE TABLE IF NOT EXISTS cycle_count_configs (
    abc_class           TEXT PRIMARY KEY,
    tolerance_pct       REAL NOT NULL DEFAULT 2.0,
    count_frequency_days INT NOT NULL DEFAULT 30,
    auto_approve        BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS cycle_counts (
    id          SERIAL PRIMARY KEY,
    count_date  DATE NOT NULL DEFAULT CURRENT_DATE,
    method      TEXT NOT NULL DEFAULT 'blind',
    status      TEXT NOT NULL DEFAULT 'open',
    location    TEXT NOT NULL DEFAULT 'Stores',
    created_by  TEXT NOT NULL,
    notes       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    approved_by TEXT,
    approved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS cycle_count_lines (
    id                  SERIAL PRIMARY KEY,
    count_id            INT NOT NULL REFERENCES cycle_counts(id),
    part_number         TEXT NOT NULL,
    location            TEXT NOT NULL,
    expected_qty        REAL NOT NULL,
    counted_qty         REAL,
    variance_qty        REAL,
    variance_pct        REAL,
    counter             TEXT,
    counted_at          TIMESTAMPTZ,
    recount_qty         REAL,
    recounted_by        TEXT,
    reason_code         TEXT,
    approved_by         TEXT,
    approved_at         TIMESTAMPTZ,
    adjustment_posted   BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_ccl_count_id ON cycle_count_lines(count_id);
CREATE INDEX IF NOT EXISTS idx_ccl_part_number ON cycle_count_lines(part_number);

-- Default ABC configs: A=high-value (tight tolerance, frequent),
-- B=medium, C=low-value (loose tolerance, infrequent).
INSERT INTO cycle_count_configs (abc_class, tolerance_pct, count_frequency_days, auto_approve)
VALUES
    ('A', 1.0,  30, TRUE),
    ('B', 2.0,  60, TRUE),
    ('C', 5.0,  90, TRUE)
ON CONFLICT (abc_class) DO NOTHING;
