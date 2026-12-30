-- Explicit service enrollment; isolated from the finite pilot's replay state.
CREATE TABLE companion_service.assertions (
    issuer text NOT NULL,
    assertion_id uuid NOT NULL,
    expires_at bigint NOT NULL,
    PRIMARY KEY (issuer,assertion_id)
);
CREATE TABLE companion_service.replay_guard (
    singleton boolean PRIMARY KEY CHECK (singleton),
    latest_clock double precision NOT NULL CHECK (latest_clock >= 0),
    clock_failed boolean NOT NULL
);
INSERT INTO companion_service.replay_guard VALUES (true,0,false);
