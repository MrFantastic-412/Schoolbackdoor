import type {
  IdentityDevicesResponse,
  IdentityRecoveryCodesResponse,
  IdentityTransferStartResponse,
  IdentityUser,
} from './types';

const BARE_HOSTNAME_API_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?(?:\/api)?$/i;

export function resolveIdentityApiBase(rawEnvUrl?: string): string {
  const configured =
    rawEnvUrl !== undefined
      ? rawEnvUrl
      : typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_URL
        ? String((import.meta as any).env.VITE_API_URL)
        : '';
  const trimmed = configured.trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '');
  if (!trimmed) return '/api';
  if (/^https?:\/\/[^/\s]+/i.test(trimmed) || trimmed.startsWith('/')) {
    return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
  }
  if (BARE_HOSTNAME_API_RE.test(trimmed)) {
    const withProtocol = `https://${trimmed}`;
    return withProtocol.endsWith('/api') ? withProtocol : `${withProtocol}/api`;
  }
  return '/api';
}

const IDENTITY_API_BASE = resolveIdentityApiBase();

export class IdentityApiError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;
  isNetworkError: boolean;

  constructor(
    message: string,
    options: { status: number; code: string; retryAfterSeconds?: number; isNetworkError?: boolean }
  ) {
    super(message);
    this.name = 'IdentityApiError';
    this.status = options.status;
    this.code = options.code;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.isNetworkError = Boolean(options.isNetworkError);
  }
}

export interface IdentityChallengeResponse {
  challengeId: string;
  challenge: string;
  purpose: string;
  expiresAt?: string;
  expiresInSeconds?: number;
}

export interface IdentityAuthResponse {
  authenticated: boolean;
  user: IdentityUser;
  profile?: any;
  deviceId: string;
}

export interface IdentityRefreshResponse {
  refreshed: boolean;
  expiresAt: string;
  refreshExpiresAt?: string;
  maxExpiresAt?: string;
}

export interface PowChallengeResponse {
  challengeId: string;
  nonce: string;
  difficulty: number;
  expiresAt?: string;
}

let identitySessionActive = false;
let refreshInFlight: Promise<IdentityRefreshResponse> | null = null;

export function hasIdentitySession(): boolean {
  return identitySessionActive;
}

