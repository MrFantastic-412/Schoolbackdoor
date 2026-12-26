/**
 * Identity core automated tests (Stage 11, Steps 5-9).
 * WRITTEN, NOT RUN.
 *
 * Run on staging or a safe machine:
 *   npx tsx server/test/identity.test.ts
 *
 * The test uses one temporary SQLite database and one temporary upload folder.
 * It never touches the normal database.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'schoolbackdoor-identity-test-'));
process.env.SCHOOLBACKDOOR_DB_PATH = path.join(TMP_DIR, 'identity-test.db');
process.env.SCHOOLBACKDOOR_BACKUP_DIR = path.join(TMP_DIR, 'backups');
process.env.SCHOOLBACKDOOR_TMP_DIR = path.join(TMP_DIR, 'tmp');
process.env.SCHOOLBACKDOOR_CACHE_DIR = path.join(TMP_DIR, 'cache');
process.env.SCHOOLBACKDOOR_LOGS_DIR = path.join(TMP_DIR, 'logs');
process.env.SCHOOLBACKDOOR_UPLOADS_DIR = path.join(TMP_DIR, 'uploads');
process.env.BOT_POW_DIFFICULTY = '8';
process.env.NODE_ENV = 'test';
process.env.TRUST_PROXY_HOPS = '1';
process.env.IDENTITY_TOKEN_SECRET = 'identity-test-secret-change-on-staging';
process.env.MAX_ACTIVE_DEVICES = '5';
process.env.MAX_BOOTSTRAP_PER_IP_PER_DAY = '12';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: any, message: string): void {
  if (!condition) {
    failed++;
    failures.push(message);
    console.error(`FAIL: ${message}`);
    return;
  }
  passed++;
  console.log(`PASS: ${message}`);
}

function countLeadingZeroBits(buf: Buffer): number {
  let bits = 0;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0) bits += 8;
    else {
      bits += Math.clz32(b) - 24;
      break;
    }
  }
  return bits;
}

function solvePow(nonce: string, difficulty: number): string {
  for (let i = 0; i < 5_000_000; i++) {
    const candidate = i.toString(36);
    const digest = crypto.createHash('sha256').update(`${nonce}:${candidate}`, 'utf8').digest();
    if (countLeadingZeroBits(digest) >= difficulty) return candidate;
  }
  throw new Error('PoW solver failed');
}

function collectCookies(res: Response): Record<string, string> {
  const list = typeof (res.headers as any).getSetCookie === 'function' ? (res.headers as any).getSetCookie() : [];
  const out: Record<string, string> = {};
  for (const c of list) {
    const pair = c.split(';')[0];
    const idx = pair.indexOf('=');
    if (idx > 0) out[pair.slice(0, idx)] = decodeURIComponent(pair.slice(idx + 1));
  }
  return out;
}

let base = '';
let ipCounter = 10;
function nextIp(): string {
  ipCounter++;
  return `203.0.113.${ipCounter}`;
}

async function request(
  method: string,
  url: string,
  options: { body?: any; cookies?: Record<string, string>; headers?: Record<string, string> } = {}
): Promise<{ res: Response; json: any; cookies: Record<string, string> }> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.cookies) {
    headers.Cookie = Object.entries(options.cookies)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('; ');
  }
  const res = await fetch(base + url, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { res, json, cookies: collectCookies(res) };
}

async function getPow(): Promise<{ botChallengeId: string; botChallengeNonce: string; botChallengeSolution: string }> {
  const res = await fetch(base + '/api/auth/challenge');
  const data: any = await res.json();
  return {
    botChallengeId: data.challengeId,
    botChallengeNonce: data.nonce,
    botChallengeSolution: solvePow(data.nonce, data.difficulty),
  };
}

async function newKey(): Promise<{ keyPair: crypto.webcrypto.CryptoKeyPair; publicKey: string }> {
  const keyPair = (await crypto.webcrypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  )) as crypto.webcrypto.CryptoKeyPair;
  const spki = Buffer.from(await crypto.webcrypto.subtle.exportKey('spki', keyPair.publicKey));
  return { keyPair, publicKey: spki.toString('base64url') };
}

async function signChallenge(keyPair: crypto.webcrypto.CryptoKeyPair, challenge: string): Promise<string> {
  const sig = Buffer.from(
    await crypto.webcrypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.privateKey,
      Buffer.from(challenge, 'utf8')
    )
  );
  return sig.toString('base64url');
}

interface TestDevice {
  keyPair: crypto.webcrypto.CryptoKeyPair;
  publicKey: string;
  userId: string;
  handle: string;
  displayName: string;
  deviceId: string;
  profileId: string;
  access: string;
  refresh: string;
}

async function bootstrapDevice(label: string, ip = nextIp(), expectedStatus = 201): Promise<TestDevice | any> {
  const { keyPair, publicKey } = await newKey();
  const ch = await request('POST', '/api/identity/challenge', {
    body: { purpose: 'bootstrap', publicKey },
    headers: { 'X-Forwarded-For': ip },
  });
  if (ch.res.status !== 201) throw new Error('bootstrap challenge failed: ' + ch.res.status + ' ' + JSON.stringify(ch.json));
  const pow = await getPow();
  const sig = await signChallenge(keyPair, ch.json.challenge);
  const boot = await request('POST', '/api/identity/bootstrap', {
    body: {
      challengeId: ch.json.challengeId,
      challenge: ch.json.challenge,
      signature: sig,
      publicKey,
      deviceLabel: label,
      ...pow,
    },
    headers: { 'X-Forwarded-For': ip, 'X-Forwarded-Proto': 'https' },
  });
  if (boot.res.status !== expectedStatus) {
    throw new Error(`bootstrap expected ${expectedStatus} but got ${boot.res.status}: ${JSON.stringify(boot.json)}`);
  }
  if (expectedStatus !== 201) return { res: boot.res, json: boot.json };
  return {
    keyPair,
    publicKey,
    userId: boot.json.user.id,
    handle: boot.json.user.handle,
    displayName: boot.json.user.displayName,
    deviceId: boot.json.deviceId,
    profileId: boot.json.profile.id,
    access: boot.cookies.sb_id_access,
    refresh: boot.cookies.sb_id_refresh,
  };
}

async function signInDevice(device: TestDevice): Promise<{ access: string; refresh: string }> {
  const ch = await request('POST', '/api/identity/challenge', {
    body: { purpose: 'session', deviceId: device.deviceId },
    headers: { 'X-Forwarded-For': nextIp() },
  });
  if (ch.res.status !== 201) throw new Error('session challenge failed: ' + ch.res.status + JSON.stringify(ch.json));
  const sig = await signChallenge(device.keyPair, ch.json.challenge);
  const res = await request('POST', '/api/identity/session', {
    body: { deviceId: device.deviceId, challengeId: ch.json.challengeId, signature: sig },
    headers: { 'X-Forwarded-For': nextIp() },
  });
  if (res.res.status !== 200) throw new Error('session failed: ' + res.res.status + JSON.stringify(res.json));
  return { access: res.cookies.sb_id_access, refresh: res.cookies.sb_id_refresh };
}

async function acceptTerms(device: TestDevice): Promise<void> {
  await request('POST', '/api/me/accept-terms', {
    cookies: { sb_id_access: device.access },
    body: { accept: true },
  });
}

async function registerLegacy(username: string, password: string): Promise<{ userId: string; token: string }> {
  // Public member signup route is retired; create the legacy account through the internal service.
  const { authService } = await import('../services/authService.js');
  const res = authService.register({
    username,
    password,
    confirmPassword: password,
    acceptTerms: true,
    idempotencyKey: 'idem-' + crypto.randomUUID(),
  });
  return { userId: res.user.id, token: res.token };
}

function legacyScryptHash(password: string, salt: string): string {
  const hash = crypto.scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `v3:${salt}:${hash.toString('hex')}`;
}

async function run(): Promise<void> {
  const { ensureServerInitialized, createServerApp } = await import('../app.js');
  const { db } = await import('../db/database.js');
  const { hashSessionToken, verifyPassword } = await import('../utils/security.js');

  await ensureServerInitialized();
  const app = createServerApp();
  const server = await new Promise<any>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string' || !addr.port) {
    throw new Error('Server did not bind to a TCP port: ' + JSON.stringify(addr));
  }
  base = `http://127.0.0.1:${addr.port}`;

  try {
    // ============================================================
    // 1. Challenge single-use and expiry
    // ============================================================
    console.log('\n--- 1. Challenge single-use and expiry ---');
    {
      const dev = await bootstrapDevice('Challenge Device');
      const ch = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'session', deviceId: dev.deviceId },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(ch.res.status === 201 && Boolean(ch.json.challengeId && ch.json.challenge), 'session challenge issued');
      const sig = await signChallenge(dev.keyPair, ch.json.challenge);
      const ok = await request('POST', '/api/identity/session', {
        body: { deviceId: dev.deviceId, challengeId: ch.json.challengeId, signature: sig },
      });
      assert(ok.res.status === 200, 'valid session challenge succeeds');
      const replay = await request('POST', '/api/identity/session', {
        body: { deviceId: dev.deviceId, challengeId: ch.json.challengeId, signature: sig },
      });
      assert(replay.res.status === 400 && replay.json.code === 'CHALLENGE_INVALID', 'used challenge is rejected with CHALLENGE_INVALID');

      const exp = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'session', deviceId: dev.deviceId },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const expSig = await signChallenge(dev.keyPair, exp.json.challenge);
      db.prepare("UPDATE device_challenges SET expires_at = datetime('now', '-5 minutes') WHERE id = ?").run(exp.json.challengeId);
      const expiredRes = await request('POST', '/api/identity/session', {
        body: { deviceId: dev.deviceId, challengeId: exp.json.challengeId, signature: expSig },
      });
      assert(expiredRes.res.status === 400 && expiredRes.json.code === 'CHALLENGE_EXPIRED', 'expired challenge is rejected with CHALLENGE_EXPIRED');
    }

    // ============================================================
    // 2. Signature verification
    // ============================================================
    console.log('\n--- 2. Signature verification ---');
    {
      const { publicKey } = await newKey();
      const ch = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'bootstrap', publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const pow = await getPow();
      const beforeDevices = Number((db.prepare('SELECT COUNT(*) AS c FROM devices').get() as any).c);
      const bad = await request('POST', '/api/identity/bootstrap', {
        body: {
          challengeId: ch.json.challengeId,
          challenge: ch.json.challenge,
          signature: Buffer.alloc(64, 7).toString('base64url'),
          publicKey,
          deviceLabel: 'Bad Signature Device',
          ...pow,
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(bad.res.status === 401 && bad.json.code === 'SIGNATURE_INVALID', 'bad bootstrap signature is rejected with SIGNATURE_INVALID');
      const afterDevices = Number((db.prepare('SELECT COUNT(*) AS c FROM devices').get() as any).c);
      assert(afterDevices === beforeDevices, 'bad bootstrap signature creates no device');
      assert(!db.prepare('SELECT 1 FROM device_challenges WHERE id = ?').get(ch.json.challengeId), 'bad signature burns the challenge');

      const dev = await bootstrapDevice('Sig Device');
      const sCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'session', deviceId: dev.deviceId },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const badSession = await request('POST', '/api/identity/session', {
        body: { deviceId: dev.deviceId, challengeId: sCh.json.challengeId, signature: Buffer.alloc(64, 8).toString('base64url') },
      });
      assert(badSession.res.status === 401 && badSession.json.code === 'SIGNATURE_INVALID', 'bad session signature is rejected with SIGNATURE_INVALID');
      const goodSig = await signChallenge(dev.keyPair, sCh.json.challenge);
      const afterBad = await request('POST', '/api/identity/session', {
        body: { deviceId: dev.deviceId, challengeId: sCh.json.challengeId, signature: goodSig },
      });
      assert(afterBad.res.status === 400 && afterBad.json.code === 'CHALLENGE_INVALID', 'challenge cannot be reused after a bad signature');

      // Key mismatch: challenge was bound to key A, submitted with key B.
      const keyA = await newKey();
      const keyB = await newKey();
      const bindCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'bootstrap', publicKey: keyA.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const pow2 = await getPow();
      const mismatch = await request('POST', '/api/identity/bootstrap', {
        body: {
          challengeId: bindCh.json.challengeId,
          challenge: bindCh.json.challenge,
          signature: await signChallenge(keyB.keyPair, bindCh.json.challenge),
          publicKey: keyB.publicKey,
          deviceLabel: 'Wrong Key',
          ...pow2,
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(mismatch.res.status === 400 && mismatch.json.code === 'CHALLENGE_MISMATCH', 'challenge bound to another public key is rejected');
    }

    // ============================================================
    // 3. Replay rejection
    // ============================================================
    console.log('\n--- 3. Replay rejection ---');
    {
      const dev = await bootstrapDevice('Replay Device');
      // Replay bootstrap: capture a fresh bootstrap sequence and present it twice.
      const replayKey = await newKey();
      const ch = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'bootstrap', publicKey: replayKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const pow = await getPow();
      const sig = await signChallenge(replayKey.keyPair, ch.json.challenge);
      const body = {
        challengeId: ch.json.challengeId,
        challenge: ch.json.challenge,
        signature: sig,
        publicKey: replayKey.publicKey,
        deviceLabel: 'Replay Device',
        ...pow,
      };
      const first = await request('POST', '/api/identity/bootstrap', { body, headers: { 'X-Forwarded-For': nextIp() } });
      assert(first.res.status === 201, 'first bootstrap submission succeeds');
      const replay = await request('POST', '/api/identity/bootstrap', { body, headers: { 'X-Forwarded-For': nextIp() } });
      assert(replay.res.status === 400 && replay.json.code === 'POW_INVALID', 'replayed bootstrap payload is rejected with POW_INVALID');

      // Replay a session challenge with the same signature.
      const sCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'session', deviceId: dev.deviceId },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const sSig = await signChallenge(dev.keyPair, sCh.json.challenge);
      const sFirst = await request('POST', '/api/identity/session', {
        body: { deviceId: dev.deviceId, challengeId: sCh.json.challengeId, signature: sSig },
      });
      const sReplay = await request('POST', '/api/identity/session', {
        body: { deviceId: dev.deviceId, challengeId: sCh.json.challengeId, signature: sSig },
      });
      assert(sFirst.res.status === 200, 'first session submission succeeds');
      assert(sReplay.res.status === 400 && sReplay.json.code === 'CHALLENGE_INVALID', 'replayed session challenge is rejected with CHALLENGE_INVALID');
    }

    // ============================================================
    // 4. Bootstrap rate limits (per-IP hourly and daily)
    // ============================================================
    console.log('\n--- 4. Bootstrap rate limits ---');
    {
      // Hourly bucket: make 10 failed bootstrap API calls from a dedicated IP.
      // Each attempt is counted before PoW check, so an empty body records an attempt
      // and returns 400 POW_REQUIRED without creating a user.
      const hourlyIp = nextIp();
      let rejectedWithoutPow = 0;
      for (let i = 0; i < 10; i++) {
        const failedAttempt = await request('POST', '/api/identity/bootstrap', {
          body: {},
          headers: { 'X-Forwarded-For': hourlyIp },
        });
        if (failedAttempt.res.status === 400 && failedAttempt.json.code === 'POW_REQUIRED') rejectedWithoutPow++;
      }
      assert(rejectedWithoutPow === 10, '10 bootstrap attempts without PoW are rejected and counted before any work');
      const hourlyKey = await newKey();
      const hourlyCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'bootstrap', publicKey: hourlyKey.publicKey },
        headers: { 'X-Forwarded-For': hourlyIp },
      });
      const hourlyPow = await getPow();
      const hourlyRes = await request('POST', '/api/identity/bootstrap', {
        body: {
          challengeId: hourlyCh.json.challengeId,
          challenge: hourlyCh.json.challenge,
          signature: await signChallenge(hourlyKey.keyPair, hourlyCh.json.challenge),
          publicKey: hourlyKey.publicKey,
          deviceLabel: 'Hourly Limit',
          ...hourlyPow,
        },
        headers: { 'X-Forwarded-For': hourlyIp },
      });
      assert(hourlyRes.res.status === 429 && hourlyRes.json.code === 'RATE_LIMITED', '11th bootstrap from one IP in an hour is rate limited');
      const hourlyEvent = db
        .prepare("SELECT details_json FROM security_events WHERE event_type = 'IDENTITY_RATE_LIMITED' ORDER BY rowid DESC LIMIT 1")
        .get() as any;
      assert(Boolean(hourlyEvent) && String(hourlyEvent.details_json).includes('ip_hour'), 'hourly limit logs IDENTITY_RATE_LIMITED with scope ip_hour');

      // Daily bucket: set MAX_BOOTSTRAP_PER_IP_PER_DAY=2 for this check.
      process.env.MAX_BOOTSTRAP_PER_IP_PER_DAY = '2';
      const dailyIp = nextIp();
      const okA = await bootstrapDevice('Daily A', dailyIp);
      const okB = await bootstrapDevice('Daily B', dailyIp);
      assert(Boolean(okA.deviceId && okB.deviceId), 'first two bootstraps from one IP succeed');
      const third = await bootstrapDevice('Daily C', dailyIp, 429);
      assert(third.res.status === 429 && third.json.code === 'RATE_LIMITED', 'third bootstrap from same IP hits daily per-IP limit');
      const dailyEvent = db
        .prepare("SELECT details_json FROM security_events WHERE event_type = 'IDENTITY_RATE_LIMITED' ORDER BY rowid DESC LIMIT 1")
        .get() as any;
      assert(Boolean(dailyEvent) && String(dailyEvent.details_json).includes('ip_daily'), 'daily limit logs IDENTITY_RATE_LIMITED with scope ip_daily');
    }

    // ============================================================
    // 5. Refresh reuse detection
    // ============================================================
    console.log('\n--- 5. Refresh reuse detection ---');
    {
      const dev = await bootstrapDevice('Refresh Device');
      const fam = db
        .prepare('SELECT id FROM refresh_families WHERE device_id = ? AND revoked_at IS NULL ORDER BY rowid DESC LIMIT 1')
        .get(dev.deviceId) as { id: string };
      const firstRefresh = await request('POST', '/api/identity/refresh', {
        cookies: { sb_id_refresh: dev.refresh },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(firstRefresh.res.status === 200 && Boolean(firstRefresh.cookies.sb_id_refresh), 'refresh returns 200 and rotates cookies');
      assert(firstRefresh.json.refreshed === true && Boolean(firstRefresh.json.expiresAt), 'refresh response reports refreshed and expiresAt');
      const rotatedRefresh = firstRefresh.cookies.sb_id_refresh;
      const rotatedAccess = firstRefresh.cookies.sb_id_access;
      assert(rotatedRefresh !== dev.refresh, 'new refresh token differs from old token');

      const reuse = await request('POST', '/api/identity/refresh', {
        cookies: { sb_id_refresh: dev.refresh },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(reuse.res.status === 401 && reuse.json.code === 'REFRESH_REUSED', 'old refresh token reuse is rejected with REFRESH_REUSED');
      const famAfter = db.prepare('SELECT revoked_at, revoked_reason FROM refresh_families WHERE id = ?').get(fam.id) as any;
      assert(Boolean(famAfter.revoked_at) && famAfter.revoked_reason === 'refresh_token_reuse', 'whole refresh family is revoked on reuse');
      const activeTokens = db
        .prepare('SELECT COUNT(*) AS c FROM refresh_tokens WHERE family_id = ? AND revoked_at IS NULL')
        .get(fam.id) as any;
      assert(Number(activeTokens.c) === 0, 'all refresh tokens in the family are revoked');
      const reuseEvent = db
        .prepare("SELECT severity FROM security_events WHERE event_type = 'IDENTITY_REFRESH_REUSE_DETECTED' ORDER BY rowid DESC LIMIT 1")
        .get() as any;
      assert(Boolean(reuseEvent) && reuseEvent.severity === 'critical', 'reuse detection writes a critical security event');

      const newRefreshDead = await request('POST', '/api/identity/refresh', { cookies: { sb_id_refresh: rotatedRefresh } });
      assert(newRefreshDead.res.status === 401, 'new refresh token is dead after family revocation');
      const newAccessDead = await request('GET', '/api/identity/devices', { cookies: { sb_id_access: rotatedAccess } });
      assert(newAccessDead.res.status === 401, 'rotated access token is rejected after family revocation');

      // Idle timeout also blocks refresh.
    }

    // ============================================================
    // 6. Device revocation
    // ============================================================
    console.log('\n--- 6. Device revocation ---');
    {
      const dev = await bootstrapDevice('Revoke Device');
      const list = await request('GET', '/api/identity/devices', { cookies: { sb_id_access: dev.access } });
      assert(list.res.status === 200 && list.json.devices.some((d: any) => d.id === dev.deviceId && d.current === true), 'device list shows current device');
      const del = await request('DELETE', `/api/identity/devices/${dev.deviceId}`, { cookies: { sb_id_access: dev.access } });
      assert(del.res.status === 200 && del.json.revoked === true && del.json.currentDevice === true, 'DELETE current device succeeds');
      assert(del.json.sessionsRevoked >= 1, 'device revocation reports ended sessions');
      assert(
        del.res.headers.getSetCookie().some((c) => c.startsWith('sb_id_access=;')) &&
          del.res.headers.getSetCookie().some((c) => c.startsWith('sb_id_refresh=;')),
        'revoking current device clears both identity cookies'
      );
      const row = db.prepare('SELECT revoked_at, revoked_reason FROM devices WHERE id = ?').get(dev.deviceId) as any;
      assert(Boolean(row.revoked_at) && row.revoked_reason === 'user_revoked', 'device row is marked revoked');
      const refreshAfter = await request('POST', '/api/identity/refresh', { cookies: { sb_id_refresh: dev.refresh } });
      assert(refreshAfter.res.status === 401, 'revoked device refresh token is rejected');
      const accessAfter = await request('GET', '/api/identity/devices', { cookies: { sb_id_access: dev.access } });
      assert(accessAfter.res.status === 401, 'revoked device access token is rejected');
    }

    // ============================================================
    // 7. Recovery-code single use and brute-force limits
    // ============================================================
    console.log('\n--- 7. Recovery-code single use and brute-force limits ---');
    {
      const dev = await bootstrapDevice('Recovery Device');
      const stepCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'step_up', deviceId: dev.deviceId },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const stepSig = await signChallenge(dev.keyPair, stepCh.json.challenge);
      const rc = await request('POST', '/api/identity/recovery-codes', {
        cookies: { sb_id_access: dev.access },
        body: { challengeId: stepCh.json.challengeId, signature: stepSig },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(rc.res.status === 201 && Array.isArray(rc.json.recoveryCodes) && rc.json.recoveryCodes.length === 10, 'recovery-codes returns 10 codes once');
      assert(rc.json.remainingCount === 10 && rc.json.totalCount === 10, 'recovery-codes reports remainingCount and totalCount = 10');
      const codes: string[] = rc.json.recoveryCodes;
      assert(new Set(codes).size === 10, 'all 10 codes are unique');
      const stored = db.prepare('SELECT code_hash, batch_id FROM recovery_codes WHERE user_id = ?').all(dev.userId) as any[];
      assert(stored.length === 10 && stored.every((r) => r.code_hash.length === 64 && Boolean(r.batch_id)), 'codes are stored hashed with a batch id');
      assert(stored.every((r) => !codes.some((c) => r.code_hash.includes(c))), 'plain codes are not stored');

      const replayStep = await request('POST', '/api/identity/recovery-codes', {
        cookies: { sb_id_access: dev.access },
        body: { challengeId: stepCh.json.challengeId, signature: stepSig },
      });
      assert(replayStep.res.status === 400 && replayStep.json.code === 'CHALLENGE_INVALID', 'step-up challenge is single-use');

      // Restore a new device with code #1, then reuse the same code.
      const restoreKey = await newKey();
      const rCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'recovery', publicKey: restoreKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const rBody = {
        handle: dev.handle,
        code: codes[0],
        publicKey: restoreKey.publicKey,
        challengeId: rCh.json.challengeId,
        challenge: rCh.json.challenge,
        signature: await signChallenge(restoreKey.keyPair, rCh.json.challenge),
        deviceLabel: 'Recovered Device',
      };
      const restored = await request('POST', '/api/identity/restore/code', { body: rBody, headers: { 'X-Forwarded-For': nextIp() } });
      assert(restored.res.status === 201 && restored.json.user.id === dev.userId, 'restore/code restores the same account');
      assert(restored.json.remainingRecoveryCodes === 9, 'restore/code decrements remaining codes');
      assert(Boolean(restored.cookies.sb_id_access && restored.cookies.sb_id_refresh), 'restore/code opens a new device session');

      const replayKey = await newKey();
      const rCh2 = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'recovery', publicKey: replayKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const reusedCode = await request('POST', '/api/identity/restore/code', {
        body: {
          handle: dev.handle,
          code: codes[0],
          publicKey: replayKey.publicKey,
          challengeId: rCh2.json.challengeId,
          challenge: rCh2.json.challenge,
          signature: await signChallenge(replayKey.keyPair, rCh2.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(reusedCode.res.status === 401 && reusedCode.json.code === 'RESTORE_FAILED', 'used recovery code is rejected (single use)');

      // Unknown handle and wrong code must look identical.
      const unknownKey = await newKey();
      const uCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'recovery', publicKey: unknownKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const unknownRes = await request('POST', '/api/identity/restore/code', {
        body: {
          handle: 'nobody_' + crypto.randomBytes(4).toString('hex'),
          code: codes[1],
          publicKey: unknownKey.publicKey,
          challengeId: uCh.json.challengeId,
          challenge: uCh.json.challenge,
          signature: await signChallenge(unknownKey.keyPair, uCh.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const wrongKey = await newKey();
      const wCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'recovery', publicKey: wrongKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const wrongRes = await request('POST', '/api/identity/restore/code', {
        body: {
          handle: dev.handle,
          code: 'AAAA-BBBB-CCCC-DDDD',
          publicKey: wrongKey.publicKey,
          challengeId: wCh.json.challengeId,
          challenge: wCh.json.challenge,
          signature: await signChallenge(wrongKey.keyPair, wCh.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(unknownRes.res.status === wrongRes.res.status && unknownRes.json.code === wrongRes.json.code && unknownRes.json.error === wrongRes.json.error, 'unknown handle and wrong code return identical error');

      // Per-identity brute-force limit: 10 failures, then 429.
      const bruteIp = nextIp();
      let sawIdentity429 = false;
      for (let i = 0; i < 12; i++) {
        const k = await newKey();
        const ch = await request('POST', '/api/identity/challenge', {
          body: { purpose: 'recovery', publicKey: k.publicKey },
          headers: { 'X-Forwarded-For': bruteIp },
        });
        if (ch.res.status !== 201) {
          sawIdentity429 = ch.res.status === 429;
          break;
        }
        const r = await request('POST', '/api/identity/restore/code', {
          body: {
            handle: dev.handle,
            code: 'AAAA-BBBB-CCCC-DDDD',
            publicKey: k.publicKey,
            challengeId: ch.json.challengeId,
            challenge: ch.json.challenge,
            signature: await signChallenge(k.keyPair, ch.json.challenge),
          },
          headers: { 'X-Forwarded-For': bruteIp },
        });
        if (r.res.status === 429) {
          sawIdentity429 = true;
          break;
        }
      }
      assert(sawIdentity429, 'per-identity recovery brute force hits 429 after repeated failures');

      // Per-IP brute-force limit has its own bucket.
      const ipLimitIp = nextIp();
      const challengeIp = nextIp();
      let sawIp429 = false;
      for (let i = 0; i < 25; i++) {
        const k = await newKey();
        const ch = await request('POST', '/api/identity/challenge', {
          body: { purpose: 'recovery', publicKey: k.publicKey },
          headers: { 'X-Forwarded-For': challengeIp },
        });
        if (ch.res.status !== 201) break;
        const r = await request('POST', '/api/identity/restore/code', {
          body: {
            handle: `missing_${i}_${crypto.randomBytes(2).toString('hex')}`,
            code: 'AAAA-BBBB-CCCC-DDDD',
            publicKey: k.publicKey,
            challengeId: ch.json.challengeId,
            challenge: ch.json.challenge,
            signature: await signChallenge(k.keyPair, ch.json.challenge),
          },
          headers: { 'X-Forwarded-For': ipLimitIp },
        });
        if (r.res.status === 429) {
          sawIp429 = true;
          break;
        }
      }
      assert(sawIp429, 'per-IP recovery brute force hits 429 after repeated failures');
    }

    // ============================================================
    // 8. Transfer expiry and single use
    // ============================================================
    console.log('\n--- 8. Transfer expiry and single use ---');
    {
      const dev = await bootstrapDevice('Transfer Source');
      const start = await request('POST', '/api/identity/transfer/start', {
        cookies: { sb_id_access: dev.access },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(start.res.status === 201 && /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(start.json.pairingCode), 'transfer/start returns a pairing code');
      assert(start.json.expiresInSeconds === 600, 'transfer expires in 10 minutes');
      const row = db.prepare('SELECT pairing_code_hash, status FROM device_transfers WHERE id = ?').get(start.json.transferId) as any;
      const normalizedCode = start.json.pairingCode.replace(/[^A-Z0-9]/g, '');
      assert(row && row.pairing_code_hash === hashSessionToken(normalizedCode), 'pairing code is stored hashed');
      assert(!JSON.stringify(row).includes(start.json.pairingCode), 'raw pairing code is not stored');

      // One active transfer per account: second start cancels the first.
      const start2 = await request('POST', '/api/identity/transfer/start', {
        cookies: { sb_id_access: dev.access },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(start2.res.status === 201 && start2.json.pairingCode !== start.json.pairingCode, 'second transfer/start creates a new code');
      const pending = db.prepare("SELECT COUNT(*) AS c FROM device_transfers WHERE user_id = ? AND status = 'pending'").get(dev.userId) as any;
      assert(Number(pending.c) === 1, 'only one pending transfer exists per account');
      const oldRow = db.prepare('SELECT status FROM device_transfers WHERE id = ?').get(start.json.transferId) as any;
      assert(oldRow.status === 'cancelled', 'older pending transfer is cancelled');

      // Complete fresh transfer, then check single use.
      const newKeyA = await newKey();
      const chA = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'transfer', publicKey: newKeyA.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const completeBody = {
        pairingCode: start2.json.pairingCode,
        publicKey: newKeyA.publicKey,
        challengeId: chA.json.challengeId,
        challenge: chA.json.challenge,
        signature: await signChallenge(newKeyA.keyPair, chA.json.challenge),
        deviceLabel: 'Transfer Target',
      };
      const complete = await request('POST', '/api/identity/transfer/complete', { body: completeBody, headers: { 'X-Forwarded-For': nextIp() } });
      assert(complete.res.status === 200 && complete.json.user.id === dev.userId, 'transfer/complete adds a new device to the same user');
      const reuseKey = await newKey();
      const chReuse = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'transfer', publicKey: reuseKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const reuse = await request('POST', '/api/identity/transfer/complete', {
        body: {
          pairingCode: start2.json.pairingCode,
          publicKey: reuseKey.publicKey,
          challengeId: chReuse.json.challengeId,
          challenge: chReuse.json.challenge,
          signature: await signChallenge(reuseKey.keyPair, chReuse.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(reuse.res.status === 400 && reuse.json.code === 'TRANSFER_INVALID', 'completed transfer code cannot be used again');

      // Expired transfer.
      const start3 = await request('POST', '/api/identity/transfer/start', {
        cookies: { sb_id_access: complete.cookies.sb_id_access },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      db.prepare("UPDATE device_transfers SET expires_at = datetime('now', '-1 minute') WHERE id = ?").run(start3.json.transferId);
      const expKey = await newKey();
      const chExp = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'transfer', publicKey: expKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const expired = await request('POST', '/api/identity/transfer/complete', {
        body: {
          pairingCode: start3.json.pairingCode,
          publicKey: expKey.publicKey,
          challengeId: chExp.json.challengeId,
          challenge: chExp.json.challenge,
          signature: await signChallenge(expKey.keyPair, chExp.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(expired.res.status === 400 && expired.json.code === 'TRANSFER_INVALID', 'expired transfer code is rejected');
      const expRow = db.prepare('SELECT status FROM device_transfers WHERE id = ?').get(start3.json.transferId) as any;
      assert(expRow.status === 'expired', 'expired transfer is marked expired');
    }

    // ============================================================
    // 9. Legacy claim
    // ============================================================
    console.log('\n--- 9. Legacy claim ---');
    {
      const username = '@legacy_test_' + crypto.randomBytes(3).toString('hex');
      const password = 'LegacyPass!2024#Aa';
      const legacy = await registerLegacy(username, password);
      // A newly registered account starts in identity_state = 'legacy'.
      // Only the password hash is replaced here to simulate an old scrypt hash;
      // no API can create an old hash on purpose.
      const preClaim = db.prepare('SELECT identity_state FROM users WHERE id = ?').get(legacy.userId) as any;
      assert(preClaim?.identity_state === 'legacy', 'newly registered legacy account starts in legacy state');
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
        legacyScryptHash(password, 'legacy_claim_test_salt'),
        legacy.userId
      );

      const claimKey = await newKey();
      const claimCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'claim', publicKey: claimKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const claimBody = {
        username,
        password,
        publicKey: claimKey.publicKey,
        challengeId: claimCh.json.challengeId,
        challenge: claimCh.json.challenge,
        signature: await signChallenge(claimKey.keyPair, claimCh.json.challenge),
        deviceLabel: 'Claimed Device',
        userId: 'u-admin',
      };
      const claim = await request('POST', '/api/identity/claim-legacy', { body: claimBody, headers: { 'X-Forwarded-For': nextIp() } });
      assert(claim.res.status === 201 && claim.json.user.id === legacy.userId && claim.json.claimed === true, 'claim-legacy binds a device to the existing account and reports claimed');
      assert(Boolean(claim.cookies.sb_id_access && claim.cookies.sb_id_refresh), 'claim-legacy opens an identity session');
      const afterHash = db.prepare('SELECT password_hash, identity_state FROM users WHERE id = ?').get(legacy.userId) as any;
      assert(afterHash.password_hash.startsWith('$argon2id$') && verifyPassword(password, afterHash.password_hash), 'old password hash is upgraded to Argon2id on success');
      assert(afterHash.identity_state === 'claimed', 'user is marked claimed');
      const claimRow = db.prepare('SELECT method FROM identity_claims WHERE user_id = ?').get(legacy.userId) as any;
      assert(claimRow?.method === 'legacy_password', 'identity_claims records legacy_password');

      const usersBefore = Number((db.prepare('SELECT COUNT(*) AS c FROM users').get() as any).c);
      const claimReplay = await request('POST', '/api/identity/claim-legacy', { body: claimBody, headers: { 'X-Forwarded-For': nextIp() } });
      assert(claimReplay.res.status === 400 && claimReplay.json.code === 'CHALLENGE_INVALID', 'claim challenge is single-use');

      // Unknown user and wrong password must be identical.
      const unknownClaimKey = await newKey();
      const unknownClaimCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'claim', publicKey: unknownClaimKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const unknownClaim = await request('POST', '/api/identity/claim-legacy', {
        body: {
          username: '@nobody_' + crypto.randomBytes(3).toString('hex'),
          password,
          publicKey: unknownClaimKey.publicKey,
          challengeId: unknownClaimCh.json.challengeId,
          challenge: unknownClaimCh.json.challenge,
          signature: await signChallenge(unknownClaimKey.keyPair, unknownClaimCh.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const wrongClaimKey = await newKey();
      const wrongClaimCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'claim', publicKey: wrongClaimKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const wrongClaim = await request('POST', '/api/identity/claim-legacy', {
        body: {
          username,
          password: 'WrongPass!2024#Zz',
          publicKey: wrongClaimKey.publicKey,
          challengeId: wrongClaimCh.json.challengeId,
          challenge: wrongClaimCh.json.challenge,
          signature: await signChallenge(wrongClaimKey.keyPair, wrongClaimCh.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(unknownClaim.res.status === wrongClaim.res.status && unknownClaim.json.code === wrongClaim.json.code && unknownClaim.json.error === wrongClaim.json.error, 'unknown username and wrong password give identical claim errors');

      // A second device key can bind to the same account (one account, many devices, no duplicate user).
      const claim2Key = await newKey();
      const claim2Ch = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'claim', publicKey: claim2Key.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const claim2 = await request('POST', '/api/identity/claim-legacy', {
        body: {
          username,
          password,
          publicKey: claim2Key.publicKey,
          challengeId: claim2Ch.json.challengeId,
          challenge: claim2Ch.json.challenge,
          signature: await signChallenge(claim2Key.keyPair, claim2Ch.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const usersAfter = Number((db.prepare('SELECT COUNT(*) AS c FROM users').get() as any).c);
      assert(claim2.res.status === 201 && claim2.json.user.id === legacy.userId && usersAfter === usersBefore, 'second device claims same account without creating a new user');

      // Moderator/admin accounts cannot be claimed.
      const modName = '@mod_test_' + crypto.randomBytes(3).toString('hex');
      const modPass = 'ModPass!2024#Aa';
      const modUser = await registerLegacy(modName, modPass);
      db.prepare("UPDATE users SET role = 'moderator' WHERE id = ?").run(modUser.userId);
      const modKey = await newKey();
      const modCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'claim', publicKey: modKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const modClaim = await request('POST', '/api/identity/claim-legacy', {
        body: {
          username: modName,
          password: modPass,
          publicKey: modKey.publicKey,
          challengeId: modCh.json.challengeId,
          challenge: modCh.json.challenge,
          signature: await signChallenge(modKey.keyPair, modCh.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(modClaim.res.status === 401 && modClaim.json.code === 'CLAIM_FAILED', 'moderator account is not claimable and gets generic error');
      const modDevices = Number((db.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(modUser.userId) as any).c);
      assert(modDevices === 0, 'no device is created for a moderator claim attempt');

      // Same lockout as old login: 5 failures then 429, and old login is also locked.
      const lockName = '@lock_test_' + crypto.randomBytes(3).toString('hex');
      const lockPass = 'LockPass!2024#Aa';
      const lockUser = await registerLegacy(lockName, lockPass);
      const lockIp = nextIp();
      for (let i = 0; i < 5; i++) {
        const k = await newKey();
        const ch = await request('POST', '/api/identity/challenge', {
          body: { purpose: 'claim', publicKey: k.publicKey },
          headers: { 'X-Forwarded-For': lockIp },
        });
        await request('POST', '/api/identity/claim-legacy', {
          body: {
            username: lockName,
            password: 'WrongPass!2024#Zz',
            publicKey: k.publicKey,
            challengeId: ch.json.challengeId,
            challenge: ch.json.challenge,
            signature: await signChallenge(k.keyPair, ch.json.challenge),
          },
          headers: { 'X-Forwarded-For': lockIp },
        });
      }
      const lockKey = await newKey();
      const lockCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'claim', publicKey: lockKey.publicKey },
        headers: { 'X-Forwarded-For': lockIp },
      });
      const locked = await request('POST', '/api/identity/claim-legacy', {
        body: {
          username: lockName,
          password: lockPass,
          publicKey: lockKey.publicKey,
          challengeId: lockCh.json.challengeId,
          challenge: lockCh.json.challenge,
          signature: await signChallenge(lockKey.keyPair, lockCh.json.challenge),
        },
        headers: { 'X-Forwarded-For': lockIp },
      });
      assert(locked.res.status === 429 && locked.json.code === 'RATE_LIMITED', '6th claim attempt after 5 failures is rate limited');
      assert(Number(locked.res.headers.get('retry-after') || 0) > 0, 'claim lockout sets Retry-After');
      const lockDevices = Number((db.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(lockUser.userId) as any).c);
      assert(lockDevices === 0, 'locked account gets no device');
      const staffLoginLocked = await request('POST', '/api/staff/auth/login', {
        body: { username: lockName, password: lockPass },
        headers: { 'X-Forwarded-For': lockIp },
      });
      assert(staffLoginLocked.res.status === 429, 'claim failures also lock staff login for the same account and IP');
    }

    // ============================================================
    // 10. Privilege rules
    // ============================================================
    console.log('\n--- 10. Privilege rules ---');
    {
      const dev = await bootstrapDevice('Privilege Device');
      await acceptTerms(dev);
      const privilegedRoutes: Array<[string, string]> = [
        ['GET', '/api/admin/dashboard'],
        ['GET', '/api/admin/users'],
        ['GET', '/api/admin/reports'],
        ['GET', '/api/admin/backups'],
        ['GET', '/api/admin/security'],
        ['GET', '/api/admin/audit-logs'],
        ['POST', '/api/admin/jobs/purge-72h'],
        ['POST', '/api/admin/backups/create'],
        ['POST', '/api/admin/users/u-test/suspend'],
        ['DELETE', '/api/admin/users/u-test'],
        ['GET', '/api/mod/dashboard'],
        ['GET', '/api/mod/reports'],
        ['GET', '/api/mod/history'],
        ['GET', '/api/auth/mfa/status'],
        ['POST', '/api/auth/mfa/setup'],
        ['POST', '/api/chats/maintenance/purge-expired'],
      ];
      let allForbidden = true;
      for (const [method, url] of privilegedRoutes) {
        const r = await request(method, url, {
          cookies: { sb_id_access: dev.access },
          body: method === 'POST' || method === 'DELETE' ? {} : undefined,
        });
        if (r.res.status !== 403) {
          allForbidden = false;
          console.error('  not 403:', method, url, r.res.status, r.json);
        }
      }
      assert(allForbidden, 'ordinary identity gets 403 on every privileged route checked');
      const anonAdmin = await request('GET', '/api/admin/dashboard');
      assert(anonAdmin.res.status === 401, 'unauthenticated admin route returns 401');
      const anonMod = await request('GET', '/api/mod/dashboard');
      assert(anonMod.res.status === 401, 'unauthenticated mod route returns 401');
    }

    // ============================================================
    // 11. Cross-user access denial
    // ============================================================
    console.log('\n--- 11. Cross-user access denial ---');
    {
      const userA = await bootstrapDevice('User A');
      const userB = await bootstrapDevice('User B');

      const renameOther = await request('PATCH', `/api/identity/devices/${userB.deviceId}`, {
        cookies: { sb_id_access: userA.access },
        body: { label: 'Hijacked' },
      });
      assert(renameOther.res.status === 404, 'user A cannot rename user B device');
      const deleteOther = await request('DELETE', `/api/identity/devices/${userB.deviceId}`, {
        cookies: { sb_id_access: userA.access },
      });
      assert(deleteOther.res.status === 404, 'user A cannot revoke user B device');
      const bDeviceStillActive = db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(userB.deviceId) as any;
      assert(!bDeviceStillActive.revoked_at, 'user B device remains active after blocked cross-user revoke');

      const listA = await request('GET', '/api/identity/devices', { cookies: { sb_id_access: userA.access } });
      assert(
        listA.res.status === 200 && listA.json.devices.every((d: any) => d.id === userA.deviceId),
        'device list returns only the caller devices'
      );

      // User A's recovery code cannot unlock User B's account.
      const stepCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'step_up', deviceId: userA.deviceId },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const rc = await request('POST', '/api/identity/recovery-codes', {
        cookies: { sb_id_access: userA.access },
        body: { challengeId: stepCh.json.challengeId, signature: await signChallenge(userA.keyPair, stepCh.json.challenge) },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const crossKey = await newKey();
      const crossCh = await request('POST', '/api/identity/challenge', {
        body: { purpose: 'recovery', publicKey: crossKey.publicKey },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      const crossRestore = await request('POST', '/api/identity/restore/code', {
        body: {
          handle: userB.handle,
          code: rc.json.recoveryCodes[0],
          publicKey: crossKey.publicKey,
          challengeId: crossCh.json.challengeId,
          challenge: crossCh.json.challenge,
          signature: await signChallenge(crossKey.keyPair, crossCh.json.challenge),
        },
        headers: { 'X-Forwarded-For': nextIp() },
      });
      assert(crossRestore.res.status === 401 && crossRestore.json.code === 'RESTORE_FAILED', 'user A recovery code cannot restore user B account');
      const bDevices = Number((db.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(userB.userId) as any).c);
      assert(bDevices === 1, 'user B still has only its original device');

    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      db.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {
      // Windows may keep a WAL handle briefly open
    }
  }
}

run()
  .then(() => {
    console.log(`\n======================================================`);
    console.log(`IDENTITY TESTS: ${passed} passed, ${failed} failed`);
    if (failed > 0) {
      console.error('FAILED TESTS:\n- ' + failures.join('\n- '));
      process.exit(1);
    }
    console.log('ALL IDENTITY TESTS PASSED');
  })
  .catch((err) => {
    console.error('Identity test run crashed:', err);
    process.exit(1);
  });
