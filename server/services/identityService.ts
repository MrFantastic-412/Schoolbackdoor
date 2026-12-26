import crypto from 'node:crypto';
import { db, runInTransaction } from '../db/database.js';
import type { AuthenticatedUser } from '../middleware/auth.js';
import {
  recordSecurityEvent,
  verifyPowSolution,
  checkRateLimit,
  recordRateLimitEvent,
  hashSessionToken,
  sanitizeInputText,
  parseDeviceFromUserAgent,
  SESSION_POLICY,
  generateRecoveryCodes,
  generateDeviceResetCode,
  normalizeRecoveryCode,
  hashRecoveryCode,
  verifyRecoveryCodeHash,
  verifyPassword,
  hashPassword,
  needsPasswordRehash,
  equalizePasswordTiming,
} from '../utils/security.js';
import { userService } from './userService.js';
import { authService } from './authService.js';
import { notificationService } from './notificationService.js';
import { sseManager } from '../realtime/sseManager.js';

export class IdentityError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;

  constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'IdentityError';
    this.status = status;
    this.code = code;
    if (retryAfterSeconds) this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

const IDENTITY_TOKEN_PREFIX = 'sbid1.';
const IDENTITY_TOKEN_SECRET =
  process.env.IDENTITY_TOKEN_SECRET ||
  process.env.SESSION_SECRET ||
  crypto.randomBytes(32).toString('hex');

const CHALLENGE_TTL_SECONDS = Math.min(
  300,
  Math.max(30, Number(process.env.IDENTITY_CHALLENGE_TTL_SECONDS) || 120)
);
const MAX_CHALLENGE_ISSUES_PER_HOUR = 60;
const MAX_BOOTSTRAP_ATTEMPTS_PER_HOUR = 10;
const MAX_SESSION_ATTEMPTS_PER_15M = 120;
const MAX_SESSION_ATTEMPTS_PER_DEVICE_15M = 30;
const MAX_RESTORE_ATTEMPTS_PER_IP_15M = 20;
const MAX_RESTORE_ATTEMPTS_PER_IDENTITY_15M = 10;
const MAX_TRANSFER_COMPLETE_PER_IP_15M = 20;
const MAX_RECOVERY_CODE_ROTATIONS_PER_HOUR = 10;
const MAX_TRANSFER_STARTS_PER_HOUR = 10;

function getMaxBootstrapPerIpPerDay(): number {
  return Math.max(2, Number(process.env.MAX_BOOTSTRAP_PER_IP_PER_DAY) || 20);
}
const TRANSFER_TTL_SECONDS = 10 * 60;
const RECOVERY_CODE_COUNT = 10;
const DUMMY_RECOVERY_SALT = 'identity_dummy_salt';
const DUMMY_RECOVERY_HASH = crypto
  .createHash('sha256')
  .update('sb_recovery_v1:identity_dummy_salt:AAAA0000BBBB1111', 'utf8')
  .digest('hex');


const HANDLE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const HANDLE_LENGTH = 8;
const AVATAR_BG_PALETTE = [
  'bg-stone-800 text-stone-100',
  'bg-rose-900 text-rose-100',
  'bg-emerald-900 text-emerald-100',
  'bg-amber-900 text-amber-100',
  'bg-indigo-900 text-indigo-100',
  'bg-slate-800 text-slate-100',
];

type ChallengePurpose = 'bootstrap' | 'session' | 'step_up' | 'recovery' | 'transfer' | 'claim';
type DeviceChallengePurpose = 'enroll' | 'login' | 'step_up' | 'recovery' | 'transfer' | 'claim';

function tsMs(raw: unknown): number {
  if (!raw) return 0;
  const str = String(raw).trim();
  if (!str) return 0;
  const iso = str.includes('T') ? str : `${str.replace(' ', 'T')}Z`;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : 0;
}

function randomString(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += HANDLE_ALPHABET[bytes[i] % HANDLE_ALPHABET.length];
  }
  return out;
}

function decodeBase64Url(raw: unknown, fieldName: string, maxLen: number): Buffer {
  if (typeof raw !== 'string') {
    throw new IdentityError(400, 'INVALID_INPUT', `${fieldName} is required.`);
  }
  const clean = raw.trim();
  if (!clean || clean.length > maxLen || !/^[A-Za-z0-9_-]+={0,2}$/.test(clean)) {
    throw new IdentityError(400, 'INVALID_INPUT', `${fieldName} has an invalid format.`);
  }
  const buf = Buffer.from(clean, 'base64url');
  if (!buf.length) {
    throw new IdentityError(400, 'INVALID_INPUT', `${fieldName} is empty.`);
  }
  return buf;
}

