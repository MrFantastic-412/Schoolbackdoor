-- ============================================================
-- STAGE 11 IDENTITY MIGRATION (ADDITIVE AND REVERSIBLE)
-- Run ONLY after: server stopped, backup copy made, restore test passed,
-- and `node scripts/check-identity-migration.mjs before` / `dry-run` passed.
-- Existing user rows, passwords, sessions and content are not updated or deleted.
-- Only new columns (nullable or with a default), indexes, and tables are added.
-- ============================================================

PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;

-- 1. Identity columns on existing users table
ALTER TABLE users ADD COLUMN handle TEXT;
ALTER TABLE users ADD COLUMN handle_changed_at DATETIME;
ALTER TABLE users ADD COLUMN identity_state TEXT NOT NULL DEFAULT 'legacy'
  CHECK (identity_state IN ('legacy', 'claimed', 'active'));
ALTER TABLE users ADD COLUMN claimed_at DATETIME;
ALTER TABLE users ADD COLUMN password_retired_at DATETIME;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle_lower
  ON users(LOWER(handle)) WHERE handle IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_identity_state
  ON users(identity_state, role);

-- 2. Handle registry: one row per reserved handle, case-insensitive.
-- Contains only new rows; existing user rows are read, never modified.
CREATE TABLE IF NOT EXISTS handle_registry (
  handle_lower TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('legacy_username', 'legacy_profile', 'assigned', 'chosen')),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_handle_registry_user ON handle_registry(user_id);

-- Reserve all legacy usernames and profile handles so new handles cannot clash.
-- First row wins on a cross-column clash; check script reports any clash count.
INSERT OR IGNORE INTO handle_registry (handle_lower, user_id, source)
SELECT DISTINCT LOWER(REPLACE(TRIM(username), '@', '')), id, 'legacy_username'
FROM users
WHERE username IS NOT NULL
  AND TRIM(REPLACE(TRIM(username), '@', '')) <> '';

INSERT OR IGNORE INTO handle_registry (handle_lower, user_id, source)
SELECT DISTINCT LOWER(REPLACE(TRIM(handle), '@', '')), user_id, 'legacy_profile'
FROM user_profiles
WHERE handle IS NOT NULL
  AND TRIM(REPLACE(TRIM(handle), '@', '')) <> '';

-- 3. Devices: public key only, private key stays on the device
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  algorithm TEXT NOT NULL DEFAULT 'ES256' CHECK (algorithm IN ('ES256')),
  label TEXT,
  platform TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at DATETIME,
  revoked_at DATETIME,
  revoked_reason TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_public_key ON devices(public_key);
CREATE INDEX IF NOT EXISTS idx_devices_user_active ON devices(user_id, revoked_at);

-- 4. One claim record per claimed account
CREATE TABLE IF NOT EXISTS identity_claims (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  method TEXT NOT NULL CHECK (method IN ('legacy_password', 'recovery_code', 'device_transfer')),
  device_id TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE SET NULL
);

-- 5. Single-use, short-lived challenges
CREATE TABLE IF NOT EXISTS device_challenges (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('claim', 'enroll', 'login', 'step_up', 'transfer', 'recovery')),
  user_id TEXT,
  device_id TEXT,
  challenge_hash TEXT NOT NULL UNIQUE,
  payload_json TEXT,
  expires_at DATETIME NOT NULL,
  used_at DATETIME,
  ip_address TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_device_challenges_user ON device_challenges(user_id, purpose);
CREATE INDEX IF NOT EXISTS idx_device_challenges_expires ON device_challenges(expires_at);

-- 6. Refresh-token families and rotation history
CREATE TABLE IF NOT EXISTS refresh_families (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at DATETIME,
  refresh_expires_at DATETIME NOT NULL,
  max_expires_at DATETIME NOT NULL,
  revoked_at DATETIME,
  revoked_reason TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_refresh_families_user_active
  ON refresh_families(user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_refresh_families_device ON refresh_families(device_id);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  generation INTEGER NOT NULL DEFAULT 0,
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  used_at DATETIME,
  revoked_at DATETIME,
  replaced_by_id TEXT,
  FOREIGN KEY (family_id) REFERENCES refresh_families(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family ON refresh_tokens(family_id, generation);

-- 7. Recovery-code batches (existing recovery_codes rows stay as they are)
CREATE TABLE IF NOT EXISTS recovery_code_batches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  code_count INTEGER NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  invalidated_at DATETIME,
  invalidated_reason TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_recovery_code_batches_user ON recovery_code_batches(user_id);
ALTER TABLE recovery_codes ADD COLUMN batch_id TEXT;
CREATE INDEX IF NOT EXISTS idx_recovery_codes_batch ON recovery_codes(batch_id);

-- 8. Device-to-device transfer pairings
CREATE TABLE IF NOT EXISTS device_transfers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  from_device_id TEXT NOT NULL,
  pairing_code_hash TEXT NOT NULL UNIQUE,
  new_device_public_key TEXT,
  new_device_label TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'completed', 'cancelled', 'expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  completed_at DATETIME,
  created_device_id TEXT,
  ip_address TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (from_device_id) REFERENCES devices(id) ON DELETE CASCADE,
  FOREIGN KEY (created_device_id) REFERENCES devices(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_device_transfers_user_status ON device_transfers(user_id, status);
CREATE INDEX IF NOT EXISTS idx_device_transfers_expires ON device_transfers(expires_at);

-- 9. Trust level per user
CREATE TABLE IF NOT EXISTS user_trust_levels (
  user_id TEXT PRIMARY KEY,
  level TEXT NOT NULL DEFAULT 'new' CHECK (level IN ('new', 'known', 'trusted', 'restricted')),
  signals_json TEXT NOT NULL DEFAULT '{}',
  reason TEXT,
  updated_by TEXT,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 10. Existing security_events table gets a device link
ALTER TABLE security_events ADD COLUMN device_id TEXT;
CREATE INDEX IF NOT EXISTS idx_security_events_device
  ON security_events(device_id, created_at DESC);

-- 11. Staff sessions stay in existing sessions table, marked as staff
ALTER TABLE sessions ADD COLUMN session_scope TEXT;
CREATE INDEX IF NOT EXISTS idx_sessions_scope ON sessions(session_scope, user_id);

COMMIT;
PRAGMA foreign_keys = ON;
