-- ============================================================
-- STAGE 11 IDENTITY ROLLBACK
-- Preferred full rollback: stop server, restore pre-migration backup copy.
-- This script removes only what stage11_identity_up.sql added.
-- Existing users, passwords and content are not touched.
-- Requires SQLite >= 3.35 (DROP COLUMN).
-- ============================================================

PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;

DROP INDEX IF EXISTS idx_sessions_scope;
DROP INDEX IF EXISTS idx_security_events_device;
DROP INDEX IF EXISTS idx_recovery_codes_batch;
DROP INDEX IF EXISTS idx_device_transfers_expires;
DROP INDEX IF EXISTS idx_device_transfers_user_status;
DROP INDEX IF EXISTS idx_recovery_code_batches_user;
DROP INDEX IF EXISTS idx_refresh_tokens_family;
DROP INDEX IF EXISTS idx_refresh_families_device;
DROP INDEX IF EXISTS idx_refresh_families_user_active;
DROP INDEX IF EXISTS idx_device_challenges_expires;
DROP INDEX IF EXISTS idx_device_challenges_user;
DROP INDEX IF EXISTS idx_devices_user_active;
DROP INDEX IF EXISTS idx_devices_public_key;
DROP INDEX IF EXISTS idx_handle_registry_user;
DROP INDEX IF EXISTS idx_users_identity_state;
DROP INDEX IF EXISTS idx_users_handle_lower;

DROP TABLE IF EXISTS user_trust_levels;
DROP TABLE IF EXISTS identity_claims;
DROP TABLE IF EXISTS device_transfers;
DROP TABLE IF EXISTS refresh_tokens;
DROP TABLE IF EXISTS refresh_families;
DROP TABLE IF EXISTS device_challenges;
DROP TABLE IF EXISTS devices;
DROP TABLE IF EXISTS recovery_code_batches;
DROP TABLE IF EXISTS handle_registry;

ALTER TABLE sessions DROP COLUMN session_scope;
ALTER TABLE security_events DROP COLUMN device_id;
ALTER TABLE recovery_codes DROP COLUMN batch_id;
ALTER TABLE users DROP COLUMN password_retired_at;
ALTER TABLE users DROP COLUMN claimed_at;
ALTER TABLE users DROP COLUMN identity_state;
ALTER TABLE users DROP COLUMN handle_changed_at;
ALTER TABLE users DROP COLUMN handle;

COMMIT;
PRAGMA foreign_keys = ON;
