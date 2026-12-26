import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Camera,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  History,
  KeyRound,
  Laptop,
  Lock,
  MapPin,
  Monitor,
  Moon,
  Navigation,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sun,
  Tablet,
  Trash2,
  UserMinus,
} from 'lucide-react';
import {
  BlockedUser,
  DeviceSession,
  RecoveryCodeStatus,
  StudentProfile,
  UserSecurityEvent,
} from '../types';
import { api } from '../api/client';
import { CAMPUS_AREA_OPTIONS, snapCoordsToArea } from '../data/locationAreas';
import { GlassButton, GlassCard, GlassPasswordInput, GlassTab } from '../components/glass';
import { UserAvatar } from '../components/common/UserAvatar';
import { SecurityRecoverySection } from '../components/settings/SecurityRecoverySection';
import { IMAGE_UPLOAD_GUIDANCE } from '../utils/imageCompression';
import { ThemePreference, useTheme } from '../utils/useTheme';
import { triggerHaptic } from '../utils/haptics';
import { evaluatePasswordStrength } from '../utils/passwordStrength';
import { clearStoredIdentity } from '../identity/storage';

const AvatarCropModal = lazy(() =>
  import('../components/profile/AvatarCropModal').then((m) => ({ default: m.AvatarCropModal }))
);

export type SettingsSectionTab = 'privacy' | 'devices' | 'blocked' | 'notifications' | 'erasure';

