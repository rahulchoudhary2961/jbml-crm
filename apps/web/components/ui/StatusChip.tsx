import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';

/**
 * ❖ Status_Chip — from the `.pill` styles (11px semibold, fully rounded).
 * Tones match the six pill colours in Figma plus amber for "Paused" and "Pinned".
 */
export type ChipTone = 'success' | 'warning' | 'danger' | 'info' | 'ai' | 'neutral' | 'amber';

/** Ready-made statuses from the designs, so callers don't pick colours by hand. */
export type KnownStatus =
  | 'Active'
  | 'Trial'
  | 'Past due'
  | 'Suspended'
  | 'Trial ended'
  | 'Paused'
  | 'Paid'
  | 'Sent'
  | 'Overdue'
  | 'Healthy'
  | 'Connected'
  | 'Needs attention';

export const statusTone: Record<KnownStatus, ChipTone> = {
  Active: 'success',
  Trial: 'info',
  'Past due': 'warning',
  Suspended: 'danger',
  'Trial ended': 'neutral',
  Paused: 'amber',
  Paid: 'success',
  Sent: 'info',
  Overdue: 'danger',
  Healthy: 'success',
  Connected: 'success',
  'Needs attention': 'danger',
};

const tones: Record<ChipTone, { chip: string; dot: string }> = {
  success: { chip: 'bg-success-subtle text-success-strong', dot: 'bg-success' },
  warning: { chip: 'bg-warning-subtle text-warning-strong', dot: 'bg-warning' },
  danger: { chip: 'bg-danger-subtle text-danger-strong', dot: 'bg-danger' },
  info: { chip: 'bg-info-subtle text-info-strong', dot: 'bg-info' },
  ai: { chip: 'bg-ai-subtle text-ai-text', dot: 'bg-ai' },
  neutral: { chip: 'bg-surface-muted text-ink-700', dot: 'bg-ink-400' },
  amber: { chip: 'bg-amber-100 text-amber-800', dot: 'bg-amber-800' },
};

interface BaseProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  /** Adds a small dot before the label. Colour is never the only signal: the label always shows. */
  dot?: boolean;
  /**
   * Context for screen readers, e.g. "Payment status". Read as "Payment status: Overdue".
   * Leave empty when a column header already gives the context.
   */
  srPrefix?: string;
}

/** Either pass a known status (tone is automatic) or a free label with an explicit tone. */
export type StatusChipProps =
  | (BaseProps & { status: KnownStatus; tone?: never; children?: never })
  | (BaseProps & { status?: never; tone: ChipTone; children: ReactNode });

export const StatusChip = forwardRef<HTMLSpanElement, StatusChipProps>(function StatusChip(
  { status, tone, children, dot = false, srPrefix, className, ...rest },
  ref,
) {
  const resolvedTone: ChipTone = status ? statusTone[status] : (tone as ChipTone);
  const label = status ?? children;
  const t = tones[resolvedTone];
  return (
    <span
      ref={ref}
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold leading-4',
        t.chip,
        className,
      )}
      {...rest}
    >
      {dot && <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', t.dot)} />}
      {srPrefix && <span className="sr-only">{srPrefix}: </span>}
      {label}
    </span>
  );
});
