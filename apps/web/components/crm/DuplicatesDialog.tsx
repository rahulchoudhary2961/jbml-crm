'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Modal, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { can, hasRight, useAccess } from '@/lib/access';
import { formatPhone } from '@/lib/format';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '@/app/(workspace)/tasks/task-ui';
import { MergeDialog } from './MergeRecords';

type Kind = 'contact' | 'company';
type Why = 'gstin' | 'phone' | 'email' | 'name';
interface Person { id: string; name: string; company: string | null; gstin: string | null; phone: string | null; email: string | null; owner: string | null; can_edit: boolean }
interface Scan { total: number; page_size: number; auto_merge: boolean; merged: number; groups: { why: Why[]; count: number; records: Person[] }[] }
const WHY: Record<Why, string> = { gstin: 'Same GSTIN', phone: 'Same phone', email: 'Same email', name: 'Same name' };
const MANY: Record<Kind, string> = { contact: 'contacts', company: 'companies' };

/** The Find duplicates button of the Contacts page with its dialog (CRM-01, CRM-22). */
export function FindDuplicates({ kind, onMerged }: { kind: Kind; onMerged: (message: string) => void }) {
  const access = useAccess();
  const [open, setOpen] = useState(false);
  if (!access || !can(access, kind, 'read')) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)}>Find duplicates</Button>
      {open && <DuplicatesDialog kind={kind} onClose={() => setOpen(false)} onMerged={onMerged} />}
    </>
  );
}

