'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Labeled, Modal, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { customPayload, useCustomFields } from '@/lib/custom-fields';
import { useOnce } from '@/lib/use-once';
import { useCustomFieldNodes } from './CustomFieldInputs';

type Kind = 'contact' | 'company';
interface Match {
  id: string;
  name?: string;
  display_name?: string | null;
  first_name?: string;
  last_name?: string | null;
}
const nameOf = (m: Match) => m.display_name ?? m.name ?? [m.first_name, m.last_name].filter(Boolean).join(' ');

/**
 * A new contact or company made inside another form (CRM-06, CRM-28): only what is needed to find them again, and the fields the company says
 * must be filled. The rest is added on their own page. Drawn outside the form it was asked for in, so that saving the client does not send that form.
 */
export function NewClientDialog({ kind, start, onClose, onCreated }: { kind: Kind; start: string; onClose: () => void; onCreated: (c: { id: string; name: string }) => void }) {
  const person = kind === 'contact';
  const digits = start.replace(/[\s+()-]/g, '');
  const looksLike = start.includes('@') ? 'email' : /^\d{6,15}$/.test(digits) ? 'phone' : !person && /^\d{2}[A-Za-z]{5}\d{4}[A-Za-z]/.test(digits) ? 'gstin' : 'name';
  const words = looksLike === 'name' ? start.trim().split(/\s+/) : [];
  const [f, setF] = useState({
    first: person ? (words[0] ?? '') : words.join(' '),
    last: person ? words.slice(1).join(' ') : '',
    phone: looksLike === 'phone' ? start : '',
    email: looksLike === 'email' ? start : '',
    gstin: looksLike === 'gstin' ? digits.toUpperCase() : '',
  });
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  const fields = useCustomFields(kind);
  const cust = useCustomFieldNodes(kind, custom, setCustom);
  const [error, setError] = useState('');
  /** Who is already here with these details; the same details are not asked about twice. */
  const [found, setFound] = useState<{ for: string; seen: Match[]; hidden: number } | null>(null);
  const [busy, once] = useOnce();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  const save = async () => {
    setError('');
    const phones = f.phone.trim() ? [{ value: f.phone.trim(), type: person ? 'mobile' : 'work' }] : [];
    const emails = f.email.trim() ? [{ value: f.email.trim(), type: 'work' }] : [];
    try {
      const q = new URLSearchParams({ phones: phones.map((p) => p.value).join(), emails: emails.map((p) => p.value).join(), ...(person ? {} : { name: f.first.trim(), gstin: f.gstin.trim() }) }).toString();
      if (found?.for !== q && (!person || phones.length || emails.length)) {
        const r = await api<{ duplicates: Match[]; hidden?: unknown[] }>(`/${person ? 'contacts' : 'companies'}/check-duplicates?${q}`);
        setFound({ for: q, seen: r.duplicates, hidden: r.hidden?.length ?? 0 });
        if (r.duplicates.length || r.hidden?.length) return;
      }
      const own = customPayload(fields ?? [], custom);
      const made = person
        ? await api<Match>('/contacts', { method: 'POST', body: { first_name: f.first, last_name: f.last || null, phones, emails, custom: own } })
        : await api<Match>('/companies', { method: 'POST', body: { name: f.first, gstin: f.gstin.trim() || null, phones, emails, custom: own } });
      onCreated({ id: made.id, name: nameOf(made) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };

  return createPortal(
    // A portal's events still reach the form it was opened from: they stop here.
    <div onSubmit={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Modal title={person ? 'New contact' : 'New company'} onClose={onClose}>
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Labeled label={person ? 'First name' : 'Company name'} className={person ? undefined : 'md:col-span-2'}><input required maxLength={person ? 100 : 200} className={fieldClass} value={f.first} onChange={set('first')} /></Labeled>
            {person && <Labeled label="Last name"><input maxLength={100} className={fieldClass} value={f.last} onChange={set('last')} /></Labeled>}
            <Labeled label="Phone"><input type="tel" className={fieldClass} value={f.phone} onChange={set('phone')} placeholder="98765 43210" /></Labeled>
            <Labeled label="Email"><input type="email" className={fieldClass} value={f.email} onChange={set('email')} /></Labeled>
            {!person && <Labeled label="GSTIN" className="md:col-span-2"><input maxLength={15} className={fieldClass} value={f.gstin} onChange={set('gstin')} placeholder="27AAPFU0939F1ZV" /></Labeled>}
            {cust.mustShow.map((code) => <div key={code} className="md:col-span-2">{cust.nodes[code]?.node}</div>)}
          </div>
          {found && (found.seen.length > 0 || found.hidden > 0) && (
            <div role="alert" className="flex flex-col gap-2 rounded-md border border-warning-line bg-warning-faint p-3 text-sm text-warning-strong">
              <p>Already here with these details. Use the one that is here, or save again to add another.</p>
              {found.seen.slice(0, 5).map((m) => (
                <div key={m.id} className="flex items-center justify-between gap-2">
                  <span>{nameOf(m)}</span>
                  <Button type="button" size="sm" onClick={() => onCreated({ id: m.id, name: nameOf(m) })}>Use this one</Button>
                </div>
              ))}
              {found.hidden > 0 && <p>{found.hidden === 1 ? 'One' : found.hidden} more that your role does not let you see.</p>}
            </div>
          )}
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy}>{person ? 'Add contact' : 'Add company'}</Button>
          </div>
        </form>
      </Modal>
    </div>,
    document.body,
  );
}
