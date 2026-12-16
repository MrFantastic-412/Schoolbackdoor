-- Read-only inspection script for leftover passkey/WebAuthn tables in SQLite.
-- Run manually before deciding whether to drop these tables:
--   sqlite3 /path/to/schoolbackdoor.db < scripts/check-passkey-tables.sql

SELECT name, type
FROM sqlite_master
WHERE name LIKE '%webauthn%' OR name LIKE '%passkey%'
ORDER BY type, name;

-- If the tables above appear in sqlite_master, check row counts before dropping:
SELECT 'webauthn_credentials' AS table_name, COUNT(*) AS row_count FROM webauthn_credentials;
SELECT 'webauthn_challenges' AS table_name, COUNT(*) AS row_count FROM webauthn_challenges;
SELECT 'passkey_recovery_tokens' AS table_name, COUNT(*) AS row_count FROM passkey_recovery_tokens;
