'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Skeleton, fieldClass, confirmAction } from '@/components/ui';
import { InlineCell } from '@/components/crm/InlineCell';
import { api, ApiError } from '@/lib/api';
import { useAccess } from '@/lib/access';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Unit {
  id: string;
  code: string;
  name: string;
  position: number;
  in_use: boolean;
}
interface UnitList {
  units: Unit[];
  max: number;
}

/**
 * Settings → Units of measurement (CRM-42): the list the catalogue and product lines pick a unit from. Renaming a unit's short name
 * renames it on the catalogue's products; removing one leaves the products that use it as they are.
 */
export function UnitsView() {
  const access = useAccess();
  const canChange = !access || access.rights.crm_settings === true;
  const [data, setData] = useState<UnitList | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState('');
  const [f, setF] = useState({ code: '', name: '' });
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, once] = useOnce();

  const load = useCallback(async () => {
    try {
      setData(await api<UnitList>('/units'));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    // Loading the list when the page opens is what this effect is for.
    void load();
  }, [load]);

  const call = async (fn: () => Promise<UnitList>, ok: string) => {
    try {
      setData(await fn());
      setNotice({ ok: true, text: ok });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof ApiError && err.status === 402 ? 'You have the most units a company can have.' : err instanceof Error ? err.message : 'Could not save' });
    }
  };
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    void once(async () => {
      await call(() => api<UnitList>('/units', { method: 'POST', body: { code: f.code, name: f.name || undefined } }), `“${f.code.trim()}” added.`);
      setF({ code: '', name: '' });
    });
  };
  const move = (i: number, by: number) => {
    if (!data) return;
    const ids = data.units.map((u) => u.id);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void call(() => api<UnitList>('/units/order', { method: 'PUT', body: { ids } }), 'Order saved.');
  };
  const remove = async (u: Unit) => {
    if (u.in_use && !(await confirmAction(`Products use “${u.code}”. They keep it, but it leaves the list. Remove it?`, { confirmLabel: 'Remove' }))) return;
    void call(() => api<UnitList>(`/units/${u.id}`, { method: 'DELETE' }), `“${u.code}” removed.`);
  };

  const q = search.trim().toLowerCase();
  const units = (data?.units ?? []).filter((u) => !q || u.code.toLowerCase().includes(q) || u.name.toLowerCase().includes(q));
  const atLimit = data ? data.units.length >= data.max : false;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Units of measurement</h1>
        <p className="text-base text-ink-500">The units your catalogue and product lines use, like piece, kg, metre or hour.</p>
      </div>
      {!canChange && <p className="rounded-lg border border-line bg-surface-subtle p-3 text-sm text-ink-700">You can see the units. Only people with the “CRM settings” right can change them.</p>}
      {canChange && data && (
        <form onSubmit={add} className="flex flex-wrap items-end gap-2 rounded-lg border border-line bg-surface p-4" aria-label="Add a unit">
          <Labeled label="Short name">
            <input className={`${fieldClass} w-32`} value={f.code} maxLength={20} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="roll" required />
          </Labeled>
          <Labeled label="Name (optional)">
            <input className={`${fieldClass} w-56`} value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Roll" />
          </Labeled>
          <Button type="submit" variant="primary" loading={busy} disabled={atLimit || !f.code.trim()}>
            Add unit
          </Button>
          {atLimit && <p className="w-full text-sm text-ink-500">You have {data.max} units, the most a company can have.</p>}
        </form>
      )}
      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-sm text-ink-700' : 'text-sm text-danger-text'}>
          {notice.text}
        </p>
      )}
      {error ? (
        <ErrorState error={error} onRetry={() => void load()} what="units" />
      ) : data === null ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : data.units.length === 0 ? (
        <StateBox title="No units yet">Add the units you sell in. Products can also be saved with no unit.</StateBox>
      ) : (
        <>
          <input type="search" aria-label="Search units" placeholder="Search units" className={`${fieldClass} max-w-sm`} value={search} onChange={(e) => setSearch(e.target.value)} />
          {units.length === 0 ? (
            <StateBox title="Nothing matches" action={<Button onClick={() => setSearch('')}>Clear the search</Button>}>
              Try a different name.
            </StateBox>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full text-sm">
                <thead className="bg-surface-subtle text-ink-500">
                  <tr>
                    <th className="p-3 text-left">Short name</th>
                    <th className="p-3 text-left">Name</th>
                    <th className="p-3 text-left">Used by products</th>
                    <th className="p-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {units.map((u) => {
                    const i = data.units.findIndex((x) => x.id === u.id);
                    return (
                      <tr key={u.id} className="hover:bg-surface-subtle">
                        <td className="p-3 font-mono">
                          <InlineCell label="Short name" display={u.code} raw={u.code} canEdit={canChange} onSave={async (v) => setData(await api<UnitList>(`/units/${u.id}`, { method: 'PUT', body: { code: v } }))} />
                        </td>
                        <td className="p-3">
                          <InlineCell label="Name" display={u.name} raw={u.name} canEdit={canChange} onSave={async (v) => setData(await api<UnitList>(`/units/${u.id}`, { method: 'PUT', body: { name: v } }))} />
                        </td>
                        <td className="p-3 text-ink-700">{u.in_use ? 'Yes' : 'No'}</td>
                        <td className="whitespace-nowrap p-3 text-right">
                          {canChange && (
                            <span className="flex justify-end gap-2">
                              {!q && (
                                <>
                                  <Button size="sm" disabled={i === 0} aria-label={`Move ${u.code} up`} onClick={() => move(i, -1)}>
                                    ↑
                                  </Button>
                                  <Button size="sm" disabled={i === data.units.length - 1} aria-label={`Move ${u.code} down`} onClick={() => move(i, 1)}>
                                    ↓
                                  </Button>
                                </>
                              )}
                              <Button size="sm" onClick={() => remove(u)}>
                                Remove
                              </Button>
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
