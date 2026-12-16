#!/usr/bin/env node
/**
 * One-time CLI script to securely create or promote a privileged Admin or Moderator account.
 * Usage:
 *   node scripts/create-privileged-user.js <username> <admin|moderator> [--promote-existing]
 *
 * Security rules:
 * - Never accepts passwords on the command line or reads plaintext passwords from disk.
 * - Prompts interactively with masked input on TTY.
 * - Hashes password with Argon2id (m=19456, t=2, p=1) matching normal registration.
 * - Generates 10 single-use CSPRNG recovery codes, stores SHA-256 salted hashes, prints codes ONCE.
 * - Refuses existing usernames unless --promote-existing is explicitly supplied.
 * - Writes an immutable security event and audit log entry without logging any secret material.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { argon2id } from '@noble/hashes/argon2.js';

const ARGON2ID_PARAMS = { m: 19456, t: 2, p: 1, dkLen: 32 };
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CURRENT_TERMS_VERSION = '2026.11';

const RESERVED_USERNAMES = new Set([
  'anonymous', 'anon', 'system', 'admin', 'administrator', 'moderator', 'mod',
  'support', 'security', 'official', 'staff', 'root', 'null', 'undefined',
  'me', 'settings', 'help',
]);

const COMMON_WEAK_PASSWORDS = new Set([
  'password', 'password1', 'password1!', 'password12', 'password123',
  'p@ssword1', 'p@ssw0rd', 'qwerty123!', 'qwerty123', '12345678',
  '12345678!', '12345678a!', 'admin123!', 'welcome1!', 'welcome123!',
  'letmein1!', 'letmein123!', 'futastudent1!', 'schoolbackdoor1!',
  'iloveyou1!', 'changeme1!', 'abc12345!',
]);

function encodeBase64NoPad(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/=+$/, '');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = argon2id(Buffer.from(password, 'utf8'), salt, ARGON2ID_PARAMS);
  return `$argon2id$v=19$m=${ARGON2ID_PARAMS.m},t=${ARGON2ID_PARAMS.t},p=${ARGON2ID_PARAMS.p}$${encodeBase64NoPad(salt)}$${encodeBase64NoPad(derived)}`;
}

function validateStrongPassword(password, disallowedTerms = []) {
  if (!password || typeof password !== 'string' || password.length < 10) {
    return { valid: false, error: 'Password must be at least 10 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, error: 'Password must not exceed 128 characters.' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, error: 'Password must include at least one uppercase letter.' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, error: 'Password must include at least one lowercase letter.' };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, error: 'Password must include at least one number.' };
  }
  if (!/[^A-Za-z0-9\s]/.test(password)) {
    return { valid: false, error: 'Password must include at least one symbol (e.g., !@#$%^&*).' };
  }
  if (COMMON_WEAK_PASSWORDS.has(password.toLowerCase())) {
    return { valid: false, error: 'This password is too common. Choose a stronger password.' };
  }
  const lower = password.toLowerCase();
  for (const term of disallowedTerms) {
    const clean = String(term || '').replace(/^@/, '').trim().toLowerCase();
    if (clean.length >= 4 && lower.includes(clean)) {
      return { valid: false, error: 'Password cannot contain the username.' };
    }
  }
  return { valid: true };
}

function generateRecoveryCodes(count = 10) {
  const codes = new Set();
  while (codes.size < count) {
    const bytes = crypto.randomBytes(16);
    let raw = '';
    for (let i = 0; i < 16; i++) {
      raw += RECOVERY_ALPHABET[bytes[i] & 31];
    }
    codes.add(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`);
  }
  return Array.from(codes);
}

function normalizeRecoveryCode(rawCode) {
  return String(rawCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
}

function hashRecoveryCode(normalizedCode) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto
    .createHash('sha256')
    .update(`sb_recovery_v1:${salt}:${normalizedCode}`, 'utf8')
    .digest('hex');
  return { salt, hash };
}

function resolveDbPath() {
  const configured = (process.env.SCHOOLBACKDOOR_DB_PATH || process.env.DATABASE_PATH || '').trim();
  if (configured) return path.resolve(configured);
  return path.resolve(process.cwd(), 'data', 'schoolbackdoor.db');
}

function printUsageAndExit(msg) {
  if (msg) console.error(`\nError: ${msg}\n`);
  console.error('Usage: node scripts/create-privileged-user.js <username> <admin|moderator> [--promote-existing]');
  process.exit(1);
}

function promptHidden(questionText) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
      rl.once('line', (line) => {
        rl.close();
        resolve(line);
      });
      rl.once('error', reject);
      return;
    }

    let muted = false;
    const mutableOut = new Writable({
      write(chunk, encoding, callback) {
        if (!muted) {
          process.stdout.write(chunk, encoding);
        }
        callback();
      },
    });

    const rl = readline.createInterface({
      input: process.stdin,
      output: mutableOut,
      terminal: true,
    });

    process.stdout.write(questionText);
    muted = true;
    rl.question('', (answer) => {
      muted = false;
      process.stdout.write('\n');
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  const args = process.argv.slice(2);

  for (const arg of args) {
    const lower = arg.toLowerCase();
    if (
      lower === '-p' ||
      lower === '--password' ||
      lower.startsWith('--password=') ||
      lower.startsWith('-p=') ||
      lower.startsWith('--password-file') ||
      lower.startsWith('password=')
    ) {
      printUsageAndExit('Passwords must never be passed as CLI arguments or files. Enter the password interactively when prompted.');
    }
  }

  let promoteExisting = false;
  const positional = [];
  for (const arg of args) {
    if (arg === '--promote-existing') {
      promoteExisting = true;
    } else if (arg.startsWith('--')) {
      printUsageAndExit(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length !== 2) {
    printUsageAndExit('Expected <username> and <role> arguments.');
  }

  const rawUsername = positional[0].trim();
  const role = positional[1].trim().toLowerCase();

  if (role !== 'admin' && role !== 'moderator') {
    printUsageAndExit(`Invalid role "${positional[1]}". Allowed roles: admin, moderator.`);
  }

  const stripped = rawUsername.replace(/^@+/, '');
  if (!/^[a-zA-Z0-9_]{3,25}$/.test(stripped)) {
    printUsageAndExit('Username must be 3-25 letters, numbers, or underscores.');
  }

  const handle = `@${stripped}`;
  const dbPath = resolveDbPath();
  if (!fs.existsSync(dbPath)) {
    console.error(`Database file not found at ${dbPath}. Start or initialize the server once before running this script.`);
    process.exit(1);
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  try {
    const usersTable = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
    if (!usersTable) {
      console.error('Database schema is not initialized (missing users table). Start the app once to initialize schema.');
      process.exit(1);
    }

    const existing = db.prepare(`
      SELECT u.id, u.username, u.role, u.status, pr.handle
      FROM users u
      LEFT JOIN user_profiles pr ON pr.user_id = u.id
      WHERE LOWER(COALESCE(u.username, '')) IN (?, ?)
         OR LOWER(COALESCE(pr.handle, '')) IN (?, ?)
      LIMIT 1
    `).get(handle.toLowerCase(), stripped.toLowerCase(), handle.toLowerCase(), stripped.toLowerCase());

    if (existing && !promoteExisting) {
      console.error(
        `Refused: username "${existing.username || existing.handle}" already exists (current role: ${existing.role}).\n` +
        `If you intend to promote/reset credentials on that existing account, re-run:\n` +
        `  node scripts/create-privileged-user.js ${handle} ${role} --promote-existing`
      );
      process.exit(1);
    }

    if (!existing && RESERVED_USERNAMES.has(stripped.toLowerCase())) {
      printUsageAndExit(`Username "${handle}" is reserved and cannot be used for a new account.`);
    }

    const password = await promptHidden(`Enter password for ${handle} (${role}): `);
    if (!password) {
      printUsageAndExit('Password cannot be empty.');
    }
    const pwdValidation = validateStrongPassword(password, [stripped]);
    if (!pwdValidation.valid) {
      printUsageAndExit(pwdValidation.error);
    }

    if (process.stdin.isTTY) {
      const confirm = await promptHidden('Confirm password: ');
      if (password !== confirm) {
        printUsageAndExit('Passwords do not match.');
      }
    }

    const passwordHash = hashPassword(password);
    const plainCodes = generateRecoveryCodes(10);
    const nowIso = new Date().toISOString();
    const roleLabel = role === 'admin' ? 'Admin' : 'Moderator';
    const modCols = db.prepare('PRAGMA table_info(moderator_permissions)').all().map((c) => c.name);
    const hasManageGroupsCol = modCols.includes('can_manage_groups');

    let targetUserId;
    let actionVerb;

    db.exec('BEGIN IMMEDIATE TRANSACTION');
    try {
      if (existing) {
        targetUserId = existing.id;
        actionVerb = 'promoted';

        db.prepare(`
          UPDATE users
          SET role = ?,
              password_hash = ?,
              status = 'active',
              accepted_terms_version = COALESCE(accepted_terms_version, ?),
              accepted_terms_at = COALESCE(accepted_terms_at, CURRENT_TIMESTAMP),
              recovery_codes_generated_at = ?,
              recovery_codes_remaining = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(role, passwordHash, CURRENT_TERMS_VERSION, nowIso, plainCodes.length, targetUserId);

        db.prepare(`
          UPDATE sessions
          SET revoked_at = CURRENT_TIMESTAMP,
              revoked_reason = 'privileged_promotion'
          WHERE user_id = ? AND revoked_at IS NULL
        `).run(targetUserId);

        db.prepare('DELETE FROM account_lockouts WHERE user_id = ?').run(targetUserId);

        const prof = db.prepare('SELECT badges_json FROM user_profiles WHERE user_id = ?').get(targetUserId);
        let badges = [];
        try {
          badges = prof?.badges_json ? JSON.parse(prof.badges_json) : [];
        } catch {
          badges = [];
        }
        badges = badges.filter((b) => b !== 'Admin' && b !== 'Moderator');
        badges.unshift(roleLabel);

        db.prepare(`
          UPDATE user_profiles
          SET verified = 1,
              badges_json = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE user_id = ?
        `).run(JSON.stringify(badges.slice(0, 6)), targetUserId);
      } else {
        targetUserId = `u-${role}-${crypto.randomBytes(6).toString('hex')}`;
        actionVerb = 'created';
        const matricNumber = `${role === 'admin' ? 'ADMIN' : 'MOD'}/${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

        db.prepare(`
          INSERT INTO users (
            id, matric_number, email, username, password_hash, role, status,
            is_verified, accepted_terms_version, accepted_terms_at,
            recovery_codes_generated_at, recovery_codes_remaining
          ) VALUES (?, ?, NULL, ?, ?, ?, 'active', 1, ?, CURRENT_TIMESTAMP, ?, ?)
        `).run(targetUserId, matricNumber, handle, passwordHash, role, CURRENT_TERMS_VERSION, nowIso, plainCodes.length);

        const initials = stripped.slice(0, 2).toUpperCase();
        db.prepare(`
          INSERT INTO user_profiles (
            id, user_id, name, handle, department, school, level, hall_of_residence,
            campus, bio, avatar_initials, avatar_bg, verified, badges_json
          ) VALUES (?, ?, ?, ?, ?, 'Platform Governance', ?, 'Governance Desk', 'Main Campus', ?, ?, ?, 1, ?)
        `).run(
          `p-${crypto.randomBytes(6).toString('hex')}`,
          targetUserId,
          role === 'admin' ? `${stripped} (Admin)` : `${stripped} (Moderator)`,
          handle,
          role === 'admin' ? 'Platform Administration' : 'Community Safety',
          roleLabel,
          role === 'admin'
            ? 'Authorized platform administrator provisioned via CLI.'
            : 'Authorized community moderator provisioned via CLI.',
          initials,
          role === 'admin' ? 'bg-stone-900 text-stone-100' : 'bg-blue-900 text-blue-100',
          JSON.stringify([roleLabel])
        );
      }

      if (role === 'moderator') {
        if (hasManageGroupsCol) {
          db.prepare(`
            INSERT INTO moderator_permissions (
              user_id, assigned_by, can_review_reports, can_hide_content, can_warn_users,
              can_restrict_users, max_restriction_hours, can_review_communities, can_manage_groups, can_escalate,
              assigned_areas_json, notes, updated_at
            ) VALUES (?, ?, 1, 1, 1, 1, 72, 1, 1, 1, '[]', 'Provisioned via CLI', CURRENT_TIMESTAMP)
            ON CONFLICT(user_id) DO UPDATE SET
              assigned_by = excluded.assigned_by,
              can_review_reports = 1,
              can_hide_content = 1,
              can_warn_users = 1,
              can_restrict_users = 1,
              max_restriction_hours = 72,
              can_review_communities = 1,
              can_manage_groups = 1,
              can_escalate = 1,
              updated_at = CURRENT_TIMESTAMP
          `).run(targetUserId, targetUserId);
        } else {
          db.prepare(`
            INSERT INTO moderator_permissions (
              user_id, assigned_by, can_review_reports, can_hide_content, can_warn_users,
              can_restrict_users, max_restriction_hours, can_review_communities, can_escalate,
              assigned_areas_json, notes, updated_at
            ) VALUES (?, ?, 1, 1, 1, 1, 72, 1, 1, '[]', 'Provisioned via CLI', CURRENT_TIMESTAMP)
            ON CONFLICT(user_id) DO UPDATE SET
              assigned_by = excluded.assigned_by,
              can_review_reports = 1,
              can_hide_content = 1,
              can_warn_users = 1,
              can_restrict_users = 1,
              max_restriction_hours = 72,
              can_review_communities = 1,
              can_escalate = 1,
              updated_at = CURRENT_TIMESTAMP
          `).run(targetUserId, targetUserId);
        }
      } else {
        db.prepare('DELETE FROM moderator_permissions WHERE user_id = ?').run(targetUserId);
      }

      // Invalidate previous unused recovery codes and store 10 fresh hashes
      db.prepare(`
        UPDATE recovery_codes
        SET invalidated_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL
      `).run(targetUserId);

      const insertCode = db.prepare(`
        INSERT INTO recovery_codes (id, user_id, code_salt, code_hash)
        VALUES (?, ?, ?, ?)
      `);
      for (const code of plainCodes) {
        const normalized = normalizeRecoveryCode(code);
        const { salt, hash } = hashRecoveryCode(normalized);
        insertCode.run(
          `rc-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`,
          targetUserId,
          salt,
          hash
        );
      }

      const eventType = actionVerb === 'created' ? 'PRIVILEGED_USER_CREATED' : 'PRIVILEGED_USER_PROMOTED';
      db.prepare(`
        INSERT INTO security_events (
          id, user_id, event_type, severity, identifier, ip_address, user_agent, device_name, details_json
        ) VALUES (?, ?, ?, 'warning', ?, 'cli-local', 'scripts/create-privileged-user.js', 'CLI Terminal', ?)
      `).run(
        `sec-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        targetUserId,
        eventType,
        handle,
        JSON.stringify({
          role,
          previousRole: existing?.role || null,
          action: actionVerb,
          recoveryCodesIssued: plainCodes.length,
          utcTimestamp: nowIso,
        })
      );

      db.prepare(`
        INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, metadata_json)
        VALUES (?, ?, ?, 'user', ?, ?)
      `).run(
        `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        targetUserId,
        actionVerb === 'created' ? 'CLI_CREATE_PRIVILEGED_USER' : 'CLI_PROMOTE_PRIVILEGED_USER',
        targetUserId,
        JSON.stringify({
          handle,
          role,
          previousRole: existing?.role || null,
          utcTimestamp: nowIso,
          source: 'scripts/create-privileged-user.js',
        })
      );

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    console.log(`\nSuccess: ${roleLabel} account ${handle} ${actionVerb} (userId: ${targetUserId}).`);
    console.log(`Security event and audit log recorded at ${nowIso} (UTC).`);
    console.log('\nSingle-use recovery codes (SHOWN ONCE — store these securely offline):');
    plainCodes.forEach((code, idx) => {
      console.log(`  ${String(idx + 1).padStart(2, ' ')}. ${code}`);
    });
    console.log('');
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('Failed to provision privileged account:', err?.message || err);
  process.exit(1);
});
