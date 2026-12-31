'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { ContactSelect, type ContactChoice } from './ContactSelect';

/** Everyone at a company, for "linking a company links its contacts" (CRM-06). Up to 50, those the person may see. */
export async function contactsOfCompany(companyId: string): Promise<ContactChoice[]> {
  const r = await api<{ contacts: { id: string; display_name?: string | null; first_name: string; last_name: string | null }[] }>(`/companies/${companyId}/related`);
  return r.contacts.slice(0, 50).map((c) => ({ id: c.id, name: c.display_name ?? [c.first_name, c.last_name].filter(Boolean).join(' ') }));
}
/** The two lists as one, each contact once, in order. */
export const joinContacts = (a: ContactChoice[], b: ContactChoice[]) => [...a, ...b.filter((x) => !a.some((y) => y.id === x.id))].slice(0, 50);

/**
 * The contacts of a deal (CRM-06): any number, in order. The first one is the main contact: messages, rules and quotes go to them.
 * Not inside a label: a click in a label is passed on to its first button.
 */
export function ContactList({ value, onChange, disabled, links }: { value: ContactChoice[]; onChange: (v: ContactChoice[]) => void; disabled?: boolean; links?: boolean }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      {value.length > 0 && (
        <ol className="flex flex-col divide-y divide-line rounded-md border border-line">
          {value.map((c, i) => (
            <li key={c.id} className="flex items-center gap-2 px-3 py-1 text-base">
              <span className="min-w-0 flex-1 truncate">
                {links ? <Link href={`/contacts?open=${c.id}`} className="hover:underline">{c.name}</Link> : c.name}
                {i === 0 && value.length > 1 && <span className="ml-2 text-xs text-ink-500">main contact</span>}
              </span>
              {!disabled && i > 0 && (
                <button type="button" className="rounded-sm px-1 text-xs text-primary hover:underline" aria-label={`Make ${c.name} the main contact`} onClick={() => onChange([c, ...value.filter((x) => x.id !== c.id)])}>
                  Make main
                </button>
              )}
              {!disabled && (
                <button type="button" className="px-1 text-ink-500 hover:text-danger-text" aria-label={`Remove ${c.name}`} onClick={() => onChange(value.filter((x) => x.id !== c.id))}>
                  ×
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {!disabled &&
        (value.length === 0 || adding ? (
          <ContactSelect
            value={null}
            onChange={(c) => {
              if (c) onChange(joinContacts(value, [c]));
              setAdding(false);
            }}
          />
        ) : (
          <button type="button" className="w-fit text-sm text-primary hover:underline" onClick={() => setAdding(true)}>
            Add another contact
          </button>
        ))}
    </div>
  );
}
