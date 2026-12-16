import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, Circle, Eye, EyeOff, Lock, ShieldCheck, X } from 'lucide-react';
import { triggerHaptic } from '../../utils/haptics';
import { evaluatePasswordStrength } from '../../utils/passwordStrength';

let openModalStackCount = 0;
let previousBodyOverflow = '';

interface GlassCardProps extends React.HTMLAttributes<HTMLDivElement> {
  tone?: 'subtle' | 'cream' | 'strong' | 'dark' | 'pink';
  padding?: 'none' | 'sm' | 'md' | 'lg';
}

export const GlassCard: React.FC<GlassCardProps> = ({
  tone = 'cream',
  padding = 'md',
  className = '',
  children,
  ...props
}) => {
  const toneClass =
    tone === 'subtle'
      ? 'glass-subtle text-[#171613] dark:text-[#F5EFE3]'
      : tone === 'strong'
      ? 'glass-strong text-[#171613] dark:text-[#F5EFE3]'
      : tone === 'dark'
      ? 'glass-dark text-[#F5EFE3]'
      : tone === 'pink'
      ? 'glass-pink-tint text-[#171613] dark:text-[#F5EFE3]'
      : 'glass-cream text-[#171613] dark:text-[#F5EFE3]';

  const padClass =
    padding === 'none'
      ? ''
      : padding === 'sm'
      ? 'p-3.5'
      : padding === 'lg'
      ? 'p-5 md:p-6'
      : 'p-4 md:p-5';

  return (
    <div className={`rounded-2xl transition-all duration-150 ${toneClass} ${padClass} ${className}`} {...props}>
      {children}
    </div>
  );
};

interface GlassButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'pink' | 'black' | 'glass' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export const GlassButton: React.FC<GlassButtonProps> = ({
  variant = 'pink',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  children,
  type = 'button',
  onClick,
  ...props
}) => {
  const variantClass =
    variant === 'pink'
      ? 'glass-pink text-[#171613] font-semibold hover:brightness-[1.03] active:scale-[0.985]'
      : variant === 'black'
      ? 'bg-[#171613] text-[#F5EFE3] dark:bg-[#F5EFE3] dark:text-[#171613] border border-[#FFFCF7]/18 dark:border-[#F5EFE3]/25 shadow-[0_8px_20px_-8px_rgba(23,22,19,0.45)] hover:bg-[#262420] dark:hover:bg-[#E8DDCC] active:scale-[0.985]'
      : variant === 'ghost'
      ? 'bg-transparent text-[#171613] dark:text-[#F5EFE3] hover:bg-[#171613]/6 dark:hover:bg-[#F5EFE3]/10 active:scale-[0.985]'
      : 'glass-cream text-[#171613] dark:text-[#F5EFE3] hover:bg-[#FFFCF7]/95 dark:hover:bg-[#23211C] active:scale-[0.985]';

  const sizeClass =
    size === 'sm'
      ? 'min-h-[36px] px-3.5 py-1.5 text-xs rounded-xl'
      : size === 'lg'
      ? 'min-h-[46px] px-5.5 py-2.5 text-sm rounded-xl'
      : 'min-h-[42px] px-4.5 py-2 text-xs md:text-sm rounded-xl';

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!disabled && !loading) {
      triggerHaptic('tap');
    }
    onClick?.(e);
  };

  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      onClick={handleClick}
      className={`inline-flex items-center justify-center gap-2 font-medium whitespace-nowrap transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${variantClass} ${sizeClass} ${className}`}
      {...props}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin shrink-0"
        />
      )}
      {children}
    </button>
  );
};

interface GlassInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  labelRight?: React.ReactNode;
  leftIcon?: React.ReactNode;
  rightSlot?: React.ReactNode;
  errorText?: string;
}