function identityUrl(path: string): string {
  return `${IDENTITY_API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

async function rawFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  try {
    return await fetch(identityUrl(path), {
      ...init,
      credentials: init.credentials ?? 'include',
      headers,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    throw new IdentityApiError('Unable to reach the server. Check your connection.', {
      status: 0,
      code: 'NETWORK_ERROR',
      isNetworkError: true,
    });
  }
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  let data: any = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const retryAfterHeader = Number(res.headers.get('retry-after') || 0);
    throw new IdentityApiError(
      (data && typeof data.error === 'string' && data.error) ||
        (res.status >= 500 ? 'The server is not available right now.' : 'The request could not be completed.'),
      {
        status: res.status,
        code: (data && typeof data.code === 'string' && data.code) || 'IDENTITY_REQUEST_FAILED',
        retryAfterSeconds:
          Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
            ? retryAfterHeader
            : Number(data?.retryAfterSeconds) > 0
              ? Number(data.retryAfterSeconds)
              : undefined,
      }
    );
  }
  return data as T;
}

const REFRESH_LOCK_NAME = 'schoolbackdoor_identity_refresh_v1';

/**
 * Serializes refresh across tabs. The refresh cookie rotates on every call, so
 * two tabs that refresh at the same time would present the same old cookie and
 * the server would treat the second call as token reuse.
 */
async function withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(REFRESH_LOCK_NAME, () => task());
  }
  return task();
}

async function performRefresh(): Promise<IdentityRefreshResponse> {
  const res = await rawFetch('/identity/refresh', { method: 'POST' });
  const data = await parseJsonOrThrow<IdentityRefreshResponse>(res);
  identitySessionActive = true;
  return data;
}

/**
 * Refreshes the identity session. Calls are single-flight in this tab and
 * serialized across tabs. A refresh is never retried here because the refresh
 * token rotates and a reuse would end the whole session family.
 */
export function refreshIdentitySession(): Promise<IdentityRefreshResponse> {
  if (!refreshInFlight) {
    refreshInFlight = withRefreshLock(performRefresh)
      .catch((err) => {
        if (err instanceof IdentityApiError && (err.status === 401 || err.status === 403)) {
          identitySessionActive = false;
        }
        throw err;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

/**
 * API client for identity endpoints. On 401 it tries one refresh and retries
 * the request once. If the retry also returns 401, it returns that response;
 * it never starts another refresh or retry loop.
 */
async function identityFetch(
  path: string,
  init: RequestInit = {},
  options: { auth?: boolean } = {}
): Promise<Response> {
  let res = await rawFetch(path, init);
  if (res.status === 401 && options.auth !== false) {
    const refreshed = await refreshIdentitySession().then(
      () => true,
      () => false
    );
    if (refreshed) {
      res = await rawFetch(path, init);
    }
  }
  return res;
}

async function identityJson<T>(
  path: string,
  init: RequestInit = {},
  options: { auth?: boolean } = {}
): Promise<T> {
  const res = await identityFetch(path, init, options);
  return parseJsonOrThrow<T>(res);
}

export const identityApi = {
  issueChallenge(input: { purpose: string; publicKey?: string; deviceId?: string }): Promise<IdentityChallengeResponse> {
    return identityJson<IdentityChallengeResponse>(
      '/identity/challenge',
      { method: 'POST', body: JSON.stringify(input) },
      { auth: false }
    );
  },

  getPowChallenge(): Promise<PowChallengeResponse> {
    return identityJson<PowChallengeResponse>('/auth/challenge', { method: 'GET' }, { auth: false });
  },

  async bootstrap(input: {
    challengeId: string;
    challenge: string;
    signature: string;
    publicKey: string;
    deviceLabel: string;
    botChallengeId: string;
    botChallengeNonce: string;
    botChallengeSolution: string;
  }): Promise<IdentityAuthResponse> {
    const result = await identityJson<IdentityAuthResponse>(
      '/identity/bootstrap',
      { method: 'POST', body: JSON.stringify(input) },
      { auth: false }
    );
    identitySessionActive = true;
    return result;
  },

  async signIn(input: { deviceId: string; challengeId: string; signature: string }): Promise<IdentityAuthResponse> {
    const result = await identityJson<IdentityAuthResponse>(
      '/identity/session',
      { method: 'POST', body: JSON.stringify(input) },
      { auth: false }
    );
    identitySessionActive = true;
    return result;
  },

  async restoreWithCode(input: {
    handle: string;
    code: string;
    publicKey: string;
    challengeId: string;
    challenge: string;
    signature: string;
    deviceLabel: string;
  }): Promise<IdentityAuthResponse> {
    const result = await identityJson<IdentityAuthResponse>(
      '/identity/restore/code',
      { method: 'POST', body: JSON.stringify(input) },
      { auth: false }
    );
    identitySessionActive = true;
    return result;
  },

  async claimLegacy(input: {
    username: string;
    password: string;
    publicKey: string;
    challengeId: string;
    challenge: string;
    signature: string;
    deviceLabel: string;
  }): Promise<IdentityAuthResponse> {
    const result = await identityJson<IdentityAuthResponse>(
      '/identity/claim-legacy',
      { method: 'POST', body: JSON.stringify(input) },
      { auth: false }
    );
    identitySessionActive = true;
    return result;
  },

  async completeTransfer(input: {
    pairingCode: string;
    publicKey: string;
    challengeId: string;
    challenge: string;
    signature: string;
    deviceLabel: string;
  }): Promise<IdentityAuthResponse> {
    const result = await identityJson<IdentityAuthResponse>(
      '/identity/transfer/complete',
      { method: 'POST', body: JSON.stringify(input) },
      { auth: false }
    );
    identitySessionActive = true;
    return result;
  },

  listDevices(): Promise<IdentityDevicesResponse> {
    return identityJson<IdentityDevicesResponse>('/identity/devices');
  },

  revokeDevice(deviceId: string): Promise<{
    deviceId: string;
    revoked: boolean;
    alreadyRevoked: boolean;
    currentDevice: boolean;
    sessionsRevoked: number;
  }> {
    return identityJson(`/identity/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
  },

  createRecoveryCodes(input: {
    challengeId: string;
    signature: string;
  }): Promise<IdentityRecoveryCodesResponse> {
    return identityJson<IdentityRecoveryCodesResponse>('/identity/recovery-codes', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  startTransfer(): Promise<IdentityTransferStartResponse> {
    return identityJson<IdentityTransferStartResponse>('/identity/transfer/start', { method: 'POST' });
  },
};
