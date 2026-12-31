'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import type { Point } from './PointsField';
import { ACTIVE_OPTION, usePicker } from './use-picker';

export interface ClientContact {
  id: string;
  display_name?: string | null;
  first_name: string;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  title: string | null;
  salutation?: string | null;
  phones?: Point[];
  emails?: Point[];
  company_id: string | null;
  company_name: string | null;
}
export interface ClientCompany {
  id: string;
  name: string;
  gstin: string | null;
  /** The primary entries, and every one (CRM-28). */
  phone?: string | null;
  email?: string | null;
  phones?: Point[];
  emails?: Point[];
}
/** The client on a record: an existing contact and/or company (CRM-28). */
export interface ClientValue {
  contact: { id: string; name: string } | null;
  company: { id: string; name: string } | null;
}

export const contactName = (c: Pick<ClientContact, 'first_name' | 'last_name' | 'display_name'>) => c.display_name ?? [c.first_name, c.last_name].filter(Boolean).join(' ');

/**
 * Bitrix24's "Client" field: search contacts and companies already in the CRM and link one
 * of each. Picking a contact also picks its company. `onPick` hands back the full record so
 * the form can fill its own empty fields from it.
 */
/**
 * Not wrapped in a <label>: a click inside a label is passed to its first button, which here is a
 * chip’s remove button, so picking a contact would remove it again.
 */
export function ClientField({ label, ...props }: { label: string } & Parameters<typeof ClientPicker>[0]) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1">
      <span className="text-sm font-medium text-ink-700">{label}</span>
      <ClientPicker {...props} />
    </div>
  );
}

export function ClientPicker({
  value,
  onChange,
  onPick,
}: {
  value: ClientValue;
  onChange: (v: ClientValue) => void;
  onPick?: (picked: { contact?: ClientContact; company?: ClientCompany }) => void;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<{ contacts: ClientContact[]; companies: ClientCompany[] } | null>(null);
  const [error, setError] = useState('');
  const [foundFor, setFoundFor] = useState<string | null>(null);
  const picker = usePicker({ open, setOpen, ready: foundFor === q.trim() });

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      api<{ contacts: ClientContact[]; companies: ClientCompany[] }>(`/contacts/clients?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setResults(r);
          setFoundFor(q.trim());
          setError('');
        })
        .catch((err) => setError(err instanceof Error ? err.message : 'Could not search'));
    }, 250);
    return () => clearTimeout(timer);
  }, [q, open]);

  const pickContact = (c: ClientContact) => {
    onChange({
      contact: { id: c.id, name: contactName(c) },
      company: c.company_id ? { id: c.company_id, name: c.company_name ?? '' } : value.company,
    });
    onPick?.({ contact: c });
    setOpen(false);
    setQ('');
  };
  const pickCompany = (c: ClientCompany) => {
    onChange({ ...value, company: { id: c.id, name: c.name } });
    onPick?.({ company: c });
    setOpen(false);
    setQ('');
  };

  const chip = 'inline-flex items-center gap-1 rounded-full border border-line bg-surface-subtle px-3 py-1 text-sm';
  const empty = results && results.contacts.length === 0 && results.companies.length === 0;
  return (
    <div className="relative flex flex-col gap-2">
      {(value.contact || value.company) && (
        <div className="flex flex-wrap gap-2">
          {value.contact && (
            <span className={chip}>
              <Link className="text-primary hover:underline" href={`/contacts?open=${value.contact.id}`} target="_blank">
                {value.contact.name}
              </Link>
              <button type="button" aria-label={`Remove ${value.contact.name}`} className="px-1 text-ink-500 hover:text-ink" onClick={() => onChange({ ...value, contact: null })}>
                ×
              </button>
            </span>
          )}
          {value.company && (
            <span className={chip}>
              <Link className="text-primary hover:underline" href={`/contacts?company=${value.company.id}`} target="_blank">
                {value.company.name}
              </Link>
              <button type="button" aria-label={`Remove ${value.company.name}`} className="px-1 text-ink-500 hover:text-ink" onClick={() => onChange({ ...value, company: null })}>
                ×
              </button>
            </span>
          )}
        </div>
      )}
      <input
        {...picker.input}
        aria-label="Find a contact or company"
        className="h-10 w-full rounded-md border border-line bg-surface px-3 text-base"
        placeholder={value.contact || value.company ? 'Change the client…' : 'Find a contact or company by name, phone, email or GSTIN'}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          picker.typed();
        }}
      />
      {open && (
        <div {...picker.list} className="absolute left-0 right-0 top-full z-20 mt-1 max-h-72 overflow-auto rounded-md border border-line bg-surface p-1 shadow-sm">
          {error && <p className="p-2 text-sm text-danger-text">{error}</p>}
          {!results && !error && <p className="p-2 text-sm text-ink-500">Searching…</p>}
          {empty && <p className="p-2 text-sm text-ink-500">{q.trim() ? `No contact or company matches “${q.trim()}”.` : 'No contacts or companies yet.'}</p>}
          {results && results.contacts.length > 0 && <p className="px-2 pt-1 text-xs font-medium uppercase text-ink-500">Contacts</p>}
          {results?.contacts.map((c, i) => (
            <button key={c.id} type="button" {...picker.option(i, value.contact?.id === c.id)} className={cn('block w-full rounded px-2 py-2 text-left hover:bg-surface-subtle', ACTIVE_OPTION)} onClick={() => pickContact(c)}>
              <span className="text-base">{contactName(c)}</span>
              <span className="text-sm text-ink-500"> · {[c.company_name, c.phone, c.email].filter(Boolean).join(' · ') || 'no details'}</span>
            </button>
          ))}
          {results && results.companies.length > 0 && <p className="px-2 pt-1 text-xs font-medium uppercase text-ink-500">Companies</p>}
          {results?.companies.map((c, i) => (
            <button key={c.id} type="button" {...picker.option(results.contacts.length + i, value.company?.id === c.id)} className={cn('block w-full rounded px-2 py-2 text-left hover:bg-surface-subtle', ACTIVE_OPTION)} onClick={() => pickCompany(c)}>
              <span className="text-base">{c.name}</span>
              {(c.gstin || c.phone || c.email) && <span className="text-sm text-ink-500"> · {[c.gstin, c.phone, c.email].filter(Boolean).join(' · ')}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
