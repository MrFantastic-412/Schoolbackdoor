import React, { useEffect, useSyncExternalStore } from 'react';
import {
  AlertCircle,
  Loader2,
  RefreshCw,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { GlassButton, GlassCard } from '../components/glass';
import { identityMachine } from './stateMachine';

interface IdentityGateProps {
  children: React.ReactNode;
}

export function IdentityGate({ children }: IdentityGateProps) {
  const snapshot = useSyncExternalStore(
    identityMachine.subscribe,
    identityMachine.getSnapshot,
    identityMachine.getSnapshot
  );

  useEffect(() => {
    identityMachine.start();
  }, []);

  if (snapshot.status === 'authenticated') {
    return <>{children}</>;
  }

  return (
    <div className="min-h-dvh sb-liquid-canvas text-[#171613] dark:text-[#F5EFE3] flex items-center justify-center p-4 antialiased">
      <GlassCard tone="cream" padding="lg" className="w-full max-w-md text-center">
        <div className="w-12 h-12 rounded-2xl bg-[#171613] text-[#F5EFE3] dark:bg-[#F5EFE3] dark:text-[#171613] mx-auto mb-4 flex items-center justify-center">
          <ShieldCheck className="w-6 h-6" aria-hidden="true" />
        </div>
        <h1 className="font-serif text-2xl font-bold">Schoolbackdoor</h1>

        {(snapshot.status === 'booting' ||
          snapshot.status === 'firstLaunch' ||
          snapshot.status === 'needsRestore') && (
          <div className="mt-5 space-y-3" role="status" aria-live="polite">
            <Loader2 className="w-6 h-6 mx-auto animate-spin text-[#D98BA5]" aria-hidden="true" />
            <p className="text-sm text-[#635B52] dark:text-[#A89F95]">
              Opening Schoolbackdoor…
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
              {snapshot.error || 'Unable to open Schoolbackdoor right now. Please try again.'}
            </p>
            <GlassButton variant="pink" onClick={() => identityMachine.retry()} className="w-full">
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              Try again
            </GlassButton>
          </div>
        )}
      </GlassCard>
    </div>
  );
}
