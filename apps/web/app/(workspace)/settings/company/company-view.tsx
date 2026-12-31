'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import { isAdmin, refreshMe, useMe } from '@/lib/session';
import { ErrorState } from '../../tasks/task-ui';
import { useOnce } from '@/lib/use-once';

interface Profile {
  name: string;
  gstin: string | null;
  state: string | null;
  state_name: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  pan: string | null;
  bank_details: string | null;
  invoice_terms: string | null;
  upi_id: string | null;
  website: string | null;
  states: Record<string, string>;
}

const field = 'h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring disabled:bg-surface-subtle';

/** Company profile (SET-01): what quotes and invoices print, and the GST state. */
export function CompanyView() {
  const me = useMe();
  // One save at a time: a double click must not save twice.
  const [, once] = useOnce();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const p = await api<Profile>('/company');
      setProfile(p);
      setForm({
        name: p.name ?? '',
        gstin: p.gstin ?? '',
        state: p.state ?? '',
        address: p.address ?? '',
        phone: p.phone ?? '',
        email: p.email ?? '',
        pan: p.pan ?? '',
        bank_details: p.bank_details ?? '',
        invoice_terms: p.invoice_terms ?? '',
        upi_id: p.upi_id ?? '',
        website: p.website ?? '',
      });
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="company profile" onRetry={() => void load()} /></div>;
  if (!profile) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading…</div>;

  const admin = isAdmin(me);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/company', { method: 'PUT', body: form });
      setNotice({ ok: true, text: 'Saved. New quotes and invoices use these details.' });
      await load();
      void refreshMe();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not save' });
    }
  };
  const gstinState = /^[0-9]{2}/.test(form.gstin) ? profile.states[form.gstin.slice(0, 2)] : null;

  return (
    <form onSubmit={(e) => { e.preventDefault(); void once(async () => save(e)); }} className="mx-auto flex max-w-3xl flex-col gap-4">
      <div>
        <h1 className="text-3xl font-semibold">Company profile</h1>
        <p className="text-base text-ink-500">Printed on your quotes and invoices. Your GST state decides whether an invoice charges CGST + SGST (same state) or IGST.</p>
      </div>
      {!profile.state && (
        <p role="alert" className="rounded-lg border border-warning-line bg-warning-faint p-3 text-base text-warning-strong">
          Add your GSTIN or state so invoices split GST correctly.
        </p>
      )}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'rounded-lg border border-success-line bg-success-subtle p-3' : 'rounded-lg border border-danger-line bg-danger-faint p-3 text-danger-strong'}>{notice.text}</p>}
      <fieldset disabled={!admin} className="grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface p-4 md:grid-cols-2">
        <label className="flex flex-col gap-1 md:col-span-2">
          <span className="text-sm font-medium text-ink-700">Company name</span>
          <input className={field} value={form.name} onChange={set('name')} required />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">GSTIN</span>
          <input className={`${field} uppercase`} value={form.gstin} onChange={set('gstin')} maxLength={15} placeholder="27AAPFU0939F1ZV" />
          {gstinState && <span className="text-xs text-ink-500">State from GSTIN: {gstinState}</span>}
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">State (if no GSTIN)</span>
          <select className={field} value={form.gstin ? form.gstin.slice(0, 2) : form.state} onChange={set('state')} disabled={!!form.gstin}>
            <option value="">Choose…</option>
            {Object.entries(profile.states).map(([code, name]) => (
              <option key={code} value={code}>
                {code} · {name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">Phone</span>
          <input className={field} value={form.phone} onChange={set('phone')} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">Email on invoices</span>
          <input type="email" className={field} value={form.email} onChange={set('email')} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">Website</span>
          <input className={field} value={form.website} onChange={set('website')} placeholder="www.example.in" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">PAN {form.gstin ? '(taken from GSTIN)' : ''}</span>
          <input className={`${field} uppercase`} value={form.gstin ? form.gstin.slice(2, 12) : form.pan} onChange={set('pan')} disabled={!!form.gstin} maxLength={10} />
        </label>
        <label className="flex flex-col gap-1 md:col-span-2">
          <span className="text-sm font-medium text-ink-700">Address</span>
          <textarea className="min-h-20 rounded-md border border-line bg-surface px-3 py-2 text-base" value={form.address} onChange={set('address')} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">UPI ID (adds a pay link to invoices)</span>
          <input className={field} value={form.upi_id} onChange={set('upi_id')} placeholder="sharmatextiles@okhdfcbank" />
        </label>
        <label className="flex flex-col gap-1 md:col-span-2">
          <span className="text-sm font-medium text-ink-700">Bank details for payment (account, IFSC, UPI ID)</span>
          <textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={form.bank_details} onChange={set('bank_details')} />
        </label>
        <label className="flex flex-col gap-1 md:col-span-2">
          <span className="text-sm font-medium text-ink-700">Default terms on invoices</span>
          <textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={form.invoice_terms} onChange={set('invoice_terms')} placeholder="Payment due within 15 days." />
        </label>
      </fieldset>
      {admin ? (
        <div>
          <Button type="submit" variant="primary">
            Save profile
          </Button>
        </div>
      ) : (
        <p className="text-base text-ink-500">Only the owner or an admin can change the company profile.</p>
      )}
    </form>
  );
}
