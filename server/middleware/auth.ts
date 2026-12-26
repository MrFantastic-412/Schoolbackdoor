import type { Request, Response, NextFunction } from 'express';
import { db } from '../db/database.js';
import { logger } from '../utils/logger.js';
import {
  getSessionPolicyForRole,
  hashSessionToken,
  isPrivilegedRole,
  PRIVILEGED_SESSION_POLICY,
  recordSecurityEvent,
  verifyPassword,
} from '../utils/security.js';
import { identityService } from '../services/identityService.js';

export type UserRole = 'admin' | 'moderator' | 'staff' | 'student';

export interface AuthenticatedUser {
  id: string;
  matric_number: string;
  username?: string;
  role: UserRole;
  status: 'active' | 'suspended' | 'pending_verification';
  restricted_until?: string | null;
  restriction_reason?: string | null;
  acceptedTermsVersion?: string | null;
  lastReauthenticatedAt?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      isAuthenticatedUser?: boolean;
      sessionId?: string;
      sessionTokenHash?: string;
    }
  }
}

const lastActivityTouchMap = new Map<string, number>();
const ACTIVITY_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const k = part.slice(0, eqIdx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return part.slice(eqIdx + 1).trim();
      }
    }
  }
  return null;
}

export function extractSessionToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.substring(7).trim();
    if (bearer) return bearer;
  }
  return parseCookieValue(req.headers.cookie, 'sb_session');
}

export function extractRefreshToken(req: Request): string | null {
  const bodyToken = typeof (req.body as any)?.refreshToken === 'string' ? (req.body as any).refreshToken.trim() : '';
  if (bodyToken) return bodyToken;
  return parseCookieValue(req.headers.cookie, 'sb_refresh');
}

/**
 * Reads the device-bound identity access credential (HttpOnly cookie or Bearer).
 * It is separate from the legacy sb_session cookie so both auth systems can run in parallel.
 */
export function extractIdentityToken(req: Request): string | null {
  const cookieToken = parseCookieValue(req.headers.cookie, 'sb_id_access');
  if (cookieToken && cookieToken.startsWith('sbid1.')) return cookieToken;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.substring(7).trim();
    if (bearer.startsWith('sbid1.')) return bearer;
  }
  return null;
}

function touchUserActivityThrottled(userId: string, sessionTokenHash?: string, role?: UserRole | string) {
  const now = Date.now();
  const key = sessionTokenHash ? `${userId}:${sessionTokenHash.slice(0, 12)}` : userId;
  const last = lastActivityTouchMap.get(key) || 0;
  const touchInterval = isPrivilegedRole(role) ? 60 * 1000 : ACTIVITY_TOUCH_INTERVAL_MS;
  if (now - last < touchInterval) return;

  lastActivityTouchMap.set(key, now);
  if (lastActivityTouchMap.size > 5000) {
    const oldestKey = lastActivityTouchMap.keys().next().value;
    if (oldestKey) lastActivityTouchMap.delete(oldestKey);
  }

  try {
    db.prepare('UPDATE users SET last_active_at = CURRENT_TIMESTAMP WHERE id = ?').run(userId);
    if (sessionTokenHash) {
      db.prepare('UPDATE sessions SET last_active_at = CURRENT_TIMESTAMP WHERE token = ? AND revoked_at IS NULL').run(
        sessionTokenHash
      );
    }
  } catch {
    // Non-critical telemetry update; never fail request
  }
}

export function parseTimestampMs(raw: unknown): number {
  if (!raw) return 0;
  const str = String(raw).trim();
  if (!str) return 0;
  return Date.parse(str.includes('T') ? str : `${str.replace(' ', 'T')}Z`);
}

function resolveActiveRestriction(userRow: any): { restricted_until: string | null; restriction_reason: string | null } {
  const rawUntil = userRow?.account_restricted_until;
  if (!rawUntil) {
    return { restricted_until: null, restriction_reason: null };
  }
  const untilMs = parseTimestampMs(rawUntil);
  if (!Number.isFinite(untilMs) || untilMs <= Date.now()) {
    try {
      db.prepare(`
        UPDATE users
        SET account_restricted_until = NULL,
            restriction_reason = NULL,
            restricted_by = NULL
        WHERE id = ?
      `).run(userRow.id);
    } catch {
      // non-fatal cleanup
    }
    return { restricted_until: null, restriction_reason: null };
  }
  return {
    restricted_until: new Date(untilMs).toISOString(),
    restriction_reason: userRow.restriction_reason || 'Temporary community restriction active.',
  };
}

