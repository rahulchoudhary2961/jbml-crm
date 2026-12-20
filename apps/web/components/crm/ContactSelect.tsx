'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';

export interface ContactChoice {
  id: string;
  name: string;
}
interface Found {
  id: string;
  first_name: string;
  last_name: string | null;
  company_name: string | null;
  email: string | null;
}

/**
 * Picks one person by typing, instead of a list of every contact (there can be any number). Searches by name, phone, email or company on the
 * server and shows the first few matches. Not wrapped in a label by its users: a click inside a label is passed on to its first button.
 */
export function ContactSelect({ value, onChange, disabled, className }: { value: ContactChoice | null; onChange: (v: ContactChoice | null) => void; disabled?: boolean; className?: string }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Found[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      api<{ contacts: Found[] }>(`/contacts/clients?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setResults(r.contacts);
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
        {!disabled && (
          <button type="button" aria-label="Remove customer" className="text-ink-500 hover:text-ink" onClick={() => onChange(null)}>
            ×
          </button>
        )}
      </span>
    );
  }
  return (
    <div className={cn('relative', className)}>
      <input
        aria-label="Find a contact"
        placeholder="Choose a contact: type a name, phone or email"
        disabled={disabled}
        className="h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring disabled:bg-surface-subtle"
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
          {!error && results.length === 0 && <li className="p-2 text-sm text-ink-500">No contact matches.</li>}
          {results.map((c) => {
            const name = [c.first_name, c.last_name].filter(Boolean).join(' ');
            return (
              <li key={c.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="flex w-full justify-between gap-2 rounded-sm p-2 text-left text-sm hover:bg-surface-subtle"
                  onClick={() => {
                    onChange({ id: c.id, name: c.company_name ? `${name} · ${c.company_name}` : name });
                    setOpen(false);
                    setQ('');
                  }}
                >
                  <span>{name}</span>
                  <span className="text-xs text-ink-500">{c.company_name ?? c.email ?? ''}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