export const GlassInput: React.FC<GlassInputProps> = ({
  label,
  labelRight,
  leftIcon,
  rightSlot,
  errorText,
  className = '',
  id,
  ...props
}) => {
  const generatedId = useId();
  const inputId = id || (label ? `sb-input-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${generatedId}` : undefined);
  return (
    <div className="w-full">
      {(label || labelRight) && (
        <div className="flex items-center justify-between gap-2 mb-1.5">
          {label ? (
            <label
              htmlFor={inputId}
              className="block text-[11px] font-semibold tracking-wide text-[#635B52] dark:text-[#A89F95] uppercase"
            >
              {label}
            </label>
          ) : (
            <span />
          )}
          {labelRight}
        </div>
      )}
      <div className="relative flex items-center">
        {leftIcon && (
          <span className="absolute left-3.5 text-[#635B52] dark:text-[#A89F95] pointer-events-none flex items-center">
            {leftIcon}
          </span>
        )}
        <input
          id={inputId}
          className={`w-full min-h-[42px] glass-input rounded-xl py-2.5 text-xs md:text-sm text-[#171613] dark:text-[#F5EFE3] placeholder:text-[#635B52]/85 dark:placeholder:text-[#A89F95]/70 ${
            leftIcon ? 'pl-10' : 'pl-3.5'
          } ${rightSlot ? 'pr-11' : 'pr-3.5'} ${className}`}
          {...props}
        />
        {rightSlot && (
          <div className="absolute right-2 flex items-center">{rightSlot}</div>
        )}
      </div>
      {errorText && (
        <p className="mt-1 text-[11px] font-medium text-[#171613] dark:text-[#F5EFE3] bg-[#F6E2E6] dark:bg-[#D98BA5]/20 border border-[#D98BA5]/45 px-2.5 py-1 rounded-lg">
          {errorText}
        </p>
      )}
    </div>
  );
};

interface GlassPasswordInputProps extends Omit<GlassInputProps, 'type' | 'rightSlot'> {
  value: string;
  showStrengthFeedback?: boolean;
  strengthUsername?: string;
  showFeedbackWhenFocused?: boolean;
  visible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
}