/**
 * Resolves current user from Bearer session token or HttpOnly sb_session cookie.
 * Enforces non-revoked session state, short-lived access expiration, and hard max lifetime.
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction) {
  const rawToken = extractSessionToken(req);

  try {
    let resolvedUser: AuthenticatedUser | undefined;
    let isExplicitAuth = false;
    let resolvedSessionId: string | undefined;
    let resolvedTokenHash: string | undefined;

    const identityToken = extractIdentityToken(req);

    // Staff password sessions live in the sessions table with session_scope='staff'.
    // Retired ordinary member password sessions are ignored.
    if (rawToken) {
      const tokenHash = hashSessionToken(rawToken);
      const sessionRow = db.prepare(`
        SELECT s.token, s.id as session_id, s.expires_at, s.max_expires_at, s.revoked_at, s.last_active_at, s.created_at,
               s.session_scope,
               u.id, u.matric_number, u.username, u.role, u.status,
               u.account_restricted_until, u.restriction_reason,
               u.accepted_terms_version, u.last_reauthenticated_at
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token = ?
          AND s.revoked_at IS NULL
          AND datetime(s.expires_at) > datetime('now')
          AND (s.max_expires_at IS NULL OR datetime(s.max_expires_at) > datetime('now'))
      `).get(tokenHash) as any;

      const isStaffSession = Boolean(
        sessionRow && sessionRow.session_scope === 'staff' && isPrivilegedRole(sessionRow.role)
      );
      if (sessionRow && isStaffSession) {
        let idleExpired = false;
        if (isPrivilegedRole(sessionRow.role)) {
          const lastActiveMs = parseTimestampMs(sessionRow.last_active_at || sessionRow.created_at);
          const idleLimitMs = PRIVILEGED_SESSION_POLICY.idleTimeoutMinutes * 60 * 1000;
          if (Number.isFinite(lastActiveMs) && lastActiveMs > 0 && Date.now() - lastActiveMs > idleLimitMs) {
            idleExpired = true;
            try {
              db.prepare(`
                UPDATE sessions
                SET revoked_at = CURRENT_TIMESTAMP,
                    revoked_reason = 'privileged_idle_timeout'
                WHERE token = ? AND revoked_at IS NULL
              `).run(sessionRow.token);
              recordSecurityEvent({
                userId: sessionRow.id,
                eventType: 'PRIVILEGED_SESSION_IDLE_TIMEOUT',
                severity: 'warning',
                identifier: sessionRow.username,
                ipAddress: req.ip || req.socket.remoteAddress,
                userAgent: req.headers['user-agent'],
                details: { idleTimeoutMinutes: PRIVILEGED_SESSION_POLICY.idleTimeoutMinutes },
              });
            } catch {
              // non-fatal revocation log
            }
          }
        }

        if (!idleExpired) {
          isExplicitAuth = true;
          resolvedSessionId = sessionRow.session_id || undefined;
          resolvedTokenHash = sessionRow.token;
          const restriction = resolveActiveRestriction(sessionRow);
          resolvedUser = {
            id: sessionRow.id,
            matric_number: sessionRow.matric_number,
            username: sessionRow.username || undefined,
            role: sessionRow.role as UserRole,
            status: sessionRow.status,
            restricted_until: restriction.restricted_until,
            restriction_reason: restriction.restriction_reason,
            acceptedTermsVersion: sessionRow.accepted_terms_version || null,
            lastReauthenticatedAt: sessionRow.last_reauthenticated_at || null,
          };
        }
      }
    }

    // Stage 11: device-bound identity session (signed access credential tied to a device row)
    if (!resolvedUser && identityToken) {
      const identitySession = identityService.resolveSession(identityToken);
      if (identitySession) {
        isExplicitAuth = true;
        resolvedSessionId = identitySession.sessionId;
        resolvedTokenHash = identitySession.sessionTokenHash;
        resolvedUser = identitySession.user;
      }
    }

    if (resolvedUser) {
      if (resolvedUser.status === 'suspended') {
        res.status(403).json({
          error: 'Account suspended. Contact campus admin.',
          code: 'ACCOUNT_SUSPENDED',
        });
        return;
      }
      // Every route acts on req.user.id, the internal primary key resolved from the credential above.
      req.user = resolvedUser;
      req.sessionId = resolvedSessionId;
      req.sessionTokenHash = resolvedTokenHash;
      req.isAuthenticatedUser = isExplicitAuth;
      if (isExplicitAuth) {
        touchUserActivityThrottled(resolvedUser.id, resolvedTokenHash, resolvedUser.role);
      }
    }

    next();
  } catch (err: any) {
    logger.error('AuthMiddleware', 'Auth middleware error', { message: err?.message });
    next();
  }
}

/**
 * Requires an authenticated user
 */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  next();
}

