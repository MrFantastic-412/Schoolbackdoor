import React from 'react';
import { GlassButton, GlassCard } from '../glass';

export interface GuidedAction {
  label: string;
  onClick: () => void;
  variant?: 'pink' | 'black' | 'glass' | 'ghost';
  icon?: React.ReactNode;
}

export interface PromptStarterItem {
  id: string;
  label: string;
  preview: string;
  onSelect: () => void;
}

interface GuidedEmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  primaryAction?: GuidedAction;
  secondaryActions?: GuidedAction[];
  promptStarters?: PromptStarterItem[];
  footnote?: string;
  compact?: boolean;
}

export const GuidedEmptyState: React.FC<GuidedEmptyStateProps> = ({
  icon,
  title,
  description,
  primaryAction,
  secondaryActions = [],
  promptStarters = [],
  footnote,
  compact = false,
}) => {
  return (
    <GlassCard
      tone="cream"
      padding={compact ? 'md' : 'lg'}
      className={`border border-[#171613]/10 dark:border-[#F5EFE3]/12 flex flex-col ${
        compact ? 'gap-3.5 text-center items-center' : 'gap-5'
      }`}
    >
      <div className={`flex flex-col gap-2 ${compact ? 'items-center text-center' : 'items-start text-left'}`}>
        <div className="w-11 h-11 rounded-2xl bg-[#F6E2E6]/85 dark:bg-[#D98BA5]/20 border border-[#D98BA5]/40 text-[#9E4B68] dark:text-[#E5A4BA] flex items-center justify-center shrink-0">
          {icon}
        </div>
        <div className="space-y-1">
          <h2 className="font-serif text-lg sm:text-xl font-bold text-[#171613] dark:text-[#F5EFE3] leading-snug">
            {title}
          </h2>
          <p className="text-xs sm:text-sm text-[#635B52] dark:text-[#A89F95] leading-relaxed max-w-lg">
            {description}
          </p>
        </div>
      </div>

      {promptStarters.length > 0 && (
        <div className="flex flex-col gap-2">
          <span className="text-[11px] font-semibold text-[#635B52] dark:text-[#A89F95]">
            Tap a starter to draft in seconds
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {promptStarters.map((starter) => (
              <button
                key={starter.id}
                type="button"
                onClick={starter.onSelect}
                className="text-left p-3 min-h-[44px] rounded-xl glass-subtle border border-[#171613]/10 dark:border-[#F5EFE3]/10 hover:border-[#D98BA5]/70 hover:bg-[#FFFCF7]/95 dark:hover:bg-[#23211C] transition-colors cursor-pointer group"
              >
                <div className="text-xs font-semibold text-[#171613] dark:text-[#F5EFE3] group-hover:text-[#9E4B68] dark:group-hover:text-[#E5A4BA] transition-colors">
                  {starter.label}
                </div>
                <div className="text-[11px] text-[#635B52] dark:text-[#A89F95] truncate mt-0.5">
                  {starter.preview}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {(primaryAction || secondaryActions.length > 0) && (
        <div
          className={`flex flex-wrap items-center gap-2 ${
            compact ? 'justify-center' : 'justify-start pt-1 border-t border-[#171613]/8 dark:border-[#F5EFE3]/8'
          }`}
        >
          {primaryAction && (
            <GlassButton
              variant={primaryAction.variant || 'pink'}
              size="sm"
              onClick={primaryAction.onClick}
            >
              {primaryAction.icon}
              <span>{primaryAction.label}</span>
            </GlassButton>
          )}
          {secondaryActions.map((action) => (
            <GlassButton
              key={action.label}
              variant={action.variant || 'glass'}
              size="sm"
              onClick={action.onClick}
            >
              {action.icon}
              <span>{action.label}</span>
            </GlassButton>
          ))}
        </div>
      )}

      {footnote && (
        <p className="text-[11px] text-[#635B52] dark:text-[#A89F95]">{footnote}</p>
      )}
    </GlassCard>
  );
};