function normalizePublicKey(raw: unknown): { normalized: string; key: crypto.KeyObject; keyHash: string } {
  const der = decodeBase64Url(raw, 'publicKey', 512);
  if (der.length < 60 || der.length > 200) {
    throw new IdentityError(400, 'INVALID_PUBLIC_KEY', 'Invalid device public key.');
  }
  let key: crypto.KeyObject;
  try {
    key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    throw new IdentityError(400, 'INVALID_PUBLIC_KEY', 'Invalid device public key.');
  }
  if (key.asymmetricKeyType !== 'ec') {
    throw new IdentityError(400, 'INVALID_PUBLIC_KEY', 'Device key must be an EC P-256 key.');
  }
  const curve = (key.asymmetricKeyDetails as { namedCurve?: string } | undefined)?.namedCurve;
  if (curve !== 'prime256v1') {
    throw new IdentityError(400, 'INVALID_PUBLIC_KEY', 'Device key must use curve P-256.');
  }
  const canonical = (key.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url');
  return { normalized: canonical, key, keyHash: hashSessionToken(canonical) };
}

function publicKeyFromStored(stored: string): crypto.KeyObject | null {
  try {
    return crypto.createPublicKey({ key: Buffer.from(stored, 'base64url'), format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

function verifyDeviceSignature(key: crypto.KeyObject, message: string, rawSignature: unknown): boolean {
  try {
    const sig = decodeBase64Url(rawSignature, 'signature', 256);
    // WebCrypto ECDSA P-256 returns a raw 64-byte r||s signature (IEEE P1363).
    if (sig.length !== 64) return false;
    return crypto.verify(
      'sha256',
      Buffer.from(message, 'utf8'),
      { key, dsaEncoding: 'ieee-p1363' } as crypto.VerifyKeyObjectInput,
      sig
    );
  } catch {
    return false;
  }
}

function signAccessToken(input: {
  sid: string;
  uid: string;
  did: string;
  role: string;
  exp: number;
  iat: number;
}): string {
  const body = Buffer.from(JSON.stringify({ v: 1, ...input }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', IDENTITY_TOKEN_SECRET).update(body).digest('base64url');
  return `${IDENTITY_TOKEN_PREFIX}${body}.${sig}`;
}

function parseAndVerifyAccessToken(rawToken: string): {
  sid: string;
  uid: string;
  did: string;
  role: string;
  exp: number;
} | null {
  try {
    const clean = String(rawToken || '').trim();
    if (!clean.startsWith(IDENTITY_TOKEN_PREFIX) || clean.length > 2048) return null;
    const rest = clean.slice(IDENTITY_TOKEN_PREFIX.length);
    const dot = rest.lastIndexOf('.');
    if (dot <= 0) return null;
    const body = rest.slice(0, dot);
    const sig = rest.slice(dot + 1);
    if (!body || !sig) return null;
    const expected = crypto.createHmac('sha256', IDENTITY_TOKEN_SECRET).update(body).digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload || payload.v !== 1) return null;
    if (typeof payload.sid !== 'string' || typeof payload.uid !== 'string' || typeof payload.did !== 'string') return null;
    if (typeof payload.role !== 'string' || typeof payload.exp !== 'number') return null;
    if (Date.now() >= payload.exp) return null;
    return { sid: payload.sid, uid: payload.uid, did: payload.did, role: payload.role, exp: payload.exp };
  } catch {
    return null;
  }
}

function getDeviceChallengePurpose(purpose: ChallengePurpose): DeviceChallengePurpose {
  switch (purpose) {
    case 'bootstrap':
      return 'enroll';
    case 'session':
      return 'login';
    case 'step_up':
      return 'step_up';
    case 'recovery':
      return 'recovery';
    case 'transfer':
      return 'transfer';
    case 'claim':
      return 'claim';
  }
}

function sendRestoreNotice(
  userId: string,
  kind: 'recovery_code' | 'device_transfer',
  deviceLabel: string,
  ipAddress?: string
): void {
  try {
    const title = kind === 'recovery_code' ? 'Account restored on a new device' : 'Account added on a new device';
    const body =
      kind === 'recovery_code'
        ? `Your account was restored with a recovery code on "${deviceLabel}". If this was not you, revoke that device and create new recovery codes right away.`
        : `Your account was added to "${deviceLabel}" with a device transfer code. If this was not you, revoke that device right away.`;
    notificationService.createNotification({
      userId,
      type: 'account',
      title,
      body,
      link: '/notifications',
      sourceRef: `identity:${kind}`,
    });
    sseManager.broadcastToUser(userId, 'identity:restore-notice', {
      kind,
      title,
      body,
      deviceLabel,
      occurredAt: new Date().toISOString(),
    });
  } catch {
    // Notice failure must not block the restore itself.
  }
}

function purgeExpiredDeviceChallenges(): void {
  try {
    db.prepare("DELETE FROM device_challenges WHERE datetime(expires_at) <= datetime('now')").run();
  } catch {
    // non-fatal cleanup
  }
}

function verifyAndConsumePow(
  challengeId: unknown,
  nonce: unknown,
  solution: unknown,
  ipAddress: string | undefined,
  userAgent: string | undefined
): void {
  const cleanId = typeof challengeId === 'string' ? challengeId.trim() : '';
  const cleanNonce = typeof nonce === 'string' ? nonce.trim() : '';
  const cleanSolution = typeof solution === 'string' ? solution.trim() : '';

  if (!cleanId || !cleanNonce || !cleanSolution) {
    recordSecurityEvent({
      eventType: 'BOT_CHALLENGE_FAILED',
      severity: 'warning',
      ipAddress,
      userAgent,
      details: { route: 'identity_bootstrap', reason: 'missing_pow_fields' },
    });
    throw new IdentityError(400, 'POW_REQUIRED', 'Proof-of-work check is missing. Refresh and try again.');
  }

  const row = db
    .prepare('SELECT id, nonce, difficulty, expires_at, used_at FROM bot_challenges WHERE id = ? AND nonce = ? LIMIT 1')
    .get(cleanId, cleanNonce) as
    | { id: string; nonce: string; difficulty: number; expires_at: string; used_at: string | null }
    | undefined;

  if (!row || row.used_at) {
    recordSecurityEvent({
      eventType: 'BOT_CHALLENGE_FAILED',
      severity: 'warning',
      ipAddress,
      userAgent,
      details: { route: 'identity_bootstrap', reason: row ? 'challenge_replayed' : 'challenge_not_found' },
    });
    throw new IdentityError(400, 'POW_INVALID', 'Proof-of-work check expired or already used. Refresh and try again.');
  }

  const expMs = tsMs(row.expires_at);
  if (!expMs || expMs <= Date.now()) {
    db.prepare("UPDATE bot_challenges SET used_at = CURRENT_TIMESTAMP WHERE id = ? AND used_at IS NULL").run(row.id);
    recordSecurityEvent({
      eventType: 'BOT_CHALLENGE_FAILED',
      severity: 'warning',
      ipAddress,
      userAgent,
      details: { route: 'identity_bootstrap', reason: 'challenge_expired' },
    });
    throw new IdentityError(400, 'POW_EXPIRED', 'Proof-of-work check expired. Refresh and try again.');
  }

  if (!verifyPowSolution(row.nonce, cleanSolution, row.difficulty)) {
    recordSecurityEvent({
      eventType: 'BOT_CHALLENGE_FAILED',
      severity: 'warning',
      ipAddress,
      userAgent,
      details: { route: 'identity_bootstrap', reason: 'invalid_solution' },
    });
    throw new IdentityError(400, 'POW_INVALID', 'Proof-of-work check failed. Please try again.');
  }

  const consumed = db
    .prepare('UPDATE bot_challenges SET used_at = CURRENT_TIMESTAMP WHERE id = ? AND used_at IS NULL')
    .run(row.id);
  if (Number(consumed.changes || 0) !== 1) {
    throw new IdentityError(400, 'POW_INVALID', 'Proof-of-work check already used. Refresh and try again.');
  }
}

function sanitizeDeviceLabel(raw: unknown, fallback: string): string {
  const clean = sanitizeInputText(typeof raw === 'string' ? raw : '', 60);
  return clean.length >= 2 ? clean : fallback;
}

function reserveGeneratedHandle(userId: string): string {
  for (let attempt = 0; attempt < 12; attempt++) {
    const candidate = `member_${randomString(HANDLE_LENGTH)}`;
    try {
      const inserted = db
        .prepare("INSERT OR IGNORE INTO handle_registry (handle_lower, user_id, source) VALUES (?, ?, 'assigned')")
        .run(candidate, userId);
      if (Number(inserted.changes || 0) !== 1) continue;

      const clash = db.prepare('SELECT 1 FROM users WHERE LOWER(handle) = ? LIMIT 1').get(candidate);
      if (!clash) return candidate;

      db.prepare('DELETE FROM handle_registry WHERE handle_lower = ? AND user_id = ?').run(candidate, userId);
    } catch {
      // try another candidate
    }
  }
  throw new IdentityError(500, 'HANDLE_GENERATION_FAILED', 'Unable to create an identity right now. Please try again.');
}

function deriveAvatarSeed(userId: string): string {
  return crypto
    .createHmac('sha256', IDENTITY_TOKEN_SECRET)
    .update(`avatar-seed:${userId}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

function createDeviceFamilySession(input: {
  userId: string;
  deviceId: string;
  role: string;
  ipAddress?: string;
  userAgent?: string;
}): {
  accessToken: string;
  refreshToken: string;
  familyId: string;
  expiresAt: string;
  refreshExpiresAt: string;
  maxExpiresAt: string;
  accessMaxAgeSeconds: number;
  refreshMaxAgeSeconds: number;
} {
  const policy = SESSION_POLICY;
  const nowMs = Date.now();
  const expiresMs = nowMs + policy.accessTtlMinutes * 60 * 1000;
  const refreshExpiresMs = nowMs + policy.refreshInactivityDays * 24 * 60 * 60 * 1000;
  const maxExpiresMs = nowMs + policy.sessionMaxLifetimeDays * 24 * 60 * 60 * 1000;

  // One active session family per device: sign-in on a device replaces its old session.
  const previousDeviceFamilies = db
    .prepare(
      `SELECT id FROM refresh_families
       WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL`
    )
    .all(input.userId, input.deviceId) as Array<{ id: string }>;
  for (const old of previousDeviceFamilies) {
    db.prepare(
      `UPDATE refresh_families
       SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'replaced_by_new_session'
       WHERE id = ? AND revoked_at IS NULL`
    ).run(old.id);
    db.prepare(
      `UPDATE refresh_tokens
       SET revoked_at = CURRENT_TIMESTAMP
       WHERE family_id = ? AND revoked_at IS NULL`
    ).run(old.id);
  }

  const activeFamilies = db
    .prepare(
      `SELECT id, device_id, last_used_at, created_at
       FROM refresh_families
       WHERE user_id = ?
         AND revoked_at IS NULL
         AND datetime(refresh_expires_at) > datetime('now')
         AND datetime(max_expires_at) > datetime('now')
       ORDER BY COALESCE(last_used_at, created_at) ASC, rowid ASC`
    )
    .all(input.userId) as Array<{ id: string; device_id: string }>;

  if (activeFamilies.length >= policy.maxActiveDevices) {
    const overflow = activeFamilies.length - policy.maxActiveDevices + 1;
    const evicted = activeFamilies.slice(0, overflow);
    for (const old of evicted) {
      db.prepare(
        `UPDATE refresh_families
         SET revoked_at = CURRENT_TIMESTAMP,
             revoked_reason = 'device_limit_exceeded'
         WHERE id = ? AND revoked_at IS NULL`
      ).run(old.id);
      db.prepare(
        `UPDATE refresh_tokens
         SET revoked_at = CURRENT_TIMESTAMP
         WHERE family_id = ? AND revoked_at IS NULL`
      ).run(old.id);
    }
    recordSecurityEvent({
      userId: input.userId,
      deviceId: input.deviceId,
      eventType: 'IDENTITY_DEVICE_LIMIT_EVICTION',
      severity: 'info',
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      details: {
        maxActiveDevices: policy.maxActiveDevices,
        evictedCount: evicted.length,
      },
    });
  }

  const familyId = `fam-${crypto.randomUUID()}`;
  const refreshToken = crypto.randomBytes(32).toString('base64url');
  const refreshTokenHash = hashSessionToken(refreshToken);
  const refreshTokenId = `rt-${crypto.randomUUID()}`;

  db.prepare(
    `INSERT INTO refresh_families (
       id, user_id, device_id, created_at, last_used_at, refresh_expires_at, max_expires_at
     ) VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?)`
  ).run(familyId, input.userId, input.deviceId, new Date(refreshExpiresMs).toISOString(), new Date(maxExpiresMs).toISOString());

  db.prepare(
    `INSERT INTO refresh_tokens (
       id, family_id, token_hash, generation, issued_at, expires_at
     ) VALUES (?, ?, ?, 0, CURRENT_TIMESTAMP, ?)`
  ).run(refreshTokenId, familyId, refreshTokenHash, new Date(refreshExpiresMs).toISOString());

  const accessToken = signAccessToken({
    sid: familyId,
    uid: input.userId,
    did: input.deviceId,
    role: input.role,
    iat: nowMs,
    exp: expiresMs,
  });

  return {
    accessToken,
    refreshToken,
    familyId,
    expiresAt: new Date(expiresMs).toISOString(),
    refreshExpiresAt: new Date(refreshExpiresMs).toISOString(),
    maxExpiresAt: new Date(maxExpiresMs).toISOString(),
    accessMaxAgeSeconds: Math.max(1, Math.floor((expiresMs - nowMs) / 1000)),
    refreshMaxAgeSeconds: Math.max(1, Math.floor((Math.min(refreshExpiresMs, maxExpiresMs) - nowMs) / 1000)),
  };
}

function loadChallengeRow(
  challengeId: unknown,
  purpose: DeviceChallengePurpose,
  ipAddress: string | undefined,
  userAgent: string | undefined
): { id: string; payload: Record<string, any> } {
  const cleanId = typeof challengeId === 'string' ? challengeId.trim() : '';
  if (!cleanId || cleanId.length > 90) {
    throw new IdentityError(400, 'CHALLENGE_INVALID', 'Security challenge is missing or not valid.');
  }
  const row = db
    .prepare(
      `SELECT id, purpose, payload_json, expires_at, used_at
       FROM device_challenges
       WHERE id = ? AND purpose = ?
       LIMIT 1`
    )
    .get(cleanId, purpose) as
    | { id: string; purpose: string; payload_json: string | null; expires_at: string; used_at: string | null }
    | undefined;

  if (!row || row.used_at) {
    recordSecurityEvent({
      eventType: 'IDENTITY_CHALLENGE_REJECTED',
      severity: 'warning',
      ipAddress,
      userAgent,
      details: { step: purpose, reason: row ? 'already_used' : 'missing_or_replayed' },
    });
    throw new IdentityError(400, 'CHALLENGE_INVALID', 'Security challenge expired or already used. Request a new one.');
  }

  const expMs = tsMs(row.expires_at);
  if (!expMs || expMs <= Date.now()) {
    db.prepare('DELETE FROM device_challenges WHERE id = ?').run(row.id);
    recordSecurityEvent({
      eventType: 'IDENTITY_CHALLENGE_REJECTED',
      severity: 'warning',
      ipAddress,
      userAgent,
      details: { step: purpose, reason: 'expired' },
    });
    throw new IdentityError(400, 'CHALLENGE_EXPIRED', 'Security challenge expired. Request a new one.');
  }

  let payload: Record<string, any> = {};
  try {
    payload = JSON.parse(row.payload_json || '{}');
  } catch {
    payload = {};
  }
  return { id: row.id, payload };
}

export const identityService = {
  issueChallenge(
    input: { purpose?: unknown; publicKey?: unknown; deviceId?: unknown },
    ipAddress?: string
  ): { challengeId: string; challenge: string; purpose: ChallengePurpose; expiresAt: string; expiresInSeconds: number } {
    const requestedPurpose = typeof input?.purpose === 'string' ? input.purpose : '';
    const purpose = (['bootstrap', 'session', 'step_up', 'recovery', 'transfer', 'claim'].includes(requestedPurpose)
      ? requestedPurpose
      : null) as ChallengePurpose | null;
    if (!purpose) {
      throw new IdentityError(400, 'INVALID_PURPOSE', 'Challenge purpose is not valid.');
    }

    const ipBucket = `idchal:${ipAddress || 'unknown'}`;
    if (!checkRateLimit(ipBucket, MAX_CHALLENGE_ISSUES_PER_HOUR, 60 * 60 * 1000, ipAddress)) {
      recordSecurityEvent({
        eventType: 'IDENTITY_RATE_LIMITED',
        severity: 'warning',
        ipAddress,
        details: { route: 'identity_challenge' },
      });
      throw new IdentityError(429, 'RATE_LIMITED', 'Too many challenge requests. Wait a moment and try again.', 900);
    }
    recordRateLimitEvent(ipBucket, false, ipAddress);

    purgeExpiredDeviceChallenges();

    let publicKeyHash: string | null = null;
    let deviceId: string | null = null;
    let deviceUserId: string | null = null;

    if (purpose === 'bootstrap' || purpose === 'recovery' || purpose === 'transfer' || purpose === 'claim') {
      const validated = normalizePublicKey(input?.publicKey);
      publicKeyHash = validated.keyHash;
    } else {
      const cleanDeviceId = typeof input?.deviceId === 'string' ? input.deviceId.trim() : '';
      if (!/^dev-[0-9a-f-]{36}$/i.test(cleanDeviceId)) {
        throw new IdentityError(400, 'INVALID_DEVICE', 'Device identifier is missing or not valid.');
      }
      const deviceRow = db
        .prepare('SELECT id, user_id FROM devices WHERE id = ? AND revoked_at IS NULL LIMIT 1')
        .get(cleanDeviceId) as { id: string; user_id: string } | undefined;
      if (!deviceRow) {
        recordSecurityEvent({
          eventType: 'IDENTITY_CHALLENGE_REJECTED',
          severity: 'warning',
          ipAddress,
          details: { step: 'identity_challenge', reason: 'unknown_device' },
        });
        throw new IdentityError(400, 'INVALID_DEVICE', 'Device not found or revoked.');
      }
      deviceId = deviceRow.id;
      deviceUserId = deviceRow.user_id;
    }

    const challengeId = `chg-${crypto.randomUUID()}`;
    const challenge = crypto.randomBytes(32).toString('base64url');
    const expiresAtMs = Date.now() + CHALLENGE_TTL_SECONDS * 1000;
    const payload =
      purpose === 'bootstrap' || purpose === 'recovery' || purpose === 'transfer' || purpose === 'claim'
        ? { challenge, publicKeyHash }
        : purpose === 'step_up'
          ? { challenge, deviceId, action: 'recovery_codes' }
          : { challenge, deviceId };

    db.prepare(
      `INSERT INTO device_challenges (
         id, purpose, user_id, device_id, challenge_hash, payload_json, expires_at, ip_address
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      challengeId,
      getDeviceChallengePurpose(purpose),
      deviceUserId,
      deviceId,
      hashSessionToken(challenge),
      JSON.stringify(payload),
      new Date(expiresAtMs).toISOString(),
      ipAddress || null
    );

    return {
      challengeId,
      challenge,
      purpose,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresInSeconds: CHALLENGE_TTL_SECONDS,
    };
  },

  bootstrap(
    input: {
      challengeId?: unknown;
      challenge?: unknown;
      signature?: unknown;
      publicKey?: unknown;
      deviceLabel?: unknown;
      botChallengeId?: unknown;
      botChallengeNonce?: unknown;
      botChallengeSolution?: unknown;
    },
    ipAddress?: string,
    userAgent?: string
  ): any {
    const ipBucket = `idboot:${ipAddress || 'unknown'}`;
    const ipDailyBucket = `idbootd:${ipAddress || 'unknown'}`;
    if (!checkRateLimit(ipBucket, MAX_BOOTSTRAP_ATTEMPTS_PER_HOUR, 60 * 60 * 1000, ipAddress)) {
      recordSecurityEvent({
        eventType: 'IDENTITY_RATE_LIMITED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_bootstrap', scope: 'ip_hour' },
      });
      throw new IdentityError(429, 'RATE_LIMITED', 'Too many account creation attempts. Please wait before trying again.', 3600);
    }
    if (!checkRateLimit(ipDailyBucket, getMaxBootstrapPerIpPerDay(), 24 * 60 * 60 * 1000, ipAddress)) {
      recordSecurityEvent({
        eventType: 'IDENTITY_RATE_LIMITED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_bootstrap', scope: 'ip_daily' },
      });
      throw new IdentityError(429, 'RATE_LIMITED', 'Too many account creation attempts from this network. Please wait before trying again.', 86400);
    }
    recordRateLimitEvent(ipBucket, false, ipAddress);
    recordRateLimitEvent(ipDailyBucket, false, ipAddress);

    try {
      const regSetting = db
        .prepare("SELECT value FROM website_settings WHERE key = 'allow_new_registrations'")
        .get() as { value?: string } | undefined;
      if (regSetting?.value === 'false') {
        throw new IdentityError(403, 'REGISTRATION_PAUSED', 'New account creation is temporarily paused by administration.');
      }
    } catch (err: any) {
      if (err instanceof IdentityError) throw err;
    }

    verifyAndConsumePow(
      input?.botChallengeId,
      input?.botChallengeNonce,
      input?.botChallengeSolution,
      ipAddress,
      userAgent
    );

    const { normalized: normalizedPublicKey, key: publicKeyObject, keyHash } = normalizePublicKey(input?.publicKey);
    const challengeRow = loadChallengeRow(input?.challengeId, 'enroll', ipAddress, userAgent);

    const payloadChallenge = typeof challengeRow.payload?.challenge === 'string' ? challengeRow.payload.challenge : '';
    const payloadKeyHash = typeof challengeRow.payload?.publicKeyHash === 'string' ? challengeRow.payload.publicKeyHash : '';
    const suppliedChallenge = typeof input?.challenge === 'string' ? input.challenge.trim() : '';

    if (!payloadChallenge || suppliedChallenge !== payloadChallenge || payloadKeyHash !== keyHash) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        eventType: 'IDENTITY_CHALLENGE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_bootstrap', reason: 'challenge_or_key_mismatch' },
      });
      throw new IdentityError(400, 'CHALLENGE_MISMATCH', 'Security challenge does not match this device key. Request a new one.');
    }

    if (!verifyDeviceSignature(publicKeyObject, payloadChallenge, input?.signature)) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        eventType: 'IDENTITY_SIGNATURE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_bootstrap' },
      });
      throw new IdentityError(401, 'SIGNATURE_INVALID', 'Device signature is not valid.');
    }

    const existingDevice = db
      .prepare('SELECT id FROM devices WHERE public_key = ? LIMIT 1')
      .get(normalizedPublicKey);
    if (existingDevice) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      throw new IdentityError(409, 'DEVICE_ALREADY_REGISTERED', 'This device is already registered. Sign in with it instead.');
    }

    const parsedDevice = parseDeviceFromUserAgent(userAgent);
    const deviceLabel = sanitizeDeviceLabel(input?.deviceLabel, parsedDevice.deviceName);
    const deviceId = `dev-${crypto.randomUUID()}`;
    const userId = crypto.randomUUID();

    const created = runInTransaction(() => {
      const consumed = db
        .prepare('DELETE FROM device_challenges WHERE id = ? AND used_at IS NULL')
        .run(challengeRow.id);
      if (Number(consumed.changes || 0) !== 1) {
        throw new IdentityError(400, 'CHALLENGE_INVALID', 'Security challenge expired or already used. Request a new one.');
      }

      // Insert the user row first so the handle registry foreign key can point at it.
      db.prepare(
        `INSERT INTO users (
           id, matric_number, email, username, password_hash,
           role, status, is_verified, accepted_terms_at, accepted_terms_version,
           handle, identity_state, password_retired_at
         ) VALUES (?, ?, NULL, NULL, ?, 'student', 'active', 0, NULL, NULL, NULL, 'active', CURRENT_TIMESTAMP)`
      ).run(userId, `ID-${userId}`.slice(0, 40), '!DEVICE_ONLY');

      const finalHandle = reserveGeneratedHandle(userId);
      const displayName = `Member ${finalHandle.slice(-4).toUpperCase()}`;
      const avatarSeed = deriveAvatarSeed(userId);
      const avatarBg = AVATAR_BG_PALETTE[parseInt(avatarSeed.slice(0, 2), 16) % AVATAR_BG_PALETTE.length];
      const initials = `M${finalHandle.slice(-1).toUpperCase()}`;

      db.prepare('UPDATE users SET handle = ? WHERE id = ?').run(finalHandle, userId);

      db.prepare(
        `INSERT INTO user_profiles (
           id, user_id, name, handle, department, school, level, hall_of_residence,
           campus, bio, avatar_initials, avatar_bg, verified, is_private,
           allow_anonymous_posts, show_online_status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Obanla', '', ?, ?, 0, 0, 1, 1)`
      ).run(
        `p-${userId}`,
        userId,
        displayName,
        `@${finalHandle}`,
        'Student Community',
        'Independent Student Community',
        'Member',
        'Campus',
        initials,
        avatarBg
      );

      db.prepare("INSERT OR IGNORE INTO user_trust_levels (user_id, level) VALUES (?, 'new')").run(userId);

      db.prepare(
        `INSERT INTO devices (
           id, user_id, public_key, algorithm, label, platform, created_at, last_seen_at
         ) VALUES (?, ?, ?, 'ES256', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      ).run(deviceId, userId, normalizedPublicKey, deviceLabel, parsedDevice.deviceType);

      const session = createDeviceFamilySession({
        userId,
        deviceId,
        role: 'student',
        ipAddress,
        userAgent,
      });

      return { userId, deviceId, handle: finalHandle, displayName, avatarSeed, session };
    });

    recordSecurityEvent({
      userId: created.userId,
      deviceId: created.deviceId,
      eventType: 'IDENTITY_CREATED',
      severity: 'info',
      ipAddress,
      userAgent,
      deviceName: deviceLabel,
      details: { handle: created.handle, deviceType: parsedDevice.deviceType },
    });

    const profile = userService.getProfileByUserId(created.userId, created.userId, 'student');

    return {
      authenticated: true,
      user: {
        id: created.userId,
        handle: created.handle,
        displayName: created.displayName,
        role: 'student',
        avatarSeed: created.avatarSeed,
      },
      profile,
      deviceId: created.deviceId,
      tokens: created.session,
    };
  },

  signInWithDevice(
    input: { deviceId?: unknown; challengeId?: unknown; signature?: unknown },
    ipAddress?: string,
    userAgent?: string
  ): any {
    const cleanDeviceId = typeof input?.deviceId === 'string' ? input.deviceId.trim() : '';
    if (!/^dev-[0-9a-f-]{36}$/i.test(cleanDeviceId)) {
      throw new IdentityError(400, 'INVALID_DEVICE', 'Device identifier is missing or not valid.');
    }

    const ipBucket = `idsess:${ipAddress || 'unknown'}`;
    const deviceBucket = `idsessd:${cleanDeviceId.toLowerCase()}`;
    if (
      !checkRateLimit(ipBucket, MAX_SESSION_ATTEMPTS_PER_15M, 15 * 60 * 1000, ipAddress) ||
      !checkRateLimit(deviceBucket, MAX_SESSION_ATTEMPTS_PER_DEVICE_15M, 15 * 60 * 1000)
    ) {
      recordSecurityEvent({
        eventType: 'IDENTITY_RATE_LIMITED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_session' },
      });
      throw new IdentityError(429, 'RATE_LIMITED', 'Too many sign-in attempts. Please wait and try again.', 900);
    }
    recordRateLimitEvent(ipBucket, false, ipAddress);

    const device = db
      .prepare('SELECT id, user_id, public_key, label, revoked_at FROM devices WHERE id = ? LIMIT 1')
      .get(cleanDeviceId) as
      | { id: string; user_id: string; public_key: string; label: string | null; revoked_at: string | null }
      | undefined;
    if (!device || device.revoked_at) {
      recordRateLimitEvent(deviceBucket, false);
      recordSecurityEvent({
        eventType: 'IDENTITY_SESSION_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { reason: 'device_unknown_or_revoked' },
      });
      throw new IdentityError(401, 'DEVICE_NOT_RECOGNIZED', 'This device is not registered. Restore your account instead.');
    }

    const challengeRow = loadChallengeRow(input?.challengeId, 'login', ipAddress, userAgent);
    const payloadChallenge = typeof challengeRow.payload?.challenge === 'string' ? challengeRow.payload.challenge : '';
    const payloadDeviceId = typeof challengeRow.payload?.deviceId === 'string' ? challengeRow.payload.deviceId : '';
    if (!payloadChallenge || payloadDeviceId !== device.id) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordRateLimitEvent(deviceBucket, false);
      recordSecurityEvent({
        eventType: 'IDENTITY_SESSION_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { reason: 'challenge_device_mismatch' },
      });
      throw new IdentityError(400, 'CHALLENGE_MISMATCH', 'Security challenge does not match this device. Request a new one.');
    }

    const storedKey = publicKeyFromStored(device.public_key);
    if (!storedKey || !verifyDeviceSignature(storedKey, payloadChallenge, input?.signature)) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordRateLimitEvent(deviceBucket, false);
      recordSecurityEvent({
        userId: device.user_id,
        deviceId: device.id,
        eventType: 'IDENTITY_SIGNATURE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_session' },
      });
      throw new IdentityError(401, 'SIGNATURE_INVALID', 'Device signature is not valid.');
    }

    const userRow = db
      .prepare('SELECT id, role, status, handle FROM users WHERE id = ? LIMIT 1')
      .get(device.user_id) as { id: string; role: string; status: string; handle: string | null } | undefined;
    if (!userRow) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      throw new IdentityError(401, 'DEVICE_NOT_RECOGNIZED', 'This device is not registered. Restore your account instead.');
    }
    if (userRow.role !== 'student') {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        userId: userRow.id,
        deviceId: device.id,
        eventType: 'IDENTITY_SESSION_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { reason: 'role_not_eligible' },
      });
      throw new IdentityError(403, 'NOT_ELIGIBLE', 'Device sign-in is not available for this account.');
    }
    if (userRow.status !== 'active') {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      throw new IdentityError(403, 'ACCOUNT_UNAVAILABLE', 'This account is not active.');
    }

    const session = runInTransaction(() => {
      const consumed = db
        .prepare('DELETE FROM device_challenges WHERE id = ? AND used_at IS NULL')
        .run(challengeRow.id);
      if (Number(consumed.changes || 0) !== 1) {
        throw new IdentityError(400, 'CHALLENGE_INVALID', 'Security challenge expired or already used. Request a new one.');
      }

      db.prepare('UPDATE devices SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?').run(device.id);

      const createdSession = createDeviceFamilySession({
        userId: userRow.id,
        deviceId: device.id,
        role: 'student',
        ipAddress,
        userAgent,
      });

      return createdSession;
    });

    recordSecurityEvent({
      userId: userRow.id,
      deviceId: device.id,
      eventType: 'IDENTITY_SESSION_CREATED',
      severity: 'info',
      ipAddress,
      userAgent,
      details: { deviceLabel: device.label || 'Web device' },
    });

    const profile = userService.getProfileByUserId(userRow.id, userRow.id, 'student');

    return {
      authenticated: true,
      user: {
        id: userRow.id,
        handle: userRow.handle || '',
        displayName: profile?.name || 'Member',
        role: 'student',
        avatarSeed: deriveAvatarSeed(userRow.id),
      },
      profile,
      deviceId: device.id,
      tokens: session,
    };
  },

  /**
   * Binds the current device to an existing username/password student account
   * after the old password is verified once. Uses the legacy hash verifier,
   * upgrades the hash to Argon2id on success, and shares the old login lockout
   * and rate-limit tables. Admin and Moderator accounts are never claimable.
   */
  claimLegacyDevice(
    input: {
      username?: unknown;
      identifier?: unknown;
      password?: unknown;
      publicKey?: unknown;
      challengeId?: unknown;
      challenge?: unknown;
      signature?: unknown;
      deviceLabel?: unknown;
    },
    ipAddress?: string,
    userAgent?: string
  ): any {
    const rawIdentifier =
      typeof input?.username === 'string'
        ? input.username
        : typeof input?.identifier === 'string'
          ? input.identifier
          : '';
    const trimmedId = rawIdentifier.trim().slice(0, 64);
    const password = typeof input?.password === 'string' ? input.password : '';
    if (!trimmedId || !password) {
      throw new IdentityError(400, 'INVALID_INPUT', 'Please provide your @username and password.');
    }
    const handleCandidate = trimmedId.startsWith('@') ? trimmedId : `@${trimmedId}`;
    const GENERIC_CLAIM_ERROR = 'Invalid username or password.';

    const failClaim: (opts: {
      identifier: string;
      reason: string;
      userId?: string;
      challengeIdToDelete?: string;
    }) => never = (opts) => {
      if (opts.challengeIdToDelete) {
        db.prepare('DELETE FROM device_challenges WHERE id = ?').run(opts.challengeIdToDelete);
      }
      authService.recordLoginAttempt(trimmedId, false, ipAddress, opts.userId ?? null);
      const updatedRl = authService.getLoginRateLimitStatus(trimmedId, ipAddress);
      recordSecurityEvent({
        userId: opts.userId,
        eventType: 'IDENTITY_CLAIM_FAILED',
        severity: 'warning',
        identifier: opts.identifier,
        ipAddress,
        userAgent,
        details: { reason: opts.reason },
      });
      if (opts.userId && !updatedRl.allowed) {
        recordSecurityEvent({
          userId: opts.userId,
          eventType: 'FAILED_LOGIN_BURST',
          severity: 'high',
          identifier: opts.identifier,
          ipAddress,
          userAgent,
          details: { failureCount24h: updatedRl.failureCount24h, scope: updatedRl.scope },
        });
      }
      throw new IdentityError(401, 'CLAIM_FAILED', GENERIC_CLAIM_ERROR);
    };

    // Same per-IP and per-(account, IP) cooldown checks and lockouts as legacy login.
    const rateLimit = authService.getLoginRateLimitStatus(trimmedId, ipAddress);
    if (!rateLimit.allowed) {
      recordSecurityEvent({
        eventType: 'IDENTITY_CLAIM_RATE_LIMITED',
        severity: rateLimit.failureCount24h >= 8 ? 'high' : 'warning',
        identifier: trimmedId,
        ipAddress,
        userAgent,
        details: {
          scope: rateLimit.scope,
          retryAfterSeconds: rateLimit.retryAfterSeconds,
          failureCount24h: rateLimit.failureCount24h,
        },
      });
      throw new IdentityError(
        429,
        'RATE_LIMITED',
        `Too many failed login attempts. Try again in ${Math.ceil(rateLimit.retryAfterSeconds / 60)} minute(s).`,
        rateLimit.retryAfterSeconds
      );
    }

    if (password.length > 128) {
      equalizePasswordTiming('invalid');
      failClaim({ identifier: trimmedId, reason: 'invalid_password_length' });
    }

    const { normalized: normalizedPublicKey, key: publicKeyObject, keyHash } = normalizePublicKey(input?.publicKey);
    const challengeRow = loadChallengeRow(input?.challengeId, 'claim', ipAddress, userAgent);
    const payloadChallenge = typeof challengeRow.payload?.challenge === 'string' ? challengeRow.payload.challenge : '';
    const payloadKeyHash = typeof challengeRow.payload?.publicKeyHash === 'string' ? challengeRow.payload.publicKeyHash : '';
    const suppliedChallenge = typeof input?.challenge === 'string' ? input.challenge.trim() : '';

    if (!payloadChallenge || suppliedChallenge !== payloadChallenge || payloadKeyHash !== keyHash) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        eventType: 'IDENTITY_CHALLENGE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_claim_legacy', reason: 'challenge_or_key_mismatch' },
      });
      throw new IdentityError(400, 'CHALLENGE_MISMATCH', 'Security challenge does not match this device key. Request a new one.');
    }

    if (!verifyDeviceSignature(publicKeyObject, payloadChallenge, input?.signature)) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        eventType: 'IDENTITY_SIGNATURE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_claim_legacy' },
      });
      throw new IdentityError(401, 'SIGNATURE_INVALID', 'Device signature is not valid.');
    }

    const userRow = db
      .prepare(
        `SELECT u.id, u.username, u.role, u.status, u.password_hash, u.handle,
                pr.handle AS profile_handle, pr.name AS profile_name
         FROM users u
         LEFT JOIN user_profiles pr ON pr.user_id = u.id
         WHERE LOWER(COALESCE(u.username, '')) = LOWER(?)
            OR LOWER(COALESCE(u.username, '')) = LOWER(?)
            OR LOWER(COALESCE(pr.handle, '')) = LOWER(?)
            OR LOWER(COALESCE(pr.handle, '')) = LOWER(?)
         LIMIT 1`
      )
      .get(trimmedId, handleCandidate, trimmedId, handleCandidate) as
      | {
          id: string;
          username: string | null;
          role: string;
          status: string;
          password_hash: string;
          handle: string | null;
          profile_handle: string | null;
          profile_name: string | null;
        }
      | undefined;

    // Unknown account and privileged account both fail with the same public error.
    if (!userRow || userRow.role !== 'student') {
      if (userRow) {
        // Do the same password work so timing does not reveal that this is an admin/moderator account.
        try {
          verifyPassword(password, userRow.password_hash);
        } catch {
          // ignore
        }
        recordSecurityEvent({
          userId: userRow.id,
          eventType: 'PRIVILEGED_CLAIM_ATTEMPT',
          severity: 'high',
          identifier: userRow.username || trimmedId,
          ipAddress,
          userAgent,
          details: { role: userRow.role },
        });
        failClaim({
          identifier: trimmedId,
          reason: 'role_not_claimable',
          userId: userRow.id,
          challengeIdToDelete: challengeRow.id,
        });
      }
      equalizePasswordTiming(password);
      failClaim({ identifier: trimmedId, reason: 'unknown_account', challengeIdToDelete: challengeRow.id });
    }

    if (!verifyPassword(password, userRow.password_hash)) {
      failClaim({
        identifier: trimmedId,
        reason: 'invalid_password',
        userId: userRow.id,
        challengeIdToDelete: challengeRow.id,
      });
    }

    if (userRow.status === 'suspended') {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      throw new IdentityError(403, 'ACCOUNT_SUSPENDED', 'This account has been suspended by moderation.');
    }

    const upgradedHash = needsPasswordRehash(userRow.password_hash) ? hashPassword(password) : null;
    const parsedDevice = parseDeviceFromUserAgent(userAgent);
    const deviceLabel = sanitizeDeviceLabel(input?.deviceLabel, parsedDevice.deviceName);

    // A public key can belong to only one device row. Same account + active key reuses that device row.
    const existingByKey = db
      .prepare('SELECT id, user_id, revoked_at FROM devices WHERE public_key = ? LIMIT 1')
      .get(normalizedPublicKey) as { id: string; user_id: string; revoked_at: string | null } | undefined;
    if (existingByKey && (existingByKey.user_id !== userRow.id || existingByKey.revoked_at)) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      throw new IdentityError(409, 'DEVICE_ALREADY_REGISTERED', 'This device is already registered.');
    }

    const newDeviceId = `dev-${crypto.randomUUID()}`;

    const claimed = runInTransaction(() => {
      const consumed = db
        .prepare('DELETE FROM device_challenges WHERE id = ? AND used_at IS NULL')
        .run(challengeRow.id);
      if (Number(consumed.changes || 0) !== 1) {
        throw new IdentityError(400, 'CHALLENGE_INVALID', 'Security challenge expired or already used. Request a new one.');
      }

      let deviceId = newDeviceId;
      if (existingByKey) {
        deviceId = existingByKey.id;
        db.prepare('UPDATE devices SET label = ?, last_seen_at = CURRENT_TIMESTAMP WHERE id = ?').run(
          deviceLabel,
          deviceId
        );
      } else {
        db.prepare(
          `INSERT INTO devices (
             id, user_id, public_key, algorithm, label, platform, created_at, last_seen_at
           ) VALUES (?, ?, ?, 'ES256', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
        ).run(deviceId, userRow.id, normalizedPublicKey, deviceLabel, parsedDevice.deviceType);
      }

      if (upgradedHash) {
        db.prepare('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
          upgradedHash,
          userRow.id
        );
      }

      db.prepare(
        `INSERT OR IGNORE INTO identity_claims (id, user_id, method, device_id, ip_address, user_agent)
         VALUES (?, ?, 'legacy_password', ?, ?, ?)`
      ).run(`claim-${crypto.randomUUID()}`, userRow.id, deviceId, ipAddress || null, userAgent || null);

      db.prepare(
        `UPDATE users
         SET identity_state = CASE WHEN identity_state = 'legacy' THEN 'claimed' ELSE identity_state END,
             claimed_at = COALESCE(claimed_at, CURRENT_TIMESTAMP),
             last_reauthenticated_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(userRow.id);

      const session = createDeviceFamilySession({
        userId: userRow.id,
        deviceId,
        role: 'student',
        ipAddress,
        userAgent,
      });

      return { deviceId, session };
    });

    authService.recordLoginAttempt(trimmedId, true, ipAddress, userRow.id);

    if (upgradedHash) {
      recordSecurityEvent({
        userId: userRow.id,
        deviceId: claimed.deviceId,
        eventType: 'PASSWORD_REHASHED_ARGON2ID',
        severity: 'info',
        identifier: userRow.username || trimmedId,
        ipAddress,
        userAgent,
      });
    }

    recordSecurityEvent({
      userId: userRow.id,
      deviceId: claimed.deviceId,
      eventType: 'IDENTITY_LEGACY_CLAIMED',
      severity: 'info',
      ipAddress,
      userAgent,
      deviceName: deviceLabel,
      details: { method: 'legacy_password', deviceType: parsedDevice.deviceType },
    });

    const profile = userService.getProfileByUserId(userRow.id, userRow.id, 'student');
    const rawHandle = String(userRow.handle || userRow.profile_handle || userRow.username || '').replace(/^@/, '');

    return {
      authenticated: true,
      claimed: true,
      user: {
        id: userRow.id,
        handle: rawHandle,
        displayName: profile?.name || userRow.profile_name || 'Member',
        role: 'student',
        avatarSeed: deriveAvatarSeed(userRow.id),
      },
      profile,
      deviceId: claimed.deviceId,
      tokens: claimed.session,
    };
  },

  /**
   * Creates 10 new single-use recovery codes. Requires a signed step-up challenge
   * from the active device that owns the current identity session.
   * Shown once; only salted hashes are stored.
   */
  rotateRecoveryCodes(
    input: { challengeId?: unknown; signature?: unknown },
    context: { userId: string; deviceId: string },
    ipAddress?: string,
    userAgent?: string
  ): { recoveryCodes: string[]; remainingCount: number; totalCount: number; generatedAt: string } {
    const bucket = `idrc:${context.userId}`;
    recordRateLimitEvent(bucket, false, ipAddress);
    if (!checkRateLimit(bucket, MAX_RECOVERY_CODE_ROTATIONS_PER_HOUR, 60 * 60 * 1000)) {
      recordSecurityEvent({
        userId: context.userId,
        deviceId: context.deviceId,
        eventType: 'IDENTITY_RATE_LIMITED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_recovery_codes' },
      });
      throw new IdentityError(429, 'RATE_LIMITED', 'Too many recovery code requests. Please wait and try again.', 3600);
    }

    const device = db
      .prepare('SELECT id, user_id, public_key, revoked_at FROM devices WHERE id = ? AND user_id = ? LIMIT 1')
      .get(context.deviceId, context.userId) as
      | { id: string; user_id: string; public_key: string; revoked_at: string | null }
      | undefined;
    if (!device || device.revoked_at) {
      recordSecurityEvent({
        userId: context.userId,
        deviceId: context.deviceId,
        eventType: 'IDENTITY_RECOVERY_CODES_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { reason: 'device_not_active' },
      });
      throw new IdentityError(401, 'DEVICE_NOT_RECOGNIZED', 'This device is not active for this account.');
    }

    const challengeRow = loadChallengeRow(input?.challengeId, 'step_up', ipAddress, userAgent);
    const payloadChallenge = typeof challengeRow.payload?.challenge === 'string' ? challengeRow.payload.challenge : '';
    const payloadDeviceId = typeof challengeRow.payload?.deviceId === 'string' ? challengeRow.payload.deviceId : '';
    const payloadAction = typeof challengeRow.payload?.action === 'string' ? challengeRow.payload.action : '';
    if (!payloadChallenge || payloadDeviceId !== context.deviceId || payloadAction !== 'recovery_codes') {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        userId: context.userId,
        deviceId: context.deviceId,
        eventType: 'IDENTITY_RECOVERY_CODES_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { reason: 'challenge_mismatch' },
      });
      throw new IdentityError(400, 'CHALLENGE_MISMATCH', 'Security challenge does not match this device. Request a new one.');
    }

    const storedKey = publicKeyFromStored(device.public_key);
    if (!storedKey || !verifyDeviceSignature(storedKey, payloadChallenge, input?.signature)) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        userId: context.userId,
        deviceId: context.deviceId,
        eventType: 'IDENTITY_SIGNATURE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_recovery_codes' },
      });
      throw new IdentityError(401, 'SIGNATURE_INVALID', 'Device signature is not valid.');
    }

    const plainCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    const generatedAt = new Date().toISOString();
    const batchId = `rcb-${crypto.randomUUID()}`;

    runInTransaction(() => {
      const consumed = db
        .prepare('DELETE FROM device_challenges WHERE id = ? AND used_at IS NULL')
        .run(challengeRow.id);
      if (Number(consumed.changes || 0) !== 1) {
        throw new IdentityError(400, 'CHALLENGE_INVALID', 'Security challenge expired or already used. Request a new one.');
      }

      db.prepare(
        `UPDATE recovery_codes
         SET invalidated_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL`
      ).run(context.userId);

      db.prepare(
        'INSERT INTO recovery_code_batches (id, user_id, code_count) VALUES (?, ?, ?)'
      ).run(batchId, context.userId, plainCodes.length);

      const insertStmt = db.prepare(
        `INSERT INTO recovery_codes (id, user_id, code_salt, code_hash, batch_id)
         VALUES (?, ?, ?, ?, ?)`
      );
      for (const plainCode of plainCodes) {
        const normalized = normalizeRecoveryCode(plainCode);
        const { salt, hash } = hashRecoveryCode(normalized);
        insertStmt.run(`rc-${crypto.randomUUID()}`, context.userId, salt, hash, batchId);
      }

      db.prepare(
        `UPDATE users
         SET recovery_codes_generated_at = ?,
             recovery_codes_remaining = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(generatedAt, plainCodes.length, context.userId);
    });

    recordSecurityEvent({
      userId: context.userId,
      deviceId: context.deviceId,
      eventType: 'IDENTITY_RECOVERY_CODES_GENERATED',
      severity: 'info',
      ipAddress,
      userAgent,
      details: { count: plainCodes.length, method: 'step_up_signature' },
    });

    try {
      notificationService.createNotification({
        userId: context.userId,
        type: 'account',
        title: 'New recovery codes created',
        body: 'A new set of 10 single-use recovery codes was created. Older unused codes no longer work.',
        link: '/notifications',
        sourceRef: 'identity:recovery_codes',
      });
    } catch {
      // Notification failure must not hide the one-time codes.
    }

    return {
      recoveryCodes: plainCodes,
      remainingCount: plainCodes.length,
      totalCount: RECOVERY_CODE_COUNT,
      generatedAt,
    };
  },

  /**
   * Restores an account on a new device with handle + one unused recovery code.
   * Unknown handles and wrong codes return the same error and similar work.
   * Never accepts a user id, display name or profile id for lookup.
   */
  restoreWithCode(
    input: {
      handle?: unknown;
      code?: unknown;
      publicKey?: unknown;
      challengeId?: unknown;
      challenge?: unknown;
      signature?: unknown;
      deviceLabel?: unknown;
    },
    ipAddress?: string,
    userAgent?: string
  ): any {
    const ipBucket = `idrest_ip:${ipAddress || 'unknown'}`;
    if (!checkRateLimit(ipBucket, MAX_RESTORE_ATTEMPTS_PER_IP_15M, 15 * 60 * 1000, ipAddress)) {
      recordSecurityEvent({
        eventType: 'IDENTITY_RATE_LIMITED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_restore_code', scope: 'ip' },
      });
      throw new IdentityError(429, 'RATE_LIMITED', 'Too many recovery attempts. Please wait and try again.', 900);
    }

    const rawHandle = typeof input?.handle === 'string'
      ? input.handle.trim().toLowerCase().replace(/^@+/, '')
      : '';
    const identityBucket = `idrest_id:${rawHandle || 'missing'}`;
    if (!checkRateLimit(identityBucket, MAX_RESTORE_ATTEMPTS_PER_IDENTITY_15M, 15 * 60 * 1000)) {
      recordSecurityEvent({
        eventType: 'IDENTITY_RATE_LIMITED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_restore_code', scope: 'identity' },
      });
      throw new IdentityError(429, 'RATE_LIMITED', 'Too many recovery attempts. Please wait and try again.', 900);
    }

    const { normalized: normalizedPublicKey, key: publicKeyObject, keyHash } = normalizePublicKey(input?.publicKey);
    const challengeRow = loadChallengeRow(input?.challengeId, 'recovery', ipAddress, userAgent);
    const payloadChallenge = typeof challengeRow.payload?.challenge === 'string' ? challengeRow.payload.challenge : '';
    const payloadKeyHash = typeof challengeRow.payload?.publicKeyHash === 'string' ? challengeRow.payload.publicKeyHash : '';
    const suppliedChallenge = typeof input?.challenge === 'string' ? input.challenge.trim() : '';

    if (!payloadChallenge || suppliedChallenge !== payloadChallenge || payloadKeyHash !== keyHash) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        eventType: 'IDENTITY_CHALLENGE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_restore_code', reason: 'challenge_or_key_mismatch' },
      });
      throw new IdentityError(400, 'CHALLENGE_MISMATCH', 'Security challenge does not match this device key. Request a new one.');
    }

    if (!verifyDeviceSignature(publicKeyObject, payloadChallenge, input?.signature)) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        eventType: 'IDENTITY_SIGNATURE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_restore_code' },
      });
      throw new IdentityError(401, 'SIGNATURE_INVALID', 'Device signature is not valid.');
    }

    const failRestore = (userIdForEvent?: string): never => {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordRateLimitEvent(ipBucket, false, ipAddress);
      recordRateLimitEvent(identityBucket, false, ipAddress);
      recordSecurityEvent({
        userId: userIdForEvent,
        eventType: 'IDENTITY_RECOVERY_CODE_FAILED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_restore_code' },
      });
      throw new IdentityError(401, 'RESTORE_FAILED', 'Recovery failed. Check your handle and code.');
    };

    const normalizedCode = normalizeRecoveryCode(input?.code);
    const user = rawHandle
      ? (db
          .prepare(
            `SELECT u.id, u.role, u.status, u.handle
             FROM users u
             LEFT JOIN user_profiles pr ON pr.user_id = u.id
             WHERE LOWER(COALESCE(u.handle, '')) = ?
                OR LOWER(REPLACE(COALESCE(pr.handle, ''), '@', '')) = ?
             LIMIT 1`
          )
          .get(rawHandle, rawHandle) as
          | { id: string; role: string; status: string; handle: string | null }
          | undefined)
      : undefined;

    if (!user || user.role !== 'student' || user.status !== 'active' || !normalizedCode || normalizedCode.length < 8) {
      for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
        verifyRecoveryCodeHash(normalizedCode || 'AAAA0000BBBB1111', DUMMY_RECOVERY_SALT, DUMMY_RECOVERY_HASH);
      }
      failRestore(undefined);
    }

    const activeCodes = db
      .prepare(
        `SELECT id, code_salt, code_hash
         FROM recovery_codes
         WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL
         ORDER BY created_at ASC`
      )
      .all(user!.id) as Array<{ id: string; code_salt: string; code_hash: string }>;

    let matchedCodeId: string | null = null;
    for (const row of activeCodes) {
      const ok = verifyRecoveryCodeHash(normalizedCode, row.code_salt, row.code_hash);
      if (ok && !matchedCodeId) matchedCodeId = row.id;
    }
    for (let i = activeCodes.length; i < RECOVERY_CODE_COUNT; i++) {
      verifyRecoveryCodeHash(normalizedCode, DUMMY_RECOVERY_SALT, DUMMY_RECOVERY_HASH);
    }
    if (!matchedCodeId) {
      failRestore(user!.id);
    }

    const parsedDevice = parseDeviceFromUserAgent(userAgent);
    const deviceLabel = sanitizeDeviceLabel(input?.deviceLabel, parsedDevice.deviceName);
    const deviceId = `dev-${crypto.randomUUID()}`;

    const created = runInTransaction(() => {
      const consumedChallenge = db
        .prepare('DELETE FROM device_challenges WHERE id = ? AND used_at IS NULL')
        .run(challengeRow.id);
      if (Number(consumedChallenge.changes || 0) !== 1) {
        throw new IdentityError(400, 'CHALLENGE_INVALID', 'Security challenge expired or already used. Request a new one.');
      }

      const consumedCode = db
        .prepare(
          `UPDATE recovery_codes
           SET used_at = CURRENT_TIMESTAMP
           WHERE id = ? AND user_id = ? AND used_at IS NULL AND invalidated_at IS NULL`
        )
        .run(matchedCodeId, user!.id);
      if (Number(consumedCode.changes || 0) !== 1) {
        recordRateLimitEvent(ipBucket, false, ipAddress);
        recordRateLimitEvent(identityBucket, false, ipAddress);
        throw new IdentityError(401, 'RESTORE_FAILED', 'Recovery failed. Check your handle and code.');
      }

      const existingDevice = db
        .prepare('SELECT id FROM devices WHERE public_key = ? LIMIT 1')
        .get(normalizedPublicKey);
      if (existingDevice) {
        throw new IdentityError(409, 'DEVICE_ALREADY_REGISTERED', 'This device is already registered. Sign in with it instead.');
      }

      db.prepare(
        `INSERT INTO devices (
           id, user_id, public_key, algorithm, label, platform, created_at, last_seen_at
         ) VALUES (?, ?, ?, 'ES256', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      ).run(deviceId, user!.id, normalizedPublicKey, deviceLabel, parsedDevice.deviceType);

      db.prepare(
        `INSERT OR IGNORE INTO identity_claims (id, user_id, method, device_id, ip_address, user_agent)
         VALUES (?, ?, 'recovery_code', ?, ?, ?)`
      ).run(`claim-${crypto.randomUUID()}`, user!.id, deviceId, ipAddress || null, userAgent || null);

      db.prepare('INSERT OR IGNORE INTO user_trust_levels (user_id, level) VALUES (?, ?)').run(
        user!.id,
        'new'
      );

      const remainingRow = db
        .prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL')
        .get(user!.id) as { c: number } | undefined;
      const remaining = Number(remainingRow?.c || 0);
      db.prepare(
        'UPDATE users SET recovery_codes_remaining = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
      ).run(remaining, user!.id);

      const session = createDeviceFamilySession({
        userId: user!.id,
        deviceId,
        role: 'student',
        ipAddress,
        userAgent,
      });

      return { deviceId, session, remaining };
    });

    recordRateLimitEvent(ipBucket, true, ipAddress);
    recordRateLimitEvent(identityBucket, true, ipAddress);

    recordSecurityEvent({
      userId: user!.id,
      deviceId: created.deviceId,
      eventType: 'IDENTITY_RESTORED_WITH_CODE',
      severity: 'high',
      ipAddress,
      userAgent,
      deviceName: deviceLabel,
      details: { method: 'recovery_code', remainingCodes: created.remaining, deviceType: parsedDevice.deviceType },
    });

    sendRestoreNotice(user!.id, 'recovery_code', deviceLabel, ipAddress);

    const profile = userService.getProfileByUserId(user!.id, user!.id, 'student');

    return {
      authenticated: true,
      user: {
        id: user!.id,
        handle: user!.handle || rawHandle,
        displayName: profile?.name || 'Member',
        role: 'student',
        avatarSeed: deriveAvatarSeed(user!.id),
      },
      profile,
      deviceId: created.deviceId,
      remainingRecoveryCodes: created.remaining,
      tokens: created.session,
    };
  },

  /**
   * Starts a one-time device transfer. Creates a pairing code that expires in 10 minutes.
   * Only one pending transfer is allowed per account; older pending codes are cancelled.
   */
  startTransfer(
    context: { userId: string; deviceId: string },
    ipAddress?: string,
    userAgent?: string
  ): { transferId: string; pairingCode: string; expiresAt: string; expiresInSeconds: number } {
    const bucket = `idtrs:${context.userId}`;
    recordRateLimitEvent(bucket, false, ipAddress);
    if (!checkRateLimit(bucket, MAX_TRANSFER_STARTS_PER_HOUR, 60 * 60 * 1000)) {
      recordSecurityEvent({
        userId: context.userId,
        deviceId: context.deviceId,
        eventType: 'IDENTITY_RATE_LIMITED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_transfer_start' },
      });
      throw new IdentityError(429, 'RATE_LIMITED', 'Too many transfer requests. Please wait and try again.', 3600);
    }

    const device = db
      .prepare('SELECT id, revoked_at FROM devices WHERE id = ? AND user_id = ? LIMIT 1')
      .get(context.deviceId, context.userId) as { id: string; revoked_at: string | null } | undefined;
    if (!device || device.revoked_at) {
      throw new IdentityError(401, 'DEVICE_NOT_RECOGNIZED', 'This device is not active for this account.');
    }

    const pairingCode = generateDeviceResetCode();
    const normalized = normalizeRecoveryCode(pairingCode);
    const pairingHash = hashSessionToken(normalized);
    const transferId = `tr-${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + TRANSFER_TTL_SECONDS * 1000).toISOString();

    runInTransaction(() => {
      db.prepare(
        "UPDATE device_transfers SET status = 'expired' WHERE status = 'pending' AND datetime(expires_at) <= datetime('now')"
      ).run();
      db.prepare(
        "UPDATE device_transfers SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'"
      ).run(context.userId);
      db.prepare(
        `INSERT INTO device_transfers (
           id, user_id, from_device_id, pairing_code_hash, status, created_at, expires_at, ip_address
         ) VALUES (?, ?, ?, ?, 'pending', CURRENT_TIMESTAMP, ?, ?)`
      ).run(transferId, context.userId, context.deviceId, pairingHash, expiresAt, ipAddress || null);
    });

    recordSecurityEvent({
      userId: context.userId,
      deviceId: context.deviceId,
      eventType: 'IDENTITY_TRANSFER_STARTED',
      severity: 'info',
      ipAddress,
      userAgent,
      details: { transferExpiresInSeconds: TRANSFER_TTL_SECONDS },
    });

    return {
      transferId,
      pairingCode,
      expiresAt,
      expiresInSeconds: TRANSFER_TTL_SECONDS,
    };
  },

  /**
   * Completes a device transfer on a new device. The new device proves key ownership
   * with a signed challenge. The pairing code is single-use and expires in 10 minutes.
   */
  completeTransfer(
    input: {
      pairingCode?: unknown;
      publicKey?: unknown;
      challengeId?: unknown;
      challenge?: unknown;
      signature?: unknown;
      deviceLabel?: unknown;
    },
    ipAddress?: string,
    userAgent?: string
  ): any {
    const ipBucket = `idtrc_ip:${ipAddress || 'unknown'}`;
    if (!checkRateLimit(ipBucket, MAX_TRANSFER_COMPLETE_PER_IP_15M, 15 * 60 * 1000, ipAddress)) {
      recordSecurityEvent({
        eventType: 'IDENTITY_RATE_LIMITED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_transfer_complete', scope: 'ip' },
      });
      throw new IdentityError(429, 'RATE_LIMITED', 'Too many transfer attempts. Please wait and try again.', 900);
    }

    const { normalized: normalizedPublicKey, key: publicKeyObject, keyHash } = normalizePublicKey(input?.publicKey);
    const challengeRow = loadChallengeRow(input?.challengeId, 'transfer', ipAddress, userAgent);
    const payloadChallenge = typeof challengeRow.payload?.challenge === 'string' ? challengeRow.payload.challenge : '';
    const payloadKeyHash = typeof challengeRow.payload?.publicKeyHash === 'string' ? challengeRow.payload.publicKeyHash : '';
    const suppliedChallenge = typeof input?.challenge === 'string' ? input.challenge.trim() : '';

    if (!payloadChallenge || suppliedChallenge !== payloadChallenge || payloadKeyHash !== keyHash) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        eventType: 'IDENTITY_CHALLENGE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_transfer_complete', reason: 'challenge_or_key_mismatch' },
      });
      throw new IdentityError(400, 'CHALLENGE_MISMATCH', 'Security challenge does not match this device key. Request a new one.');
    }

    if (!verifyDeviceSignature(publicKeyObject, payloadChallenge, input?.signature)) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordSecurityEvent({
        eventType: 'IDENTITY_SIGNATURE_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_transfer_complete' },
      });
      throw new IdentityError(401, 'SIGNATURE_INVALID', 'Device signature is not valid.');
    }

    const failTransfer = (row?: { user_id: string; from_device_id: string }): never => {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      recordRateLimitEvent(ipBucket, false, ipAddress);
      recordSecurityEvent({
        userId: row?.user_id,
        deviceId: row?.from_device_id,
        eventType: 'IDENTITY_TRANSFER_FAILED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { route: 'identity_transfer_complete' },
      });
      throw new IdentityError(400, 'TRANSFER_INVALID', 'Pairing code is not valid or has expired.');
    };

    const normalizedCode = normalizeRecoveryCode(input?.pairingCode);
    if (!normalizedCode || normalizedCode.length < 8) {
      failTransfer();
    }

    const rowAny = db
      .prepare(
        `SELECT t.id, t.user_id, t.from_device_id, t.status AS transfer_status, t.expires_at,
                d.revoked_at AS from_device_revoked_at,
                u.role, u.status AS user_status
         FROM device_transfers t
         JOIN devices d ON d.id = t.from_device_id AND d.user_id = t.user_id
         JOIN users u ON u.id = t.user_id
         WHERE t.pairing_code_hash = ?
         LIMIT 1`
      )
      .get(hashSessionToken(normalizedCode)) as any;

    if (!rowAny) {
      failTransfer();
    }
    const expiresMs = tsMs(rowAny.expires_at);
    const userId = String(rowAny.user_id);
    const fromDeviceId = String(rowAny.from_device_id);
    if (!expiresMs || expiresMs <= Date.now()) {
      if (rowAny.transfer_status === 'pending') {
        db.prepare("UPDATE device_transfers SET status = 'expired' WHERE id = ? AND status = 'pending'").run(rowAny.id);
      }
      failTransfer({ user_id: userId, from_device_id: fromDeviceId });
    }
    if (
      rowAny.transfer_status !== 'pending' ||
      rowAny.from_device_revoked_at ||
      rowAny.role !== 'student' ||
      rowAny.user_status !== 'active'
    ) {
      failTransfer({ user_id: userId, from_device_id: fromDeviceId });
    }

    const existingDevice = db
      .prepare('SELECT id FROM devices WHERE public_key = ? LIMIT 1')
      .get(normalizedPublicKey);
    if (existingDevice) {
      db.prepare('DELETE FROM device_challenges WHERE id = ?').run(challengeRow.id);
      throw new IdentityError(409, 'DEVICE_ALREADY_REGISTERED', 'This device is already registered.');
    }

    const parsedDevice = parseDeviceFromUserAgent(userAgent);
    const deviceLabel = sanitizeDeviceLabel(input?.deviceLabel, parsedDevice.deviceName);
    const deviceId = `dev-${crypto.randomUUID()}`;

    const created = runInTransaction(() => {
      const consumedChallenge = db
        .prepare('DELETE FROM device_challenges WHERE id = ? AND used_at IS NULL')
        .run(challengeRow.id);
      if (Number(consumedChallenge.changes || 0) !== 1) {
        throw new IdentityError(400, 'CHALLENGE_INVALID', 'Security challenge expired or already used. Request a new one.');
      }

      db.prepare(
        `INSERT INTO devices (
           id, user_id, public_key, algorithm, label, platform, created_at, last_seen_at
         ) VALUES (?, ?, ?, 'ES256', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      ).run(deviceId, userId, normalizedPublicKey, deviceLabel, parsedDevice.deviceType);

      const completed = db
        .prepare(
          `UPDATE device_transfers
           SET status = 'completed',
               completed_at = CURRENT_TIMESTAMP,
               new_device_public_key = ?,
               new_device_label = ?,
               created_device_id = ?
           WHERE id = ? AND status = 'pending'`
        )
        .run(normalizedPublicKey, deviceLabel, deviceId, rowAny.id);
      if (Number(completed.changes || 0) !== 1) {
        throw new IdentityError(400, 'TRANSFER_INVALID', 'Pairing code is not valid or has expired.');
      }

      db.prepare(
        `INSERT OR IGNORE INTO identity_claims (id, user_id, method, device_id, ip_address, user_agent)
         VALUES (?, ?, 'device_transfer', ?, ?, ?)`
      ).run(`claim-${crypto.randomUUID()}`, userId, deviceId, ipAddress || null, userAgent || null);

      const session = createDeviceFamilySession({
        userId,
        deviceId,
        role: 'student',
        ipAddress,
        userAgent,
      });

      const handleRow = db.prepare('SELECT handle FROM users WHERE id = ? LIMIT 1').get(userId) as
        | { handle: string | null }
        | undefined;

      return { deviceId, session, handle: handleRow?.handle || '' };
    });

    recordRateLimitEvent(ipBucket, true, ipAddress);

    recordSecurityEvent({
      userId,
      deviceId: created.deviceId,
      eventType: 'IDENTITY_TRANSFER_COMPLETED',
      severity: 'high',
      ipAddress,
      userAgent,
      deviceName: deviceLabel,
      details: { method: 'device_transfer', deviceType: parsedDevice.deviceType },
    });

    sendRestoreNotice(userId, 'device_transfer', deviceLabel, ipAddress);

    const profile = userService.getProfileByUserId(userId, userId, 'student');

    return {
      authenticated: true,
      user: {
        id: userId,
        handle: created.handle,
        displayName: profile?.name || 'Member',
        role: 'student',
        avatarSeed: deriveAvatarSeed(userId),
      },
      profile,
      deviceId: created.deviceId,
      tokens: created.session,
    };
  },

  /**
   * Rotating refresh credential. Each refresh token is single-use. If a used token
   * is presented again, the whole token family is revoked (reuse detection).
   */
  refresh(
    input: { refreshToken?: unknown },
    ipAddress?: string,
    userAgent?: string
  ): {
    accessToken: string;
    refreshToken: string;
    familyId: string;
    expiresAt: string;
    refreshExpiresAt: string;
    maxExpiresAt: string;
    accessMaxAgeSeconds: number;
    refreshMaxAgeSeconds: number;
  } {
    const raw = typeof input?.refreshToken === 'string' ? input.refreshToken.trim() : '';
    if (!raw || raw.length < 32 || raw.length > 128 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
      recordSecurityEvent({
        eventType: 'IDENTITY_REFRESH_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { reason: 'missing_or_malformed' },
      });
      throw new IdentityError(401, 'REFRESH_REQUIRED', 'Session refresh is missing or not valid.');
    }

    const tokenHash = hashSessionToken(raw);
    const row = db
      .prepare(
        `SELECT t.id AS token_id, t.family_id, t.generation, t.expires_at AS token_expires_at,
                t.used_at AS token_used_at, t.revoked_at AS token_revoked_at, t.replaced_by_id,
                f.user_id, f.device_id, f.last_used_at, f.refresh_expires_at, f.max_expires_at,
                f.revoked_at AS family_revoked_at,
                d.revoked_at AS device_revoked_at,
                u.role, u.status
         FROM refresh_tokens t
         JOIN refresh_families f ON f.id = t.family_id
         JOIN devices d ON d.id = f.device_id AND d.user_id = f.user_id
         JOIN users u ON u.id = f.user_id
         WHERE t.token_hash = ?
         LIMIT 1`
      )
      .get(tokenHash) as any;

    if (!row) {
      recordSecurityEvent({
        eventType: 'IDENTITY_REFRESH_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { reason: 'unknown_token' },
      });
      throw new IdentityError(401, 'REFRESH_INVALID', 'Session refresh is not valid. Please sign in again.');
    }

    const revokeWholeFamily = (reason: string) => {
      db.prepare(
        `UPDATE refresh_families
         SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = ?
         WHERE id = ? AND revoked_at IS NULL`
      ).run(reason, row.family_id);
      db.prepare(
        `UPDATE refresh_tokens
         SET revoked_at = CURRENT_TIMESTAMP
         WHERE family_id = ? AND revoked_at IS NULL`
      ).run(row.family_id);
    };

    // Reuse detection: a rotated (already used) refresh credential came back.
    if (row.token_used_at || row.replaced_by_id) {
      revokeWholeFamily('refresh_token_reuse');
      recordSecurityEvent({
        userId: row.user_id,
        deviceId: row.device_id,
        eventType: 'IDENTITY_REFRESH_REUSE_DETECTED',
        severity: 'critical',
        ipAddress,
        userAgent,
        details: { reason: 'rotated_token_replayed', sessionEnded: true },
      });
      throw new IdentityError(401, 'REFRESH_REUSED', 'This session has ended because an old refresh credential was used.');
    }

    if (row.family_revoked_at || row.token_revoked_at) {
      recordSecurityEvent({
        userId: row.user_id,
        deviceId: row.device_id,
        eventType: 'IDENTITY_REFRESH_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { reason: 'family_or_token_revoked' },
      });
      throw new IdentityError(401, 'SESSION_REVOKED', 'This session has ended. Please sign in again.');
    }

    if (row.device_revoked_at || row.role !== 'student' || row.status !== 'active') {
      revokeWholeFamily('device_or_user_invalid');
      recordSecurityEvent({
        userId: row.user_id,
        deviceId: row.device_id,
        eventType: 'IDENTITY_REFRESH_REJECTED',
        severity: 'warning',
        ipAddress,
        userAgent,
        details: { reason: 'device_or_user_invalid' },
      });
      throw new IdentityError(401, 'SESSION_REVOKED', 'This session has ended. Please sign in again.');
    }

    const policy = SESSION_POLICY;
    const nowMs = Date.now();
    const maxExpMs = tsMs(row.max_expires_at);
    const refreshExpMs = tsMs(row.refresh_expires_at);
    const tokenExpMs = tsMs(row.token_expires_at);

    if (!maxExpMs || maxExpMs <= nowMs) {
      revokeWholeFamily('max_lifetime_reached');
      recordSecurityEvent({
        userId: row.user_id,
        deviceId: row.device_id,
        eventType: 'IDENTITY_SESSION_EXPIRED',
        severity: 'info',
        ipAddress,
        userAgent,
        details: { reason: 'max_lifetime' },
      });
      throw new IdentityError(401, 'SESSION_EXPIRED', 'Session reached its maximum lifetime. Please sign in again.');
    }

    if (!refreshExpMs || refreshExpMs <= nowMs || !tokenExpMs || tokenExpMs <= nowMs) {
      revokeWholeFamily('idle_timeout');
      recordSecurityEvent({
        userId: row.user_id,
        deviceId: row.device_id,
        eventType: 'IDENTITY_SESSION_EXPIRED',
        severity: 'info',
        ipAddress,
        userAgent,
        details: { reason: 'idle_timeout' },
      });
      throw new IdentityError(401, 'SESSION_EXPIRED', 'Session expired after inactivity. Please sign in again.');
    }

    const newRefreshExpMs = Math.min(nowMs + policy.refreshInactivityDays * 24 * 60 * 60 * 1000, maxExpMs);
    const newAccessExpMs = Math.min(nowMs + policy.accessTtlMinutes * 60 * 1000, newRefreshExpMs, maxExpMs);
    const newRefreshToken = crypto.randomBytes(32).toString('base64url');
    const newTokenId = `rt-${crypto.randomUUID()}`;

    const rotated = runInTransaction(() => {
      const consumed = db
        .prepare('UPDATE refresh_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL')
        .run(row.token_id);
      if (Number(consumed.changes || 0) !== 1) {
        // Concurrent replay race: treat as reuse and end the family.
        db.prepare(
          `UPDATE refresh_families
           SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'refresh_token_reuse'
           WHERE id = ? AND revoked_at IS NULL`
        ).run(row.family_id);
        db.prepare(
          'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE family_id = ? AND revoked_at IS NULL'
        ).run(row.family_id);
        return { raceReuse: true as const };
      }

      db.prepare(
        `INSERT INTO refresh_tokens (
           id, family_id, token_hash, generation, issued_at, expires_at
         ) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, ?)`
      ).run(
        newTokenId,
        row.family_id,
        hashSessionToken(newRefreshToken),
        Number(row.generation || 0) + 1,
        new Date(newRefreshExpMs).toISOString()
      );
      db.prepare('UPDATE refresh_tokens SET replaced_by_id = ? WHERE id = ?').run(newTokenId, row.token_id);
      db.prepare(
        'UPDATE refresh_families SET last_used_at = CURRENT_TIMESTAMP, refresh_expires_at = ? WHERE id = ?'
      ).run(new Date(newRefreshExpMs).toISOString(), row.family_id);
      db.prepare('UPDATE devices SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?').run(row.device_id);
      return { raceReuse: false as const };
    });

    if (rotated.raceReuse) {
      recordSecurityEvent({
        userId: row.user_id,
        deviceId: row.device_id,
        eventType: 'IDENTITY_REFRESH_REUSE_DETECTED',
        severity: 'critical',
        ipAddress,
        userAgent,
        details: { reason: 'concurrent_replay', sessionEnded: true },
      });
      throw new IdentityError(401, 'REFRESH_REUSED', 'This session has ended because an old refresh credential was used.');
    }

    const accessToken = signAccessToken({
      sid: row.family_id,
      uid: row.user_id,
      did: row.device_id,
      role: 'student',
      iat: nowMs,
      exp: newAccessExpMs,
    });

    recordSecurityEvent({
      userId: row.user_id,
      deviceId: row.device_id,
      eventType: 'IDENTITY_SESSION_REFRESHED',
      severity: 'info',
      ipAddress,
      userAgent,
      details: { rotated: true },
    });

    return {
      accessToken,
      refreshToken: newRefreshToken,
      familyId: row.family_id,
      expiresAt: new Date(newAccessExpMs).toISOString(),
      refreshExpiresAt: new Date(newRefreshExpMs).toISOString(),
      maxExpiresAt: new Date(maxExpMs).toISOString(),
      accessMaxAgeSeconds: Math.max(1, Math.floor((newAccessExpMs - nowMs) / 1000)),
      refreshMaxAgeSeconds: Math.max(1, Math.floor((newRefreshExpMs - nowMs) / 1000)),
    };
  },

  listDevices(userId: string, currentDeviceId: string): any {
    const rows = db
      .prepare(
        `SELECT id, label, platform, created_at, last_seen_at, revoked_at
         FROM devices
         WHERE user_id = ? AND revoked_at IS NULL
         ORDER BY COALESCE(last_seen_at, created_at) DESC, rowid DESC`
      )
      .all(userId) as Array<{
      id: string;
      label: string | null;
      platform: string | null;
      created_at: string;
      last_seen_at: string | null;
    }>;

    const familyStmt = db.prepare(
      `SELECT id, last_used_at, refresh_expires_at, max_expires_at
       FROM refresh_families
       WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL
         AND datetime(refresh_expires_at) > datetime('now')
         AND datetime(max_expires_at) > datetime('now')
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`
    );

    const devices = rows.map((d) => {
      const family = familyStmt.get(d.id, userId) as
        | { id: string; last_used_at: string | null; refresh_expires_at: string; max_expires_at: string }
        | undefined;
      return {
        id: d.id,
        label: d.label || 'Web device',
        platform: d.platform || 'desktop',
        createdAt: d.created_at,
        lastSeenAt: d.last_seen_at,
        current: d.id === currentDeviceId,
        sessionActive: Boolean(family),
        lastUsedAt: family?.last_used_at || null,
        sessionExpiresAt: family?.refresh_expires_at || null,
        sessionMaxExpiresAt: family?.max_expires_at || null,
      };
    });

    return { devices, maxActiveDevices: SESSION_POLICY.maxActiveDevices, currentDeviceId };
  },

  renameDevice(
    userId: string,
    deviceId: unknown,
    rawLabel: unknown,
    ipAddress?: string,
    userAgent?: string
  ): any {
    const cleanId = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!/^dev-[0-9a-f-]{36}$/i.test(cleanId)) {
      throw new IdentityError(404, 'DEVICE_NOT_FOUND', 'Device not found.');
    }
    const label = sanitizeInputText(typeof rawLabel === 'string' ? rawLabel : '', 60);
    if (label.length < 2 || label.length > 60) {
      throw new IdentityError(400, 'INVALID_LABEL', 'Device name must be between 2 and 60 characters.');
    }
    const device = db
      .prepare('SELECT id, label, platform, created_at, last_seen_at, revoked_at FROM devices WHERE id = ? AND user_id = ? LIMIT 1')
      .get(cleanId, userId) as
      | { id: string; label: string | null; platform: string | null; created_at: string; last_seen_at: string | null; revoked_at: string | null }
      | undefined;
    if (!device || device.revoked_at) {
      throw new IdentityError(404, 'DEVICE_NOT_FOUND', 'Device not found.');
    }
    db.prepare('UPDATE devices SET label = ? WHERE id = ? AND user_id = ?').run(label, cleanId, userId);
    recordSecurityEvent({
      userId,
      deviceId: cleanId,
      eventType: 'IDENTITY_DEVICE_RENAMED',
      severity: 'info',
      ipAddress,
      userAgent,
      details: { deviceLabel: label },
    });
    return {
      device: {
        id: device.id,
        label,
        platform: device.platform || 'desktop',
        createdAt: device.created_at,
        lastSeenAt: device.last_seen_at,
      },
    };
  },

  revokeDevice(
    userId: string,
    deviceId: unknown,
    currentDeviceId: string,
    ipAddress?: string,
    userAgent?: string
  ): { deviceId: string; revoked: boolean; alreadyRevoked: boolean; currentDevice: boolean; sessionsRevoked: number } {
    const cleanId = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!/^dev-[0-9a-f-]{36}$/i.test(cleanId)) {
      throw new IdentityError(404, 'DEVICE_NOT_FOUND', 'Device not found.');
    }
    const device = db
      .prepare('SELECT id, revoked_at FROM devices WHERE id = ? AND user_id = ? LIMIT 1')
      .get(cleanId, userId) as { id: string; revoked_at: string | null } | undefined;
    if (!device) {
      throw new IdentityError(404, 'DEVICE_NOT_FOUND', 'Device not found.');
    }
    const familyIds = db
      .prepare('SELECT id FROM refresh_families WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL')
      .all(userId, cleanId) as Array<{ id: string }>;
    if (device.revoked_at) {
      return {
        deviceId: cleanId,
        revoked: true,
        alreadyRevoked: true,
        currentDevice: cleanId === currentDeviceId,
        sessionsRevoked: 0,
      };
    }

    const sessionsRevoked = runInTransaction(() => {
      db.prepare(
        `UPDATE devices
         SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'user_revoked'
         WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
      ).run(cleanId, userId);
      let count = 0;
      for (const fam of familyIds) {
        const result = db
          .prepare(
            `UPDATE refresh_families
             SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'device_revoked'
             WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
          )
          .run(fam.id, userId);
        count += Number(result.changes || 0);
        db.prepare(
          'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE family_id = ? AND revoked_at IS NULL'
        ).run(fam.id);
      }
      db.prepare('DELETE FROM device_challenges WHERE device_id = ?').run(cleanId);
      return count;
    });

    recordSecurityEvent({
      userId,
      deviceId: cleanId,
      eventType: 'IDENTITY_DEVICE_REVOKED',
      severity: 'warning',
      ipAddress,
      userAgent,
      details: { sessionsRevoked, currentDevice: cleanId === currentDeviceId },
    });

    return {
      deviceId: cleanId,
      revoked: true,
      alreadyRevoked: false,
      currentDevice: cleanId === currentDeviceId,
      sessionsRevoked,
    };
  },

  /**
   * Resolves an identity access token into the same user shape as authMiddleware.
   * Device identity tokens are valid only for ordinary (student) accounts.
   */
  resolveSession(rawToken: string): {
    user: AuthenticatedUser;
    sessionId: string;
    sessionTokenHash: string;
    deviceId: string;
  } | null {
    const payload = parseAndVerifyAccessToken(rawToken);
    if (!payload) return null;

    const row = db
      .prepare(
        `SELECT f.id AS family_id, f.user_id, f.device_id,
                f.revoked_at AS family_revoked_at, f.refresh_expires_at, f.max_expires_at,
                d.revoked_at AS device_revoked_at,
                u.id, u.matric_number, u.username, u.role, u.status,
                u.account_restricted_until, u.restriction_reason,
                u.accepted_terms_version, u.last_reauthenticated_at
         FROM refresh_families f
         JOIN devices d ON d.id = f.device_id AND d.user_id = f.user_id
         JOIN users u ON u.id = f.user_id
         WHERE f.id = ? AND f.device_id = ? AND f.user_id = ?
         LIMIT 1`
      )
      .get(payload.sid, payload.did, payload.uid) as any;

    if (!row) return null;
    if (row.family_revoked_at || row.device_revoked_at) return null;
    if (row.role !== 'student' || row.status !== 'active') return null;

    const nowMs = Date.now();
    const maxExpMs = tsMs(row.max_expires_at);
    const idleExpMs = tsMs(row.refresh_expires_at);
    if (!maxExpMs || maxExpMs <= nowMs) return null;
    if (!idleExpMs || idleExpMs <= nowMs) return null;

    let restrictedUntil: string | null = null;
    let restrictionReason: string | null = null;
    if (row.account_restricted_until) {
      const untilMs = tsMs(row.account_restricted_until);
      if (untilMs > Date.now()) {
        restrictedUntil = new Date(untilMs).toISOString();
        restrictionReason = row.restriction_reason || 'Temporary community restriction active.';
      }
    }

    const user: AuthenticatedUser = {
      id: row.id,
      matric_number: row.matric_number,
      username: row.username || undefined,
      role: 'student',
      status: 'active',
      restricted_until: restrictedUntil,
      restriction_reason: restrictionReason,
      acceptedTermsVersion: row.accepted_terms_version || null,
      lastReauthenticatedAt: row.last_reauthenticated_at || null,
    };

    return {
      user,
      sessionId: row.family_id,
      sessionTokenHash: hashSessionToken(rawToken),
      deviceId: row.device_id,
    };
  },

  logoutByIdentityToken(rawToken: string, ipAddress?: string): boolean {
    const payload = parseAndVerifyAccessToken(rawToken);
    if (!payload) return false;
    try {
      runInTransaction(() => {
        db.prepare(
          `UPDATE refresh_families
           SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'logout'
           WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
        ).run(payload.sid, payload.uid);
        db.prepare(
          `UPDATE refresh_tokens
           SET revoked_at = CURRENT_TIMESTAMP
           WHERE family_id = ? AND revoked_at IS NULL`
        ).run(payload.sid);
      });
      recordSecurityEvent({
        userId: payload.uid,
        deviceId: payload.did,
        eventType: 'IDENTITY_SESSION_ENDED',
        severity: 'info',
        ipAddress,
        details: { reason: 'logout' },
      });
      return true;
    } catch {
      return false;
    }
  },
};

export const IDENTITY_COOKIE_NAMES = {
  access: 'sb_id_access',
  refresh: 'sb_id_refresh',
} as const;
