import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Copy,
  Download,
  KeyRound,
  Laptop,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Tablet,
  Trash2,
} from 'lucide-react';
import { api } from '../../api/client';
import { RecoveryCodeStatus, StudentProfile } from '../../types';
import { GlassButton, GlassPasswordInput } from '../glass';
import { downloadRecoveryCodesTxt } from '../auth/AuthModal';
import { clearStoredIdentity } from '../../identity/storage';
import {
  createIdentityRecoveryCodes,
  listTrustedDevices,
  revokeTrustedDevice,
  startDeviceTransfer,
} from '../../identity/security';
import type { IdentityDevice, IdentityTransferStartResponse } from '../../identity/types';
import { triggerHaptic } from '../../utils/haptics';

interface SecurityRecoverySectionProps {
  profile?: StudentProfile;
  onRecoveryStatusChanged?: (status: RecoveryCodeStatus) => void;
  onNotice?: (message: string) => void;
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function formatDateTime(value?: string | null): string {
  if (!value) return 'Unknown';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return date.toLocaleString();
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="p-3 rounded-xl bg-[#F6E2E6]/75 dark:bg-[#4A2532]/55 border border-[#D98BA5]/55 text-[11px] text-[#171613] dark:text-[#F5EFE3] leading-relaxed flex items-start gap-2"
    >
      <AlertCircle className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA] shrink-0 mt-0.5" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

function DeviceIcon({ platform }: { platform: string }) {
  const value = (platform || '').toLowerCase();
  if (value.includes('phone') || value.includes('android') || value.includes('ios') || value.includes('mobile')) {
    return <Smartphone className="w-4 h-4" aria-hidden="true" />;
  }
  if (value.includes('tablet') || value.includes('ipad')) {
    return <Tablet className="w-4 h-4" aria-hidden="true" />;
  }
  return <Laptop className="w-4 h-4" aria-hidden="true" />;
}

export const SecurityRecoverySection: React.FC<SecurityRecoverySectionProps> = ({
  profile,
  onRecoveryStatusChanged,
  onNotice,
}) => {
  const [recoveryStatus, setRecoveryStatus] = useState<RecoveryCodeStatus | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(true);
  const [isGeneratingCodes, setIsGeneratingCodes] = useState(false);
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  const [devices, setDevices] = useState<IdentityDevice[]>([]);
  const [isLoadingDevices, setIsLoadingDevices] = useState(true);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [transfer, setTransfer] = useState<IdentityTransferStartResponse | null>(null);
  const [transferSecondsLeft, setTransferSecondsLeft] = useState(0);
  const [transferExpired, setTransferExpired] = useState(false);
  const [isCreatingTransfer, setIsCreatingTransfer] = useState(false);
  const [copiedTransfer, setCopiedTransfer] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);

  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const loadRecoveryStatus = useCallback(async () => {
    setIsLoadingStatus(true);
    try {
      const status = await api.getRecoveryCodeStatus();
      setRecoveryStatus(status);
      onRecoveryStatusChanged?.(status);
      setRecoveryError(null);
    } catch (err) {
      setRecoveryError(errorText(err, 'Unable to check your recovery codes right now.'));
    } finally {
      setIsLoadingStatus(false);
    }
  }, [onRecoveryStatusChanged]);

  const loadDevices = useCallback(async () => {
    setIsLoadingDevices(true);
    setDevicesError(null);
    try {
      const result = await listTrustedDevices();
      setDevices(Array.isArray(result.devices) ? result.devices : []);
    } catch (err) {
      setDevicesError(errorText(err, 'Unable to load your trusted devices right now.'));
    } finally {
      setIsLoadingDevices(false);
    }
  }, []);

  useEffect(() => {
    void loadRecoveryStatus();
    void loadDevices();
  }, [loadRecoveryStatus, loadDevices]);

