-- Optional cleanup script to remove cancelled passkey/WebAuthn tables and indexes.
-- ONLY run this after verifying scripts/check-passkey-tables.sql and taking a database backup:
--   sqlite3 /path/to/schoolbackdoor.db < scripts/drop-passkey-tables.sql

BEGIN TRANSACTION;

DROP INDEX IF EXISTS idx_webauthn_creds_user;
DROP INDEX IF EXISTS idx_webauthn_challenges_expires;
DROP INDEX IF EXISTS idx_webauthn_challenges_purpose;
DROP INDEX IF EXISTS idx_passkey_recovery_expires;

DROP TABLE IF EXISTS passkey_recovery_tokens;
DROP TABLE IF EXISTS webauthn_challenges;
DROP TABLE IF EXISTS webauthn_credentials;

COMMIT;
