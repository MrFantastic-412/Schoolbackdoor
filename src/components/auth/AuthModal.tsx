import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  LogIn,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  User,
  UserPlus,
} from 'lucide-react';
import { api } from '../../api/client';
import { StudentProfile } from '../../types';
import { GlassButton, GlassInput, GlassModal, GlassPasswordInput, GlassTab } from '../glass';
import { SchoolbackdoorLogo } from '../glass/SchoolbackdoorLogo';
import { solvePowChallenge } from '../../utils/pow';
import { triggerHaptic } from '../../utils/haptics';
import { evaluatePasswordStrength } from '../../utils/passwordStrength';

export { evaluatePasswordStrength };

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAuthSuccess: (profile: StudentProfile, message?: string) => void;
  initialMode?: 'login' | 'register' | 'forgot';
}

const USERNAME_REGEX = /^@[a-zA-Z0-9_]{2,24}$/;
const REMEMBERED_USERNAME_KEY = 'sb_remembered_username';

export function downloadRecoveryCodesTxt(username: string, codes: string[]) {
  const cleanHandle = (username.startsWith('@') ? username : `@${username}`).trim();
  const content = [
    'SCHOOLBACKDOOR — SINGLE-USE RECOVERY CODES',
    `Account: ${cleanHandle}`,
    `Generated: ${new Date().toISOString()}`,
    '',
    'IMPORTANT:',
    '- Each code works ONCE to reset a forgotten password.',
    '- Keep this file offline or in a password manager. Anyone with a code and your username can reset your password.',
    '- Schoolbackdoor has no email, SMS, or manual admin bypass if you lose your password, have no signed-in device, and lose all unused recovery codes.',
    '',
    ...codes.map((code, i) => `${String(i + 1).padStart(2, '0')}. ${code}`),
    '',
  ].join('\n');

  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `schoolbackdoor-recovery-codes-${cleanHandle.replace(/[^a-zA-Z0-9_-]/g, '')}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function readRememberedUsername(): string {
  try {
    return (typeof window !== 'undefined' && window.localStorage.getItem(REMEMBERED_USERNAME_KEY)) || '';
  } catch {
    return '';
  }
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  onAuthSuccess,
  initialMode = 'login',
}) => {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'recoveryCodes'>(initialMode);
  const [loginUsername, setLoginUsername] = useState('');
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [username, setUsername] = useState('@');
  const [usernameCheck, setUsernameCheck] = useState<{
    status: 'idle' | 'checking' | 'available' | 'unavailable';
    message?: string;
    checkedFor?: string;
  }>({ status: 'idle' });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [honeypot, setHoneypot] = useState('');

  const [recoveryUsername, setRecoveryUsername] = useState('');
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [deviceResetCodeInput, setDeviceResetCodeInput] = useState('');
  const [recoveryMethod, setRecoveryMethod] = useState<'code' | 'deviceCode'>('code');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [needsMfa, setNeedsMfa] = useState(false);

  const [pendingProfile, setPendingProfile] = useState<StudentProfile | null>(null);
  const [issuedRecoveryCodes, setIssuedRecoveryCodes] = useState<string[]>([]);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [savedCodesConfirmed, setSavedCodesConfirmed] = useState(false);
  const [acceptTerms, setAcceptTerms] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [adminNeedsSetup, setAdminNeedsSetup] = useState(false);
  const [showAdminSetupForm, setShowAdminSetupForm] = useState(false);
  const [adminSetupPassword, setAdminSetupPassword] = useState('');
  const [showAdminSetupPassword, setShowAdminSetupPassword] = useState(false);
  const isSubmittingRef = useRef(false);
  const regIdempotencyKeyRef = useRef<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setError(null);
      setSuccessMsg(null);
      setIssuedRecoveryCodes([]);
      setCopiedCodes(false);
      setSavedCodesConfirmed(false);
      setRecoveryMethod('code');
      setDeviceResetCodeInput('');
      setRecoveryCodeInput('');
      setNewPassword('');
      setShowPassword(false);
      setShowNewPassword(false);
      setShowAdminSetupPassword(false);
      setUsernameCheck({ status: 'idle' });
      const remembered = readRememberedUsername();
      if (remembered) {
        setLoginUsername((prev) => prev || remembered);
      }
      regIdempotencyKeyRef.current = null;
      setShowAdminSetupForm(false);
      setAdminSetupPassword('');
      void api
        .getSetupStatus()
        .then((st) => setAdminNeedsSetup(Boolean(st?.adminNeedsSetup)))
        .catch(() => setAdminNeedsSetup(false));
    } else {
      isSubmittingRef.current = false;
    }
  }, [isOpen, initialMode]);

  useEffect(() => {
    regIdempotencyKeyRef.current = null;
  }, [username, password]);

  useEffect(() => {
    if (!isOpen || mode !== 'register') return;
    if (!USERNAME_REGEX.test(username)) {
      setUsernameCheck({ status: 'idle' });
      return;
    }
    const target = username;
    let cancelled = false;
    setUsernameCheck({ status: 'checking', checkedFor: target });
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.checkUsernameAvailability(target);
        if (cancelled) return;
        if (!res.valid) {
          setUsernameCheck({
            status: 'unavailable',
            checkedFor: target,
            message: res.reason || 'Choose another @username.',
          });
        } else if (res.available) {
          setUsernameCheck({
            status: 'available',
            checkedFor: target,
            message: `${res.normalized} is available`,
          });
        } else {
          setUsernameCheck({
            status: 'unavailable',
            checkedFor: target,
            message: res.reason || `${res.normalized} is already taken.`,
          });
        }
      } catch {
        if (!cancelled) {
          setUsernameCheck({ status: 'idle' });
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, mode, username]);

  if (!isOpen) return null;

  const signupPwdStatus = evaluatePasswordStrength(password, username);
  const resetPwdStatus = evaluatePasswordStrength(newPassword, recoveryUsername);

  const handleUsernameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let val = e.target.value;
    if (!val.startsWith('@')) {
      val = `@${val.replace(/@/g, '')}`;
    }
    const cleaned = '@' + val.substring(1).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 24);
    setUsername(cleaned);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    setError(null);
    setSuccessMsg(null);
    if (!loginUsername.trim()) {
      setError('Enter your @username.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }
    isSubmittingRef.current = true;
    setIsLoading(true);

    try {
      const normalizedLoginHandle = loginUsername.trim().startsWith('@')
        ? loginUsername.trim()
        : `@${loginUsername.trim()}`;
      const res = await api.login(
        loginUsername.trim(),
        password,
        needsMfa || mfaCode ? mfaCode : undefined,
        keepSignedIn
      );
      try {
        if (keepSignedIn) {
          window.localStorage.setItem(REMEMBERED_USERNAME_KEY, res.profile?.handle || normalizedLoginHandle);
        } else {
          window.localStorage.removeItem(REMEMBERED_USERNAME_KEY);
        }
      } catch {
        // ignore storage errors
      }
      setNeedsMfa(false);
      setMfaCode('');
      setPassword('');
      onAuthSuccess(res.profile, `Welcome back, ${res.profile.name}`);
      onClose();
    } catch (err: any) {
      triggerHaptic('error');
      if (err?.mfaRequired || (typeof err?.message === 'string' && err.message.includes('MFA_REQUIRED'))) {
        setNeedsMfa(true);
        setError('Two-factor authentication is enabled for this account. Enter your 6-digit authenticator code below.');
      } else {
        setError(err.message || 'Invalid username or password.');
      }
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    setError(null);
    setSuccessMsg(null);

    if (!USERNAME_REGEX.test(username) || username.length < 3 || username.length > 25) {
      setError('Username must start with @, contain only letters/numbers/underscores, and be 3 to 25 characters long.');
      return;
    }
    if (usernameCheck.status === 'unavailable' && usernameCheck.checkedFor === username) {
      setError(usernameCheck.message || 'That @username is already taken. Choose another one.');
      return;
    }
    if (!signupPwdStatus.valid) {
      setError(signupPwdStatus.error || 'Password does not meet security requirements.');
      return;
    }
    if (!acceptTerms) {
      setError('Please accept the Terms of Service and Community Guidelines (17+/18+) to create an account.');
      return;
    }

    if (!regIdempotencyKeyRef.current) {
      regIdempotencyKeyRef.current = `reg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    try {
      const challenge = await api.getBotChallenge();
      const solution = await solvePowChallenge(challenge.nonce, challenge.difficulty);

      const res = await api.register({
        username,
        password,
        acceptTerms: true,
        idempotencyKey: regIdempotencyKeyRef.current,
        botChallengeId: challenge.challengeId,
        botChallengeNonce: challenge.nonce,
        botChallengeSolution: solution,
        honeypot,
      });

      try {
        window.localStorage.setItem(REMEMBERED_USERNAME_KEY, res.profile?.handle || username);
      } catch {
        // ignore storage errors
      }
      setPassword('');
      setPendingProfile(res.profile);
      setIssuedRecoveryCodes(Array.isArray(res.recoveryCodes) ? res.recoveryCodes : []);
      setCopiedCodes(false);
      setSavedCodesConfirmed(false);
      setSuccessMsg(`Account created for ${res.profile.handle}! Save these 10 single-use recovery codes now.`);
      setMode('recoveryCodes');
      triggerHaptic('success');
    } catch (err: any) {
      triggerHaptic('error');
      setError(err.message || 'Registration failed.');
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  const handleCopyRecoveryCodes = async () => {
    if (!issuedRecoveryCodes.length) return;
    try {
      await navigator.clipboard.writeText(issuedRecoveryCodes.join('\n'));
      setCopiedCodes(true);
      triggerHaptic('success');
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedCodes(false), 2500);
    } catch {
      setError('Could not access clipboard automatically. Please use Download .txt or copy manually.');
    }
  };

  const handleFinishRecoveryCodes = () => {
    if (!savedCodesConfirmed) return;
    if (pendingProfile) {
      onAuthSuccess(pendingProfile, `Welcome to Schoolbackdoor, ${pendingProfile.handle}!`);
    }
    setIssuedRecoveryCodes([]);
    onClose();
  };

  const handleRecoveryReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    setError(null);
    setSuccessMsg(null);

    if (!recoveryUsername.trim() || !recoveryCodeInput.trim()) {
      setError('Enter your @username and one unused single-use recovery code.');
      return;
    }
    if (!resetPwdStatus.valid) {
      setError(resetPwdStatus.error || 'New password does not meet security requirements.');
      return;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    try {
      const res = await api.resetPasswordWithRecoveryCode({
        username: recoveryUsername.trim(),
        recoveryCode: recoveryCodeInput.trim(),
        newPassword,
      });
      triggerHaptic('success');
      setSuccessMsg(res.message || 'Password updated. Sign in with your new password.');
      setLoginUsername(recoveryUsername.trim());
      setRecoveryCodeInput('');
      setNewPassword('');
      setPassword('');
      setMode('login');
    } catch (err: any) {
      triggerHaptic('error');
      setError(err.message || 'Unable to reset password.');
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  const handleDeviceCodeReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    setError(null);
    setSuccessMsg(null);

    if (!recoveryUsername.trim() || !deviceResetCodeInput.trim()) {
      setError('Enter your @username and the 10-minute reset code from your signed-in device.');
      return;
    }
    if (!resetPwdStatus.valid) {
      setError(resetPwdStatus.error || 'New password does not meet security requirements.');
      return;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    try {
      const res = await api.resetPasswordWithDeviceCode({
        username: recoveryUsername.trim(),
        resetCode: deviceResetCodeInput.trim(),
        newPassword,
      });
      triggerHaptic('success');
      setSuccessMsg(res.message || 'Password updated. Sign in with your new password.');
      setLoginUsername(recoveryUsername.trim());
      setDeviceResetCodeInput('');
      setNewPassword('');
      setPassword('');
      setMode('login');
    } catch (err: any) {
      triggerHaptic('error');
      setError(err?.message || 'Unable to reset password with device reset code.');
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  const handleClaimFirstRunAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    setError(null);
    setSuccessMsg(null);
    const pwdStatus = evaluatePasswordStrength(adminSetupPassword, '@THEBACKDOOR');
    if (!pwdStatus.valid) {
      setError(pwdStatus.error || 'Choose a stronger password.');
      return;
    }
    isSubmittingRef.current = true;
    setIsLoading(true);
    try {
      const res = await api.claimFirstRunAdmin(adminSetupPassword);
      triggerHaptic('success');
      setAdminSetupPassword('');
      setAdminNeedsSetup(false);
      setShowAdminSetupForm(false);
      setPendingProfile(res.profile);
      setIssuedRecoveryCodes(Array.isArray(res.recoveryCodes) ? res.recoveryCodes : []);
      setCopiedCodes(false);
      setSavedCodesConfirmed(false);
      setSuccessMsg('Initial @THEBACKDOOR Admin password set. Save these 10 single-use recovery codes now.');
      setMode('recoveryCodes');
    } catch (err: any) {
      triggerHaptic('error');
      setError(err?.message || 'Unable to complete initial Admin setup.');
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  const modalTitle =
    mode === 'login'
      ? 'Welcome Back'
      : mode === 'register'
      ? 'Create Account'
      : mode === 'recoveryCodes'
      ? 'Save Your Recovery Codes'
      : 'Recover Account Password';

  return (
    <GlassModal
      isOpen={isOpen}
      onClose={mode === 'recoveryCodes' && !savedCodesConfirmed ? () => {} : onClose}
      maxWidthClass="max-w-md"
      title={modalTitle}
      subtitle="Schoolbackdoor · Independent Student Social Platform"
    >
      <div className="p-4 md:p-5 space-y-3">
        <div className="flex flex-col items-center text-center">
          <div className="text-[#171613] dark:text-[#F5EFE3]">
            <SchoolbackdoorLogo variant="dark" size="md" />
          </div>
          <div className="font-serif font-bold text-base text-[#171613] dark:text-[#F5EFE3] mt-1">
            Schoolbackdoor
          </div>
          <p className="text-xs text-[#635B52] dark:text-[#A89F95]">
            {mode === 'login'
              ? 'Sign in with your @username and password'
              : mode === 'register'
              ? 'Pick a @username and strong password — no email or phone needed'
              : mode === 'recoveryCodes'
              ? 'Shown ONCE — required if you ever forget your password'
              : 'Reset your password with a recovery code or another signed-in device'}
          </p>
        </div>

        {mode !== 'recoveryCodes' && (
          <GlassTab
            items={[
              { id: 'login', label: 'Sign In', icon: <LogIn className="w-3.5 h-3.5" /> },
              { id: 'register', label: 'Create Account', icon: <UserPlus className="w-3.5 h-3.5" /> },
              { id: 'forgot', label: 'Recovery', icon: <KeyRound className="w-3.5 h-3.5" /> },
            ]}
            activeId={mode}
            onChange={(next) => {
              triggerHaptic('tap');
              setMode(next as 'login' | 'register' | 'forgot');
              setError(null);
              setSuccessMsg(null);
            }}
            className="w-full justify-center"
          />
        )}

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[#F6E2E6] dark:bg-[#4A2532]/70 border border-[#D98BA5]/60 dark:border-[#D98BA5]/45 text-[#171613] dark:text-[#F5EFE3] text-xs flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA] shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3 rounded-xl bg-[#E8DDCC]/75 dark:bg-[#23211C] border border-[#171613]/15 dark:border-white/15 text-[#171613] dark:text-[#F5EFE3] text-xs flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#171613] dark:text-[#D98BA5] shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
        )}

        {mode === 'login' && (
          <form onSubmit={handleLogin} className="space-y-3.5">
            <GlassInput
              label="@Username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={loginUsername}
              onChange={(e) => setLoginUsername(e.target.value)}
              placeholder="@username"
              leftIcon={<User className="w-4 h-4" />}
            />

            <GlassPasswordInput
              label="Password"
              labelRight={
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('tap');
                    setRecoveryUsername(loginUsername);
                    setMode('forgot');
                    setError(null);
                    setSuccessMsg(null);
                  }}
                  className="text-[11px] font-semibold text-[#171613] dark:text-[#F5EFE3] hover:text-[#9E4B68] dark:hover:text-[#E5A4BA] transition-colors cursor-pointer"
                >
                  Forgot Password?
                </button>
              }
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              visible={showPassword}
              onVisibleChange={setShowPassword}
              showStrengthFeedback={false}
            />

            {needsMfa && (
              <GlassInput
                label="Authenticator 6-Digit MFA Code"
                type="text"
                required
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                leftIcon={<KeyRound className="w-4 h-4" />}
                className="font-mono tracking-widest"
              />
            )}

            <label className="flex items-center gap-2.5 px-1 py-0.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={keepSignedIn}
                onChange={(e) => setKeepSignedIn(e.target.checked)}
                className="w-4 h-4 accent-[#D98BA5] shrink-0 cursor-pointer"
              />
              <span className="text-xs text-[#171613]/85 dark:text-[#F5EFE3]/85">
                Keep me signed in on this device
              </span>
            </label>

            <div className="text-[11px] text-[#635B52] dark:text-[#A89F95] bg-[#E8DDCC]/45 dark:bg-white/5 px-3.5 py-2.5 rounded-xl flex items-center gap-2 border border-transparent dark:border-white/8">
              <ShieldCheck className="w-3.5 h-3.5 text-[#9E4B68] dark:text-[#E5A4BA] shrink-0" />
              <span>Private by design: zero email, phone number, or external verification required.</span>
            </div>

            <GlassButton type="submit" variant="pink" size="lg" disabled={isLoading} className="w-full">
              {isLoading ? 'Signing in...' : 'Sign In'}
            </GlassButton>

            <div className="pt-1 flex items-center justify-center gap-1.5 text-xs text-[#635B52] dark:text-[#A89F95]">
              <span>New to Schoolbackdoor?</span>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('tap');
                  setMode('register');
                  setError(null);
                  setSuccessMsg(null);
                }}
                className="font-semibold text-[#9E4B68] dark:text-[#E5A4BA] hover:underline cursor-pointer"
              >
                Create Account
              </button>
            </div>

            {adminNeedsSetup && (
              <div className="pt-2 border-t border-[#171613]/10 dark:border-white/10">
                {!showAdminSetupForm ? (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('tap');
                      setShowAdminSetupForm(true);
                      setError(null);
                    }}
                    className="w-full py-2 px-3 rounded-xl glass-subtle border border-[#D98BA5]/45 text-[11px] font-semibold text-[#171613] dark:text-[#F5EFE3] hover:bg-[#F6E2E6]/60 dark:hover:bg-[#4A2532]/50 transition-colors cursor-pointer"
                  >
                    First-Run Setup: Claim @THEBACKDOOR Admin Password
                  </button>
                ) : (
                  <div className="p-3.5 rounded-xl glass-subtle border border-[#D98BA5]/55 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#171613] dark:text-[#F5EFE3]">
                        Set Initial @THEBACKDOOR Password
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAdminSetupForm(false)}
                        className="text-[11px] underline text-[#635B52] dark:text-[#A89F95] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                    <p className="text-[11px] text-[#635B52] dark:text-[#A89F95]">
                      Available once on a fresh installation with no <code className="font-mono">ADMIN_PASSWORD</code> set.
                    </p>
                    <GlassPasswordInput
                      label="New Admin Password"
                      autoComplete="new-password"
                      value={adminSetupPassword}
                      onChange={(e) => setAdminSetupPassword(e.target.value)}
                      placeholder="10+ chars: A-Z, a-z, 0-9, symbol"
                      visible={showAdminSetupPassword}
                      onVisibleChange={setShowAdminSetupPassword}
                      showStrengthFeedback
                      strengthUsername="@THEBACKDOOR"
                    />
                    <GlassButton
                      type="button"
                      variant="black"
                      size="sm"
                      disabled={isLoading}
                      onClick={handleClaimFirstRunAdmin}
                      className="w-full"
                    >
                      {isLoading ? 'Provisioning Admin...' : 'Set Admin Password & Generate Recovery Codes'}
                    </GlassButton>
                  </div>
                )}
              </div>
            )}
          </form>
        )}

        {mode === 'register' && (
          <form onSubmit={handleRegister} className="space-y-3">
            {/* Hidden honeypot field for automated bot filtering */}
            <div className="hidden" aria-hidden="true">
              <label htmlFor="sb-contact-site">Website</label>
              <input
                id="sb-contact-site"
                name="website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>

            <div>
              <GlassInput
                label="Unique @Username (3-25 chars)"
                type="text"
                autoComplete="username"
                required
                maxLength={25}
                value={username}
                onChange={handleUsernameChange}
                placeholder="@ade_student"
                leftIcon={<User className="w-4 h-4" />}
                className="font-mono"
              />
              {usernameCheck.status !== 'idle' && (
                <div
                  className={`mt-1.5 px-1 text-[11px] flex items-center gap-1.5 ${
                    usernameCheck.status === 'available'
                      ? 'text-[#171613] dark:text-[#E5A4BA] font-medium'
                      : usernameCheck.status === 'unavailable'
                      ? 'text-[#9E4B68] dark:text-[#E5A4BA] font-medium'
                      : 'text-[#635B52] dark:text-[#A89F95]'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      usernameCheck.status === 'available'
                        ? 'bg-[#171613] dark:bg-[#E5A4BA]'
                        : usernameCheck.status === 'unavailable'
                        ? 'bg-[#9E4B68]'
                        : 'bg-[#635B52]/50'
                    }`}
                  />
                  <span>
                    {usernameCheck.status === 'checking'
                      ? 'Checking availability...'
                      : usernameCheck.message}
                  </span>
                </div>
              )}
            </div>

            <GlassPasswordInput
              label="Strong Password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="10+ chars: A-Z, a-z, 0-9, symbol"
              visible={showPassword}
              onVisibleChange={setShowPassword}
              showStrengthFeedback
              strengthUsername={username}
            />

            <label className="flex items-start gap-2.5 p-3 rounded-xl glass-subtle border border-[#171613]/10 dark:border-white/10 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={acceptTerms}
                onChange={(e) => setAcceptTerms(e.target.checked)}
                required
                className="mt-0.5 w-4 h-4 accent-[#D98BA5] shrink-0 cursor-pointer"
              />
              <span className="text-[11px] text-[#171613]/85 dark:text-[#F5EFE3]/85 leading-relaxed">
                I confirm I am at least <strong>17+ / 18+</strong> years old and agree to the{' '}
                <a
                  href="/terms"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline text-[#9E4B68] dark:text-[#E5A4BA]"
                >
                  Terms &amp; Community Guidelines
                </a>{' '}
                and{' '}
                <a
                  href="/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline text-[#9E4B68] dark:text-[#E5A4BA]"
                >
                  Privacy Policy
                </a>{' '}
                (zero tolerance for harassment, doxxing, or abusive content).
              </span>
            </label>

            <GlassButton
              type="submit"
              variant="pink"
              size="lg"
              disabled={isLoading || !acceptTerms}
              className="w-full mt-1"
            >
              {isLoading ? 'Securing & Creating Account...' : 'Create Free Account'}
            </GlassButton>
          </form>
        )}

        {mode === 'recoveryCodes' && (
          <div className="space-y-3.5">
            <div className="p-3 rounded-xl bg-[#F6E2E6]/75 dark:bg-[#4A2532]/55 border border-[#D98BA5]/60 text-[11px] text-[#171613] dark:text-[#F5EFE3] leading-relaxed flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-[#9E4B68] dark:text-[#E5A4BA] shrink-0 mt-0.5" />
              <span>
                These <strong>10 single-use recovery codes</strong> are shown <strong>only once</strong>. Each code can reset your password once. Keep them offline or in a password manager.
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 p-3 rounded-2xl glass-subtle border border-[#171613]/10 dark:border-white/10 font-mono text-xs">
              {issuedRecoveryCodes.map((code, idx) => (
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

            <div className="grid grid-cols-2 gap-2">
              <GlassButton type="button" variant="glass" size="sm" onClick={handleCopyRecoveryCodes}>
                {copiedCodes ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedCodes ? 'Copied All' : 'Copy Codes'}</span>
              </GlassButton>
              <GlassButton
                type="button"
                variant="black"
                size="sm"
                onClick={() => {
                  downloadRecoveryCodesTxt(pendingProfile?.handle || username, issuedRecoveryCodes);
                  triggerHaptic('success');
                }}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download .txt</span>
              </GlassButton>
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-xl glass-subtle border border-[#171613]/10 dark:border-white/10 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={savedCodesConfirmed}
                onChange={(e) => setSavedCodesConfirmed(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#D98BA5] shrink-0 cursor-pointer"
              />
              <span className="text-[11px] text-[#171613]/85 dark:text-[#F5EFE3]/85 leading-relaxed">
                I&apos;ve saved these 10 single-use recovery codes safely and understand they will not be displayed again.
              </span>
            </label>

            <GlassButton
              type="button"
              variant="pink"
              size="lg"
              disabled={!savedCodesConfirmed}
              onClick={handleFinishRecoveryCodes}
              className="w-full"
            >
              Continue to Schoolbackdoor
            </GlassButton>
          </div>
        )}

        {mode === 'forgot' && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl glass-subtle border border-[#171613]/10 dark:border-white/10">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('tap');
                  setRecoveryMethod('code');
                  setError(null);
                  setSuccessMsg(null);
                }}
                className={`px-3 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                  recoveryMethod === 'code'
                    ? 'bg-[#D98BA5] text-[#171613] shadow-xs'
                    : 'text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3]'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Recovery Code</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('tap');
                  setRecoveryMethod('deviceCode');
                  setError(null);
                  setSuccessMsg(null);
                }}
                className={`px-3 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                  recoveryMethod === 'deviceCode'
                    ? 'bg-[#D98BA5] text-[#171613] shadow-xs'
                    : 'text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3]'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>Signed-In Device</span>
              </button>
            </div>

            {recoveryMethod === 'code' ? (
              <form onSubmit={handleRecoveryReset} className="space-y-3">
                <p className="text-xs text-[#635B52] dark:text-[#A89F95] leading-relaxed">
                  Enter your <strong>@username</strong>, one unused <strong>single-use recovery code</strong>, and choose a new password.
                </p>

                <GlassInput
                  label="@Username"
                  type="text"
                  autoComplete="username"
                  required
                  value={recoveryUsername}
                  onChange={(e) => setRecoveryUsername(e.target.value)}
                  placeholder="@username"
                  leftIcon={<User className="w-4 h-4" />}
                  className="font-mono"
                />

                <GlassInput
                  label="Single-Use Recovery Code"
                  type="text"
                  required
                  maxLength={24}
                  value={recoveryCodeInput}
                  onChange={(e) => setRecoveryCodeInput(e.target.value.toUpperCase())}
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  leftIcon={<KeyRound className="w-4 h-4" />}
                  className="font-mono tracking-wider"
                />

                <GlassPasswordInput
                  label="New Strong Password"
                  autoComplete="new-password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="10+ chars: A-Z, a-z, 0-9, symbol"
                  visible={showNewPassword}
                  onVisibleChange={setShowNewPassword}
                  showStrengthFeedback
                  strengthUsername={recoveryUsername}
                />

                <GlassButton type="submit" variant="pink" size="lg" disabled={isLoading} className="w-full">
                  {isLoading ? 'Resetting Password...' : 'Reset Password'}
                </GlassButton>
              </form>
            ) : (
              <form onSubmit={handleDeviceCodeReset} className="space-y-3">
                <p className="text-xs text-[#635B52] dark:text-[#A89F95] leading-relaxed">
                  Still signed in on your phone or laptop? Open <strong>Settings → Security &amp; Devices</strong> there to create a <strong>10-minute reset code</strong>, then enter it here.
                </p>

                <GlassInput
                  label="@Username"
                  type="text"
                  autoComplete="username"
                  required
                  value={recoveryUsername}
                  onChange={(e) => setRecoveryUsername(e.target.value)}
                  placeholder="@username"
                  leftIcon={<User className="w-4 h-4" />}
                  className="font-mono"
                />

                <GlassInput
                  label="10-Minute Device Reset Code"
                  type="text"
                  required
                  maxLength={20}
                  value={deviceResetCodeInput}
                  onChange={(e) => setDeviceResetCodeInput(e.target.value.toUpperCase())}
                  placeholder="XXXX-XXXX-XXXX"
                  leftIcon={<Smartphone className="w-4 h-4" />}
                  className="font-mono tracking-wider"
                />

                <GlassPasswordInput
                  label="New Strong Password"
                  autoComplete="new-password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="10+ chars: A-Z, a-z, 0-9, symbol"
                  visible={showNewPassword}
                  onVisibleChange={setShowNewPassword}
                  showStrengthFeedback
                  strengthUsername={recoveryUsername}
                />

                <GlassButton type="submit" variant="pink" size="lg" disabled={isLoading} className="w-full">
                  {isLoading ? 'Resetting Password...' : 'Reset Password with Device Code'}
                </GlassButton>
              </form>
            )}

            <div className="p-3 rounded-xl glass-subtle border border-[#171613]/10 dark:border-white/10 text-[11px] text-[#635B52] dark:text-[#A89F95] leading-relaxed">
              <strong className="text-[#171613] dark:text-[#F5EFE3] block mb-0.5">
                No password, no signed-in device, and no unused recovery codes?
              </strong>
              Because Schoolbackdoor collects no email address or phone number, accounts without any remaining recovery method cannot be verified or recovered.
            </div>
          </div>
        )}
      </div>
    </GlassModal>
  );
};
