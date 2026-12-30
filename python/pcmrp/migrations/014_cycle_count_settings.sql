-- Settings key-value store for cycle count thresholds.
CREATE TABLE IF NOT EXISTS cycle_count_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
INSERT INTO cycle_count_settings (key, value) VALUES
    ('abc_a_threshold', '0.80'),
    ('abc_b_threshold', '0.95'),
    ('ira_good_pct', '95'),
    ('ira_warn_pct', '85')
ON CONFLICT (key) DO NOTHING;

-- Per-part ABC class override.
CREATE TABLE IF NOT EXISTS abc_overrides (
    part_number TEXT PRIMARY KEY,
    abc_class   TEXT NOT NULL,
    reason      TEXT
);
