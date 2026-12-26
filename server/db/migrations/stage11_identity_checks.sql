-- ============================================================
-- STAGE 11 IDENTITY MIGRATION: READ-ONLY CHECK QUERIES
-- Safe to run before and after the migration. Changes nothing.
--   sqlite3 data/schoolbackdoor.db < server/db/migrations/stage11_identity_checks.sql
-- ============================================================

-- 1. SQLite version (DROP COLUMN in rollback needs >= 3.35)
SELECT 'sqlite_version' AS item, sqlite_version() AS value;

-- 2. Stage 11 objects already present? (Expect zero rows before migration.)
SELECT type, name
FROM sqlite_master
WHERE name IN (
  'handle_registry', 'devices', 'identity_claims', 'device_challenges',
  'refresh_families', 'refresh_tokens', 'recovery_code_batches',
  'device_transfers', 'user_trust_levels',
  'idx_users_handle_lower', 'idx_users_identity_state', 'idx_handle_registry_user',
  'idx_devices_public_key', 'idx_devices_user_active',
  'idx_device_challenges_user', 'idx_device_challenges_expires',
  'idx_refresh_families_user_active', 'idx_refresh_families_device', 'idx_refresh_tokens_family',
  'idx_recovery_code_batches_user', 'idx_recovery_codes_batch',
  'idx_device_transfers_user_status', 'idx_device_transfers_expires',
  'idx_security_events_device', 'idx_sessions_scope'
)
ORDER BY type, name;

-- 3. Existing row counts (compare before and after; must stay the same)
SELECT 'users' AS table_name, COUNT(*) AS rows FROM users
UNION ALL SELECT 'user_profiles', COUNT(*) FROM user_profiles
UNION ALL SELECT 'posts', COUNT(*) FROM posts
UNION ALL SELECT 'comments', COUNT(*) FROM comments
UNION ALL SELECT 'messages', COUNT(*) FROM messages
UNION ALL SELECT 'sessions', COUNT(*) FROM sessions
UNION ALL SELECT 'recovery_codes', COUNT(*) FROM recovery_codes
UNION ALL SELECT 'security_events', COUNT(*) FROM security_events;

-- 4. Legacy handle clashes between users.username and user_profiles.handle.
-- Expect zero rows. A row here means INSERT OR IGNORE keeps the first owner.
SELECT handle_lower, COUNT(DISTINCT user_id) AS owner_count
FROM (
  SELECT LOWER(REPLACE(TRIM(username), '@', '')) AS handle_lower, id AS user_id
  FROM users
  WHERE username IS NOT NULL AND TRIM(REPLACE(TRIM(username), '@', '')) <> ''
  UNION ALL
  SELECT LOWER(REPLACE(TRIM(handle), '@', '')), user_id
  FROM user_profiles
  WHERE handle IS NOT NULL AND TRIM(REPLACE(TRIM(handle), '@', '')) <> ''
)
GROUP BY handle_lower
HAVING COUNT(DISTINCT user_id) > 1;

-- 5. Integrity checks (expect 'ok' and zero rows)
PRAGMA integrity_check;
PRAGMA foreign_key_check;

-- ============================================================
-- POST-MIGRATION ONLY QUERIES (run after stage11_identity_up.sql)
-- ============================================================
-- SELECT name FROM sqlite_master
--  WHERE name IN ('handle_registry','devices','identity_claims','device_challenges',
--                 'refresh_families','refresh_tokens','recovery_code_batches',
--                 'device_transfers','user_trust_levels')
--  ORDER BY name;
--
-- SELECT source, COUNT(*) AS reserved_handles FROM handle_registry GROUP BY source;
--
-- SELECT identity_state, COUNT(*) AS users FROM users GROUP BY identity_state;
--
-- PRAGMA table_info(users);
-- PRAGMA table_info(sessions);
-- PRAGMA table_info(recovery_codes);
-- PRAGMA table_info(security_events);\n