function DuplicatesDialog({ kind, onClose, onMerged }: { kind: Kind; onClose: () => void; onMerged: (message: string) => void }) {
  const access = useAccess();
  const all: Why[] = kind === 'company' ? ['gstin', 'phone', 'email', 'name'] : ['phone', 'email', 'name'];
  const [by, setBy] = useState<Why[]>(all);
  const [skip, setSkip] = useState(0);
  const [data, setData] = useState<Scan | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [merging, setMerging] = useState<string[] | null>(null);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState('');
  const [round, setRound] = useState(0);
  const [busy, once] = useOnce();
  const mayMerge = can(access, kind, 'edit') && can(access, kind, 'delete');
  const byKey = by.join(',');

  useEffect(() => {
    let live = true;
    if (!byKey) return;
    api<Scan>(`/merge/${kind}/duplicates`, { method: 'POST', body: { by: byKey.split(','), skip } })
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
        // After the last group of a page is dealt with, the page before it shows.
        if (!d.groups.length && skip > 0) setSkip(Math.max(0, skip - d.page_size));
        if (d.merged) onMerged(`${d.merged === 1 ? 'One exact duplicate was' : `${d.merged} exact duplicates were`} merged automatically. You find them in the recycle bin.`);
      })
      .catch((err) => live && setError(err));
    return () => { live = false; };
    // onMerged is a new function each time the page draws; the scan runs again only for what is asked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, byKey, skip, round]);
  const again = useCallback(() => { setError(null); setRound((n) => n + 1); }, []);

  const notSame = async (ids: string[]) => {
    setFailed('');
    try {
      await api(`/merge/${kind}/not-duplicates`, { method: 'POST', body: { ids } });
      setNotice('Noted. They will not be shown as the same again.');
      again();
    } catch (err) {
      setFailed(err instanceof Error ? err.message : 'Could not save');
    }
  };
  const setAuto = async (on: boolean) => {
    setFailed('');
    try {
      await api('/crm-settings', { method: 'PUT', body: { auto_merge_duplicates: on } });
      setNotice(on ? 'On. Exact duplicates are merged when somebody looks for duplicates.' : 'Off. Nothing is merged automatically.');
      again();
    } catch (err) {
      setFailed(err instanceof Error ? err.message : 'Could not save');
    }
  };

  // The merge has the screen to itself: one dialog at a time.
  if (merging) {
    return <MergeDialog kind={kind} ids={merging} onClose={() => setMerging(null)} onMerged={(m) => { setMerging(null); setNotice(m); again(); onMerged(m); }} />;
  }
  return (
    <Modal wide title={`Duplicate ${MANY[kind]}`} onClose={onClose}>
      <fieldset className="flex flex-wrap items-center gap-4">
        <legend className="sr-only">Compare by</legend>
        <span aria-hidden="true" className="text-sm font-medium text-ink-700">Compare by</span>
        {all.map((w) => (
          <label key={w} className="flex items-center gap-2 text-base">
            <input type="checkbox" checked={by.includes(w)} onChange={(e) => { setSkip(0); setData(null); setBy(all.filter((x) => (x === w ? e.target.checked : by.includes(x)))); }} />
            {w === 'gstin' ? 'GSTIN' : w[0].toUpperCase() + w.slice(1)}
          </label>
        ))}
      </fieldset>
      {data && (
        <label className="flex items-start gap-2 text-base">
          <input type="checkbox" className="mt-1" checked={data.auto_merge} disabled={busy || !hasRight(access, 'crm_settings')} onChange={(e) => void once(() => setAuto(e.target.checked))} />
          <span>
            Merge exact duplicates automatically
            <span className="block text-sm text-ink-500">
              Only {MANY[kind]} with the same phone{kind === 'company' ? ', email or GSTIN' : ' or email'}, the same name, the same owner and no field that differs. This is for the whole company{hasRight(access, 'crm_settings') ? '.' : ', and only people who can change CRM settings can change it.'}
            </span>
          </span>
        </label>
      )}
      {notice && <p role="status" className="rounded-lg border border-success-line bg-success-subtle p-3 text-base">{notice}</p>}
      {failed && <p role="alert" className="text-base text-danger-text">{failed}</p>}
      {!by.length ? (
        <p className="py-6 text-center text-base text-ink-500">Choose at least one thing to compare by.</p>
      ) : error ? (
        <ErrorState error={error} onRetry={again} what={MANY[kind]} />
      ) : !data ? (
        <div role="status" aria-label="Looking for duplicates" className="flex flex-col gap-2">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : data.total === 0 ? (
        <p className="py-6 text-center text-base text-ink-500">No duplicates found among the {MANY[kind]} you can see.</p>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {data.groups.map((g) => {
              const editable = g.records.filter((r) => r.can_edit).map((r) => r.id);
              return (
                <li key={g.records.map((r) => r.id).join()} className="flex flex-col gap-2 rounded-lg border border-line p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-ink-700">{g.why.map((w, i) => (i ? WHY[w].toLowerCase().replace('gstin', 'GSTIN') : WHY[w])).join(', ')}</span>
                    <span className="flex gap-2">
                      {can(access, kind, 'edit') && <Button size="sm" disabled={busy} onClick={() => void once(() => notSame(g.records.map((r) => r.id)))}>Not a duplicate</Button>}
                      {mayMerge && editable.length > 1 && <Button size="sm" variant="primary" onClick={() => setMerging(editable)}>Merge…</Button>}
                    </span>
                  </div>
                  <ul className="flex flex-col gap-1 text-base">
                    {g.records.map((r) => (
                      <li key={r.id}>
                        <span className="font-medium">{r.name}</span>
                        <span className="text-ink-500">
                          {[r.company, r.gstin, r.phone && formatPhone(r.phone), r.email, r.owner ?? 'No owner'].filter(Boolean).map((x) => ` · ${x as string}`).join('')}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {g.count > g.records.length && <p className="text-sm text-ink-500">And {g.count - g.records.length} more. They show after these are merged.</p>}
                </li>
              );
            })}
          </ul>
          {data.total > data.page_size && (
            <div className="flex items-center justify-between text-sm text-ink-500">
              <Button size="sm" disabled={skip === 0} onClick={() => setSkip(Math.max(0, skip - data.page_size))}>Previous</Button>
              <span>{skip + 1} to {Math.min(skip + data.page_size, data.total)} of {data.total.toLocaleString('en-IN')} groups</span>
              <Button size="sm" disabled={skip + data.page_size >= data.total} onClick={() => setSkip(skip + data.page_size)}>Next</Button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
