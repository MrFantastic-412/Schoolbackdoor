import { Router } from 'express';
import type { Request, Response } from 'express';
import { identityService, IdentityError, IDENTITY_COOKIE_NAMES } from '../services/identityService.js';
import { extractIdentityToken, parseCookieValue } from '../middleware/auth.js';
import { logger } from '../utils/logger.js';

export const identityRouter = Router();

// Refresh cookie is only sent to identity endpoints; access cookie is sent to all API routes.
const ACCESS_COOKIE_PATH = '/';
const REFRESH_COOKIE_PATH = '/api/identity';

function getClientIp(req: Request): string | undefined {
  // Express resolves req.ip from the socket and from X-Forwarded-For using the
  // app's "trust proxy" setting (TRUST_PROXY_HOPS). Never read raw header values here.
  return req.ip || req.socket.remoteAddress || undefined;
}

function getUserAgent(req: Request): string | undefined {
  return typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined;
}

function shouldSetSecureCookie(req: Request): boolean {
  // req.secure uses the trust proxy setting, so a spoofed header is ignored when no proxy is trusted.
  if (req.secure) return true;
  if (process.env.NODE_ENV === 'production') {
    const host = String(req.hostname || '').toLowerCase();
    return host !== '127.0.0.1' && host !== 'localhost';
  }
  return false;
}

function shouldUseCrossOriginCookie(req: Request, secure: boolean): boolean {
  if (!secure) return false;
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  if (!origin || !host) return false;
  try {
    return new URL(origin).host !== host;
  } catch {
    return false;
  }
}

function getCookieDomain(): string | null {
  const raw = (process.env.IDENTITY_COOKIE_DOMAIN || '').trim();
  if (!raw) return null;
  // Accept ".example.com" or "example.com"; reject anything else.
  if (!/^\.?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(raw)) return null;
  return raw;
}

function formatCookie(
  name: string,
  value: string,
  maxAgeSeconds: number | null,
  secure: boolean,
  path = '/',
  crossOrigin = false
): string {
  const parts = [
    `${name}=${value ? encodeURIComponent(value) : ''}`,
    'HttpOnly',
    crossOrigin && secure ? 'SameSite=None' : 'SameSite=Strict',
    `Path=${path}`,
  ];
  const domain = getCookieDomain();
  if (domain) parts.push(`Domain=${domain}`);
  if (typeof maxAgeSeconds === 'number') {
    parts.push(`Max-Age=${maxAgeSeconds}`);
  }
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function appendSetCookies(res: Response, cookies: string[]): void {
  const existing = res.getHeader('Set-Cookie');
  const list: string[] = Array.isArray(existing)
    ? existing.map(String)
    : existing !== undefined
      ? [String(existing)]
      : [];
  res.setHeader('Set-Cookie', [...list, ...cookies]);
}

export function setIdentityCookies(
  req: Request,
  res: Response,
  session: { accessToken: string; refreshToken: string; accessMaxAgeSeconds: number; refreshMaxAgeSeconds: number }
): void {
  const secure = shouldSetSecureCookie(req);
  const crossOrigin = shouldUseCrossOriginCookie(req, secure);
  appendSetCookies(res, [
    formatCookie(
      IDENTITY_COOKIE_NAMES.access,
      session.accessToken,
      session.accessMaxAgeSeconds,
      secure,
      ACCESS_COOKIE_PATH,
      crossOrigin
    ),
    formatCookie(
      IDENTITY_COOKIE_NAMES.refresh,
      session.refreshToken,
      session.refreshMaxAgeSeconds,
      secure,
      REFRESH_COOKIE_PATH,
      crossOrigin
    ),
  ]);
}

export function clearIdentityCookies(req: Request, res: Response): void {
  const secure = shouldSetSecureCookie(req);
  const crossOrigin = shouldUseCrossOriginCookie(req, secure);
  appendSetCookies(res, [
    formatCookie(IDENTITY_COOKIE_NAMES.access, '', 0, secure, ACCESS_COOKIE_PATH, crossOrigin),
    formatCookie(IDENTITY_COOKIE_NAMES.refresh, '', 0, secure, REFRESH_COOKIE_PATH, crossOrigin),
  ]);
}

function handleIdentityError(res: Response, err: any, route: string): void {
  if (err instanceof IdentityError) {
    if (err.retryAfterSeconds) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
    }
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  logger.error('Identity', `Unexpected failure in ${route}`, {
    message: err?.message || 'Unknown error',
  });
  res.status(500).json({ error: 'Unable to complete this request right now.', code: 'IDENTITY_ERROR' });
}

function stripTokens(result: any): any {
  if (!result || typeof result !== 'object') return result;
  const { tokens: _tokens, ...safe } = result;
  return safe;
}

function requireIdentitySession(req: Request): {
  userId: string;
  deviceId: string;
  sessionId: string;
} {
  const token = extractIdentityToken(req);
  const session = token ? identityService.resolveSession(token) : null;
  if (!session) {
    throw new IdentityError(401, 'IDENTITY_SESSION_REQUIRED', 'Device session is missing or expired. Refresh or sign in again.');
  }
  return { userId: session.user.id, deviceId: session.deviceId, sessionId: session.sessionId };
}

identityRouter.post('/challenge', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const result = identityService.issueChallenge(
      {
        purpose: body.purpose,
        publicKey: body.publicKey,
        deviceId: body.deviceId,
      },
      getClientIp(req)
    );
    res.status(201).json(result);
  } catch (err: any) {
    handleIdentityError(res, err, 'POST /api/identity/challenge');
  }
});

