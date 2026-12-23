import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';

/**
 * ❖ Button — from the `.btn` styles used on all 49 screens.
 * In Figma primary buttons are #171717 (ink), while the PRD calls #1D4ED8 primary.
 * Both are offered: `primary` (ink, as designed) and `brand` (blue). Remove one once decided.
 */
export type ButtonVariant = 'primary' | 'brand' | 'secondary' | 'danger' | 'ghost';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, sets aria-busy and blocks clicks. */
  loading?: boolean;
  /** Icon before the label. Decorative: hidden from screen readers. */
  leadingIcon?: ReactNode;
  /** Icon after the label. Decorative: hidden from screen readers. */
  trailingIcon?: ReactNode;
  /** Visible label. For icon-only buttons pass `aria-label` instead. */
  children?: ReactNode;
}

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-ink text-white border border-ink hover:bg-ink-800 active:bg-ink-700',
  brand: 'bg-primary text-white border border-primary hover:bg-info-strong active:bg-blue-900',
  secondary: 'bg-surface text-ink border border-line hover:bg-surface-subtle active:bg-surface-muted',
  danger: 'bg-danger-faint text-danger-text border border-danger-line hover:bg-danger-subtle active:bg-danger-line',
  ghost: 'bg-transparent text-ink border border-transparent hover:bg-surface-muted active:bg-surface-active',
};

// Figma uses 28px and 34px; snapped to the 4px grid (28px, 36px).
const sizes: Record<ButtonSize, string> = {
  sm: 'h-7 px-3 gap-1 text-sm rounded',
  md: 'h-9 px-3 gap-2 text-base rounded-md',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    leadingIcon,
    trailingIcon,
    disabled,
    type = 'button',
    className,
    children,
    ...rest
  },
  ref,
) {
  const isDisabled = disabled || loading;
  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-disabled={isDisabled || undefined}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center whitespace-nowrap font-medium transition-colors',
        'focus-visible:outline-none focus-visible:ring focus-visible:ring-offset-2',
        'disabled:cursor-not-allowed disabled:opacity-50',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner /> : leadingIcon && <span aria-hidden="true" className="inline-flex">{leadingIcon}</span>}
      {children}
      {trailingIcon && !loading && <span aria-hidden="true" className="inline-flex">{trailingIcon}</span>}
    </button>
  );
});

function Spinner() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 animate-spin" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
