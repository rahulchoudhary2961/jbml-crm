import { type HTMLAttributes } from 'react';
import { cn } from './cn';

/** ❖ Avatar — initials in a coloured circle. Decorative unless `label` is given. */
export type AvatarTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'ai' | 'amber' | 'pink' | 'teal' | 'indigo';
export type AvatarSize = 'sm' | 'md';

const tones: Record<AvatarTone, string> = {
  neutral: 'bg-surface-muted text-ink-500',
  info: 'bg-info-subtle text-info-strong',
  success: 'bg-success-subtle text-success-strong',
  warning: 'bg-warning-subtle text-warning-strong',
  danger: 'bg-danger-subtle text-danger-strong',
  ai: 'bg-ai-subtle text-ai-text',
  amber: 'bg-amber-100 text-amber-800',
  pink: 'bg-pink-100 text-pink-800',
  teal: 'bg-teal-100 text-teal-800',
  indigo: 'bg-indigo-100 text-indigo-800',
};

// Figma uses 22/26/30/34px; snapped to the 4px grid (24px and 32px).
const sizes: Record<AvatarSize, string> = { sm: 'h-6 w-6 text-2xs', md: 'h-8 w-8 text-xs' };

export interface AvatarProps extends HTMLAttributes<HTMLSpanElement> {
  initials: string;
  tone?: AvatarTone;
  size?: AvatarSize;
  /** Accessible name, e.g. "Priya Sharma". Without it the avatar is hidden from screen readers. */
  label?: string;
}

export function Avatar({ initials, tone = 'info', size = 'md', label, className, ...rest }: AvatarProps) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-semibold',
        tones[tone],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {initials}
    </span>
  );
}
