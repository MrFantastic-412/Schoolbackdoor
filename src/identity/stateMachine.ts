import { solvePowChallenge } from '../utils/pow';
import {
  identityApi,
  IdentityApiError,
  refreshIdentitySession,
  type IdentityAuthResponse,
} from './apiClient';
import { generateDeviceKey, getDeviceLabel, signDeviceChallenge } from './crypto';
import { withIdentityLock } from './lock';
import {
  clearStoredIdentity,
  loadStoredIdentity,
  requestPersistentStorage,
  saveStoredIdentity,
} from './storage';
import type { IdentitySnapshot, IdentityUser, StoredIdentityRecord } from './types';

const REFRESH_SAFETY_MS = 60_000;
const REFRESH_FALLBACK_MS = 4 * 60_000;
const NETWORK_RETRY_ATTEMPTS = 3;
const OFFLINE_MESSAGE = "You're offline. Reconnect to continue.";

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof IdentityApiError) {
    return err.isNetworkError || err.status === 502 || err.status === 503 || err.status === 504;
  }
  return false;
}

async function withNetworkRetries<T>(operation: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < NETWORK_RETRY_ATTEMPTS; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (!isRetryableError(err) || attempt === NETWORK_RETRY_ATTEMPTS - 1) throw err;
      await sleep(400 * Math.pow(2, attempt));
    }
  }
  throw lastError;
}

function isAuthRejectedError(err: unknown): boolean {
  return err instanceof IdentityApiError && (err.status === 401 || err.status === 403);
}

