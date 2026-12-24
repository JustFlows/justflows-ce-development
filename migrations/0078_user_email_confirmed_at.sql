/**
 * When a member opened the link that confirmed their email address, or used
 * a password reset link, which proves the same mailbox. NULL for accounts
 * that never had to confirm: older accounts, and those made by an
 * administrator, a plugin, a guest checkout or a social sign-in. An account
 * that still waits for its link has a row in email_confirmations; together
 * they give the Users screen its "Unconfirmed" state. See docs/AUTH.md.
 */
ALTER TABLE users ADD COLUMN email_confirmed_at TIMESTAMPTZ NULL;
