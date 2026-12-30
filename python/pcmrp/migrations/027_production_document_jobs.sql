-- Durable Production Documents identities and parent/child spool jobs.

ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS parent_job_id BIGINT REFERENCES jobs(id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_idempotency
    ON jobs (idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_jobs_parent
    ON jobs (parent_job_id, created_at);
