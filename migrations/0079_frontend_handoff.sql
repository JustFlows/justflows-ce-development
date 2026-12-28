-- A frontend client may recognise someone already signed in to this site, and
-- staff only when the key allows it. The one-time requests and codes of that
-- handoff are stored as hashes and expire within minutes. See docs/AUTH.md.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS frontend_staff BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS frontend_handoffs (
  token_hash CHAR(64) PRIMARY KEY,
  kind VARCHAR(16) NOT NULL,
  site_id UUID NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  api_key_id VARCHAR(36) NOT NULL,
  return_url VARCHAR(2000) NOT NULL,
  code_challenge VARCHAR(64) NOT NULL,
  user_id UUID,
  session_id UUID,
  session_issued_at BIGINT,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_frontend_handoffs_expires ON frontend_handoffs (expires_at);
