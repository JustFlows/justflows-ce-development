-- One row per run of a scheduled (cron) job: the process that inserts the
-- row for a job and its due minute runs it, every other process skips that
-- slot. So several processes that run jobs run each slot once. Lives in the
-- control database; rows older than two days are pruned.
-- MySQL 8+ and MariaDB 10.6+ share this file.

CREATE TABLE IF NOT EXISTS job_cron_claims (
  job_name    VARCHAR(190) NOT NULL,
  slot        VARCHAR(16)  NOT NULL,
  claimed_by  VARCHAR(64)  NOT NULL,
  claimed_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (job_name, slot),
  KEY idx_job_cron_claims_claimed (claimed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
