'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/components/ui/cn';
import type { ExportFormat } from '@/lib/csv';

const CHOICES: { format: ExportFormat; label: string; hint: string }[] = [
  { format: 'xlsx', label: 'Excel (.xlsx)', hint: 'Dates and amounts ready to sort and add up' },
  { format: 'csv', label: 'CSV (.csv)', hint: 'For other programs' },
];

/** The Export button of a list (CRM-34): an Excel or a CSV file. `onExport` makes the file and shows its own errors; the button waits for it. */
export function ExportMenu({ onExport, disabled, className }: { onExport: (format: ExportFormat) => Promise<unknown>; disabled?: boolean; className?: string }) {
  const box = useRef<HTMLDetailsElement>(null);
  const [busy, setBusy] = useState(false);
  const off = disabled || busy;
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (box.current?.open && !box.current.contains(e.target as Node)) box.current.open = false;
    };
    document.addEventListener('click', h);
    return () => document.removeEventListener('click', h);
  }, []);
  const close = (focus: boolean) => {
    if (!box.current) return;
    box.current.open = false;
    if (focus) box.current.querySelector('summary')?.focus();
  };
  return (
    <details
      ref={box}
      className={cn('relative', className)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && box.current?.open) close(true);
      }}
    >
      <summary
        aria-disabled={off || undefined}
        aria-busy={busy || undefined}
        onClick={(e) => {
          if (off) e.preventDefault();
        }}
        className={cn(
          'inline-flex h-9 list-none items-center gap-2 whitespace-nowrap rounded-md border border-line bg-surface px-3 text-base font-medium text-ink transition-colors',
          off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-surface-subtle active:bg-surface-muted',
        )}
      >
        {busy ? 'Making the file…' : 'Export'}
        <span aria-hidden className="text-ink-500">
          ▾
        </span>
      </summary>
      <ul className="absolute left-0 z-20 mt-1 w-64 rounded-md border border-line bg-surface p-1 shadow-md md:left-auto md:right-0">
        {CHOICES.map((c) => (
          <li key={c.format}>
            <button
              type="button"
              className="block w-full rounded px-2 py-2 text-left text-base hover:bg-surface-subtle"
              onClick={() => {
                close(true);
                if (off) return;
                setBusy(true);
                void onExport(c.format).finally(() => setBusy(false));
              }}
            >
              {c.label}
              <span className="block text-sm text-ink-500">{c.hint}</span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
