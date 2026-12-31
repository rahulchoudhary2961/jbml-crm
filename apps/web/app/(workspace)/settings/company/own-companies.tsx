'use client';

import { useState } from 'react';
import { Button, Labeled, Modal, Skeleton, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { useOwnCompanies, type OwnCompany } from '@/lib/own-companies';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';
import { CompanyDocuments } from './company-documents';

const chip = 'rounded-sm bg-surface-subtle px-1 text-xs text-ink-700';
const area = 'min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base';

/** Your companies (CRM-11): further businesses you sell as, each with its own GSTIN, numbers and bank accounts, and the default seller. */
export function OwnCompanies() {
  const { data, error, load } = useOwnCompanies();
  const [editing, setEditing] = useState<Partial<OwnCompany> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();
  const act = (fn: () => Promise<string>) =>
    once(async () => {
      setNotice('');
      setProblem('');
      try {
        setNotice(await fn());
        await load();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Something went wrong');
      }
    });
  const makeDefault = (id: string | null, name: string) => act(async () => { await api('/own-companies/default', { method: 'PUT', body: { id } }); return `${name} is now the default seller.`; });

  return (
    <section aria-label="Your companies" className="mx-auto mt-6 flex max-w-3xl flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-2xl font-semibold">Your companies</h2>
          <p className="text-base text-ink-500">Sell as more than one business. Each has its own GSTIN, bank accounts and invoice numbers, and you choose one on every quote and invoice.</p>
        </div>
        {data?.can_change && <Button disabled={data.companies.length >= data.max} onClick={() => setEditing({})}>Add company</Button>}
      </div>
      {notice && <p role="status" className="text-sm text-success-strong">{notice}</p>}
      {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
      {error ? (
        <ErrorState error={error} what="your companies" onRetry={() => void load()} />
      ) : !data ? (
        <div role="status" aria-label="Loading your companies"><Skeleton className="h-16 w-full" /></div>
      ) : (
        <>
          {data.companies.length >= data.max && <StateBox title="Limit reached">You can have up to {data.max} further companies.</StateBox>}
          <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface px-4">
            <li className="flex flex-wrap items-center justify-between gap-2 py-3">
              <span className="flex flex-col">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{data.main.name}</span>
                  <span className={chip}>Main company</span>
                  {data.default_seller_id === null && <span className={chip}>Default seller</span>}
                </span>
                <span className="text-sm text-ink-500">{[data.main.gstin ?? 'No GSTIN', data.main.state && data.states[data.main.state], 'its details are in the profile above'].filter(Boolean).join(' · ')}</span>
              </span>
              {data.can_change && data.default_seller_id !== null && <Button size="sm" disabled={busy} onClick={() => void makeDefault(null, data.main.name)}>Make default seller</Button>}
            </li>
            {data.companies.map((c) => (
              <li key={c.id} className="flex flex-col gap-2 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-col">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{c.name}</span>
                      {data.default_seller_id === c.id && <span className={chip}>Default seller</span>}
                      {!c.is_active && <span className={chip}>Switched off</span>}
                    </span>
                    <span className="text-sm text-ink-500">{[c.gstin ?? 'No GSTIN', c.state && data.states[c.state], `numbers start with ${c.prefix}/`].filter(Boolean).join(' · ')}</span>
                  </span>
                  {data.can_change && (
                    <span className="flex flex-wrap gap-1">
                      <Button size="sm" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}>Edit</Button>
                      <Button size="sm" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>Bank, logo and signature</Button>
                      {c.is_active && data.default_seller_id !== c.id && <Button size="sm" disabled={busy} onClick={() => void makeDefault(c.id, c.name)}>Make default seller</Button>}
                      {data.default_seller_id !== c.id && <Button size="sm" disabled={busy} onClick={() => void act(async () => { await api(`/own-companies/${c.id}`, { method: 'PUT', body: { is_active: !c.is_active } }); return c.is_active ? `${c.name} is switched off. What it issued stays.` : `${c.name} is switched on.`; })}>{c.is_active ? 'Switch off' : 'Switch on'}</Button>}
                      {!c.uses && data.default_seller_id !== c.id && (confirmId === c.id ? (
                        <>
                          <Button size="sm" variant="danger" disabled={busy} onClick={() => void act(async () => { await api(`/own-companies/${c.id}`, { method: 'DELETE' }); setConfirmId(null); return `${c.name} is deleted.`; })}>Yes, delete</Button>
                          <Button size="sm" onClick={() => setConfirmId(null)}>Keep</Button>
                        </>
                      ) : (
                        <Button size="sm" onClick={() => setConfirmId(c.id)}>Delete</Button>
                      ))}
                    </span>
                  )}
                </div>
                {!c.state && <p className="text-sm text-warning-strong">Add its GSTIN or state, so its invoices split GST correctly.</p>}
                {open === c.id && data.can_change && <div className="rounded-md border border-line bg-surface-subtle p-3"><CompanyDocuments key={c.id} company={c} /></div>}
              </li>
            ))}
          </ul>
          {!data.companies.length && <p className="text-sm text-ink-500">Only your main company sells. {data.can_change ? 'Add another when you bill under a second name or GSTIN.' : 'Someone with the CRM settings right can add another.'}</p>}
        </>
      )}
      {editing && data && <CompanyDialog initial={editing} states={data.states} onClose={() => setEditing(null)} onSaved={(name) => { setEditing(null); setNotice(`${name} is saved.`); void load(); }} />}
    </section>
  );
}

function CompanyDialog({ initial, states, onClose, onSaved }: { initial: Partial<OwnCompany>; states: Record<string, string>; onClose: () => void; onSaved: (name: string) => void }) {
  const KEYS = ['name', 'prefix', 'gstin', 'state', 'pan', 'phone', 'email', 'website', 'address', 'upi_id', 'bank_details', 'invoice_terms'] as const;
  const [f, setF] = useState(() => Object.fromEntries(KEYS.map((k) => [k, initial[k] ?? ''])) as Record<(typeof KEYS)[number], string>);
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();
  const set = (k: (typeof KEYS)[number]) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = () =>
    once(async () => {
      setProblem('');
      try {
        const c = await api<OwnCompany>(initial.id ? `/own-companies/${initial.id}` : '/own-companies', { method: initial.id ? 'PUT' : 'POST', body: f });
        onSaved(c.name);
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not save');
      }
    });
  const locked = !!initial.uses;
  return (
    <Modal title={initial.id ? `Edit ${initial.name}` : 'Add company'} onClose={onClose} wide>
      <form className="grid grid-cols-1 gap-3 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Labeled label="Company name"><input autoFocus required maxLength={200} className={fieldClass} value={f.name} onChange={set('name')} /></Labeled>
        <div className="flex flex-col gap-1">
          <Labeled label="Number prefix"><input required maxLength={2} disabled={locked} className={cn(fieldClass, 'uppercase')} value={f.prefix} placeholder="AB" onChange={set('prefix')} /></Labeled>
          <p className="text-xs text-ink-500">{locked ? 'It has issued documents, so the prefix stays.' : `One or two letters or digits. Invoices are numbered ${(f.prefix || 'AB').toUpperCase()}/2026-27/00001.`}</p>
        </div>
        <Labeled label="GSTIN (fills the state and PAN)"><input maxLength={15} className={cn(fieldClass, 'uppercase')} value={f.gstin} placeholder="29AAPFU0939F1ZR" onChange={set('gstin')} /></Labeled>
        <Labeled label="State">
          <select className={fieldClass} disabled={!!f.gstin} value={f.gstin ? f.gstin.slice(0, 2) : f.state} onChange={set('state')}>
            <option value="">Not set</option>
            {Object.entries(states).map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}
          </select>
        </Labeled>
        <Labeled label="PAN"><input maxLength={10} disabled={!!f.gstin} className={cn(fieldClass, 'uppercase')} value={f.gstin ? f.gstin.slice(2, 12) : f.pan} onChange={set('pan')} /></Labeled>
        <Labeled label="Phone"><input className={fieldClass} value={f.phone} onChange={set('phone')} /></Labeled>
        <Labeled label="Email on invoices"><input type="email" className={fieldClass} value={f.email} onChange={set('email')} /></Labeled>
        <Labeled label="Website"><input className={fieldClass} value={f.website} onChange={set('website')} /></Labeled>
        <Labeled label="Address" className="md:col-span-2"><textarea className={area} value={f.address} onChange={set('address')} /></Labeled>
        <Labeled label="UPI ID (adds a pay link to its invoices)"><input className={fieldClass} value={f.upi_id} onChange={set('upi_id')} /></Labeled>
        <Labeled label="Bank details for payment" className="md:col-span-2"><textarea className={area} value={f.bank_details} onChange={set('bank_details')} /></Labeled>
        <Labeled label="Default terms on its invoices" className="md:col-span-2"><textarea className={area} value={f.invoice_terms} onChange={set('invoice_terms')} /></Labeled>
        {problem && <p role="alert" className="text-sm text-danger-text md:col-span-2">{problem}</p>}
        <div className="flex justify-end gap-2 md:col-span-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>Save company</Button>
        </div>
      </form>
    </Modal>
  );
}
