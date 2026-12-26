-- One row per run of a scheduled (cron) job: the process that inserts the
-- row for a job and its due minute runs it, every other process skips that
-- slot. So several processes that run jobs run each slot once. Lives in the
-- control database; rows older than two days are pruned.

CREATE TABLE IF NOT EXISTS job_cron_claims (
  job_name    VARCHAR(190) NOT NULL,
  slot        VARCHAR(16)  NOT NULL,
  claimed_by  VARCHAR(64)  NOT NULL,
  claimed_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  PRIMARY KEY (job_name, slot)
);

CREATE INDEX IF NOT EXISTS idx_job_cron_claims_claimed ON job_cron_claims(claimed_at);
