import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';

/**
 * ❖ Input — from the search fields and form fields in the designs:
 * #F8F8F8 fill for search, white for forms, 1px #E5E5E5 border, 8px radius.
 */
export type InputSize = 'sm' | 'md';
export type InputVariant = 'default' | 'search';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  /** Visible label. Required for accessibility; use `hideLabel` to keep it for screen readers only. */
  label: string;
  hideLabel?: boolean;
  /** Help text under the field. */
  hint?: string;
  /** Error message. Sets aria-invalid and replaces the hint. */
  error?: string;
  size?: InputSize;
  variant?: InputVariant;
  /** Icon inside the field on the left. Decorative. */
  leadingIcon?: ReactNode;
  /** Small element on the right, such as a "Ctrl K" hint. Decorative. */
  trailing?: ReactNode;
}

const sizes: Record<InputSize, string> = { sm: 'h-8 text-sm', md: 'h-9 text-base' };

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    hideLabel = false,
    hint,
    error,
    size = 'md',
    variant = 'default',
    leadingIcon,
    trailing,
    id,
    required,
    disabled,
    className,
    type,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const messageId = `${inputId}-message`;
  const message = error ?? hint;

  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={inputId} className={cn('text-sm font-medium text-ink-700', hideLabel && 'sr-only')}>
        {label}
        {required && (
          <span aria-hidden="true" className="text-danger-text">
            {' '}*
          </span>
        )}
      </label>
      <div
        className={cn(
          'flex items-center gap-2 rounded-md border px-3',
          'focus-within:ring focus-within:ring-offset-0',
          sizes[size],
          variant === 'search' ? 'bg-surface-subtle' : 'bg-surface',
          error ? 'border-danger' : 'border-line',
          disabled && 'cursor-not-allowed opacity-50',
        )}
      >
        {leadingIcon && (
          <span aria-hidden="true" className="inline-flex text-ink-500">
            {leadingIcon}
          </span>
        )}
        <input
          ref={ref}
          id={inputId}
          type={type ?? (variant === 'search' ? 'search' : 'text')}
          required={required}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={message ? messageId : undefined}
          aria-required={required || undefined}
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-ink outline-none placeholder:text-ink-placeholder disabled:cursor-not-allowed"
          {...rest}
        />
        {trailing && (
          <span aria-hidden="true" className="inline-flex shrink-0">
            {trailing}
          </span>
        )}
      </div>
      {message && (
        <p
          id={messageId}
          role={error ? 'alert' : undefined}
          className={cn('text-sm', error ? 'text-danger-text' : 'text-ink-500')}
        >
          {message}
        </p>
      )}
    </div>
  );
});
