/**
 * A person's real first and last name, kept on the account so plugins read it
 * from one place instead of keeping a copy. NULL for accounts that only have
 * a display name, which stays the name other people see. See docs/ACCOUNT.md.
 */
ALTER TABLE users ADD COLUMN first_name VARCHAR(128) NULL;
ALTER TABLE users ADD COLUMN last_name VARCHAR(128) NULL;
