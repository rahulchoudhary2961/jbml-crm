'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, StatusChip, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../tasks/task-ui';

type BinType = 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'item' | 'task';
interface BinItem {
  type: BinType;
  id: string;
  name: string;
  detail: string | null;
  deleted_at: string;
  deleted_by_name: string | null;
  days_left: number;
}
interface BinData {
  items: BinItem[];
  counts: Record<string, number>;
  days: number;
  admin: boolean;
}

const TYPES: { id: BinType | ''; label: string }[] = [
  { id: '', label: 'Everything' },
  { id: 'lead', label: 'Leads' },
  { id: 'deal', label: 'Deals' },
  { id: 'contact', label: 'Contacts' },
  { id: 'company', label: 'Companies' },
  { id: 'quote', label: 'Quotes' },
  // Items of the company's own record types (CRM-47); the detail column names the type.
  { id: 'item', label: 'Record types' },
  { id: 'task', label: 'Tasks' },
];
const TYPE_NOUN: Record<BinType, string> = { lead: 'Lead', deal: 'Deal', contact: 'Contact', company: 'Company', quote: 'Quote', item: 'Item', task: 'Task' };
const key = (i: { type: string; id: string }) => `${i.type}:${i.id}`;

/**
 * The recycle bin (CRM-29), like Bitrix24's: deleted leads, deals, contacts, companies and quotes wait here for 30 days with
 * their history, products and links, and can be restored. Everyone sees what they deleted; owners and admins see everything and
 * can destroy records early.
 */
