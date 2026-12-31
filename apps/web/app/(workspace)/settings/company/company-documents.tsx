'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { apiFile, apiUpload } from '@/lib/documents';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Account {
  id: string;
  label: string;
  account_name: string | null;
  bank_name: string | null;
  account_number: string | null;
  ifsc: string | null;
  branch: string | null;
  upi_id: string | null;
  is_default: boolean;
}
interface Reply {
  accounts: Account[];
  max_accounts: number;
  assets: { logo: boolean; stamp: boolean; signature: boolean };
  signatory: string | null;
}
const KINDS = [
  { key: 'logo', label: 'Logo', hint: 'Printed at the top of documents.' },
  { key: 'stamp', label: 'Stamp', hint: 'A PNG with a clear background works best.' },
  { key: 'signature', label: 'Signature', hint: 'A PNG or JPEG of the signature.' },
] as const;

/** Bank accounts, logo, stamp and signature that documents print (CRM-40). Only people with the CRM settings right see this. */
export function CompanyDocuments({ company }: { company?: { id: string; name: string } }) {
  const own = company ? `?own_company_id=${company.id}` : '';
  const [data, setData] = useState<Reply | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<Partial<Account> | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [signatory, setSignatory] = useState('');
  const [busy, once] = useOnce();

  const load = useCallback(() => {
    api<Reply>(`/documents/admin/company${own}`)
      .then((d) => {
        setData(d);
        // A reload after an upload must not wipe what is being typed.
        setSignatory((cur) => cur || (d.signatory ?? ''));
        setError(null);
      })
      .catch(setError);
  }, [own]);
  useEffect(() => {
    // Loading when the page opens is what this effect is for.
    load();
  }, [load]);

  const act = (fn: () => Promise<string | void>) =>
    once(async () => {
      setNotice('');
      setProblem('');
      try {
        const m = await fn();
        if (m) setNotice(m);
        load();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Something went wrong');
      }
    });

  return (
    <section aria-label={company ? `Documents of ${company.name}` : 'Documents'} className={company ? 'flex flex-col gap-3' : 'mx-auto mt-6 flex max-w-3xl flex-col gap-3'}>
      <div>
        <h2 className={company ? 'text-lg font-semibold' : 'text-2xl font-semibold'}>{company ? `Bank accounts, logo and signature of ${company.name}` : 'For documents'}</h2>
        <p className="text-base text-ink-500">
          {company ? 'Only these print on what this company issues. Nothing is taken from your main company. ' : 'Bank accounts, logo, stamp and signature that your document templates can print. '}
          <Link href="/settings/documents" className="text-primary hover:underline">Document templates</Link>
        </p>
      </div>
      {error ? (
        <ErrorState error={error} what="bank accounts and stamp" onRetry={load} />
      ) : !data ? (
        <div role="status" aria-label="Loading" className="flex flex-col gap-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : (
        <>
          {notice && <p role="status" className="text-sm text-success-strong">{notice}</p>}
          {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-md font-semibold">Bank accounts</h3>
              <Button size="sm" disabled={data.accounts.length >= data.max_accounts} onClick={() => setEditing({})}>Add bank account</Button>
            </div>
            {data.accounts.length >= data.max_accounts && <StateBox title="Limit reached">You can keep up to {data.max_accounts} bank accounts.</StateBox>}
            {data.accounts.length === 0 ? (
              <StateBox title="No bank accounts yet">Add the account customers pay into. A template chooses which accounts print.</StateBox>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {data.accounts.map((a) => (
                  <li key={a.id} className="flex flex-col gap-1 py-2">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-medium">{a.label}</span>
                      {a.is_default && <span className="rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">Default</span>}
                    </span>
                    <span className="text-sm text-ink-500">
                      {[a.bank_name, a.account_number ? `A/c ${a.account_number}` : '', a.ifsc, a.upi_id].filter(Boolean).join(' · ')}
                    </span>
                    <span className="flex flex-wrap gap-1">
                      <Button size="sm" onClick={() => setEditing(a)}>Edit</Button>
                      {!a.is_default && <Button size="sm" disabled={busy} onClick={() => void act(async () => { await api(`/documents/admin/bank-accounts/${a.id}`, { method: 'PUT', body: { ...a, is_default: true } }); return 'Default account changed.'; })}>Make default</Button>}
                      {confirmId === a.id ? (
                        <>
                          <Button size="sm" variant="danger" disabled={busy} onClick={() => void act(async () => { await api(`/documents/admin/bank-accounts/${a.id}`, { method: 'DELETE' }); setConfirmId(null); return 'Bank account deleted.'; })}>Yes, delete</Button>
                          <Button size="sm" onClick={() => setConfirmId(null)}>Keep</Button>
                        </>
                      ) : (
                        <Button size="sm" onClick={() => setConfirmId(a.id)}>Delete</Button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
            <h3 className="text-md font-semibold">Logo, stamp and signature</h3>
            {KINDS.map((k) => (
              <AssetRow key={k.key} kind={k.key} label={k.label} hint={k.hint} has={data.assets[k.key]} own={own} busy={busy} act={act} />
            ))}
            <Labeled label="Name under the signature (for example, “Authorised signatory”)">
              <span className="flex gap-2">
                <input className={fieldClass} value={signatory} maxLength={120} onChange={(e) => setSignatory(e.target.value)} />
                <Button disabled={busy || signatory === (data.signatory ?? '')} onClick={() => void act(async () => { await api('/documents/admin/signatory', { method: 'PUT', body: { signatory, own_company_id: company?.id } }); return 'Saved.'; })}>Save</Button>
              </span>
            </Labeled>
          </div>
        </>
      )}
      {editing && (
        <AccountDialog
          initial={editing}
          ownId={company?.id}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setNotice('Bank account saved.');
            load();
          }}
        />
      )}
    </section>
  );
}

function AssetRow({ kind, label, hint, has, own, busy, act }: { own: string; kind: string; label: string; hint: string; has: boolean; busy: boolean; act: (fn: () => Promise<string | void>) => Promise<unknown> }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!has) return;
    let url: string | null = null;
    let stop = false;
    apiFile(`/documents/admin/assets/${kind}${own}`)
      .then((b) => {
        if (stop) return;
        url = URL.createObjectURL(b);
        setSrc(url);
      })
      .catch(() => {});
    return () => {
      stop = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [has, kind, own]);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex h-16 w-24 items-center justify-center rounded-md border border-line bg-surface-subtle">
        {has && src ? <img src={src} alt={`${label} on file`} className="max-h-16 max-w-24" /> : <span className="text-xs text-ink-500">None</span>}
      </div>
      <div className="flex min-w-48 flex-1 flex-col gap-1">
        <span className="text-base font-medium">{label}</span>
        <span className="text-xs text-ink-500">{hint} PNG or JPEG, up to 1 MB.</span>
        <span className="flex flex-wrap items-center gap-2">
          <input
            type="file"
            accept="image/png,image/jpeg"
            className="min-w-0 max-w-full"
            aria-label={`Upload ${label.toLowerCase()}`}
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void act(async () => { await apiUpload(`/documents/admin/assets/${kind}${own}`, file); return `${label} saved.`; });
            }}
          />
          {has && <Button size="sm" disabled={busy} onClick={() => void act(async () => { await api(`/documents/admin/assets/${kind}${own}`, { method: 'DELETE' }); setSrc(null); return `${label} removed.`; })}>Remove</Button>}
        </span>
      </div>
    </div>
  );
}

function AccountDialog({ initial, ownId, onClose, onSaved }: { ownId?: string; initial: Partial<Account>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Record<string, string>>({
    label: initial.label ?? '',
    account_name: initial.account_name ?? '',
    bank_name: initial.bank_name ?? '',
    account_number: initial.account_number ?? '',
    ifsc: initial.ifsc ?? '',
    branch: initial.branch ?? '',
    upi_id: initial.upi_id ?? '',
  });
  const [isDefault, setDefault] = useState(initial.is_default ?? false);
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();
  const field = (k: string, label: string, extra = '') => (
    <Labeled label={label}>
      <input className={`${fieldClass} ${extra}`} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </Labeled>
  );
  const save = () =>
    once(async () => {
      setProblem('');
      try {
        const body = { ...f, is_default: isDefault, own_company_id: ownId };
        if (initial.id) await api(`/documents/admin/bank-accounts/${initial.id}`, { method: 'PUT', body });
        else await api('/documents/admin/bank-accounts', { method: 'POST', body });
        onSaved();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not save');
      }
    });
  return (
    <Modal title={initial.id ? 'Edit bank account' : 'Add bank account'} onClose={onClose}>
      {field('label', 'Short name (for example, HDFC current account)')}
      {field('account_name', 'Account holder name')}
      {field('bank_name', 'Bank')}
      {field('account_number', 'Account number')}
      {field('ifsc', 'IFSC', 'uppercase')}
      {field('branch', 'Branch')}
      {field('upi_id', 'UPI ID (used for the QR code on invoices)')}
      {!initial.is_default && (
        <label className="flex items-center gap-2 text-base">
          <input type="checkbox" checked={isDefault} onChange={(e) => setDefault(e.target.checked)} />
          Make this the default account
        </label>
      )}
      {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !f.label.trim()} onClick={() => void save()}>Save</Button>
      </div>
    </Modal>
  );
}
