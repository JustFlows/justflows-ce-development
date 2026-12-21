-- An API key can be a frontend client: a server-side headless frontend that
-- signs shoppers in and acts for them on shopper routes of the host and plugins.
-- Such a key is never a management identity. See docs/AUTH.md.
ALTER TABLE api_keys ADD COLUMN frontend_shoppers TINYINT(1) NOT NULL DEFAULT 0;
