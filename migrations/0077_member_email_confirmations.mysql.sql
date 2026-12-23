-- Members who registered while "Members confirm their email before they can
-- sign in" was on, and have not opened their confirm link yet. A row is the
-- pending state itself: it stays after its link expires, so sign-in keeps
-- asking for a confirmation until a new link is used. Only the SHA-256 hash of
-- the link's token is stored. See docs/AUTH.md.
CREATE TABLE IF NOT EXISTS email_confirmations (
  user_id     CHAR(36)     NOT NULL PRIMARY KEY,
  site_id     CHAR(36)     NOT NULL,
  token_hash  CHAR(64)     NOT NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at  DATETIME     NOT NULL,
  UNIQUE KEY uq_email_confirmations_token (token_hash),
  CONSTRAINT fk_email_confirmations_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_email_confirmations_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
