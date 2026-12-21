-- A frontend client's account page: emails sent for its requests (password
-- reset, password setup, welcome) link there instead of to this site.
-- See docs/AUTH.md.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS frontend_account_url VARCHAR(500);
