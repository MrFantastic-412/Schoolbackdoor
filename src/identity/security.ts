import { identityApi } from './apiClient';
import { signDeviceChallenge } from './crypto';
import { loadStoredIdentity } from './storage';
import type {
  IdentityDevicesResponse,
  IdentityRecoveryCodesResponse,
  IdentityTransferStartResponse,
} from './types';

async function requireStoredDevice() {
  const stored = await loadStoredIdentity();
  if (!stored?.deviceId) {
    throw new Error('This device is not linked. Sign in again to use recovery tools.');
  }
  return stored;
}

export async function listTrustedDevices(): Promise<IdentityDevicesResponse> {
  return identityApi.listDevices();
}

export async function revokeTrustedDevice(deviceId: string) {
  return identityApi.revokeDevice(deviceId);
}

export async function createIdentityRecoveryCodes(): Promise<IdentityRecoveryCodesResponse> {
  const stored = await requireStoredDevice();
  const challenge = await identityApi.issueChallenge({
    purpose: 'step_up',
    deviceId: stored.deviceId,
  });
  const signature = await signDeviceChallenge(stored.privateKey, challenge.challenge);
  return identityApi.createRecoveryCodes({
    challengeId: challenge.challengeId,
    signature,
  });
}

export async function startDeviceTransfer(): Promise<IdentityTransferStartResponse> {
  return identityApi.startTransfer();
}
