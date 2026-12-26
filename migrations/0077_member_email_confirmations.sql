-- Members who registered while "Members confirm their email before they can
-- sign in" was on, and have not opened their confirm link yet. A row is the
-- pending state itself: it stays after its link expires, so sign-in keeps
-- asking for a confirmation until a new link is used. Only the SHA-256 hash of
-- the link's token is stored. See docs/AUTH.md.
CREATE TABLE IF NOT EXISTS email_confirmations (
  user_id     UUID         PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  site_id     UUID         NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  token_hash  CHAR(64)     NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ  NOT NULL
);
