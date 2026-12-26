'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { can, useAccess } from '@/lib/access';
import { NewClientDialog } from './NewClient';
import { ACTIVE_OPTION, usePicker } from './use-picker';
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
  /** What was typed when a new one was asked for. */
  const [making, setMaking] = useState<string | null>(null);
  const mayAdd = can(useAccess(), 'company', 'add');
  const [results, setResults] = useState<Found[]>([]);
  const [error, setError] = useState('');
  const [foundFor, setFoundFor] = useState<string | null>(null);
  const picker = usePicker({ open, setOpen, ready: foundFor === q.trim() });
  // Picking swaps the field for the chosen name, and removing swaps it back: the focus goes along instead of being lost.
  const swapped = useRef(false);
  const follow = (el: HTMLElement | null) => {
    if (!el || !swapped.current) return;
    swapped.current = false;
    el.focus();
  };

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      api<{ companies: Found[] }>(`/contacts/clients?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setResults(r.companies);
          setFoundFor(q.trim());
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
        <button ref={follow} type="button" aria-label="Remove company" className="text-ink-500 hover:text-ink" onClick={() => { swapped.current = true; onChange(null); }}>
          ×
        </button>
      </span>
    );
  }
  return (
    <div className={cn('relative', className)}>
      <input
        ref={follow}
        {...picker.input}
        aria-label="Find a company"
        placeholder="No company. Type a name, phone or GSTIN"
        className="h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          picker.typed();
        }}
      />
      {open && (
        <div {...picker.list} className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-md border border-line bg-surface p-1 shadow">
          {error && <p className="p-2 text-sm text-danger-text">{error}</p>}
          {!error && results.length === 0 && <p className="p-2 text-sm text-ink-500">{foundFor === null ? 'Searching…' : 'No company matches.'}</p>}
          {results.map((c, i) => (
              <button
                key={c.id}
                type="button"
                {...picker.option(i)}
                className={cn('flex w-full justify-between gap-2 rounded-sm p-2 text-left text-sm hover:bg-surface-subtle', ACTIVE_OPTION)}
                onClick={() => {
                  swapped.current = true;
                  onChange({ id: c.id, name: c.name });
                  setOpen(false);
                  setQ('');
                }}
              >
                <span>{c.name}</span>
                {c.gstin ? <span className="font-mono text-xs text-ink-500">{c.gstin}</span> : (c.phone || c.email) && <span className="text-xs text-ink-500">{c.phone ? formatPhone(c.phone) : c.email}</span>}
              </button>
          ))}
          {mayAdd && foundFor !== null && (
            <button
              type="button"
              {...picker.option(results.length)}
              className={cn('w-full rounded-sm border-t border-line p-2 text-left text-sm font-medium text-primary hover:bg-surface-subtle', ACTIVE_OPTION)}
              onClick={() => {
                setMaking(q.trim());
                setOpen(false);
              }}
            >
              {q.trim() ? `Create a new company “${q.trim()}”` : 'Create a new company'}
            </button>
          )}
        </div>
      )}
      {making !== null && (
        <NewClientDialog
          kind="company"
          start={making}
          onClose={() => setMaking(null)}
          onCreated={(c) => {
            setMaking(null);
            swapped.current = true;
            onChange(c);
            setQ('');
          }}
        />
      )}
    </div>
  );
}
