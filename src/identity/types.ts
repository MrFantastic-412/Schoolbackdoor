export type IdentityStatus = 'booting' | 'firstLaunch' | 'authenticated' | 'needsRestore' | 'offline' | 'error';

export interface IdentityUser {
  id: string;
  handle: string;
  displayName?: string;
  role?: string;
  avatarSeed?: string;
}

export interface StoredIdentityRecord {
  schemaVersion: 1;
  publicKey: string;
  privateKey: CryptoKey;
  deviceId?: string;
  user?: IdentityUser;
  createdAt: string;
  updatedAt: string;
}

export interface IdentityDevice {
  id: string;
  label: string;
  platform: string;
  createdAt: string;
  lastSeenAt: string | null;
  current: boolean;
  sessionActive: boolean;
  lastUsedAt?: string | null;
  sessionExpiresAt?: string | null;
  sessionMaxExpiresAt?: string | null;
}

export interface IdentityDevicesResponse {
  devices: IdentityDevice[];
  maxActiveDevices: number;
  currentDeviceId: string;
}

export interface IdentityRecoveryCodesResponse {
  recoveryCodes: string[];
  remainingCount: number;
  totalCount: number;
  generatedAt: string;
}

export interface IdentityTransferStartResponse {
  transferId: string;
  pairingCode: string;
  expiresAt: string;
  expiresInSeconds: number;
}

export interface IdentitySnapshot {
  status: IdentityStatus;
  user: IdentityUser | null;
  deviceId: string | null;
  expiresAt: string | null;
  error: string | null;
  actionError: string | null;
  isSubmitting: boolean;
}