export function BinView() {
  const [data, setData] = useState<BinData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [type, setType] = useState<BinType | ''>('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();

  const load = useCallback(() => {
    const qs = new URLSearchParams();
    if (type) qs.set('type', type);
    if (q) qs.set('q', q);
    api<BinData>(`/recycle-bin?${qs}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch(setError);
  }, [type, q]);
  useEffect(() => {
    // Loading the bin when the filters change is what this effect is for.
    load();
  }, [load]);
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const items = data?.items ?? [];
  const total = Object.values(data?.counts ?? {}).reduce((a, b) => a + b, 0);
  const chosen = items.filter((i) => selected.has(key(i)));
  const toggle = (i: BinItem) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(key(i))) n.delete(key(i));
      else n.add(key(i));
      return n;
    });

  const run = async (path: string, body: unknown, done: (r: { restored?: number; skipped?: number; removed?: number }) => string) => {
    setProblem('');
    try {
      const r = await api<{ restored?: number; skipped?: number; removed?: number }>(path, { method: 'POST', body });
      setNotice(done(r));
      setSelected(new Set());
      load();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'That did not work');
    }
  };
  const restore = (list: BinItem[]) =>
    void once(() =>
      run('/recycle-bin/restore', { items: list.map((i) => ({ type: i.type, id: i.id })) }, (r) => `${r.restored} restored.${r.skipped ? ` ${r.skipped} could not be restored (older than ${data?.days} days, or deleted by someone else).` : ''}`),
    );
  const destroy = async (list: BinItem[] | 'all') => {
    const what = list === 'all' ? `Destroy everything in the bin (${total})?` : `Destroy ${list.length} record${list.length === 1 ? '' : 's'} for good?`;
    if (!(await confirmAction(`${what} They cannot be brought back.`))) return;
    void once(() => run('/recycle-bin/purge', list === 'all' ? { all: true } : { items: list.map((i) => ({ type: i.type, id: i.id })) }, (r) => `${r.removed} destroyed.`));
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <h1 className="text-3xl font-semibold">Recycle bin</h1>
        <p className="text-base text-ink-500">
          Deleted leads, deals, contacts, companies and quotes wait here for {data?.days ?? 30} days, with their history and links, and can be restored. After that they are destroyed.
        </p>
      </div>

      {error ? (
        <ErrorState error={error} what="recycle bin" onRetry={load} />
      ) : !data ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading the bin…
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <nav aria-label="Kind of record" className="flex flex-wrap gap-1">
              {TYPES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-current={type === t.id}
                  onClick={() => {
                    setType(t.id);
                    setSelected(new Set());
                  }}
                  className={cn('rounded-md px-3 py-1 text-base', type === t.id ? 'bg-surface-muted font-medium' : 'text-ink-500 hover:bg-surface-subtle')}
                >
                  {t.label}
                  {t.id ? <span className="ml-1 text-sm text-ink-500">{data.counts[t.id] ?? 0}</span> : <span className="ml-1 text-sm text-ink-500">{total}</span>}
                </button>
              ))}
            </nav>
            <input type="search" aria-label="Search the bin" placeholder="Search the bin" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 w-64 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring" />
            <span className="flex-1" />
            {data.admin && (
              <Button variant="danger" disabled={total === 0 || busy} onClick={() => destroy('all')}>
                Empty the bin
              </Button>
            )}
          </div>

          {notice && (
            <p role="status" className="rounded-md border border-success-line bg-success-faint p-2 text-sm text-success-strong">
              {notice}
            </p>
          )}
          {problem && (
            <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-2 text-sm text-danger-strong">
              {problem}
            </p>
          )}

          {chosen.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-ink p-2 text-sm text-white">
              <span className="px-2">{chosen.length} selected</span>
              <Button size="sm" disabled={busy} onClick={() => restore(chosen)}>
                Restore
              </Button>
              {data.admin && (
                <Button size="sm" variant="danger" disabled={busy} onClick={() => destroy(chosen)}>
                  Destroy for good
                </Button>
              )}
              <Button size="sm" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </div>
          )}

          {total === 0 ? (
            <StateBox title="The recycle bin is empty">
              When you delete a lead, deal, contact, company or quote it comes here first, and stays for {data.days} days in case you change your mind.
            </StateBox>
          ) : items.length === 0 ? (
            <StateBox title="Nothing matches" action={<Button onClick={() => { setType(''); setSearch(''); }}>Show everything</Button>}>
              No deleted record fits what you chose.
            </StateBox>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full min-w-[40rem] text-left text-base">
                <thead className="border-b border-line bg-surface-subtle text-sm text-ink-500">
                  <tr>
                    <th scope="col" className="w-10 p-3">
                      <input
                        type="checkbox"
                        aria-label="Select all shown"
                        checked={chosen.length === items.length}
                        onChange={(e) => setSelected(e.target.checked ? new Set(items.map(key)) : new Set())}
                      />
                    </th>
                    <th scope="col" className="p-3 font-medium">Record</th>
                    <th scope="col" className="p-3 font-medium">Deleted</th>
                    <th scope="col" className="p-3 font-medium">By</th>
                    <th scope="col" className="p-3 font-medium">Time left</th>
                    <th scope="col" className="w-24 p-3">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {items.map((i) => (
                    <tr key={key(i)} className={cn(selected.has(key(i)) && 'bg-surface-subtle')}>
                      <td className="p-3">
                        <input type="checkbox" aria-label={`Select ${i.name}`} checked={selected.has(key(i))} onChange={() => toggle(i)} />
                      </td>
                      <td className="p-3">
                        <span className="font-medium">{i.name}</span>
                        <span className="ml-2"><StatusChip tone="neutral">{TYPE_NOUN[i.type]}</StatusChip></span>
                        {i.detail && <p className="text-sm text-ink-500">{i.detail}</p>}
                      </td>
                      <td className="whitespace-nowrap p-3 text-ink-700">{formatDateTime(i.deleted_at)}</td>
                      <td className="p-3 text-ink-700">{i.deleted_by_name ?? '—'}</td>
                      <td className="whitespace-nowrap p-3">
                        <StatusChip tone={i.days_left <= 3 ? 'warning' : 'neutral'}>
                          {i.days_left} day{i.days_left === 1 ? '' : 's'}
                        </StatusChip>
                      </td>
                      <td className="p-3 text-right">
                        <Button size="sm" disabled={busy} onClick={() => restore([i])}>
                          Restore
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-sm text-ink-500">
            Restored records come back with their history and links. Leads you restore are in <Link href="/leads" className="text-primary hover:underline">Leads</Link> again, and so on.
          </p>
        </>
      )}
    </div>
  );
}