identityRouter.post('/bootstrap', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const result = identityService.bootstrap(
      {
        challengeId: body.challengeId,
        challenge: body.challenge,
        signature: body.signature,
        publicKey: body.publicKey,
        deviceLabel: body.deviceLabel,
        botChallengeId: body.botChallengeId,
        botChallengeNonce: body.botChallengeNonce,
        botChallengeSolution: body.botChallengeSolution,
      },
      getClientIp(req),
      getUserAgent(req)
    );

    if (result?.tokens) {
      setIdentityCookies(req, res, result.tokens);
    }
    res.status(201).json(stripTokens(result));
  } catch (err: any) {
    handleIdentityError(res, err, 'POST /api/identity/bootstrap');
  }
});

identityRouter.post('/session', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const result = identityService.signInWithDevice(
      {
        deviceId: body.deviceId,
        challengeId: body.challengeId,
        signature: body.signature,
      },
      getClientIp(req),
      getUserAgent(req)
    );

    if (result?.tokens) {
      setIdentityCookies(req, res, result.tokens);
    }
    res.status(200).json(stripTokens(result));
  } catch (err: any) {
    handleIdentityError(res, err, 'POST /api/identity/session');
  }
});

identityRouter.post('/refresh', (req: Request, res: Response) => {
  try {
    const refreshToken = parseCookieValue(req.headers.cookie, IDENTITY_COOKIE_NAMES.refresh);
    const result = identityService.refresh(
      { refreshToken },
      getClientIp(req),
      getUserAgent(req)
    );
    setIdentityCookies(req, res, result);
    res.status(200).json({
      refreshed: true,
      expiresAt: result.expiresAt,
      refreshExpiresAt: result.refreshExpiresAt,
      maxExpiresAt: result.maxExpiresAt,
    });
  } catch (err: any) {
    if (err instanceof IdentityError && (err.status === 401 || err.status === 403)) {
      clearIdentityCookies(req, res);
    }
    handleIdentityError(res, err, 'POST /api/identity/refresh');
  }
});

