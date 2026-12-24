'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { formatPhone } from '@/lib/format';

export interface CompanyChoice {
  id: string;
  name: string;
}

type Found = CompanyChoice & { gstin?: string | null; phone?: string | null; email?: string | null };

/**
 * Picks one company by typing, instead of a list of every company (a company can have any number). Searches by name, GSTIN, phone or email on the server
 * and shows the first few matches.
 */
export function CompanySelect({ value, onChange, className }: { value: CompanyChoice | null; onChange: (v: CompanyChoice | null) => void; className?: string }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Found[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      api<{ companies: Found[] }>(`/contacts/clients?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setResults(r.companies);
          setError('');
        })
        .catch((err) => setError(err instanceof Error ? err.message : 'Could not search'));
    }, 250);
    return () => clearTimeout(timer);
  }, [q, open]);

  if (value) {
    return (
      <span className={cn('flex h-9 items-center justify-between gap-2 rounded-md border border-line bg-surface px-3 text-base', className)}>
        {value.name}
        <button type="button" aria-label="Remove company" className="text-ink-500 hover:text-ink" onClick={() => onChange(null)}>
          ×
        </button>
      </span>
    );
  }
  return (
    <div className={cn('relative', className)}>
      <input
        aria-label="Find a company"
        placeholder="No company. Type a name, phone or GSTIN"
        className="h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring"
        value={q}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
      />
      {open && (
        <ul role="listbox" className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-md border border-line bg-surface p-1 shadow">
          {error && <li className="p-2 text-sm text-danger-text">{error}</li>}
          {!error && results.length === 0 && <li className="p-2 text-sm text-ink-500">No company matches.</li>}
          {results.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                className="flex w-full justify-between gap-2 rounded-sm p-2 text-left text-sm hover:bg-surface-subtle"
                onClick={() => {
                  onChange({ id: c.id, name: c.name });
                  setOpen(false);
                  setQ('');
                }}
              >
                <span>{c.name}</span>
                {c.gstin ? <span className="font-mono text-xs text-ink-500">{c.gstin}</span> : (c.phone || c.email) && <span className="text-xs text-ink-500">{c.phone ? formatPhone(c.phone) : c.email}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