function isDeviceRejectedError(err: unknown): boolean {
  return isAuthRejectedError(err) || (err instanceof IdentityApiError && err.code === 'INVALID_DEVICE');
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof IdentityApiError) return err.message || fallback;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export class IdentityStateMachine {
  private snapshot: IdentitySnapshot = {
    status: 'booting',
    user: null,
    deviceId: null,
    expiresAt: null,
    error: null,
    actionError: null,
    isSubmitting: false,
  };

  private listeners = new Set<() => void>();
  private bootPromise: Promise<void> | null = null;
  private generation = 0;
  private refreshTimer: number | null = null;
  private listenersInstalled = false;
  private started = false;
  private retryCreate = false;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): IdentitySnapshot => this.snapshot;

  private set(patch: Partial<IdentitySnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  private installListeners(): void {
    if (this.listenersInstalled || typeof window === 'undefined') return;
    this.listenersInstalled = true;
    window.addEventListener('online', () => {
      if (this.snapshot.status !== 'offline') return;
      if (this.retryCreate) void this.continueAsNew();
      else void this.boot();
    });
    window.addEventListener('offline', () => {
      if (this.snapshot.status === 'authenticated' || this.snapshot.status === 'booting') {
        this.cancelBoot();
        this.enterOffline();
      }
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || this.snapshot.status !== 'authenticated') return;
        const expiresMs = this.snapshot.expiresAt ? Date.parse(this.snapshot.expiresAt) : NaN;
        if (!Number.isFinite(expiresMs) || Date.now() >= expiresMs - REFRESH_SAFETY_MS) {
          this.clearRefreshTimer();
          void this.refreshNow();
        }
      });
    }
  }

  start(): void {
    this.installListeners();
    if (this.started || this.snapshot.status === 'authenticated') return;
    this.started = true;
    void this.boot();
  }

  retry(): void {
    this.installListeners();
    if (this.retryCreate) {
      void this.continueAsNew();
      return;
    }
    void this.boot(true);
  }

  private cancelBoot(): number {
    this.bootPromise = null;
    return ++this.generation;
  }

  private boot(restart = false): Promise<void> {
    if (this.bootPromise && !restart) return this.bootPromise;
    const generation = ++this.generation;
    let current: Promise<void>;
    current = this.runBoot(generation).finally(() => {
      if (this.bootPromise === current) this.bootPromise = null;
    });
    this.bootPromise = current;
    return current;
  }

  private async runBoot(generation: number): Promise<void> {
    this.clearRefreshTimer();
    this.set({ status: 'booting', error: null, actionError: null, isSubmitting: false });

    let stored: StoredIdentityRecord | null = null;
    try {
      if (isBrowserOffline()) {
        this.set({ status: 'offline', error: OFFLINE_MESSAGE });
        return;
      }

      stored = await loadStoredIdentity();
      if (generation !== this.generation) return;

      // No stored device yet: silently provision a seamless device session
      // so users enter the app immediately without any sign-up or log-in screen.
      if (!stored?.deviceId) {
        const created = await this.createNewIdentity();
        if (generation !== this.generation) return;
        await this.completeAuthentication(created.record, created.auth, generation);
        return;
      }

      // Returning device: reconnect silently; if the server no longer recognizes
      // this device (e.g. reset or revoked), transparently start a fresh session.
      try {
        const auth = await this.signInWithStored(stored);
        if (generation !== this.generation) return;
        await this.completeAuthentication({ ...stored, user: auth.user }, auth, generation);
      } catch (err) {
        if (generation !== this.generation) return;
        if (isDeviceRejectedError(err)) {
          await clearStoredIdentity().catch(() => undefined);
          const created = await this.createNewIdentity();
          if (generation !== this.generation) return;
          await this.completeAuthentication(created.record, created.auth, generation);
          return;
        }
        throw err;
      }
    } catch (err) {
      if (generation !== this.generation) return;
      this.handleBootError(err, stored);
    }
  }

  /**
   * First-launch "Continue": create a new identity on this device. Holds a
   * cross-tab lock and re-checks storage inside it so only one tab bootstraps.
   */
  async continueAsNew(): Promise<void> {
    this.installListeners();
    this.retryCreate = true;
    const generation = this.cancelBoot();
    this.clearRefreshTimer();
    this.set({ status: 'booting', error: null, actionError: null, isSubmitting: false });

    if (isBrowserOffline()) {
      this.set({ status: 'offline', error: OFFLINE_MESSAGE });
      return;
    }

    try {
      const result = await this.createNewIdentity();
      if (generation !== this.generation) return;
      await this.completeAuthentication(result.record, result.auth, generation);
    } catch (err) {
      if (generation !== this.generation) return;
      this.handleBootError(err, null);
    }
  }

  private async createNewIdentity(): Promise<{ record: StoredIdentityRecord; auth: IdentityAuthResponse }> {
    return withIdentityLock(async () => {
      const current = await loadStoredIdentity();
      if (current?.deviceId) {
        const auth = await this.signInWithStored(current);
        return { record: { ...current, user: auth.user }, auth };
      }

      let pending = current;
      if (!pending) {
        const key = await generateDeviceKey();
        const now = new Date().toISOString();
        pending = {
          schemaVersion: 1,
          publicKey: key.publicKey,
          privateKey: key.privateKey,
          createdAt: now,
          updatedAt: now,
        };
        await saveStoredIdentity(pending);
        await requestPersistentStorage();
      }

      const record = pending;
      const auth = await withNetworkRetries(() => this.bootstrapOnce(record));
      const updated: StoredIdentityRecord = {
        ...record,
        deviceId: auth.deviceId,
        user: auth.user,
        updatedAt: new Date().toISOString(),
      };
      await saveStoredIdentity(updated);
      return { record: updated, auth };
    });
  }

  private async signInWithStored(record: StoredIdentityRecord): Promise<IdentityAuthResponse> {
    const auth = await withNetworkRetries(() => this.signInOnce(record));
    await this.persistUser(record, auth);
    return auth;
  }

  private async bootstrapOnce(record: StoredIdentityRecord): Promise<IdentityAuthResponse> {
    const challenge = await identityApi.issueChallenge({
      purpose: 'bootstrap',
      publicKey: record.publicKey,
    });
    const pow = await identityApi.getPowChallenge();
    const solution = await solvePowChallenge(pow.nonce, pow.difficulty);
    const signature = await signDeviceChallenge(record.privateKey, challenge.challenge);
    return identityApi.bootstrap({
      challengeId: challenge.challengeId,
      challenge: challenge.challenge,
      signature,
      publicKey: record.publicKey,
      deviceLabel: getDeviceLabel(),
      botChallengeId: pow.challengeId,
      botChallengeNonce: pow.nonce,
      botChallengeSolution: solution,
    });
  }

  private async signInOnce(record: StoredIdentityRecord): Promise<IdentityAuthResponse> {
    if (!record.deviceId) throw new Error('Stored identity has no device id.');
    const challenge = await identityApi.issueChallenge({
      purpose: 'session',
      deviceId: record.deviceId,
    });
    const signature = await signDeviceChallenge(record.privateKey, challenge.challenge);
    return identityApi.signIn({
      deviceId: record.deviceId,
      challengeId: challenge.challengeId,
      signature,
    });
  }

  private async persistUser(record: StoredIdentityRecord, auth: IdentityAuthResponse): Promise<void> {
    try {
      await saveStoredIdentity({
        ...record,
        deviceId: auth.deviceId || record.deviceId,
        user: auth.user || record.user,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // The key is already stored; a failed profile metadata update must not create a new identity.
    }
  }

  private async completeAuthentication(
    record: StoredIdentityRecord,
    auth: IdentityAuthResponse,
    generation: number
  ): Promise<void> {
    const user = auth.user || record.user || null;
    const deviceId = auth.deviceId || record.deviceId || null;
    let expiresAt: string | null = null;

    // Bootstrap/session responses do not include the access expiry. One refresh
    // returns it, and also proves the new cookie session is usable.
    try {
      const refreshed = await refreshIdentitySession();
      expiresAt = refreshed.expiresAt || null;
    } catch (err) {
      if (generation !== this.generation) return;
      if (isAuthRejectedError(err)) {
        this.set({
          status: 'error',
          user,
          deviceId,
          error: 'Unable to open your session right now. Please try again.',
          actionError: null,
          isSubmitting: false,
        });
        return;
      }
      // A transient refresh failure does not undo a session that was just created.
    }
    if (generation !== this.generation) return;

    this.retryCreate = false;
    this.set({
      status: 'authenticated',
      user,
      deviceId,
      expiresAt: expiresAt || new Date(Date.now() + REFRESH_FALLBACK_MS).toISOString(),
      error: null,
      actionError: null,
      isSubmitting: false,
    });
    this.scheduleRefresh(expiresAt);
  }

  private handleBootError(err: unknown, stored: StoredIdentityRecord | null): void {
    if (err instanceof IdentityApiError && err.isNetworkError) {
      this.enterOffline("Can't reach the server. Check your connection.");
      return;
    }
    this.set({
      status: 'error',
      user: stored?.user || null,
      deviceId: stored?.deviceId || null,
      error: errorMessage(err, 'Unable to open Schoolbackdoor right now. Please try again.'),
      actionError: null,
      isSubmitting: false,
    });
  }

  private enterOffline(message = OFFLINE_MESSAGE): void {
    this.clearRefreshTimer();
    this.set({ status: 'offline', error: message, actionError: null, isSubmitting: false });
  }

  private clearRefreshTimer(): void {
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private scheduleRefresh(expiresAtIso: string | null): void {
    const expiresMs = expiresAtIso ? Date.parse(expiresAtIso) : NaN;
    const targetMs = Number.isFinite(expiresMs) ? expiresMs - REFRESH_SAFETY_MS : Date.now() + REFRESH_FALLBACK_MS;
    this.armRefreshTimer(targetMs - Date.now());
  }

  private armRefreshTimer(delayMs: number): void {
    this.clearRefreshTimer();
    if (typeof window === 'undefined') return;
    const wait = Math.max(5_000, Math.min(delayMs, 24 * 60 * 60 * 1000));
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshNow();
    }, wait);
  }

  private async refreshNow(): Promise<void> {
    if (this.snapshot.status !== 'authenticated') return;
    if (isBrowserOffline()) {
      this.enterOffline();
      return;
    }
    try {
      const refreshed = await refreshIdentitySession();
      if (this.snapshot.status !== 'authenticated') return;
      this.set({
        expiresAt: refreshed.expiresAt || new Date(Date.now() + REFRESH_FALLBACK_MS).toISOString(),
      });
      this.scheduleRefresh(refreshed.expiresAt || null);
    } catch (err) {
      if (this.snapshot.status !== 'authenticated') return;
      if (err instanceof IdentityApiError && err.isNetworkError) {
        this.enterOffline("Can't reach the server. Check your connection.");
        return;
      }
      if (isAuthRejectedError(err)) {
        await this.recoverSilently();
        return;
      }
      // Server busy or temporary error: try again shortly.
      this.armRefreshTimer(30_000);
    }
  }

  private async recoverSilently(): Promise<void> {
    const generation = this.generation;
    let stored: StoredIdentityRecord | null = null;
    try {
      stored = await loadStoredIdentity();
      if (!stored?.deviceId) {
        const created = await this.createNewIdentity();
        if (generation !== this.generation) return;
        await this.completeAuthentication(created.record, created.auth, generation);
        return;
      }
      const auth = await this.signInWithStored(stored);
      if (generation !== this.generation) return;
      await this.completeAuthentication({ ...stored, user: auth.user }, auth, generation);
    } catch (err) {
      if (generation !== this.generation) return;
      if (err instanceof IdentityApiError && err.isNetworkError) {
        this.enterOffline("Can't reach the server. Check your connection.");
        return;
      }
      if (isDeviceRejectedError(err)) {
        try {
          await clearStoredIdentity().catch(() => undefined);
          const created = await this.createNewIdentity();
          if (generation !== this.generation) return;
          await this.completeAuthentication(created.record, created.auth, generation);
          return;
        } catch (retryErr) {
          if (generation !== this.generation) return;
          this.handleBootError(retryErr, null);
          return;
        }
      }
      this.set({
        status: 'error',
        user: stored?.user || null,
        deviceId: stored?.deviceId || null,
        error: errorMessage(err, 'Unable to reconnect right now. Please try again.'),
      });
    }
  }

  clearActionError(): void {
    if (this.snapshot.actionError !== null) this.set({ actionError: null });
  }

  private accountReturnStatus(): 'firstLaunch' | 'needsRestore' {
    return this.snapshot.status === 'needsRestore' ? 'needsRestore' : 'firstLaunch';
  }

  private actionErrorMessage(
    err: unknown,
    fallback: string,
    statusMessages: Partial<Record<number, string>> = {}
  ): string {
    if (err instanceof IdentityApiError) {
      if (err.isNetworkError) return "Can't reach the server. Check your connection and try again.";
      const override = statusMessages[err.status];
      if (override) return override;
      if (err.status === 429) return err.message || 'Too many attempts. Wait a few minutes and try again.';
    }
    return errorMessage(err, fallback);
  }

  private newIdentityRecord(
    key: { publicKey: string; privateKey: CryptoKey },
    auth: IdentityAuthResponse
  ): StoredIdentityRecord {
    const now = new Date().toISOString();
    return {
      schemaVersion: 1,
      publicKey: key.publicKey,
      privateKey: key.privateKey,
      deviceId: auth.deviceId,
      user: auth.user,
      createdAt: now,
      updatedAt: now,
    };
  }

  async restoreWithCode(rawHandle: string, rawCode: string): Promise<void> {
    if (this.snapshot.isSubmitting) return;
    const returnStatus = this.accountReturnStatus();
    const handle = rawHandle.trim().replace(/^@+/, '');
    const code = rawCode.trim();
    if (!handle || !code) {
      this.set({ actionError: 'Enter your handle and a recovery code.' });
      return;
    }

    const generation = this.cancelBoot();
    this.set({ actionError: null, isSubmitting: true });
    try {
      const result = await withIdentityLock(async () => {
        const key = await generateDeviceKey();
        await requestPersistentStorage();
        const auth = await withNetworkRetries(async () => {
          const challenge = await identityApi.issueChallenge({
            purpose: 'recovery',
            publicKey: key.publicKey,
          });
          const signature = await signDeviceChallenge(key.privateKey, challenge.challenge);
          return identityApi.restoreWithCode({
            handle,
            code,
            publicKey: key.publicKey,
            challengeId: challenge.challengeId,
            challenge: challenge.challenge,
            signature,
            deviceLabel: getDeviceLabel(),
          });
        });
        const record = this.newIdentityRecord(key, auth);
        await saveStoredIdentity(record);
        return { record, auth };
      });
      if (generation !== this.generation) return;
      await this.completeAuthentication(result.record, result.auth, generation);
    } catch (err) {
      if (generation !== this.generation) return;
      const message = this.actionErrorMessage(
        err,
        'Unable to restore that account. Check the details and try again.',
        {
          401: 'That handle and recovery code did not match. Check both and try again.',
          409: 'This device is already linked to an account. Sign in with it instead.',
        }
      );
      this.set({ status: returnStatus, actionError: message, isSubmitting: false });
    }
  }

  async claimLegacyWithPassword(rawIdentifier: string, password: string): Promise<void> {
    if (this.snapshot.isSubmitting) return;
    const returnStatus = this.accountReturnStatus();
    const identifier = rawIdentifier.trim();
    if (!identifier || !password) {
      this.set({ actionError: 'Enter your username and password.' });
      return;
    }

    const generation = this.cancelBoot();
    this.set({ actionError: null, isSubmitting: true });
    try {
      const result = await withIdentityLock(async () => {
        const key = await generateDeviceKey();
        await requestPersistentStorage();
        const auth = await withNetworkRetries(async () => {
          const challenge = await identityApi.issueChallenge({
            purpose: 'claim',
            publicKey: key.publicKey,
          });
          const signature = await signDeviceChallenge(key.privateKey, challenge.challenge);
          return identityApi.claimLegacy({
            username: identifier,
            password,
            publicKey: key.publicKey,
            challengeId: challenge.challengeId,
            challenge: challenge.challenge,
            signature,
            deviceLabel: getDeviceLabel(),
          });
        });
        const record = this.newIdentityRecord(key, auth);
        await saveStoredIdentity(record);
        return { record, auth };
      });
      if (generation !== this.generation) return;
      await this.completeAuthentication(result.record, result.auth, generation);
    } catch (err) {
      if (generation !== this.generation) return;
      const message = this.actionErrorMessage(
        err,
        'Unable to sign in with that username and password. Check both and try again.',
        {
          401: 'That username or password did not match. Check both and try again.',
        }
      );
      this.set({ status: returnStatus, actionError: message, isSubmitting: false });
    }
  }

  async completeTransferWithCode(rawCode: string): Promise<void> {
    if (this.snapshot.isSubmitting) return;
    const returnStatus = this.accountReturnStatus();
    const pairingCode = rawCode.trim();
    if (!pairingCode) {
      this.set({ actionError: 'Enter the transfer code from your other device.' });
      return;
    }

    const generation = this.cancelBoot();
    this.set({ actionError: null, isSubmitting: true });
    try {
      const result = await withIdentityLock(async () => {
        const key = await generateDeviceKey();
        await requestPersistentStorage();
        const auth = await withNetworkRetries(async () => {
          const challenge = await identityApi.issueChallenge({
            purpose: 'transfer',
            publicKey: key.publicKey,
          });
          const signature = await signDeviceChallenge(key.privateKey, challenge.challenge);
          return identityApi.completeTransfer({
            pairingCode,
            publicKey: key.publicKey,
            challengeId: challenge.challengeId,
            challenge: challenge.challenge,
            signature,
            deviceLabel: getDeviceLabel(),
          });
        });
        const record = this.newIdentityRecord(key, auth);
        await saveStoredIdentity(record);
        return { record, auth };
      });
      if (generation !== this.generation) return;
      await this.completeAuthentication(result.record, result.auth, generation);
    } catch (err) {
      if (generation !== this.generation) return;
      const message = this.actionErrorMessage(
        err,
        'Unable to use that transfer code. Check it and try again.',
        {
          400: 'That transfer code is not valid or has expired. Ask your other device for a new code.',
          401: 'Unable to link this device. Ask your other device for a new code and try again.',
          409: 'This device is already linked to an account.',
        }
      );
      this.set({ status: returnStatus, actionError: message, isSubmitting: false });
    }
  }
}

export const identityMachine = new IdentityStateMachine();