identityRouter.post('/recovery-codes', (req: Request, res: Response) => {
  try {
    const session = requireIdentitySession(req);
    const body = req.body || {};
    const result = identityService.rotateRecoveryCodes(
      { challengeId: body.challengeId, signature: body.signature },
      { userId: session.userId, deviceId: session.deviceId },
      getClientIp(req),
      getUserAgent(req)
    );
    res.status(201).json(result);
  } catch (err: any) {
    handleIdentityError(res, err, 'POST /api/identity/recovery-codes');
  }
});

identityRouter.post('/claim-legacy', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const result = identityService.claimLegacyDevice(
      {
        username: body.username,
        identifier: body.identifier,
        password: body.password,
        publicKey: body.publicKey,
        challengeId: body.challengeId,
        challenge: body.challenge,
        signature: body.signature,
        deviceLabel: body.deviceLabel,
      },
      getClientIp(req),
      getUserAgent(req)
    );
    if (result?.tokens) {
      setIdentityCookies(req, res, result.tokens);
    }
    res.status(201).json(stripTokens(result));
  } catch (err: any) {
    handleIdentityError(res, err, 'POST /api/identity/claim-legacy');
  }
});

identityRouter.post('/restore/code', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const result = identityService.restoreWithCode(
      {
        handle: body.handle,
        code: body.code,
        publicKey: body.publicKey,
        challengeId: body.challengeId,
        challenge: body.challenge,
        signature: body.signature,
        deviceLabel: body.deviceLabel,
      },
      getClientIp(req),
      getUserAgent(req)
    );
    if (result?.tokens) {
      setIdentityCookies(req, res, result.tokens);
    }
    res.status(201).json(stripTokens(result));
  } catch (err: any) {
    handleIdentityError(res, err, 'POST /api/identity/restore/code');
  }
});

identityRouter.post('/transfer/start', (req: Request, res: Response) => {
  try {
    const session = requireIdentitySession(req);
    const result = identityService.startTransfer(
      { userId: session.userId, deviceId: session.deviceId },
      getClientIp(req),
      getUserAgent(req)
    );
    res.status(201).json(result);
  } catch (err: any) {
    handleIdentityError(res, err, 'POST /api/identity/transfer/start');
  }
});

identityRouter.post('/transfer/complete', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const result = identityService.completeTransfer(
      {
        pairingCode: body.pairingCode,
        publicKey: body.publicKey,
        challengeId: body.challengeId,
        challenge: body.challenge,
        signature: body.signature,
        deviceLabel: body.deviceLabel,
      },
      getClientIp(req),
      getUserAgent(req)
    );
    if (result?.tokens) {
      setIdentityCookies(req, res, result.tokens);
    }
    res.status(200).json(stripTokens(result));
  } catch (err: any) {
    handleIdentityError(res, err, 'POST /api/identity/transfer/complete');
  }
});

identityRouter.get('/devices', (req: Request, res: Response) => {
  try {
    const session = requireIdentitySession(req);
    const result = identityService.listDevices(session.userId, session.deviceId);
    res.status(200).json(result);
  } catch (err: any) {
    handleIdentityError(res, err, 'GET /api/identity/devices');
  }
});

identityRouter.patch('/devices/:id', (req: Request, res: Response) => {
  try {
    const session = requireIdentitySession(req);
    const body = req.body || {};
    const result = identityService.renameDevice(
      session.userId,
      req.params.id,
      body.label,
      getClientIp(req),
      getUserAgent(req)
    );
    res.status(200).json(result);
  } catch (err: any) {
    handleIdentityError(res, err, 'PATCH /api/identity/devices/:id');
  }
});

identityRouter.delete('/devices/:id', (req: Request, res: Response) => {
  try {
    const session = requireIdentitySession(req);
    const result = identityService.revokeDevice(
      session.userId,
      req.params.id,
      session.deviceId,
      getClientIp(req),
      getUserAgent(req)
    );
    if (result.currentDevice) {
      clearIdentityCookies(req, res);
    }
    res.status(200).json(result);
  } catch (err: any) {
    handleIdentityError(res, err, 'DELETE /api/identity/devices/:id');
  }
});