interface SettingsPageProps {
  profile?: StudentProfile;
  onProfileUpdated?: (updated: StudentProfile) => void;
  onLogout?: () => void;
  onNavigateToTab?: (tab: any) => void;
  requestedSection?: SettingsSectionTab | null;
  onClearRequestedSection?: () => void;
  onRecoveryStatusChanged?: (status: RecoveryCodeStatus) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  profile,
  onProfileUpdated,
  onLogout,
  onNavigateToTab,
  requestedSection,
  onClearRequestedSection,
  onRecoveryStatusChanged,
}) => {
  const { preference: themePreference, resolvedTheme, setTheme } = useTheme();

  const [activeSettingsTab, setActiveSettingsTab] = useState<
    'privacy' | 'devices' | 'blocked' | 'notifications' | 'erasure'
  >('privacy');
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deleteConfirmationInput, setDeleteConfirmationInput] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [sessionLimits, setSessionLimits] = useState({
    maxActiveDevices: 5,
    accessTtlMinutes: 15,
    refreshTtlDays: 30,
    maxLifetimeDays: 90,
  });
  const [isLoadingSessions, setIsLoadingSessions] = useState(false);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);

  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauthUri: string; sampleCurrentCode?: string } | null>(null);
  const [mfaCodeInput, setMfaCodeInput] = useState('');
  const [mfaDisablePassword, setMfaDisablePassword] = useState('');
  const [isMfaBusy, setIsMfaBusy] = useState(false);

  const [notifyMentions, setNotifyMentions] = useState<boolean>(profile?.notifyMentions !== false);
  const [examAlerts, setExamAlerts] = useState<boolean>(profile?.notifyCommunityAlerts !== false);
  const [hostelAlerts, setHostelAlerts] = useState<boolean>(profile?.notifyHostelAlerts !== false);
  const [messagePings, setMessagePings] = useState<boolean>(
    profile?.notifyMessages !== false && profile?.notifyReplies !== false
  );

  const [isPrivate, setIsPrivate] = useState<boolean>(profile?.isPrivate ?? false);
  const [allowAnon, setAllowAnon] = useState<boolean>(profile?.allowAnonymousPosts ?? true);
  const [showOnline, setShowOnline] = useState<boolean>(profile?.showOnlineStatus ?? true);
  const [locationSharingEnabled, setLocationSharingEnabled] = useState<boolean>(
    Boolean(profile?.locationSharingEnabled)
  );
  const [preferredLocationArea, setPreferredLocationArea] = useState<string>(
    profile?.preferredLocationArea || 'obanla'
  );
  const [isDetectingArea, setIsDetectingArea] = useState(false);

  const [blockedUsers, setBlockedUsers] = useState<BlockedUser[]>([]);
  const [isLoadingBlocks, setIsLoadingBlocks] = useState(false);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);

  const [savedSuccess, setSavedSuccess] = useState(false);
  const [notifSavedSuccess, setNotifSavedSuccess] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [recoveryStatus, setRecoveryStatus] = useState<RecoveryCodeStatus | null>(null);
  const [regenPassword, setRegenPassword] = useState('');
  const [isRegeneratingCodes, setIsRegeneratingCodes] = useState(false);
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(null);
  const [copiedFreshCodes, setCopiedFreshCodes] = useState(false);
  const [deviceResetPassword, setDeviceResetPassword] = useState('');
  const [showDeviceResetPassword, setShowDeviceResetPassword] = useState(false);
  const [isGeneratingResetCode, setIsGeneratingResetCode] = useState(false);
  const [activeDeviceResetCode, setActiveDeviceResetCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [resetCodeSecondsLeft, setResetCodeSecondsLeft] = useState(0);
  const [copiedDeviceResetCode, setCopiedDeviceResetCode] = useState(false);
  const [securityEvents, setSecurityEvents] = useState<UserSecurityEvent[]>([]);
  const [isLoadingEvents, setIsLoadingEvents] = useState(false);
  const [isAvatarModalOpen, setIsAvatarModalOpen] = useState(false);
  const [isUpdatingAvatar, setIsUpdatingAvatar] = useState(false);

  useEffect(() => {
    if (requestedSection) {
      setActiveSettingsTab(requestedSection);
      onClearRequestedSection?.();
    }
  }, [requestedSection, onClearRequestedSection]);

  useEffect(() => {
    if (profile) {
      setIsPrivate(Boolean(profile.isPrivate));
      setAllowAnon(profile.allowAnonymousPosts !== false);
      setShowOnline(profile.showOnlineStatus !== false);
      setLocationSharingEnabled(Boolean(profile.locationSharingEnabled));
      setPreferredLocationArea(profile.preferredLocationArea || 'obanla');
      setNotifyMentions(profile.notifyMentions !== false);
      setExamAlerts(profile.notifyCommunityAlerts !== false);
      setHostelAlerts(profile.notifyHostelAlerts !== false);
      setMessagePings(profile.notifyMessages !== false && profile.notifyReplies !== false);
    }
  }, [profile]);

  const loadBlockedUsers = async () => {
    setIsLoadingBlocks(true);
    try {
      const data = await api.getBlockedUsers();
      setBlockedUsers(data);
    } catch (e) {
      console.warn('Failed to load blocked users:', e);
    } finally {
      setIsLoadingBlocks(false);
    }
  };

  const loadSessionsAndSecurity = async () => {
    if (!profile?.userId) return;
    setIsLoadingSessions(true);
    setIsLoadingEvents(true);
    try {
      const [data, rcStatus, eventsList] = await Promise.all([
        api.getMySessions(),
        api.getRecoveryCodeStatus().catch(() => null),
        api.getMySecurityEvents(20).catch(() => []),
      ]);
      setSessions(data.sessions || []);
      setSessionLimits({
        maxActiveDevices: data.maxActiveDevices || 5,
        accessTtlMinutes: data.accessTtlMinutes || 15,
        refreshTtlDays: data.refreshTtlDays || 30,
        maxLifetimeDays: data.maxLifetimeDays || 90,
      });
      if (rcStatus) {
        setRecoveryStatus(rcStatus);
        onRecoveryStatusChanged?.(rcStatus);
      }
      setSecurityEvents(eventsList || []);
      if (profile.role === 'admin' || profile.role === 'moderator') {
        const mfaRes = await api.getMfaStatus();
        setMfaEnabled(Boolean(mfaRes.mfaEnabled));
      }
    } catch (e) {
      console.warn('Failed to load active sessions:', e);
    } finally {
      setIsLoadingSessions(false);
      setIsLoadingEvents(false);
    }
  };

  useEffect(() => {
    if (!activeDeviceResetCode) {
      setResetCodeSecondsLeft(0);
      return;
    }
    const updateCountdown = () => {
      const diffSec = Math.max(0, Math.floor((new Date(activeDeviceResetCode.expiresAt).getTime() - Date.now()) / 1000));
      setResetCodeSecondsLeft(diffSec);
      if (diffSec === 0) {
        setActiveDeviceResetCode(null);
      }
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [activeDeviceResetCode]);

  useEffect(() => {
    loadBlockedUsers();
  }, []);

  useEffect(() => {
    if (profile?.userId && activeSettingsTab === 'devices') {
      loadSessionsAndSecurity();
    }
  }, [profile?.userId, activeSettingsTab]);

  const noticeTimerRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);
  const notifSavedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      if (notifSavedTimerRef.current !== null) window.clearTimeout(notifSavedTimerRef.current);
    };
  }, []);

  const showNotice = (msg: string) => {
    setActionNotice(msg);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setActionNotice(null), 3000);
  };

  const handleUnblock = async (blockedUserId: string, name: string) => {
    setUnblockingId(blockedUserId);
    try {
      await api.unblockUser(blockedUserId);
      setBlockedUsers((prev) => prev.filter((b) => b.userId !== blockedUserId));
      triggerHaptic('success');
      showNotice(`Unblocked ${name}. Direct messaging is restored.`);
    } catch (e: any) {
      triggerHaptic('error');
      showNotice(e.message || 'Failed to unblock user.');
    } finally {
      setUnblockingId(null);
    }
  };

  const handleSavePrivacyAndPrefs = async () => {
    try {
      const updated = await api.updateProfile({
        isPrivate: isPrivate,
        allowAnonymousPosts: allowAnon,
        showOnlineStatus: showOnline,
        locationSharingEnabled,
        preferredLocationArea: locationSharingEnabled ? preferredLocationArea : null,
      });

      if (updated && onProfileUpdated) {
        onProfileUpdated(updated);
      }
      setSavedSuccess(true);
      triggerHaptic('success');
      showNotice('Privacy preferences saved.');
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => setSavedSuccess(false), 2500);
    } catch (e: any) {
      console.error('Failed to sync privacy preferences:', e);
      triggerHaptic('error');
      showNotice(e?.message || 'Unable to save privacy preferences right now.');
    }
  };

  const handlePersistNotificationPrefs = async (
    patch: Partial<StudentProfile>,
    noticeLabel = 'Notification preferences saved.'
  ) => {
    if (!profile?.userId) {
      showNotice('Sign in to save notification preferences permanently.');
      return;
    }
    try {
      const updated = await api.updateProfile(patch);
      if (updated && onProfileUpdated) {
        onProfileUpdated(updated);
      }
      setNotifSavedSuccess(true);
      triggerHaptic('success');
      showNotice(noticeLabel);
      if (notifSavedTimerRef.current !== null) window.clearTimeout(notifSavedTimerRef.current);
      notifSavedTimerRef.current = window.setTimeout(() => setNotifSavedSuccess(false), 2500);
    } catch (e: any) {
      triggerHaptic('error');
      showNotice(e?.message || 'Unable to update notification settings.');
    }
  };

  const themeOptions: {
    id: ThemePreference;
    label: string;
    description: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'light',
      label: 'Light Mode',
      description: 'Warm Cream & Translucent Silk',
      icon: <Sun className="w-4 h-4" />,
    },
    {
      id: 'dark',
      label: 'Dark Mode',
      description: 'Warm Obsidian & Rose Accent',
      icon: <Moon className="w-4 h-4" />,
    },
    {
      id: 'system',
      label: 'System Default',
      description: `Follows device (${resolvedTheme === 'dark' ? 'Dark' : 'Light'})`,
      icon: <Monitor className="w-4 h-4" />,
    },
  ];

  const settingsTabItems = [
    { id: 'privacy' as const, label: 'Privacy', icon: <Shield className="w-3.5 h-3.5" /> },
    { id: 'devices' as const, label: 'Security & recovery', icon: <KeyRound className="w-3.5 h-3.5" /> },
    {
      id: 'blocked' as const,
      label: 'Blocked',
      count: blockedUsers.length,
      icon: <UserMinus className="w-3.5 h-3.5" />,
    },
    { id: 'notifications' as const, label: 'Notifications', icon: <Bell className="w-3.5 h-3.5" /> },
    { id: 'erasure' as const, label: 'Data & NDPA', icon: <Trash2 className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="w-full flex justify-center px-4 py-6 md:py-8">
      <div className="w-full max-w-3xl flex flex-col gap-6">
        {/* Header */}
        <div className="border-b border-[#171613]/10 dark:border-[#F5EFE3]/12 pb-5">
          <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#635B52] dark:text-[#A89F95]">
            Account Preferences
          </div>
          <h1 className="font-serif text-2xl md:text-3xl font-bold tracking-tight text-[#171613] dark:text-[#F5EFE3] mt-1">
            Settings &amp; Appearance
          </h1>
          <p className="text-xs md:text-sm text-[#635B52] dark:text-[#A89F95] mt-1">
            Customize theme appearance, privacy shielding, blocked users, notifications, and NDPA data rights. All Schoolbackdoor features are 100% free.
          </p>
        </div>

        {/* Action Notice Banner */}
        {actionNotice && (
          <div className="p-3.5 glass-dark text-[#F5EFE3] rounded-2xl text-xs font-medium flex items-center justify-between animate-sb-in">
            <span>{actionNotice}</span>
            <button
              type="button"
              onClick={() => setActionNotice(null)}
              className="text-[#D98BA5] hover:text-[#F5EFE3] text-xs cursor-pointer font-semibold"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Appearance & Theme Selector */}
        <GlassCard tone="cream" padding="lg" className="flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
            <div className="flex items-center gap-2">
              {resolvedTheme === 'dark' ? (
                <Moon className="w-4 h-4 text-[#D98BA5]" />
              ) : (
                <Sun className="w-4 h-4 text-[#9E4B68]" />
              )}
              <h2 className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
                Appearance &amp; Theme
              </h2>
            </div>
            <span className="text-[11px] font-mono text-[#635B52] dark:text-[#A89F95] capitalize">
              Active: {themePreference}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5" role="radiogroup" aria-label="Theme appearance">
            {themeOptions.map((opt) => {
              const selected = themePreference === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    triggerHaptic('tap');
                    setTheme(opt.id);
                    showNotice(`Appearance set to ${opt.label}`);
                  }}
                  className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex items-start gap-3 min-h-[56px] ${
                    selected
                      ? 'bg-[#F6E2E6]/85 dark:bg-[#D98BA5]/20 border-[#9E4B68] dark:border-[#D98BA5] shadow-xs'
                      : 'bg-[#FFFCF7]/75 dark:bg-[#23211C]/75 border-[#171613]/10 dark:border-[#F5EFE3]/10 hover:bg-[#FFFCF7] dark:hover:bg-[#2A2722]'
                  }`}
                >
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                      selected
                        ? 'bg-[#D98BA5] text-[#171613]'
                        : 'bg-[#E8DDCC]/75 dark:bg-[#F5EFE3]/10 text-[#171613] dark:text-[#F5EFE3]'
                    }`}
                  >
                    {opt.icon}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-[#171613] dark:text-[#F5EFE3]">
                        {opt.label}
                      </span>
                      {selected && <Check className="w-3.5 h-3.5 text-[#9E4B68] dark:text-[#E5A4BA] shrink-0" />}
                    </div>
                    <p className="text-[11px] text-[#635B52] dark:text-[#A89F95] mt-0.5 leading-snug">
                      {opt.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </GlassCard>

        {/* Profile Picture Management */}
        {profile?.userId && (
          <GlassCard tone="cream" padding="lg" className="flex flex-col gap-3.5">
            <div className="flex items-center justify-between gap-2 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
              <div className="flex items-center gap-2">
                <Camera className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA]" />
                <h2 className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
                  Profile Picture
                </h2>
              </div>
              <span className="text-[11px] font-mono text-[#635B52] dark:text-[#A89F95]">
                {IMAGE_UPLOAD_GUIDANCE}
              </span>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <UserAvatar
                  name={profile.name}
                  initials={profile.avatarInitials}
                  bg={profile.avatarBg}
                  avatarUrl={profile.avatarUrl}
                  avatarThumbUrl={profile.avatarThumbUrl}
                  size="xl"
                  className="ring-2 ring-[#FFFCF7] dark:ring-[#23211C]"
                />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[#171613] dark:text-[#F5EFE3] truncate">
                    {profile.name}
                  </div>
                  <div className="text-xs text-[#635B52] dark:text-[#A89F95] font-mono truncate">
                    {profile.handle}
                  </div>
                  <p className="text-[11px] text-[#635B52] dark:text-[#A89F95] mt-0.5">
                    Displayed across posts, comments, chats, and community spaces.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap shrink-0">
                <GlassButton
                  type="button"
                  variant="pink"
                  size="sm"
                  disabled={isUpdatingAvatar}
                  onClick={() => {
                    triggerHaptic('tap');
                    setIsAvatarModalOpen(true);
                  }}
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{profile.avatarUrl ? 'Replace Photo' : 'Upload Photo'}</span>
                </GlassButton>
                {profile.avatarUrl && (
                  <GlassButton
                    type="button"
                    variant="glass"
                    size="sm"
                    disabled={isUpdatingAvatar}
                    onClick={async () => {
                      setIsUpdatingAvatar(true);
                      try {
                        const updated = await api.updateProfile({ removeAvatar: true });
                        if (updated && onProfileUpdated) {
                          onProfileUpdated(updated);
                        }
                        triggerHaptic('success');
                        showNotice('Profile picture removed.');
                      } catch (err: any) {
                        triggerHaptic('error');
                        showNotice(err?.message || 'Unable to remove profile picture.');
                      } finally {
                        setIsUpdatingAvatar(false);
                      }
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{isUpdatingAvatar ? 'Removing...' : 'Remove Photo'}</span>
                  </GlassButton>
                )}
              </div>
            </div>
          </GlassCard>
        )}

        {/* Settings Navigation Tabs */}
        <GlassTab
          items={settingsTabItems}
          activeId={activeSettingsTab}
          onChange={(id) => setActiveSettingsTab(id)}
        />

        {/* 1. PRIVACY & DOSSIER SHIELDING */}
        {activeSettingsTab === 'privacy' && (
          <GlassCard tone="cream" padding="lg" className="flex flex-col gap-4 animate-sb-in">
            <div className="flex items-center gap-2 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
              <Shield className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA]" />
              <h2 className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
                Privacy Shielding &amp; Anonymous Posting
              </h2>
            </div>

            <div className="flex flex-col divide-y divide-[#171613]/8 dark:divide-[#F5EFE3]/10 text-xs">
              <div className="flex items-center justify-between py-3.5 gap-4">
                <div>
                  <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] block">Private Account Profile</span>
                  <span className="text-[#635B52] dark:text-[#A89F95] text-[11px] leading-relaxed">
                    When active, non-connected members cannot view your detailed profile or post history. The platform Admin retains safety audit traceability.
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isPrivate}
                  onClick={() => {
                    triggerHaptic('tap');
                    setIsPrivate(!isPrivate);
                  }}
                  className={`w-12 h-7 flex items-center rounded-lg p-1 cursor-pointer transition-colors shrink-0 ${
                    isPrivate ? 'bg-[#D98BA5]' : 'bg-[#E8DDCC] dark:bg-[#2E2B25]'
                  }`}
                >
                  <div
                    className={`bg-[#FFFCF7] w-5 h-5 rounded-md shadow-sm transform transition-transform ${
                      isPrivate ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between py-3.5 gap-4">
                <div>
                  <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] block">Allow Anonymous Posts</span>
                  <span className="text-[#635B52] dark:text-[#A89F95] text-[11px] leading-relaxed">
                    Publish posts masked as &quot;Anonymous Member&quot; (@anonymous). Hidden from peers, traceable internally by the Admin only for safety investigations.
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={allowAnon}
                  onClick={() => {
                    triggerHaptic('tap');
                    setAllowAnon(!allowAnon);
                  }}
                  className={`w-12 h-7 flex items-center rounded-lg p-1 cursor-pointer transition-colors shrink-0 ${
                    allowAnon ? 'bg-[#D98BA5]' : 'bg-[#E8DDCC] dark:bg-[#2E2B25]'
                  }`}
                >
                  <div
                    className={`bg-[#FFFCF7] w-5 h-5 rounded-md shadow-sm transform transition-transform ${
                      allowAnon ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between py-3.5 gap-4">
                <div>
                  <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] block">Show Live Presence Status</span>
                  <span className="text-[#635B52] dark:text-[#A89F95] text-[11px] leading-relaxed">
                    Display your active status dot to friends and count toward the live online member count.
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showOnline}
                  onClick={() => {
                    triggerHaptic('tap');
                    setShowOnline(!showOnline);
                  }}
                  className={`w-12 h-7 flex items-center rounded-lg p-1 cursor-pointer transition-colors shrink-0 ${
                    showOnline ? 'bg-[#D98BA5]' : 'bg-[#E8DDCC] dark:bg-[#2E2B25]'
                  }`}
                >
                  <div
                    className={`bg-[#FFFCF7] w-5 h-5 rounded-md shadow-sm transform transition-transform ${
                      showOnline ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex flex-col py-3.5 gap-3">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#9E4B68] dark:text-[#E5A4BA]" />
                      <span>Area-Based Feed Personalization (Optional)</span>
                    </span>
                    <span className="text-[#635B52] dark:text-[#A89F95] text-[11px] leading-relaxed block mt-0.5">
                      Optionally boost nearby campus and community posts. Only your chosen coarse area is saved — exact GPS coordinates are never collected or stored.
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label="Toggle area-based feed personalization"
                    aria-checked={locationSharingEnabled}
                    onClick={() => {
                      triggerHaptic('tap');
                      setLocationSharingEnabled(!locationSharingEnabled);
                    }}
                    className={`w-12 h-7 flex items-center rounded-lg p-1 cursor-pointer transition-colors shrink-0 ${
                      locationSharingEnabled ? 'bg-[#D98BA5]' : 'bg-[#E8DDCC] dark:bg-[#2E2B25]'
                    }`}
                  >
                    <div
                      className={`bg-[#FFFCF7] w-5 h-5 rounded-md shadow-sm transform transition-transform ${
                        locationSharingEnabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {locationSharingEnabled && (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-3 rounded-xl glass-subtle animate-sb-in">
                    <select
                      value={preferredLocationArea}
                      onChange={(e) => setPreferredLocationArea(e.target.value)}
                      aria-label="Preferred campus or surrounding area"
                      className="flex-1 min-h-[38px] px-3 py-1.5 rounded-xl glass-input text-xs text-[#171613] dark:text-[#F5EFE3]"
                    >
                      {CAMPUS_AREA_OPTIONS.map((area) => (
                        <option key={area.key} value={area.key}>
                          {area.label}
                        </option>
                      ))}
                    </select>
                    <GlassButton
                      type="button"
                      variant="glass"
                      size="sm"
                      disabled={isDetectingArea}
                      onClick={() => {
                        if (typeof navigator === 'undefined' || !navigator.geolocation) {
                          showNotice('Geolocation is unavailable in this browser.');
                          return;
                        }
                        setIsDetectingArea(true);
                        navigator.geolocation.getCurrentPosition(
                          (pos) => {
                            setIsDetectingArea(false);
                            const snapped = snapCoordsToArea(pos.coords.latitude, pos.coords.longitude);
                            if (snapped) {
                              setPreferredLocationArea(snapped.key);
                              showNotice(`Snapped to ${snapped.shortLabel}. Click Save Privacy Settings to apply.`);
                            } else {
                              showNotice('Could not match a nearby campus zone.');
                            }
                          },
                          () => {
                            setIsDetectingArea(false);
                            showNotice('Location permission declined. Select an area manually.');
                          },
                          { enableHighAccuracy: false, timeout: 7000, maximumAge: 180000 }
                        );
                      }}
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      <span>{isDetectingArea ? 'Detecting...' : 'Detect Nearest Area'}</span>
                    </GlassButton>
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              {savedSuccess && (
                <span className="text-xs text-[#9E4B68] dark:text-[#E5A4BA] font-semibold flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" />
                  <span>Saved</span>
                </span>
              )}
              <GlassButton variant="black" size="sm" onClick={handleSavePrivacyAndPrefs}>
                Save Privacy Settings
              </GlassButton>
            </div>
          </GlassCard>
        )}

        {/* 1B. SECURITY & RECOVERY */}
        {activeSettingsTab === 'devices' && (
          <SecurityRecoverySection
            profile={profile}
            onRecoveryStatusChanged={onRecoveryStatusChanged}
            onNotice={showNotice}
          />
        )}

        {/* 2. BLOCKED USERS */}
        {activeSettingsTab === 'blocked' && (
          <GlassCard tone="cream" padding="lg" className="flex flex-col gap-4 animate-sb-in">
            <div className="flex items-center justify-between border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
              <div className="flex items-center gap-2">
                <UserMinus className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA]" />
                <h2 className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
                  Restricted / Blocked Direct Communications
                </h2>
              </div>
              <span className="text-[11px] font-mono text-[#635B52] dark:text-[#A89F95] tabular-nums">
                {blockedUsers.length} blocked
              </span>
            </div>

            <p className="text-xs text-[#635B52] dark:text-[#A89F95] leading-relaxed">
              Blocked users cannot send you direct chat messages or initiate private conversations.
            </p>

            {isLoadingBlocks ? (
              <div className="py-6 text-center text-xs text-[#635B52] dark:text-[#A89F95]">
                Loading blocked users...
              </div>
            ) : blockedUsers.length > 0 ? (
              <div className="divide-y divide-[#171613]/8 dark:divide-[#F5EFE3]/10">
                {blockedUsers.map((b) => (
                  <div key={b.blockId} className="py-3 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2.5">
                      <UserAvatar
                        name={b.name}
                        initials={b.avatarInitials}
                        avatarUrl={b.avatarUrl}
                        avatarThumbUrl={b.avatarThumbUrl}
                        size="sm"
                      />
                      <div className="flex flex-col">
                        <span className="font-semibold text-[#171613] dark:text-[#F5EFE3]">{b.name}</span>
                        <span className="text-[11px] text-[#635B52] dark:text-[#A89F95]">
                          {b.handle} · {b.department}
                        </span>
                      </div>
                    </div>

                    <GlassButton
                      variant="glass"
                      size="sm"
                      onClick={() => handleUnblock(b.userId, b.name)}
                      disabled={unblockingId === b.userId}
                    >
                      {unblockingId === b.userId ? 'Unblocking...' : 'Unblock'}
                    </GlassButton>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-6 text-center text-xs text-[#635B52] dark:text-[#A89F95] glass-subtle rounded-xl">
                You haven&apos;t blocked any users.
              </div>
            )}
          </GlassCard>
        )}

        {/* 3. NOTIFICATIONS */}
        {activeSettingsTab === 'notifications' && (
          <GlassCard tone="cream" padding="lg" className="flex flex-col gap-4 animate-sb-in">
            <div className="flex items-center justify-between gap-2 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA]" />
                <h2 className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
                  Activity &amp; Mention Notifications
                </h2>
              </div>
              {notifSavedSuccess && (
                <span className="text-xs text-[#9E4B68] dark:text-[#E5A4BA] font-semibold flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" />
                  <span>Saved</span>
                </span>
              )}
            </div>

            <div className="flex flex-col divide-y divide-[#171613]/8 dark:divide-[#F5EFE3]/10 text-xs">
              <div className="flex items-center justify-between py-3.5 gap-4">
                <div>
                  <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] block">
                    Mentions &amp; @Tags
                  </span>
                  <span className="text-[#635B52] dark:text-[#A89F95] text-[11px]">
                    Notify when someone tags you with @username in posts, comments, replies, or chats.
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="Toggle Mentions and @Tags notifications"
                  aria-checked={notifyMentions}
                  onClick={() => {
                    triggerHaptic('tap');
                    const next = !notifyMentions;
                    setNotifyMentions(next);
                    handlePersistNotificationPrefs(
                      { notifyMentions: next },
                      next ? 'Mention alerts enabled.' : 'Mention alerts muted.'
                    );
                  }}
                  className={`w-12 h-7 flex items-center rounded-lg p-1 cursor-pointer transition-colors shrink-0 ${
                    notifyMentions ? 'bg-[#D98BA5]' : 'bg-[#E8DDCC] dark:bg-[#2E2B25]'
                  }`}
                >
                  <div
                    className={`bg-[#FFFCF7] w-5 h-5 rounded-md shadow-sm transform transition-transform ${
                      notifyMentions ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between py-3.5 gap-4">
                <div>
                  <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] block">
                    Direct Messages &amp; Thread Replies
                  </span>
                  <span className="text-[#635B52] dark:text-[#A89F95] text-[11px]">
                    Alerts when friends message you or reply to your posts and comments.
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="Toggle Direct Messages and Thread Replies notifications"
                  aria-checked={messagePings}
                  onClick={() => {
                    triggerHaptic('tap');
                    const next = !messagePings;
                    setMessagePings(next);
                    handlePersistNotificationPrefs(
                      { notifyMessages: next, notifyReplies: next },
                      next ? 'Message & reply alerts enabled.' : 'Message & reply alerts muted.'
                    );
                  }}
                  className={`w-12 h-7 flex items-center rounded-lg p-1 cursor-pointer transition-colors shrink-0 ${
                    messagePings ? 'bg-[#D98BA5]' : 'bg-[#E8DDCC] dark:bg-[#2E2B25]'
                  }`}
                >
                  <div
                    className={`bg-[#FFFCF7] w-5 h-5 rounded-md shadow-sm transform transition-transform ${
                      messagePings ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between py-3.5 gap-4">
                <div>
                  <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] block">
                    Community Digest &amp; Event Alerts
                  </span>
                  <span className="text-[#635B52] dark:text-[#A89F95] text-[11px]">
                    Priority notifications for student events, community announcements, and local schedules.
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="Toggle Community Digest notifications"
                  aria-checked={examAlerts}
                  onClick={() => {
                    triggerHaptic('tap');
                    const next = !examAlerts;
                    setExamAlerts(next);
                    handlePersistNotificationPrefs({ notifyCommunityAlerts: next });
                  }}
                  className={`w-12 h-7 flex items-center rounded-lg p-1 cursor-pointer transition-colors shrink-0 ${
                    examAlerts ? 'bg-[#D98BA5]' : 'bg-[#E8DDCC] dark:bg-[#2E2B25]'
                  }`}
                >
                  <div
                    className={`bg-[#FFFCF7] w-5 h-5 rounded-md shadow-sm transform transition-transform ${
                      examAlerts ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between py-3.5 gap-4">
                <div>
                  <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] block">
                    Hostel &amp; Akure Local Updates
                  </span>
                  <span className="text-[#635B52] dark:text-[#A89F95] text-[11px]">
                    Community advisories around South Gate, Jibowu, and nearby residences.
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="Toggle Hostel and Local Updates notifications"
                  aria-checked={hostelAlerts}
                  onClick={() => {
                    triggerHaptic('tap');
                    const next = !hostelAlerts;
                    setHostelAlerts(next);
                    handlePersistNotificationPrefs({ notifyHostelAlerts: next });
                  }}
                  className={`w-12 h-7 flex items-center rounded-lg p-1 cursor-pointer transition-colors shrink-0 ${
                    hostelAlerts ? 'bg-[#D98BA5]' : 'bg-[#E8DDCC] dark:bg-[#2E2B25]'
                  }`}
                >
                  <div
                    className={`bg-[#FFFCF7] w-5 h-5 rounded-md shadow-sm transform transition-transform ${
                      hostelAlerts ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          </GlassCard>
        )}

        {/* 4. DATA ERASURE & NDPA 2023 RIGHTS */}
        {activeSettingsTab === 'erasure' && (
          <GlassCard tone="cream" padding="lg" className="flex flex-col gap-5 animate-sb-in">
            <div className="flex items-center gap-2 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 pb-3">
              <Trash2 className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA]" />
              <h2 className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3]">
                Data Retention, Lifecycle &amp; Right to be Forgotten (NDPA 2023)
              </h2>
            </div>

            <div className="flex flex-col gap-3 text-xs leading-relaxed text-[#635B52] dark:text-[#A89F95]">
              <p>
                In strict compliance with the <strong className="text-[#171613] dark:text-[#F5EFE3]">Nigeria Data Protection Act 2023 (NDPA)</strong> and privacy standards, Schoolbackdoor enforces ephemeral retention and permanent erasure rights.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 glass-subtle rounded-xl">
                <div className="flex flex-col gap-1">
                  <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] font-mono text-[11px] uppercase">
                    72-Hour Ephemeral Lifecycle
                  </span>
                  <span className="text-[11px] text-[#635B52] dark:text-[#A89F95]">
                    All direct chat messages and standard unpinned posts automatically expire and are purged from database storage after 72 hours.
                  </span>
                </div>

                <div className="flex flex-col gap-1">
                  <span className="font-semibold text-[#171613] dark:text-[#F5EFE3] font-mono text-[11px] uppercase">
                    Zero Orphaned Artifacts
                  </span>
                  <span className="text-[11px] text-[#635B52] dark:text-[#A89F95]">
                    When you request erasure, all personal profile records, posts, comments, chat histories, likes, and media are scrubbed with cryptographic tombstones.
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                {onNavigateToTab && (
                  <GlassButton variant="glass" size="sm" onClick={() => onNavigateToTab('policies')}>
                    <FileText className="w-3.5 h-3.5" />
                    <span>View Complete Platform Policies &amp; Charters</span>
                  </GlassButton>
                )}

                {profile?.role === 'admin' && onNavigateToTab && (
                  <GlassButton variant="pink" size="sm" onClick={() => onNavigateToTab('admin')}>
                    <Shield className="w-3.5 h-3.5" />
                    <span>Open Admin Console</span>
                  </GlassButton>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px]">
                <span className="text-[#635B52] dark:text-[#A89F95] font-mono uppercase">Public Store &amp; Legal Links:</span>
                <a href="/privacy" target="_blank" rel="noopener noreferrer" className="underline font-semibold text-[#9E4B68] dark:text-[#E5A4BA]">
                  Privacy Policy
                </a>
                <a href="/terms" target="_blank" rel="noopener noreferrer" className="underline font-semibold text-[#9E4B68] dark:text-[#E5A4BA]">
                  Terms of Service
                </a>
                <a href="/support" target="_blank" rel="noopener noreferrer" className="underline font-semibold text-[#9E4B68] dark:text-[#E5A4BA]">
                  Support Desk
                </a>
                <a href="/account-deletion" target="_blank" rel="noopener noreferrer" className="underline font-semibold text-[#9E4B68] dark:text-[#E5A4BA]">
                  Web Account Deletion
                </a>
              </div>
            </div>

            <div className="p-4 rounded-2xl border border-[#D98BA5] dark:border-[#D98BA5]/40 bg-[#F6E2E6]/65 dark:bg-[#D98BA5]/12 flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA] shrink-0" />
                <span className="font-serif font-bold text-sm text-[#171613] dark:text-[#F5EFE3]">
                  Permanent Account Deletion (Self-Service)
                </span>
              </div>

              <p className="text-xs text-[#171613]/85 dark:text-[#F5EFE3]/85 leading-relaxed">
                This action is irreversible. Type <code className="font-mono font-bold">PERMANENTLY_DELETE</code> to erase your profile, content, sessions, and trusted devices. Enter your current password only if this account still uses one.
              </p>

              {deleteError && (
                <div className="p-2.5 rounded-xl bg-[#FFFCF7] dark:bg-[#23211C] border border-[#9E4B68] text-[#171613] dark:text-[#F5EFE3] text-xs font-medium">
                  {deleteError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                <input
                  type="password"
                  autoComplete="current-password"
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  placeholder="Current password (if you use one)"
                  className="px-3.5 py-2 rounded-xl glass-input text-xs text-[#171613] dark:text-[#F5EFE3] min-h-[42px]"
                />
                <input
                  type="text"
                  value={deleteConfirmationInput}
                  onChange={(e) => setDeleteConfirmationInput(e.target.value)}
                  placeholder="Type PERMANENTLY_DELETE"
                  className="px-3.5 py-2 rounded-xl glass-input text-xs font-mono text-[#171613] dark:text-[#F5EFE3] min-h-[42px]"
                />

                <GlassButton
                  variant="black"
                  size="sm"
                  disabled={deleteConfirmationInput.trim() !== 'PERMANENTLY_DELETE' || isDeletingAccount}
                  onClick={async () => {
                    if (deleteConfirmationInput.trim() !== 'PERMANENTLY_DELETE') return;
                    setIsDeletingAccount(true);
                    setDeleteError(null);
                    try {
                      await api.deleteAccountPermanently(
                        'User self-service deletion via Settings',
                        deletePassword.trim() || undefined
                      );
                      try {
                        await clearStoredIdentity();
                      } catch {
                        // Server-side deletion is complete; local cleanup is best effort before reload.
                      }
                      window.location.replace('/');
                    } catch (e: any) {
                      setDeleteError(e.message || 'Failed to delete account.');
                      setIsDeletingAccount(false);
                    }
                  }}
                >
                  {isDeletingAccount ? 'Erasing Records...' : 'Permanently Delete'}
                </GlassButton>
              </div>

            </div>
          </GlassCard>
        )}

        {/* Account & Auth Footer Bar */}
        <GlassCard tone="subtle" padding="md" className="text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex flex-col">
            <span className="font-bold text-[#171613] dark:text-[#F5EFE3]">
              {profile?.userId ? `Authenticated Session: ${profile.handle}` : 'Guest Preview Mode'}
            </span>
            <span className="text-[11px] text-[#635B52] dark:text-[#A89F95]">
              100% Free Independent Social Network
            </span>
          </div>

          <div className="flex items-center gap-2">
            {onLogout && profile?.userId && (
              <GlassButton variant="black" size="sm" onClick={onLogout}>
                Sign Out
              </GlassButton>
            )}
          </div>
        </GlassCard>
      </div>

      <Suspense fallback={null}>
        {isAvatarModalOpen && profile?.userId && (
          <AvatarCropModal
            isOpen={isAvatarModalOpen}
            currentAvatarUrl={profile.avatarUrl}
            currentAvatarThumbUrl={profile.avatarThumbUrl}
            userName={profile.name}
            initials={profile.avatarInitials}
            avatarBg={profile.avatarBg}
            onClose={() => setIsAvatarModalOpen(false)}
            onSave={async (cropped, onProgress) => {
              onProgress(55);
              const updated = await api.updateProfile({
                avatarDataUrl: cropped.dataUrl,
                avatarThumbnailDataUrl: cropped.thumbnailDataUrl,
              });
              onProgress(100);
              if (updated && onProfileUpdated) {
                onProfileUpdated(updated);
              }
              triggerHaptic('success');
              showNotice('Profile picture updated.');
            }}
            onRemove={
              profile.avatarUrl
                ? async () => {
                    const updated = await api.updateProfile({ removeAvatar: true });
                    if (updated && onProfileUpdated) {
                      onProfileUpdated(updated);
                    }
                    triggerHaptic('success');
                    showNotice('Profile picture removed.');
                  }
                : undefined
            }
          />
        )}
      </Suspense>
    </div>
  );
};
