'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { can, useAccess } from '@/lib/access';
import { NewClientDialog } from './NewClient';
import { ACTIVE_OPTION, usePicker } from './use-picker';

export interface ContactChoice {
  id: string;
  name: string;
}
interface Found {
  id: string;
  display_name?: string | null;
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
  /** What was typed when a new one was asked for. */
  const [making, setMaking] = useState<string | null>(null);
  const mayAdd = can(useAccess(), 'contact', 'add');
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
      api<{ contacts: Found[] }>(`/contacts/clients?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setResults(r.contacts);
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
        {!disabled && (
          <button ref={follow} type="button" aria-label="Remove customer" className="text-ink-500 hover:text-ink" onClick={() => { swapped.current = true; onChange(null); }}>
            ×
          </button>
        )}
      </span>
    );
  }
  return (
    <div className={cn('relative', className)}>
      <input
        ref={follow}
        {...picker.input}
        aria-label="Find a contact"
        placeholder="Choose a contact: type a name, phone or email"
        disabled={disabled}
        className="h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring disabled:bg-surface-subtle"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          picker.typed();
        }}
      />
      {open && (
        <div {...picker.list} className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-md border border-line bg-surface p-1 shadow">
          {error && <p className="p-2 text-sm text-danger-text">{error}</p>}
          {!error && results.length === 0 && <p className="p-2 text-sm text-ink-500">{foundFor === null ? 'Searching…' : 'No contact matches.'}</p>}
          {results.map((c, i) => {
            const name = c.display_name ?? [c.first_name, c.last_name].filter(Boolean).join(' ');
            return (
                <button
                  key={c.id}
                  type="button"
                  {...picker.option(i)}
                  className={cn('flex w-full justify-between gap-2 rounded-sm p-2 text-left text-sm hover:bg-surface-subtle', ACTIVE_OPTION)}
                  onClick={() => {
                    swapped.current = true;
                    onChange({ id: c.id, name: c.company_name ? `${name} · ${c.company_name}` : name });
                    setOpen(false);
                    setQ('');
                  }}
                >
                  <span>{name}</span>
                  <span className="text-xs text-ink-500">{c.company_name ?? c.email ?? ''}</span>
                </button>
            );
          })}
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
              {q.trim() ? `Create a new contact “${q.trim()}”` : 'Create a new contact'}
            </button>
          )}
        </div>
      )}
      {making !== null && (
        <NewClientDialog
          kind="contact"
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
