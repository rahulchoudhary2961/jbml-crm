'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, confirmAction } from '@/components/ui';
import { RestoreName } from '@/components/crm/RestoreName';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { LIST_INFO, setCrmLists, type CrmLists, type ListKey } from '@/lib/crm-lists';
import { isAdmin, useMe } from '@/lib/session';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Row {
  /** Existing values keep their id; new ones have none until saved. */
  id: string | null;
  key: string;
  name: string;
  is_system: boolean;
  default_name?: string | null;
  in_use: number;
}

const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
const KEYS = Object.keys(LIST_INFO) as ListKey[];

/**
 * Dropdown lists (CRM-27), like Bitrix24's "Statuses and dropdowns": each company edits its own sources, types,
 * industries, sizes, deal types, salutations and call results. Renaming a value changes it on every record that
 * holds it. Default sources can be renamed but not removed. Only the owner and admins edit.
 */
export function ListsView() {
  const me = useMe();
  const admin = isAdmin(me);
  const [data, setData] = useState<CrmLists | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [active, setActive] = useState<ListKey>('source');
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, once] = useOnce();

  const toRows = (d: CrmLists, key: ListKey): Row[] => d.lists[key].items.map((i) => ({ id: i.id, key: i.id, name: i.name, is_system: i.is_system, default_name: i.default_name, in_use: i.in_use }));

  const load = useCallback(() => {
    api<CrmLists>('/crm-lists')
      .then((d) => {
        setData(d);
        setCrmLists(d);
        setError(null);
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    // Loading the lists when the page opens is what this effect is for.
    load();
  }, [load]);
  useEffect(() => {
    if (data) {
      setRows(toRows(data, active));
      setDirty(false);
      setFilter('');
    }
  }, [data, active]);

  const max = data?.max_items ?? 100;
  const maxName = data?.max_name ?? 50;
  const unlisted = data?.lists[active].unlisted ?? [];

  const change = (key: string, name: string) => {
    setRows((r) => r.map((x) => (x.key === key ? { ...x, name } : x)));
    setDirty(true);
    setSaved(false);
  };
  const shift = (key: string, by: -1 | 1) => {
    setRows((r) => {
      const i = r.findIndex((x) => x.key === key);
      const j = i + by;
      if (i < 0 || j < 0 || j >= r.length) return r;
      const next = [...r];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
    setDirty(true);
    setSaved(false);
  };
  const add = (name = '') => {
    setRows((r) => [...r, { id: null, key: `new-${Date.now()}-${r.length}`, name, is_system: false, in_use: 0 }]);
    setDirty(true);
    setSaved(false);
  };
  const remove = (key: string) => {
    setRows((r) => r.filter((x) => x.key !== key));
    setDirty(true);
    setSaved(false);
  };

  const save = async () => {
    setSaveError('');
    try {
      const d = await api<CrmLists>(`/crm-lists/${active}`, { method: 'PUT', body: { items: rows.map((r) => ({ id: r.id ?? undefined, name: r.name })) } });
      // The server answers with every list, so other screens pick up the new names at once.
      setData(d);
      setCrmLists(d);
      setSaved(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save the list');
    }
  };

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? rows.filter((r) => r.name.toLowerCase().includes(q)) : rows;
  }, [rows, filter]);
  const atLimit = rows.length >= max;
  const info = LIST_INFO[active];

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Dropdown lists</h1>
        <p className="text-base text-ink-500">The choices people pick from on leads, deals, contacts and companies. Rename a value and every record that has it changes too.</p>
      </div>

      {error ? (
        <ErrorState error={error} what="dropdown lists" onRetry={load} />
      ) : !data || !me ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading the lists…
        </div>
      ) : !admin ? (
        <StateBox title="You don't have access">Only the owner or an admin can change the dropdown lists. You can still pick from them on any record.</StateBox>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[14rem_1fr]">
          <nav aria-label="Lists" className="flex flex-row flex-wrap gap-1 md:flex-col">
            {KEYS.map((k) => (
              <button
                key={k}
                type="button"
                aria-current={k === active}
                onClick={async () => {
                  if (dirty && !(await confirmAction('Discard the changes to this list?'))) return;
                  setActive(k);
                }}
                className={cn('flex items-center justify-between rounded-md px-3 py-2 text-left text-base hover:bg-surface-subtle', k === active && 'bg-surface-muted font-medium')}
              >
                {LIST_INFO[k].title}
                <span className="text-sm text-ink-500">{data.lists[k].items.length}</span>
              </button>
            ))}
          </nav>

          <section aria-label={info.title} className="flex flex-col gap-3">
            <div>
              <h2 className="text-lg font-semibold">{info.title}</h2>
              <p className="text-base text-ink-500">{info.text}</p>
            </div>

            {rows.length > 10 && (
              <input type="search" aria-label={`Search ${info.title}`} placeholder="Search this list" value={filter} onChange={(e) => setFilter(e.target.value)} className={cn(field, 'w-64')} />
            )}

            {rows.length === 0 ? (
              <StateBox title="No values yet" action={<Button onClick={() => add()}>Add the first value</Button>}>
                Nothing to pick from on {info.title.toLowerCase()} until you add a value.
              </StateBox>
            ) : shown.length === 0 ? (
              <StateBox title="No values match">Nothing in this list matches “{filter}”.</StateBox>
            ) : (
              <ol className="flex flex-col gap-2">
                {shown.map((r) => {
                  const i = rows.findIndex((x) => x.key === r.key);
                  return (
                    <li key={r.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-2">
                      <span className="w-6 text-sm text-ink-500">{i + 1}</span>
                      <input
                        aria-label={`Name of value ${i + 1}`}
                        className={cn(field, 'min-w-48 flex-1')}
                        value={r.name}
                        maxLength={maxName}
                        placeholder="Value"
                        onChange={(e) => change(r.key, e.target.value)}
                      />
                      <RestoreName name={r.name} original={r.default_name} onRestore={(n) => change(r.key, n)} />
                      {r.is_system && <span className="text-sm text-ink-500">Default</span>}
                      {r.id && <span className="text-sm text-ink-500">{r.in_use === 0 ? 'Not used' : `Used on ${r.in_use} record${r.in_use === 1 ? '' : 's'}`}</span>}
                      <Button size="sm" aria-label={`Move ${r.name || 'value'} up`} disabled={i === 0 || !!filter} onClick={() => shift(r.key, -1)}>
                        ↑
                      </Button>
                      <Button size="sm" aria-label={`Move ${r.name || 'value'} down`} disabled={i === rows.length - 1 || !!filter} onClick={() => shift(r.key, 1)}>
                        ↓
                      </Button>
                      <Button size="sm" variant="danger" disabled={r.is_system} title={r.is_system ? 'Default values can be renamed, not removed' : undefined} onClick={() => remove(r.key)}>
                        Remove
                      </Button>
                    </li>
                  );
                })}
              </ol>
            )}

            {unlisted.length > 0 && (
              <div className="rounded-md border border-warning-line bg-warning-faint p-3 text-sm">
                <p className="font-medium text-warning-strong">Records use values that are not in this list</p>
                <p className="mb-2 text-ink-700">They stay as they are. Add one to make it a choice.</p>
                <div className="flex flex-wrap gap-2">
                  {unlisted.map((u) => (
                    <Button key={u.name} size="sm" disabled={atLimit || rows.some((r) => r.name.toLowerCase() === u.name.toLowerCase())} onClick={() => add(u.name)}>
                      Add “{u.name}” ({u.count})
                    </Button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => add()} disabled={atLimit}>
                Add a value
              </Button>
              {atLimit && (
                <p role="status" className="text-sm text-ink-500">
                  You have reached the limit of {max} values. Remove one to add another.
                </p>
              )}
              <span className="flex-1" />
              {saved && !dirty && (
                <p role="status" className="text-sm text-success-strong">
                  Saved.
                </p>
              )}
              <Button variant="primary" disabled={!dirty || busy} onClick={() => void once(save)}>
                Save {info.title.toLowerCase()}
              </Button>
            </div>
            {saveError && (
              <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">
                {saveError}
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
