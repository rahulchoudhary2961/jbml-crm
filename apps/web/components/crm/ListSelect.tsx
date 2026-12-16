'use client';

import { cn } from '@/components/ui/cn';
import { useListNames, type ListKey } from '@/lib/crm-lists';

/**
 * A dropdown over one of the company's lists (CRM-27). A record can hold a value the list no longer has
 * (it was removed, or came from an import), so the current value is always shown rather than silently dropped.
 */
export function ListSelect({
  list,
  value,
  onChange,
  empty,
  required,
  className,
  label,
}: {
  list: ListKey;
  value: string;
  onChange: (v: string) => void;
  /** Text for "no value"; omit it when a value is required. */
  empty?: string;
  required?: boolean;
  className?: string;
  label?: string;
}) {
  const names = useListNames(list);
  const extra = value && !names.some((n) => n.toLowerCase() === value.toLowerCase()) ? [value] : [];
  return (
    <select
      aria-label={label}
      required={required}
      className={cn('h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring', className)}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {empty !== undefined && <option value="">{empty}</option>}
      {required && !value && <option value="">Choose…</option>}
      {extra.map((n) => (
        <option key={`x-${n}`} value={n}>
          {n}
        </option>
      ))}
      {names.map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </select>
  );
}
