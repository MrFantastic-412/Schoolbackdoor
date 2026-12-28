import React, { useState } from 'react';
import { Heart } from 'lucide-react';

interface LikeButtonProps {
  isLiked: boolean;
  count: number;
  onToggle: () => void;
  size?: 'xs' | 'sm' | 'md';
  variant?: 'pill' | 'compact' | 'minimal';
  className?: string;
}

export const LikeButton: React.FC<LikeButtonProps> = ({
  isLiked,
  count,
  onToggle,
  size = 'md',
  variant = 'pill',
  className = '',
}) => {
  const [pulse, setPulse] = useState<{ seq: number; dir: 'up' | 'down' } | null>(null);

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const nextDir: 'up' | 'down' = isLiked ? 'down' : 'up';
    setPulse((prev) => ({ seq: (prev?.seq || 0) + 1, dir: nextDir }));
    onToggle();
  };

  const iconSizeClass =
    size === 'xs' ? 'w-3 h-3' : size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4';

  const variantClasses =
    variant === 'minimal'
      ? `inline-flex items-center gap-1 px-2 py-0.5 rounded-lg cursor-pointer transition-colors ${
          isLiked
            ? 'text-[#9E4B68] dark:text-[#E5A4BA] font-semibold'
            : 'hover:text-[#171613] dark:hover:text-[#F5EFE3]'
        }`
      : variant === 'compact'
        ? `inline-flex items-center gap-1 px-2 py-1 rounded-lg font-mono transition-colors cursor-pointer ${
            isLiked
              ? 'bg-[#F6E2E6] dark:bg-[#D98BA5]/25 text-[#9E4B68] dark:text-[#E5A4BA] font-semibold'
              : 'hover:bg-[#E8DDCC]/55 dark:hover:bg-[#23211C] text-[#171613]/80 dark:text-[#F5EFE3]/80'
          }`
        : `flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            size === 'sm' ? 'min-h-[38px]' : 'min-h-[40px]'
          } ${
            isLiked
              ? 'bg-[#F6E2E6] dark:bg-[#D98BA5]/25 text-[#171613] dark:text-[#F5EFE3] font-semibold'
              : 'hover:text-[#171613] dark:hover:text-[#F5EFE3] hover:bg-[#E8DDCC]/50 dark:hover:bg-[#23211C]'
          }`;

  const heartColorClass =
    variant === 'compact'
      ? isLiked
        ? 'fill-[#9E4B68] text-[#9E4B68] dark:fill-[#E5A4BA] dark:text-[#E5A4BA]'
        : 'text-[#9E4B68] dark:text-[#E5A4BA]'
      : variant === 'minimal'
        ? isLiked
          ? 'fill-[#9E4B68] text-[#9E4B68] dark:fill-[#E5A4BA] dark:text-[#E5A4BA]'
          : ''
        : isLiked
          ? 'fill-[#D98BA5] stroke-[#D98BA5]'
          : '';

  const iconAnimClass =
    pulse?.dir === 'up'
      ? 'animate-like-pop'
      : pulse?.dir === 'down'
        ? 'animate-like-unpop'
        : '';

  const counterAnimClass =
    pulse?.dir === 'up'
      ? 'animate-counter-up'
      : pulse?.dir === 'down'
        ? 'animate-counter-down'
        : '';

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={isLiked}
      aria-label={isLiked ? 'Unlike post' : 'Like post'}
      className={`active:scale-[0.94] transition-transform duration-150 tabular-nums select-none ${variantClasses} ${className}`}
    >
      <span className="relative inline-flex items-center justify-center shrink-0">
        {pulse?.dir === 'up' && (
          <span
            key={`ring-${pulse.seq}`}
            aria-hidden="true"
            className="pointer-events-none absolute inset-[-3px] rounded-full border border-[#D98BA5] animate-like-ring"
          />
        )}
        <Heart
          key={pulse ? `icon-${pulse.seq}` : 'icon-idle'}
          className={`${iconSizeClass} shrink-0 transition-colors duration-150 ${heartColorClass} ${iconAnimClass}`}
        />
      </span>
      <span className="inline-flex items-center overflow-hidden leading-none py-0.5">
        <span
          key={pulse ? `count-${pulse.seq}-${count}` : `count-idle`}
          className={`inline-block font-mono ${counterAnimClass}`}
        >
          {count}
        </span>
      </span>
    </button>
  );
};
