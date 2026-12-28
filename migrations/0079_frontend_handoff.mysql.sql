-- A frontend client may recognise someone already signed in to this site, and
-- staff only when the key allows it. The one-time requests and codes of that
-- handoff are stored as hashes and expire within minutes. See docs/AUTH.md.
ALTER TABLE api_keys ADD COLUMN frontend_staff TINYINT(1) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS frontend_handoffs (
  token_hash CHAR(64) NOT NULL PRIMARY KEY,
  kind VARCHAR(16) NOT NULL,
  site_id CHAR(36) NOT NULL,
  api_key_id VARCHAR(36) NOT NULL,
  return_url VARCHAR(2000) NOT NULL,
  code_challenge VARCHAR(64) NOT NULL,
  user_id CHAR(36) NULL,
  session_id CHAR(36) NULL,
  session_issued_at BIGINT NULL,
  expires_at DATETIME(3) NOT NULL,
  INDEX idx_frontend_handoffs_expires (expires_at),
  CONSTRAINT fk_frontend_handoffs_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
