-- Installed only during explicit creation of a new two-person synthetic trial.
-- The runtime cannot grant access, change the fixture or adopt existing stock.
CREATE TABLE pilot.area_trial (
    singleton boolean PRIMARY KEY CHECK (singleton),
    fixture text NOT NULL CHECK (fixture = 'PILOT-STOCK-1/v1'),
    administrator_sid text NOT NULL REFERENCES pilot.principals(sid),
    stockroom_sid text NOT NULL REFERENCES pilot.principals(sid),
    last_entry bigint NOT NULL DEFAULT 0 CHECK (last_entry >= 0),
    CHECK (administrator_sid <> stockroom_sid)
);

-- Each entry is the immutable command outcome and the complete before/after
-- movement. There is no independently editable balance or imported snapshot.
CREATE TABLE pilot.area_journal (
    ordinal bigint PRIMARY KEY CHECK (ordinal > 0),
    command_id uuid NOT NULL UNIQUE,
    entry jsonb NOT NULL CHECK (entry->>'command_id' = command_id::text),
    pending_count jsonb
);