/**
 * Ensures the authenticated user has accepted Terms of Service & Community Guidelines before publishing UGC.
 */
export function requireTermsAccepted(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  if (!req.user.acceptedTermsVersion) {
    res.status(403).json({
      error: 'Please review and accept our Terms of Service and Community Guidelines before posting.',
      code: 'TERMS_ACCEPTANCE_REQUIRED',
    });
    return;
  }
  next();
}

/**
 * Checks whether the current user performed password re-authentication recently (within maxAgeMinutes).
 */
export function hasRecentReauth(user: AuthenticatedUser | undefined, maxAgeMinutes?: number): boolean {
  if (!user?.lastReauthenticatedAt) return false;
  const reauthMs = parseTimestampMs(user.lastReauthenticatedAt);
  if (!Number.isFinite(reauthMs) || reauthMs <= 0) return false;
  const effectiveMinutes = maxAgeMinutes ?? getSessionPolicyForRole(user.role).reauthWindowMinutes;
  return Date.now() - reauthMs <= effectiveMinutes * 60 * 1000;
}

/**
 * Enforces recent step-up re-authentication (re-enter password within REAUTH_WINDOW_MINUTES)
 * for sensitive administrative or destructive account operations.
 */
export function requireRecentReauth(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (hasRecentReauth(req.user)) {
    next();
    return;
  }

  const inlinePassword =
    typeof req.body?.currentPassword === 'string' && req.body.currentPassword.length > 0
      ? req.body.currentPassword
      : '';

  if (inlinePassword) {
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id) as
      | { password_hash: string }
      | undefined;
    if (inlinePassword.length <= 128 && row && verifyPassword(inlinePassword, row.password_hash)) {
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE users SET last_reauthenticated_at = ? WHERE id = ?').run(nowIso, req.user.id);
      req.user.lastReauthenticatedAt = nowIso;
      recordSecurityEvent({
        userId: req.user.id,
        eventType: 'REAUTH_SUCCESS',
        severity: 'info',
        ipAddress: req.ip || req.socket.remoteAddress,
      });
      next();
      return;
    }
    recordSecurityEvent({
      userId: req.user.id,
      eventType: 'REAUTH_FAILED',
      severity: 'warning',
      ipAddress: req.ip || req.socket.remoteAddress,
    });
    res.status(401).json({
      error: 'Incorrect password for step-up verification.',
      code: 'REAUTH_FAILED',
    });
    return;
  }

  res.status(403).json({
    error: 'Please re-enter your password before performing this sensitive action.',
    code: 'REAUTH_REQUIRED',
  });
}

/**
 * Blocks social write actions (posting, commenting, reactions, messaging) while a temporary account restriction is active
 */
export function requireNotRestricted(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  if (req.user.restricted_until) {
    const untilMs = parseTimestampMs(req.user.restricted_until);
    if (Number.isFinite(untilMs) && untilMs > Date.now()) {
      res.status(403).json({
        error: `Your account is temporarily restricted until ${req.user.restricted_until}. Reason: ${req.user.restriction_reason || 'Moderation action'}`,
        code: 'ACCOUNT_RESTRICTED',
        restrictedUntil: req.user.restricted_until,
      });
      return;
    }
  }
  next();
}

/**
 * Enforces role-based access control (RBAC)
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const userRole = req.user.role;
    if (allowedRoles.includes(userRole)) {
      return next();
    }

    res.status(403).json({
      error: `Forbidden. This operation requires: ${allowedRoles.join(', ')}`,
      code: 'INSUFFICIENT_PRIVILEGES',
    });
  };
}
