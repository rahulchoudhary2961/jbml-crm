'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Modal, Skeleton } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { can, useAccess } from '@/lib/access';
import { formatCustomValue, recordNamesFor, useCustomFields } from '@/lib/custom-fields';
import { formatDate, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '@/app/(workspace)/tasks/task-ui';

export type MergeKind = 'contact' | 'company' | 'deal';
const MANY: Record<MergeKind, string> = { contact: 'contacts', company: 'companies', deal: 'deals' };
const LINK_WORDS: Record<string, [string, string]> = {
  deals: ['deal', 'deals'], people: ['person', 'people'], documents: ['quote or invoice', 'quotes and invoices'], activities: ['activity', 'activities'], tasks: ['task', 'tasks'],
};

interface Preview {
  records: { id: string; name: string; created_at: string; owner: string | null; links?: Record<string, number>; products?: number }[];
  /** Only the fields that differ, with the values of the records that have one. */
  fields: { key: string; label: string; custom: boolean; values: Record<string, unknown> }[];
  phones: string[];
  emails: string[];
  left_out: string[];
}

/**
 * The Merge button of a list's bar for ticked rows (CRM-01, CRM-22). It shows itself for 2 to 20 records, to people who may edit and
 * delete them; the server checks both rights again for each record. `onMerged` gets the sentence to show and should reload the list.
 */
export function MergeButton({ kind, ids, onMerged }: { kind: MergeKind; ids: string[]; onMerged: (message: string) => void }) {
  const access = useAccess();
  const [open, setOpen] = useState<string[] | null>(null);
  if (ids.length < 2 || !access || !can(access, kind, 'edit') || !can(access, kind, 'delete')) return null;
  return (
    <>
      <Button size="sm" disabled={ids.length > 20} title={ids.length > 20 ? 'Merge at most 20 records at a time' : undefined} onClick={() => setOpen(ids)}>Merge…</Button>
      {open && <MergeDialog kind={kind} ids={open} onClose={() => setOpen(null)} onMerged={(m) => { setOpen(null); onMerged(m); }} />}
    </>
  );
}

/** Choose the record to keep and, where they differ, whose value it takes. */
export function MergeDialog({ kind, ids, onClose, onMerged }: { kind: MergeKind; ids: string[]; onClose: () => void; onMerged: (message: string) => void }) {
  const [data, setData] = useState<Preview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [keep, setKeep] = useState('');
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [products, setProducts] = useState<'keep' | 'all'>('keep');
  const [names, setNames] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState('');
  const [busy, once] = useOnce();
  const fields = useCustomFields(kind);
  const [team, setTeam] = useState<Person[]>([]);
  const key = ids.join(',');

  const load = useCallback(() => {
    api<Preview>(`/merge/${kind}/preview`, { method: 'POST', body: { ids: key.split(',') } })
      .then((d) => {
        // The one that is used most is the likely one to keep; among equals, the first.
        const used = (r: Preview['records'][number]) => Object.values(r.links ?? {}).reduce((n, x) => n + x, 0) + (r.products ?? 0);
        setKeep([...d.records].sort((a, b) => used(b) - used(a))[0].id);
        setData(d);
        setError(null);
      })
      .catch(setError);
  }, [kind, key]);
  useEffect(() => {
    // Reading the records when the dialog opens is what this effect is for.
    load();
  }, [load]);
  useEffect(() => {
    if (!data || !fields) return;
    let live = true;
    if (fields.some((f) => f.type === 'person' && data.fields.some((x) => x.key === f.code))) void api<{ people: Person[] }>('/people').then((d) => live && setTeam(d.people)).catch(() => {});
    const rows = data.records.map((r) => ({ custom: Object.fromEntries(data.fields.filter((f) => f.custom).map((f) => [f.key, f.values[r.id]])) }));
    void recordNamesFor(fields, rows).then((n) => live && setNames(n)).catch(() => {});
    return () => { live = false; };
  }, [data, fields]);

  const save = async () => {
    setFailed('');
    try {
      const r = await api<{ merged: number; name: string; left_out: string[] }>(`/merge/${kind}`, { method: 'POST', body: { keep_id: keep, ids, fields: picks, ...(kind === 'deal' ? { products } : {}) } });
      onMerged(`Merged ${r.merged + 1} ${MANY[kind]} into “${r.name}”. The other${r.merged === 1 ? ' one is' : 's are'} in the recycle bin for 30 days.${r.left_out.length ? ` Did not fit: ${r.left_out.join(', ')}.` : ''}`);
    } catch (err) {
      setFailed(err instanceof Error ? err.message : 'Could not merge them');
    }
  };

  const text = (f: Preview['fields'][number], id: string) => {
    if (!(id in f.values)) return '';
    const own = f.custom ? fields?.find((x) => x.code === f.key) : undefined;
    return own ? formatCustomValue(own, f.values[id], { people: team, names }) : String(f.values[id]);
  };
  const withLines = data?.records.filter((r) => (r.products ?? 0) > 0) ?? [];
  const chosen = (f: Preview['fields'][number]) => picks[f.key] ?? (keep in f.values ? keep : data?.records.find((r) => r.id in f.values)?.id);

  return (
    <Modal wide title={`Merge ${ids.length} ${MANY[kind]}`} onClose={onClose}>
      {error ? (
        <ErrorState error={error} onRetry={load} what={MANY[kind]} />
      ) : !data ? (
        <div role="status" aria-label="Loading the records" className="flex flex-col gap-2">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <>
          <p className="text-base text-ink-500">
            Everything linked to the others moves to the {kind} you keep: {kind === 'deal' ? 'quotes, invoices, activities, tasks, notes and files' : 'deals, quotes, invoices, activities, tasks, notes and files'}. The others go to the recycle bin.
          </p>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="w-32 p-2 align-top font-medium text-ink-700">Keep</th>
                  {data.records.map((r) => (
                    <th key={r.id} scope="col" className={cn('min-w-48 p-2 align-top font-normal', r.id === keep && 'bg-info-subtle')}>
                      <label className="flex items-start gap-2">
                        <input type="radio" name="keep" className="mt-1" checked={r.id === keep} onChange={() => setKeep(r.id)} />
                        <span>
                          <span className="block font-medium">{r.name}</span>
                          <span className="block text-ink-500">Added {formatDate(r.created_at)}{r.owner ? `, ${r.owner}` : ''}</span>
                          {Object.entries(r.links ?? {}).map(([k, n]) => (
                            <span key={k} className="block text-ink-500">{n.toLocaleString('en-IN')} {LINK_WORDS[k]?.[n === 1 ? 0 : 1] ?? k}</span>
                          ))}
                          {!!r.products && <span className="block text-ink-500">{r.products} product {r.products === 1 ? 'line' : 'lines'}</span>}
                        </span>
                      </label>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.fields.map((f) => (
                  <tr key={f.key} className="border-b border-line last:border-b-0">
                    <th scope="row" className="p-2 align-top font-medium text-ink-700">{f.label}</th>
                    {data.records.map((r) => (
                      <td key={r.id} className={cn('p-2 align-top', r.id === keep && 'bg-info-subtle')}>
                        {r.id in f.values ? (
                          <label className="flex items-start gap-2">
                            <input type="radio" name={`f-${f.key}`} className="mt-1" checked={chosen(f) === r.id} onChange={() => setPicks((p) => ({ ...p, [f.key]: r.id }))} />
                            <span className="break-words">{text(f, r.id)}</span>
                          </label>
                        ) : (
                          <span className="text-ink-500">Empty</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-base text-ink-500">{data.fields.length === 0 && 'The fields do not differ. '}What is empty on the {kind} you keep is filled from the others.</p>
          {kind !== 'deal' && data.phones.length + data.emails.length > 0 && (
            <p className="text-base text-ink-500">All phones and emails are kept: {[...data.phones, ...data.emails].join(', ')}.</p>
          )}
          {data.left_out.length > 0 && (
            <p className="rounded-lg border border-warning-line bg-warning-subtle p-3 text-base">
              A {kind} can have 10 phones and 10 emails. {data.left_out.length === 1 ? 'One does' : `${data.left_out.length} do`} not fit and will only be written on the timeline.
            </p>
          )}
          {withLines.length > 0 && (
            <fieldset className="flex flex-col gap-1">
              <legend className="text-sm font-medium text-ink-700">Products</legend>
              <label className="flex items-center gap-2 text-base">
                <input type="radio" name="products" checked={products === 'keep'} onChange={() => setProducts('keep')} /> Keep only the products of the deal you keep
              </label>
              <label className="flex items-center gap-2 text-base">
                <input type="radio" name="products" checked={products === 'all'} onChange={() => setProducts('all')} /> Put the products of all these deals together
              </label>
            </fieldset>
          )}
          {failed && <p role="alert" className="text-base text-danger-text">{failed}</p>}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!keep} onClick={() => void once(save)}>Merge</Button>
          </div>
        </>
      )}
    </Modal>
  );
}