export const GlassPasswordInput: React.FC<GlassPasswordInputProps> = ({
  value,
  showStrengthFeedback = false,
  strengthUsername,
  showFeedbackWhenFocused = true,
  visible: controlledVisible,
  onVisibleChange,
  leftIcon,
  onFocus,
  onBlur,
  'aria-describedby': ariaDescribedBy,
  ...props
}) => {
  const [internalVisible, setInternalVisible] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const feedbackId = useId();

  const isVisible = controlledVisible !== undefined ? controlledVisible : internalVisible;
  const toggleVisible = () => {
    triggerHaptic('tap');
    const next = !isVisible;
    if (onVisibleChange) {
      onVisibleChange(next);
    } else {
      setInternalVisible(next);
    }
  };

  const status = showStrengthFeedback ? evaluatePasswordStrength(value, strengthUsername) : null;
  const shouldShowFeedback =
    Boolean(showStrengthFeedback && status) && (value.length > 0 || (showFeedbackWhenFocused && isFocused));

  const barColorClass =
    !status || status.length < status.minLength
      ? 'bg-[#9E4B68] dark:bg-[#E5A4BA]'
      : status.score === 1
      ? 'bg-[#9E4B68] dark:bg-[#E5A4BA]'
      : status.score === 2
      ? 'bg-[#B45309] dark:bg-[#F59E0B]'
      : status.score === 3
      ? 'bg-[#2D6A4F] dark:bg-[#34D399]'
      : 'bg-[#1B5E3A] dark:bg-[#6EE7B7]';

  const statusTextClass =
    !status || status.length === 0
      ? 'text-[#635B52] dark:text-[#A89F95]'
      : status.length < status.minLength || status.score === 1
      ? 'text-[#9E4B68] dark:text-[#E5A4BA]'
      : status.score === 2
      ? 'text-[#9A4708] dark:text-[#FBBF24]'
      : 'text-[#1B5E3A] dark:text-[#6EE7B7]';

  const describedBy = [ariaDescribedBy, shouldShowFeedback ? feedbackId : undefined]
    .filter(Boolean)
    .join(' ') || undefined;

  return (
    <div className="w-full">
      <GlassInput
        type={isVisible ? 'text' : 'password'}
        value={value}
        leftIcon={leftIcon === undefined ? <Lock className="w-4 h-4" /> : leftIcon}
        aria-describedby={describedBy}
        onFocus={(e) => {
          setIsFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setIsFocused(false);
          onBlur?.(e);
        }}
        rightSlot={
          <button
            type="button"
            onClick={toggleVisible}
            aria-label={isVisible ? 'Hide password' : 'Show password'}
            aria-pressed={isVisible}
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3] transition-colors cursor-pointer"
          >
            {isVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        }
        {...props}
      />

      {shouldShowFeedback && status && (
        <div
          id={feedbackId}
          aria-live="polite"
          className="mt-2 p-2.5 rounded-xl glass-subtle border border-[#171613]/10 dark:border-white/10 space-y-2 transition-all duration-150"
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className={`flex items-center gap-1.5 font-semibold min-w-0 ${statusTextClass}`}>
              {status.length === 0 ? (
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : status.valid ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">
                {status.length === 0
                  ? `Minimum ${status.minLength} characters required`
                  : status.length < status.minLength
                  ? `Too short — add ${status.remainingChars} more char${status.remainingChars === 1 ? '' : 's'}`
                  : status.warning
                  ? `${status.strengthLabel} — fix warning`
                  : status.valid
                  ? `${status.strengthLabel} — meets ${status.minLength}+ char rule`
                  : `${status.strengthLabel} — add missing rules`}
              </span>
            </div>

            <span
              className={`font-mono text-[11px] tabular-nums shrink-0 inline-flex items-center gap-1 ${
                status.length >= status.minLength && status.length <= status.maxLength
                  ? 'text-[#1B5E3A] dark:text-[#6EE7B7] font-semibold'
                  : 'text-[#635B52] dark:text-[#A89F95]'
              }`}
            >
              {status.length >= status.minLength && status.length <= status.maxLength && (
                <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
              )}
              <span>
                {status.length}/{status.minLength} min
              </span>
            </span>
          </div>

          <div
            className="grid grid-cols-4 gap-1.5 h-1.5"
            role="progressbar"
            aria-label="Password strength"
            aria-valuemin={0}
            aria-valuemax={4}
            aria-valuenow={status.score}
          >
            {[0, 1, 2, 3].map((segmentIdx) => {
              if (segmentIdx === 0 && status.length > 0 && status.length < status.minLength) {
                const pct = Math.max(12, Math.round(status.minLengthProgress * 100));
                return (
                  <div
                    key={segmentIdx}
                    className="h-full rounded-full bg-[#171613]/10 dark:bg-white/12 overflow-hidden"
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-150 ${barColorClass}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                );
              }
              const active = status.length >= status.minLength && status.score >= segmentIdx + 1;
              return (
                <div
                  key={segmentIdx}
                  className={`h-full rounded-full transition-colors duration-150 ${
                    active ? barColorClass : 'bg-[#171613]/10 dark:bg-white/12'
                  }`}
                />
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-x-2.5 gap-y-1">
            {status.checks.map((item) => (
              <div
                key={item.id}
                className={`text-[11px] flex items-center gap-1.5 ${
                  item.met
                    ? 'text-[#171613] dark:text-[#F5EFE3] font-medium'
                    : 'text-[#635B52] dark:text-[#A89F95]'
                }`}
              >
                {item.met ? (
                  <Check className="w-3.5 h-3.5 text-[#1B5E3A] dark:text-[#6EE7B7] shrink-0" aria-hidden="true" />
                ) : (
                  <Circle className="w-3 h-3 text-[#635B52]/65 dark:text-[#A89F95]/65 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{item.label}</span>
                {item.id === 'minLength' && !item.met && (
                  <span className="font-mono text-[10px] tabular-nums text-[#9E4B68] dark:text-[#E5A4BA] shrink-0">
                    ({item.detail})
                  </span>
                )}
              </div>
            ))}
          </div>

          {status.warning && (
            <div className="pt-0.5 flex items-start gap-1.5 text-[11px] font-medium text-[#9E4B68] dark:text-[#E5A4BA]">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{status.warning}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface GlassTabItem<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  icon?: React.ReactNode;
}

interface GlassTabProps<T extends string = string> {
  items: GlassTabItem<T>[];
  activeId: T;
  onChange: (id: T) => void;
  variant?: 'cream' | 'dark' | 'pink';
  className?: string;
}

export function GlassTab<T extends string = string>({
  items,
  activeId,
  onChange,
  variant = 'cream',
  className = '',
}: GlassTabProps<T>) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (items.length === 0) return;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % items.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    triggerHaptic('tap');
    onChange(items[nextIdx].id);
    tabRefs.current[nextIdx]?.focus();
  };

  return (
    <div
      role="tablist"
      className={`inline-flex flex-wrap max-w-full items-center gap-1 p-1 rounded-xl ${
        variant === 'dark' ? 'bg-[#171613] text-[#F5EFE3]' : 'glass-subtle'
      } ${className}`}
    >
      {items.map((item, idx) => {
        const active = item.id === activeId;
        return (
          <button
            key={item.id}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            type="button"
            onKeyDown={(e) => handleKeyDown(e, idx)}
            onClick={() => {
              triggerHaptic('tap');
              onChange(item.id);
            }}
            className={`inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all cursor-pointer ${
              active
                ? variant === 'pink'
                  ? 'glass-pink text-[#171613] font-semibold'
                  : variant === 'dark'
                  ? 'glass-pink text-[#171613] font-semibold'
                  : 'bg-[#171613] text-[#F5EFE3] dark:bg-[#F5EFE3] dark:text-[#171613] font-semibold shadow-xs'
                : variant === 'dark'
                ? 'text-[#F5EFE3]/80 hover:text-[#F5EFE3]'
                : 'text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3] hover:bg-[#FFFCF7]/70 dark:hover:bg-[#F5EFE3]/8'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.count !== undefined && (
              <span
                className={`text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded-md ${
                  active
                    ? variant === 'pink'
                      ? 'bg-[#171613] text-[#F5EFE3]'
                      : 'bg-[#D98BA5] text-[#171613]'
                    : 'bg-[#E8DDCC] dark:bg-[#2A2722] text-[#171613] dark:text-[#F5EFE3]'
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

interface GlassNavigationProps {
  className?: string;
  children: React.ReactNode;
}

export const GlassNavigation: React.FC<GlassNavigationProps> = ({ className = '', children }) => (
  <nav
    aria-label="Mobile Navigation"
    className={`glass-strong rounded-2xl px-2 py-1.5 flex items-center justify-around ${className}`}
  >
    {children}
  </nav>
);

interface GlassSidebarProps {
  className?: string;
  children: React.ReactNode;
}

export const GlassSidebar: React.FC<GlassSidebarProps> = ({ className = '', children }) => (
  <aside
    className={`bg-[#171613] text-[#F5EFE3] border-r border-[#F5EFE3]/10 shadow-[8px_0_32px_-14px_rgba(23,22,19,0.48)] relative overflow-hidden ${className}`}
  >
    <div
      className="pointer-events-none absolute -top-24 -right-24 w-56 h-56 rounded-full bg-[#D98BA5]/12 blur-3xl"
      aria-hidden="true"
    />
    <div
      className="pointer-events-none absolute inset-y-0 right-0 w-px bg-gradient-to-b from-[#FFFCF7]/25 via-[#D98BA5]/25 to-transparent"
      aria-hidden="true"
    />
    {children}
  </aside>
);

interface GlassModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
  headerRight?: React.ReactNode;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export const GlassModal: React.FC<GlassModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  maxWidthClass = 'max-w-lg',
  headerRight,
  children,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const handleDismiss = () => {
    triggerHaptic('close');
    onClose();
  };

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    if (openModalStackCount === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    openModalStackCount += 1;

    const focusTimer = window.requestAnimationFrame(() => {
      const container = dialogRef.current;
      if (!container) return;
      if (!container.contains(document.activeElement)) {
        const focusables = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
        if (focusables.length > 0) {
          focusables[0].focus();
        } else {
          container.focus();
        }
      }
    });

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        triggerHaptic('close');
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        const container = dialogRef.current;
        if (!container) return;
        const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null || el === document.activeElement
        );
        if (focusables.length === 0) {
          e.preventDefault();
          container.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !container.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !container.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      window.removeEventListener('keydown', handleKey);
      openModalStackCount = Math.max(0, openModalStackCount - 1);
      if (openModalStackCount === 0) {
        document.body.style.overflow = previousBodyOverflow;
      }
      if (previousFocusRef.current && document.contains(previousFocusRef.current)) {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          handleDismiss();
        }
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#171613]/55 dark:bg-black/72 backdrop-blur-sm animate-sb-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
      aria-label={!title ? 'Dialog' : undefined}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`glass-strong w-full ${maxWidthClass} rounded-t-2xl sm:rounded-2xl overflow-hidden flex flex-col max-h-[92dvh] sm:max-h-[90dvh] pb-[env(safe-area-inset-bottom)] sm:pb-0 animate-sb-sheet focus:outline-none`}
      >
        {(title || headerRight) && (
          <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#171613]/10 dark:border-[#F5EFE3]/10 flex items-center justify-between gap-2.5 bg-[#FFFCF7]/70 dark:bg-[#181714]/88 shrink-0">
            <div className="min-w-0">
              {title && (
                <h2 id={titleId} className="font-serif font-bold text-base sm:text-lg text-[#171613] dark:text-[#F5EFE3] truncate">
                  {title}
                </h2>
              )}
              {subtitle && (
                <p className="text-[11px] text-[#635B52] dark:text-[#A89F95] truncate mt-0.5">{subtitle}</p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {headerRight}
              <button
                type="button"
                onClick={handleDismiss}
                aria-label="Close dialog"
                className="w-10 h-10 rounded-xl flex items-center justify-center bg-[#E8DDCC]/70 dark:bg-[#2A2722] text-[#171613] dark:text-[#F5EFE3] hover:bg-[#D98BA5]/30 dark:hover:bg-[#D98BA5]/25 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
        <div className="overflow-y-auto overscroll-contain flex-1 min-h-0">{children}</div>
      </div>
    </div>
  );
};

interface GlassNotificationProps {
  message: string | null;
  tone?: 'default' | 'success' | 'error';
  onDismiss?: () => void;
}

export const GlassNotification: React.FC<GlassNotificationProps> = ({
  message,
  tone = 'default',
  onDismiss,
}) => {
  if (!message) return null;
  const isError = tone === 'error';
  const isSuccess = tone === 'success';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live="polite"
      className={`fixed bottom-24 md:bottom-6 right-4 md:right-6 left-4 sm:left-auto z-50 max-w-sm px-4 py-3 rounded-xl text-xs font-medium flex items-center gap-2.5 animate-sb-in ${
        isError
          ? 'bg-[#3D1C26] text-[#FFFCF7] border border-[#D98BA5]/55 shadow-xl'
          : 'glass-dark text-[#F5EFE3]'
      }`}
    >
      {isError ? (
        <AlertCircle className="w-4 h-4 text-[#F3B6C9] shrink-0" />
      ) : isSuccess ? (
        <CheckCircle2 className="w-4 h-4 text-[#D98BA5] shrink-0" />
      ) : (
        <span className="w-2 h-2 rounded-full bg-[#D98BA5] shrink-0" />
      )}
      <span className="leading-snug flex-1">{message}</span>
      {onDismiss && (
        <button
          type="button"
          onClick={() => {
            triggerHaptic('close');
            onDismiss();
          }}
          aria-label="Dismiss notification"
          className="text-[#F5EFE3]/75 hover:text-[#F5EFE3] p-1 rounded-lg cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
};
