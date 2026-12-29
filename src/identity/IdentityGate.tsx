import React, { useEffect, useState, useSyncExternalStore } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowRight,
  ChevronLeft,
  KeyRound,
  Loader2,
  LogIn,
  RefreshCw,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { GlassButton, GlassCard, GlassInput, GlassPasswordInput } from '../components/glass';
import { triggerHaptic } from '../utils/haptics';
import { identityMachine } from './stateMachine';

interface IdentityGateProps {
  children: React.ReactNode;
}

type AccountView = 'welcome' | 'options' | 'restore' | 'transfer' | 'legacy';

function ErrorBanner({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-xl border border-[#D98BA5]/45 bg-[#F6E2E6] px-3 py-2.5 text-left text-xs text-[#171613] dark:bg-[#D98BA5]/20 dark:text-[#F5EFE3]"
    >
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9E4B68] dark:text-[#E5A4BA]" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

function AccountOption({
  icon,
  title,
  description,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={() => {
        triggerHaptic('tap');
        onClick();
      }}
      className="flex w-full cursor-pointer items-start gap-3 rounded-xl glass-cream p-3.5 text-left transition-all duration-150 hover:bg-[#FFFCF7]/95 active:scale-[0.985] dark:hover:bg-[#23211C]"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#171613]/6 text-[#171613] dark:bg-[#F5EFE3]/10 dark:text-[#F5EFE3]">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-[#171613] dark:text-[#F5EFE3]">{title}</span>
        <span className="mt-0.5 block text-xs text-[#635B52] dark:text-[#A89F95]">{description}</span>
      </span>
    </button>
  );
}

export function IdentityGate({ children }: IdentityGateProps) {
  const snapshot = useSyncExternalStore(
    identityMachine.subscribe,
    identityMachine.getSnapshot,
    identityMachine.getSnapshot
  );
  const [view, setView] = useState<AccountView>('welcome');
  const [handle, setHandle] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [transferCode, setTransferCode] = useState('');
  const [legacyIdentifier, setLegacyIdentifier] = useState('');
  const [legacyPassword, setLegacyPassword] = useState('');

  useEffect(() => {
    identityMachine.start();
  }, []);

  useEffect(() => {
    if (snapshot.status === 'needsRestore') {
      setView('restore');
      if (snapshot.user?.handle) {
        setHandle((prev) => prev || `@${snapshot.user!.handle.replace(/^@+/, '')}`);
      }
    }
  }, [snapshot.status, snapshot.user?.handle]);

  if (snapshot.status === 'authenticated') {
    return <>{children}</>;
  }

  const clearError = () => {
    if (snapshot.actionError) identityMachine.clearActionError();
  };

  const goTo = (next: AccountView) => {
    clearError();
    setView(next);
  };

  const isAccountScreen = snapshot.status === 'firstLaunch' || snapshot.status === 'needsRestore';
  const activeView: AccountView =
    snapshot.status === 'needsRestore' && view === 'welcome' ? 'restore' : view;
  const optionsBackTarget: AccountView = snapshot.status === 'needsRestore' ? 'restore' : 'welcome';

  const restoreEmpty = !handle.trim() || !recoveryCode.trim();
  const transferEmpty = !transferCode.trim();
  const legacyEmpty = !legacyIdentifier.trim() || !legacyPassword;
  const restoreEmptyHint =
    !handle.trim() && !recoveryCode.trim()
      ? 'Enter your handle and recovery code to continue.'
      : !handle.trim()
      ? 'Enter your handle to continue.'
      : 'Enter your recovery code to continue.';
  const legacyEmptyHint =
    !legacyIdentifier.trim() && !legacyPassword
      ? 'Enter your old username and password to continue.'
      : !legacyIdentifier.trim()
      ? 'Enter your old username or handle to continue.'
      : 'Enter your old password to continue.';

  const submitRestore = (event: React.FormEvent) => {
    event.preventDefault();
    void identityMachine.restoreWithCode(handle, recoveryCode);
  };

  const submitTransfer = (event: React.FormEvent) => {
    event.preventDefault();
    void identityMachine.completeTransferWithCode(transferCode);
  };

  const submitLegacy = (event: React.FormEvent) => {
    event.preventDefault();
    void identityMachine.claimLegacyWithPassword(legacyIdentifier, legacyPassword);
  };

  return (
    <div className="min-h-dvh sb-liquid-canvas text-[#171613] dark:text-[#F5EFE3] flex items-center justify-center p-4 antialiased">
      <GlassCard tone="cream" padding="lg" className="w-full max-w-md text-center">
        <div className="w-12 h-12 rounded-2xl bg-[#171613] text-[#F5EFE3] dark:bg-[#F5EFE3] dark:text-[#171613] mx-auto mb-4 flex items-center justify-center">
          <ShieldCheck className="w-6 h-6" aria-hidden="true" />
        </div>
        <h1 className="font-serif text-2xl font-bold">Schoolbackdoor</h1>

        {snapshot.status === 'booting' && (
          <div className="mt-5 space-y-3" role="status" aria-live="polite">
            <Loader2 className="w-6 h-6 mx-auto animate-spin text-[#D98BA5]" aria-hidden="true" />
            <p className="text-sm text-[#635B52] dark:text-[#A89F95]">
              Preparing your private session on this device…
            </p>
          </div>
        )}

        {snapshot.status === 'offline' && (
          <div className="mt-5 space-y-4">
            <WifiOff className="w-6 h-6 mx-auto text-[#635B52] dark:text-[#A89F95]" aria-hidden="true" />
            <p className="text-sm text-[#635B52] dark:text-[#A89F95]">
              {snapshot.error || "You're offline. Reconnect to continue."}
            </p>
            <GlassButton variant="pink" onClick={() => identityMachine.retry()} className="w-full">
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              Try again
            </GlassButton>
          </div>
        )}

        {snapshot.status === 'error' && (
          <div className="mt-5 space-y-4">
            <AlertCircle className="w-6 h-6 mx-auto text-[#D98BA5]" aria-hidden="true" />
            <p className="text-sm text-[#635B52] dark:text-[#A89F95]">
              {snapshot.error || 'Unable to start your session. Please try again.'}
            </p>
            <GlassButton variant="pink" onClick={() => identityMachine.retry()} className="w-full">
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              Try again
            </GlassButton>
          </div>
        )}

        {snapshot.status === 'firstLaunch' && activeView === 'welcome' && (
          <div className="mt-4 space-y-4">
            <p className="text-sm text-[#635B52] dark:text-[#A89F95]">
              Your account lives on this device. Start fresh, or bring back an account you already have.
            </p>
            <div className="space-y-2.5">
              <GlassButton
                variant="pink"
                size="lg"
                className="w-full"
                onClick={() => void identityMachine.continueAsNew()}
              >
                Continue
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </GlassButton>
              <GlassButton variant="black" size="lg" className="w-full" onClick={() => goTo('options')}>
                I already have an account
              </GlassButton>
            </div>
            <p className="text-[11px] leading-relaxed text-balance text-[#635B52] dark:text-[#A89F95]">
              Continue creates a new account. No email or phone number is needed.
            </p>
          </div>
        )}

        {isAccountScreen && activeView === 'options' && (
          <div className="mt-4 space-y-3 text-left">
            <div className="text-center">
              <h2 className="font-serif text-lg font-bold">Welcome back</h2>
              <p className="mt-1 text-sm text-[#635B52] dark:text-[#A89F95]">
                Choose how you want to get into your account.
              </p>
            </div>
            <div className="space-y-2">
              <AccountOption
                icon={<KeyRound className="w-4 h-4" aria-hidden="true" />}
                title="Restore with a recovery code"
                description="Use your handle and one saved recovery code."
                onClick={() => goTo('restore')}
              />
              <AccountOption
                icon={<ArrowLeftRight className="w-4 h-4" aria-hidden="true" />}
                title="Enter a transfer code"
                description="Use the 12-character code from your other device."
                onClick={() => goTo('transfer')}
              />
              <AccountOption
                icon={<LogIn className="w-4 h-4" aria-hidden="true" />}
                title="Sign in with an old username and password"
                description="Bring over an account from before the update."
                onClick={() => goTo('legacy')}
              />
            </div>
            <GlassButton
              variant="ghost"
              size="sm"
              className="w-full"
              onClick={() => goTo(optionsBackTarget)}
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              Back
            </GlassButton>
          </div>
        )}

        {isAccountScreen && activeView === 'restore' && (
          <form className="mt-4 space-y-3 text-left" onSubmit={submitRestore} noValidate>
            <div className="text-center">
              <h2 className="font-serif text-lg font-bold">Restore your account</h2>
              <p className="mt-1 text-sm text-[#635B52] dark:text-[#A89F95]">
                {snapshot.status === 'needsRestore'
                  ? snapshot.error || 'Enter your handle and one recovery code to link this device again.'
                  : 'Enter your handle and one saved recovery code to link this device.'}
              </p>
            </div>
            {snapshot.actionError && <ErrorBanner message={snapshot.actionError} />}
            <GlassInput
              label="Handle"
              placeholder="@yourhandle"
              autoComplete="username"
              value={handle}
              onChange={(event) => {
                setHandle(event.target.value);
                clearError();
              }}
              disabled={snapshot.isSubmitting}
              aria-invalid={snapshot.actionError ? true : undefined}
            />
            <GlassInput
              label="Recovery code"
              placeholder="XXXX-XXXX-XXXX-XXXX"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              value={recoveryCode}
              onChange={(event) => {
                setRecoveryCode(event.target.value);
                clearError();
              }}
              disabled={snapshot.isSubmitting}
              aria-invalid={snapshot.actionError ? true : undefined}
            />
            <GlassButton
              type="submit"
              variant="pink"
              className="w-full"
              loading={snapshot.isSubmitting}
              disabled={snapshot.isSubmitting || restoreEmpty}
              aria-describedby="restore-hint"
            >
              Restore my account
            </GlassButton>
            <p id="restore-hint" className="text-xs text-center text-[#635B52] dark:text-[#A89F95]">
              {restoreEmpty
                ? restoreEmptyHint
                : 'Each recovery code works once. If this one was already used, try another saved code.'}
            </p>
            <GlassButton
              type="button"
              variant="ghost"
              size="sm"
              className="w-full"
              disabled={snapshot.isSubmitting}
              onClick={() => goTo('options')}
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              {snapshot.status === 'needsRestore' ? 'Other ways to sign in' : 'Back'}
            </GlassButton>
          </form>
        )}

        {isAccountScreen && activeView === 'transfer' && (
          <form className="mt-4 space-y-3 text-left" onSubmit={submitTransfer} noValidate>
            <div className="text-center">
              <h2 className="font-serif text-lg font-bold">Enter a transfer code</h2>
              <p className="mt-1 text-sm text-[#635B52] dark:text-[#A89F95]">
                Type the code shown on your other device. Transfer codes last 10 minutes.
              </p>
            </div>
            {snapshot.actionError && <ErrorBanner message={snapshot.actionError} />}
            <GlassInput
              label="Transfer code"
              placeholder="XXXX-XXXX-XXXX"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              value={transferCode}
              onChange={(event) => {
                setTransferCode(event.target.value);
                clearError();
              }}
              disabled={snapshot.isSubmitting}
              aria-invalid={snapshot.actionError ? true : undefined}
            />
            <GlassButton
              type="submit"
              variant="pink"
              className="w-full"
              loading={snapshot.isSubmitting}
              disabled={snapshot.isSubmitting || transferEmpty}
              aria-describedby="transfer-hint"
            >
              Link this device
            </GlassButton>
            <p id="transfer-hint" className="text-xs text-center text-[#635B52] dark:text-[#A89F95]">
              {transferEmpty
                ? 'Enter the transfer code to continue.'
                : 'The code works once and expires after 10 minutes.'}
            </p>
            <GlassButton
              type="button"
              variant="ghost"
              size="sm"
              className="w-full"
              disabled={snapshot.isSubmitting}
              onClick={() => goTo('options')}
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              Back
            </GlassButton>
          </form>
        )}

        {isAccountScreen && activeView === 'legacy' && (
          <form className="mt-4 space-y-3 text-left" onSubmit={submitLegacy} noValidate>
            <div className="text-center">
              <h2 className="font-serif text-lg font-bold">Use your old username and password</h2>
              <p className="mt-1 text-sm text-[#635B52] dark:text-[#A89F95]">
                Sign in with the details you used before the update. This links your account to this device.
              </p>
            </div>
            {snapshot.actionError && <ErrorBanner message={snapshot.actionError} />}
            <GlassInput
              label="Username or handle"
              placeholder="@username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={legacyIdentifier}
              onChange={(event) => {
                setLegacyIdentifier(event.target.value);
                clearError();
              }}
              disabled={snapshot.isSubmitting}
              aria-invalid={snapshot.actionError ? true : undefined}
            />
            <GlassPasswordInput
              label="Password"
              placeholder="Your password"
              autoComplete="current-password"
              showStrengthFeedback={false}
              value={legacyPassword}
              onChange={(event) => {
                setLegacyPassword(event.target.value);
                clearError();
              }}
              disabled={snapshot.isSubmitting}
              aria-invalid={snapshot.actionError ? true : undefined}
            />
            <GlassButton
              type="submit"
              variant="pink"
              className="w-full"
              loading={snapshot.isSubmitting}
              disabled={snapshot.isSubmitting || legacyEmpty}
              aria-describedby="legacy-hint"
            >
              Sign in and link this device
            </GlassButton>
            <p id="legacy-hint" className="text-xs text-center text-[#635B52] dark:text-[#A89F95]">
              {legacyEmpty
                ? legacyEmptyHint
                : snapshot.actionError
                ? 'Use the same username or handle and password you had before the update.'
                : 'After this, this device can sign in on its own. Keep your recovery codes safe.'}
            </p>
            <GlassButton
              type="button"
              variant="ghost"
              size="sm"
              className="w-full"
              disabled={snapshot.isSubmitting}
              onClick={() => goTo('options')}
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              Back
            </GlassButton>
          </form>
        )}
      </GlassCard>
    </div>
  );
}
