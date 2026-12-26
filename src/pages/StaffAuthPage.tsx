import React, { useEffect, useState } from 'react';
import App from '../App';
import { AuthModal } from '../components/auth/AuthModal';
import { api } from '../api/client';
import { StudentProfile } from '../types';

type StaffAuthState = 'checking' | 'login' | 'authenticated';

function isStaffProfile(profile: StudentProfile | null | undefined): boolean {
  return profile?.role === 'admin' || profile?.role === 'moderator';
}

export function StaffAuthPage() {
  const [state, setState] = useState<StaffAuthState>('checking');

  useEffect(() => {
    let active = true;
    api
      .getProfile()
      .then((profile) => {
        if (!active) return;
        setState(isStaffProfile(profile) ? 'authenticated' : 'login');
      })
      .catch(() => {
        if (active) setState('login');
      });
    return () => {
      active = false;
    };
  }, []);

  const handleAuthSuccess = (profile: StudentProfile) => {
    if (!isStaffProfile(profile)) return;
    const targetTab = profile.role === 'admin' ? 'admin' : 'mod';
    window.history.replaceState(null, '', `/staff?tab=${targetTab}`);
    setState('authenticated');
  };

  const handleStaffLoggedOut = () => {
    api.clearToken();
    window.history.replaceState(null, '', '/staff');
    setState('login');
  };

  if (state === 'checking') {
    return (
      <div className="min-h-dvh sb-liquid-canvas text-[#171613] dark:text-[#F5EFE3] flex items-center justify-center px-4">
        <p className="text-sm text-[#635B52] dark:text-[#A89F95]">Checking staff session...</p>
      </div>
    );
  }

  if (state === 'login') {
    return (
      <div className="min-h-dvh sb-liquid-canvas text-[#171613] dark:text-[#F5EFE3]">
        <AuthModal
          isOpen
          onClose={() => window.location.replace('/')}
          onAuthSuccess={handleAuthSuccess}
          initialMode="login"
        />
      </div>
    );
  }

  return <App staffMode onStaffLoggedOut={handleStaffLoggedOut} />;
}
