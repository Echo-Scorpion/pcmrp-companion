-- Phase 2: Reason codes table + description/abc_class on cycle_count_lines.

-- Reason codes table (replaces hardcoded frontend array)
CREATE TABLE IF NOT EXISTS cycle_count_reason_codes (
    code TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO cycle_count_reason_codes (code, display_name, sort_order) VALUES
    ('count_error', 'Count Error', 1),
    ('damaged', 'Damaged', 2),
    ('misplaced', 'Misplaced', 3),
    ('unit_of_measure', 'Unit of Measure', 4),
    ('system_error', 'System Error', 5),
    ('theft', 'Theft / Shrinkage', 6),
    ('other', 'Other', 7)
ON CONFLICT (code) DO NOTHING;

-- Add description + abc_class columns to cycle_count_lines
ALTER TABLE cycle_count_lines ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '';
ALTER TABLE cycle_count_lines ADD COLUMN IF NOT EXISTS abc_class TEXT;