  useEffect(() => {
    if (!transfer) {
      setTransferSecondsLeft(0);
      return;
    }
    const update = () => {
      const remaining = Math.max(0, Math.floor((new Date(transfer.expiresAt).getTime() - Date.now()) / 1000));
      setTransferSecondsLeft(remaining);
      if (remaining === 0) {
        setTransfer(null);
        setTransferExpired(true);
        setCopiedTransfer(false);
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [transfer]);

  const handleCopy = async (text: string, onDone: () => void, fallback: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onDone();
      triggerHaptic('success');
      onNotice?.('Copied to clipboard.');
    } catch {
      triggerHaptic('error');
      setRecoveryError(fallback);
      onNotice?.(fallback);
    }
  };

  const handleCreateRecoveryCodes = async () => {
    if (isGeneratingCodes) return;
    setIsGeneratingCodes(true);
    setRecoveryError(null);
    setCopiedCodes(false);
    try {
      const result = await createIdentityRecoveryCodes();
      const nextStatus: RecoveryCodeStatus = {
        remainingCount: result.remainingCount,
        totalCount: result.totalCount,
        generatedAt: result.generatedAt,
        needsInitialSetup: false,
      };
      setFreshCodes(result.recoveryCodes);
      setRecoveryStatus(nextStatus);
      onRecoveryStatusChanged?.(nextStatus);
      triggerHaptic('success');
      onNotice?.('10 new recovery codes created. Save them now.');
    } catch (err) {
      triggerHaptic('error');
      setRecoveryError(errorText(err, 'Unable to create recovery codes right now.'));
    } finally {
      setIsGeneratingCodes(false);
    }
  };

  const handleCreateTransfer = async () => {
    if (isCreatingTransfer) return;
    setIsCreatingTransfer(true);
    setTransferError(null);
    setTransferExpired(false);
    setCopiedTransfer(false);
    try {
      const result = await startDeviceTransfer();
      setTransfer(result);
      const remaining = Math.max(
        0,
        Math.min(result.expiresInSeconds, Math.floor((new Date(result.expiresAt).getTime() - Date.now()) / 1000))
      );
      setTransferSecondsLeft(remaining);
      triggerHaptic('success');
      onNotice?.('Transfer code created. Enter it on your other device.');
    } catch (err) {
      triggerHaptic('error');
      setTransferError(errorText(err, 'Unable to create a transfer code right now.'));
    } finally {
      setIsCreatingTransfer(false);
    }
  };

  const handleRevokeDevice = async (device: IdentityDevice) => {
    if (revokingId) return;
    setRevokingId(device.id);
    setDevicesError(null);
    try {
      const result = await revokeTrustedDevice(device.id);
      setDevices((prev) => prev.filter((item) => item.id !== device.id));
      triggerHaptic('success');
      onNotice?.(
        result.sessionsRevoked > 0
          ? `Removed ${device.label}. Its sessions were signed out.`
          : `Removed ${device.label}. It can no longer sign in.`
      );
    } catch (err) {
      triggerHaptic('error');
      setDevicesError(errorText(err, 'Unable to remove that device right now.'));
    } finally {
      setRevokingId(null);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (deleteConfirmation !== 'PERMANENTLY_DELETE' || isDeleting) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteAccountPermanently(
        'Member requested in-app account deletion',
        deletePassword ? deletePassword : undefined
      );
      try {
        await clearStoredIdentity();
      } catch {
        // Server-side deletion is complete; local key cleanup is best effort before reload.
      }
      triggerHaptic('success');
      onNotice?.('Your account has been deleted.');
      window.location.replace('/');
    } catch (err) {
      triggerHaptic('error');
      setDeleteError(errorText(err, 'Unable to delete your account. Check your password and try again.'));
      setIsDeleting(false);
    }
  };

  const hasNoCodes = Boolean(
    recoveryStatus && (recoveryStatus.generatedAt === null || recoveryStatus.remainingCount === 0)
  );
  const isRunningLow = Boolean(
    recoveryStatus && !hasNoCodes && recoveryStatus.remainingCount <= 2
  );

  return (
    <div className="flex flex-col gap-4 animate-sb-in text-xs">
      {/* Recovery codes */}
      <section className="glass-cream rounded-2xl p-5 md:p-6 flex flex-col gap-3.5" aria-labelledby="security-recovery-codes-heading">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA]" aria-hidden="true" />
            <h2 id="security-recovery-codes-heading" className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
              Recovery codes
            </h2>
          </div>
          <span className="font-mono text-[11px] px-2.5 py-0.5 rounded-md glass-subtle text-[#171613] dark:text-[#F5EFE3] tabular-nums">
            {isLoadingStatus
              ? 'Checking...'
              : recoveryStatus
                ? hasNoCodes
                  ? 'No codes saved yet'
                  : `${recoveryStatus.remainingCount}/${recoveryStatus.totalCount} unused`
                : 'Unavailable'}
          </span>
        </div>

        <div className="p-3 rounded-xl bg-[#F6E2E6]/75 dark:bg-[#4A2532]/55 border border-[#D98BA5]/55 text-[11px] text-[#171613] dark:text-[#F5EFE3] leading-relaxed flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA] shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            <strong>Keep your recovery codes safe.</strong> If you lose this device and you have no recovery code, you will lose your account. Schoolbackdoor cannot reset it for you because there is no email or phone number on your account.
          </span>
        </div>

        {recoveryError && <ErrorBanner message={recoveryError} />}

        {isLoadingStatus ? (
          <div className="py-4 text-center text-[#635B52] dark:text-[#A89F95] inline-flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Checking your recovery codes...</span>
          </div>
        ) : hasNoCodes ? (
          <p className="text-[11px] text-[#635B52] dark:text-[#A89F95] leading-relaxed">
            You have not saved recovery codes yet. Create 10 one-time codes now. Each code lets you restore your account on another device once.
          </p>
        ) : (
          <>
            {isRunningLow && (
              <div className="p-3 rounded-xl bg-[#F6E2E6]/75 dark:bg-[#4A2532]/55 border border-[#D98BA5]/55 text-[11px] text-[#171613] dark:text-[#F5EFE3] leading-relaxed">
                <strong>Running low:</strong> you only have {recoveryStatus?.remainingCount ?? 0} unused recovery{' '}
                {recoveryStatus?.remainingCount === 1 ? 'code' : 'codes'} left. Create a new set now.
              </div>
            )}
            <p className="text-[11px] text-[#635B52] dark:text-[#A89F95] leading-relaxed">
              Your existing codes cannot be shown again. If you create new codes, old unused codes stop working immediately.
            </p>
          </>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <GlassButton
            type="button"
            variant="pink"
            size="sm"
            loading={isGeneratingCodes}
            disabled={isGeneratingCodes || isLoadingStatus}
            onClick={() => void handleCreateRecoveryCodes()}
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{hasNoCodes ? 'Create 10 recovery codes' : 'Create new recovery codes'}</span>
          </GlassButton>
          <span className="text-[11px] text-[#635B52] dark:text-[#A89F95]">
            This device signs the request. No password is needed.
          </span>
        </div>

        {freshCodes && freshCodes.length > 0 && (
          <div className="p-3.5 rounded-2xl glass-subtle border border-[#D98BA5]/50 space-y-3 animate-sb-in">
            <div className="text-[11px] font-semibold text-[#171613] dark:text-[#F5EFE3]">
              Your new recovery codes (shown only once — copy or download now):
            </div>
            <div className="grid grid-cols-2 gap-2 font-mono text-xs">
              {freshCodes.map((code, idx) => (
                <div
                  key={code}
                  className="px-2.5 py-1.5 rounded-lg bg-[#FFFCF7]/85 dark:bg-[#1E1C18] border border-[#171613]/8 dark:border-white/8 text-[#171613] dark:text-[#F5EFE3] flex items-center justify-between gap-1.5"
                >
                  <span className="text-[10px] text-[#635B52] dark:text-[#A89F95]">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span className="font-semibold tracking-tight select-all">{code}</span>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <GlassButton
                type="button"
                variant="glass"
                size="sm"
                onClick={() =>
                  void handleCopy(
                    freshCodes.join('\n'),
                    () => setCopiedCodes(true),
                    'Clipboard is not available. Use Download .txt instead.'
                  )
                }
              >
                {copiedCodes ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                <span>{copiedCodes ? 'Copied all' : 'Copy all codes'}</span>
              </GlassButton>
              <GlassButton
                type="button"
                variant="black"
                size="sm"
                onClick={() => {
                  downloadRecoveryCodesTxt(profile?.handle || 'account', freshCodes);
                  triggerHaptic('success');
                  onNotice?.('Recovery codes file downloaded.');
                }}
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Download .txt</span>
              </GlassButton>
              <GlassButton
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setFreshCodes(null);
                  setCopiedCodes(false);
                  onNotice?.('Recovery codes hidden. Store your saved copy safely.');
                }}
              >
                I saved them
              </GlassButton>
            </div>
          </div>
        )}
      </section>

      {/* Link another device */}
      <section className="glass-cream rounded-2xl p-5 md:p-6 flex flex-col gap-3.5" aria-labelledby="security-link-device-heading">
        <div className="flex items-center gap-2 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
          <ArrowLeftRight className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA]" aria-hidden="true" />
          <h2 id="security-link-device-heading" className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
            Link another device
          </h2>
        </div>
        <p className="text-[11px] text-[#635B52] dark:text-[#A89F95] leading-relaxed">
          Create a transfer code here. On the other device, choose <strong>I already have an account</strong>, then <strong>Enter a transfer code</strong>. The code works once and lasts 10 minutes.
        </p>

        {transferError && <ErrorBanner message={transferError} />}

        {transfer ? (
          <div className="p-3.5 rounded-2xl glass-subtle border border-[#D98BA5]/55 space-y-2.5 animate-sb-in">
            <div className="text-[11px] font-semibold text-[#171613] dark:text-[#F5EFE3]">
              Transfer code (expires in {Math.floor(transferSecondsLeft / 60)}m{' '}
              {String(transferSecondsLeft % 60).padStart(2, '0')}s):
            </div>
            <div className="px-3 py-2.5 rounded-xl bg-[#FFFCF7]/90 dark:bg-[#1E1C18] border border-[#171613]/10 dark:border-white/10 font-mono text-sm font-bold tracking-widest text-center text-[#171613] dark:text-[#F5EFE3] select-all">
              {transfer.pairingCode}
            </div>
            <div className="flex flex-wrap gap-2">
              <GlassButton
                type="button"
                variant="glass"
                size="sm"
                onClick={() =>
                  void handleCopy(
                    transfer.pairingCode,
                    () => setCopiedTransfer(true),
                    'Clipboard is not available. Copy the code above manually.'
                  )
                }
              >
                {copiedTransfer ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                <span>{copiedTransfer ? 'Copied' : 'Copy code'}</span>
              </GlassButton>
              <GlassButton
                type="button"
                variant="ghost"
                size="sm"
                loading={isCreatingTransfer}
                disabled={isCreatingTransfer}
                onClick={() => void handleCreateTransfer()}
              >
                Create a new code
              </GlassButton>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5">
            {transferExpired && (
              <span className="text-[11px] text-[#9E4B68] dark:text-[#E5A4BA] font-medium">
                That code expired. Create a new one.
              </span>
            )}
            <GlassButton
              type="button"
              variant="pink"
              size="sm"
              loading={isCreatingTransfer}
              disabled={isCreatingTransfer}
              onClick={() => void handleCreateTransfer()}
            >
              <ArrowLeftRight className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Create transfer code</span>
            </GlassButton>
            <span className="text-[11px] text-[#635B52] dark:text-[#A89F95]">
              Only use this when you are holding your other device.
            </span>
          </div>
        )}
      </section>

      {/* Trusted devices */}
      <section className="glass-cream rounded-2xl p-5 md:p-6 flex flex-col gap-3.5" aria-labelledby="security-trusted-devices-heading">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA]" aria-hidden="true" />
            <h2 id="security-trusted-devices-heading" className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
              Trusted devices
            </h2>
          </div>
          <GlassButton
            type="button"
            variant="glass"
            size="sm"
            disabled={isLoadingDevices}
            onClick={() => void loadDevices()}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingDevices ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </GlassButton>
        </div>
        <p className="text-[11px] text-[#635B52] dark:text-[#A89F95] leading-relaxed">
          These devices can sign in to your account with their saved device key. Remove a device you no longer use and it will need recovery to get back in.
        </p>

        {devicesError && (
          <div className="space-y-2">
            <ErrorBanner message={devicesError} />
            <GlassButton type="button" variant="glass" size="sm" onClick={() => void loadDevices()}>
              Try again
            </GlassButton>
          </div>
        )}

        {isLoadingDevices && devices.length === 0 ? (
          <div className="py-5 text-center text-[#635B52] dark:text-[#A89F95] inline-flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Loading your trusted devices...</span>
          </div>
        ) : !devicesError && devices.length === 0 ? (
          <div className="py-5 text-center text-[#635B52] dark:text-[#A89F95] glass-subtle rounded-xl">
            No trusted devices found. Refresh to check again.
          </div>
        ) : (
          <div className="divide-y divide-[#171613]/8 dark:divide-[#F5EFE3]/10">
            {devices.map((device) => (
              <div key={device.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[#E8DDCC]/75 dark:bg-[#2A2722] text-[#171613] dark:text-[#F5EFE3] flex items-center justify-center shrink-0 mt-0.5">
                    <DeviceIcon platform={device.platform} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-[#171613] dark:text-[#F5EFE3]">{device.label}</span>
                      {device.current && (
                        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-[#D98BA5] text-[#171613]">
                          This device
                        </span>
                      )}
                      {!device.sessionActive && !device.current && (
                        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono glass-subtle text-[#635B52] dark:text-[#A89F95]">
                          No active session
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#635B52] dark:text-[#A89F95] font-mono mt-0.5">
                      Added {formatDateTime(device.createdAt)} · Last used {formatDateTime(device.lastSeenAt || device.lastUsedAt || device.createdAt)}
                    </div>
                  </div>
                </div>
                {!device.current && (
                  <GlassButton
                    type="button"
                    variant="glass"
                    size="sm"
                    loading={revokingId === device.id}
                    disabled={Boolean(revokingId)}
                    onClick={() => void handleRevokeDevice(device)}
                  >
                    {revokingId === device.id ? 'Removing...' : 'Remove device'}
                  </GlassButton>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Delete account */}
      <section className="glass-cream rounded-2xl p-5 md:p-6 flex flex-col gap-3.5" aria-labelledby="security-delete-account-heading">
        <div className="flex items-center gap-2 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
          <Trash2 className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA]" aria-hidden="true" />
          <h2 id="security-delete-account-heading" className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
            Delete account
          </h2>
        </div>
        <p className="text-[11px] text-[#635B52] dark:text-[#A89F95] leading-relaxed">
          This permanently deletes your profile, posts, messages, trusted devices and recovery codes. You cannot undo this.
        </p>

        {!isDeleteOpen ? (
          <div>
            <GlassButton
              type="button"
              variant="glass"
              size="sm"
              onClick={() => {
                setIsDeleteOpen(true);
                setDeleteError(null);
              }}
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delete account</span>
            </GlassButton>
          </div>
        ) : (
          <form onSubmit={handleDeleteAccount} className="flex flex-col gap-3 p-3.5 rounded-2xl glass-subtle border border-[#D98BA5]/45">
            <p className="text-[11px] text-[#171613] dark:text-[#F5EFE3] leading-relaxed">
              Type <code className="font-mono font-bold">PERMANENTLY_DELETE</code> to confirm. Enter your current password only if this account still uses one.
            </p>
            {deleteError && <ErrorBanner message={deleteError} />}
            <input
              type="text"
              value={deleteConfirmation}
              onChange={(e) => setDeleteConfirmation(e.target.value)}
              placeholder="PERMANENTLY_DELETE"
              autoComplete="off"
              disabled={isDeleting}
              aria-label="Type PERMANENTLY_DELETE to confirm account deletion"
              className="w-full px-3.5 py-2 rounded-xl glass-input text-xs font-mono text-[#171613] dark:text-[#F5EFE3]"
            />
            <GlassPasswordInput
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="Current password (if you use one)"
              autoComplete="current-password"
              showStrengthFeedback={false}
              disabled={isDeleting}
              aria-label="Current password for account deletion"
            />
            <div className="flex flex-wrap justify-end gap-2">
              <GlassButton
                type="button"
                variant="ghost"
                size="sm"
                disabled={isDeleting}
                onClick={() => {
                  setIsDeleteOpen(false);
                  setDeleteConfirmation('');
                  setDeletePassword('');
                  setDeleteError(null);
                }}
              >
                Cancel
              </GlassButton>
              <GlassButton
                type="submit"
                variant="black"
                size="sm"
                loading={isDeleting}
                disabled={isDeleting || deleteConfirmation !== 'PERMANENTLY_DELETE'}
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Delete my account permanently</span>
              </GlassButton>
            </div>
          </form>
        )}
      </section>
    </div>
  );
};
