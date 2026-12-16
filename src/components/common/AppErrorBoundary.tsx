import React from 'react';
import { GlassButton, GlassCard } from '../glass';

interface AppErrorBoundaryState {
  hasError: boolean;
  message: string;
}

const CHUNK_RELOAD_STORAGE_KEY = 'sb_chunk_reload_ts';

function isRecoverableModuleError(error: unknown): boolean {
  const msg = String((error as Error)?.message || error || '');
  return (
    msg.includes('Invalid hook call') ||
    msg.includes("Cannot read properties of null (reading 'useState')") ||
    msg.includes("Cannot read properties of null (reading 'useEffect')") ||
    msg.includes("Cannot read properties of null (reading 'useRef')") ||
    msg.includes("Cannot read properties of null (reading 'useContext')") ||
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed')
  );
}

export class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected application error.',
    };
  }

  componentDidCatch(error: Error) {
    if (typeof window === 'undefined') return;
    if (isRecoverableModuleError(error)) {
      try {
        const lastReload = Number(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) || '0');
        const now = Date.now();
        if (!lastReload || now - lastReload > 15_000) {
          sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
          window.location.reload();
        }
      } catch {
        // Ignore storage restrictions and fall back to manual reload UI
      }
    }
  }

  private handleReload = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh w-full sb-liquid-canvas flex items-center justify-center p-4 text-[#171613] dark:text-[#F5EFE3]">
          <GlassCard className="max-w-md w-full p-6 text-center space-y-4">
            <h2 className="font-serif text-xl font-bold">Page needs a quick refresh</h2>
            <p className="text-sm text-[#635B52] dark:text-[#A89F95]">
              A new version of the app loaded while this tab was open. Reload to sync modules cleanly.
            </p>
            <GlassButton variant="black" className="w-full" onClick={this.handleReload}>
              Reload App
            </GlassButton>
          </GlassCard>
        </div>
      );
    }
    return this.props.children;
  }
}
