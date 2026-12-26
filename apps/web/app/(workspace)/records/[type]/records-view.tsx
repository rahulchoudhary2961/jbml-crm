'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { BoardSettings, CardFields, QuickAdd, useCardSetup } from '@/components/crm/BoardFields';
import { MoveSelect } from '@/components/crm/MoveSelect';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Skeleton, StatusChip, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { CustomFilters } from '@/components/crm/CustomFilters';
import { InlineCell, customInline } from '@/components/crm/InlineCell';
import { NewItemDialog } from '@/components/crm/ItemForm';
import { RestartProgress, RestartRules } from '@/components/crm/RestartRules';
import { BulkObserversDialog } from '@/components/crm/Observers';
import { ItemImport } from '@/components/crm/ItemImport';
import { SavedViewsBar, type ColumnSpec, type SavedView, type ViewState } from '@/components/crm/SavedViews';
import { stageTone } from '@/components/crm/StageColor';
import { api, ApiError } from '@/lib/api';
import { downloadExport, type ExportFormat } from '@/lib/csv';
import { ExportMenu } from '@/components/crm/ExportMenu';
import { formatCustomValue, recordNamesFor, SORTABLE_TYPES, useCustomFields } from '@/lib/custom-fields';
import { formatDay, rupees } from '@/lib/deals';
import { refreshRecordTypes, typeEntity, type Item, type RecordType } from '@/lib/record-types';
import type { Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';
import { TypeBadge } from '@/components/crm/TypeBadge';

const PAGE = 50;
const MAX_BULK = 5000;
const BASE_COLUMNS: ColumnSpec[] = [
  { id: 'stage', label: 'Stage' },
  { id: 'owner', label: 'Owner' },
  { id: 'amount', label: 'Amount' },
  { id: 'created', label: 'Created' },
  { id: 'updated', label: 'Changed' },
];
const DEFAULT_COLUMNS = ['stage', 'owner', 'amount', 'updated'];
type Filters = { search: string; stage: string; owner: string; from: string; to: string; sort: string; dir: string };
const EMPTY: Filters = { search: '', stage: '', owner: '', from: '', to: '', sort: 'updated', dir: 'desc' };
interface ListAnswer {
  items: Item[];
  total: number;
  amount: number;
}
interface Column {
  stage: RecordType['stages'][number];
  total: number;
  amount: number;
  items: Item[];
}

const qs = (f: Filters, custom: Record<string, string>, extra: Record<string, string | number> = {}) => {
  const p = new URLSearchParams();
  // The usual order is asked for by saying nothing: then items that need someone come first (CRM-32), as on the board.
  const order = f.sort === EMPTY.sort && f.dir === EMPTY.dir ? { sort: '', dir: '' } : {};
  for (const [k, v] of Object.entries({ ...f, ...order, ...custom, ...extra })) if (v !== '' && v !== undefined) p.set(k, String(v));
  return p.toString();
};
const inr = (paise: number | null | undefined) => (paise === null || paise === undefined ? '—' : rupees(paise));

/**
 * The list and board of one of the company's own record types (CRM-47): one screen for every type, read from the type's settings, so a
 * new type needs no code. Server-side filter, sort, paging and search; saved views; inline edit; bulk hand over, move and delete; a board
 * by stage with drag (or "Move to"); export with the export right.
 */
export function RecordsView({ typeId }: { typeId: string }) {
  const router = useRouter();
  const [type, setType] = useState<RecordType | null>(null);
  const [typeError, setTypeError] = useState<unknown>(null);
  const [canManage, setCanManage] = useState(false);
  const [layout, setLayout] = useState<'list' | 'board'>('list');
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [columns, setColumns] = useState<string[]>(DEFAULT_COLUMNS);
  const [skip, setSkip] = useState(0);
  const [list, setList] = useState<ListAnswer | null>(null);
  const [board, setBoard] = useState<Column[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [watchFor, setWatchFor] = useState(false);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  const [busy, once] = useOnce();
  const fields = useCustomFields(typeEntity(typeId));
  const search = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [searchText, setSearchText] = useState('');

  const loadType = useCallback(() => {
    api<{ types: RecordType[]; can_manage: boolean }>('/record-types')
      .then((r) => {
        const t = r.types.find((x) => x.id === typeId);
        setCanManage(r.can_manage);
        if (!t) setTypeError(new ApiError('Not found', 404));
        else {
          setType(t);
          setTypeError(null);
        }
      })
      .catch(setTypeError);
    api<{ people: Person[] }>('/people').then((d) => setPeople(d.people)).catch(() => {});
  }, [typeId]);
  useEffect(() => loadType(), [loadType]);

  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!type) return;
    // Only the newest question's answer counts: a slow older one must not replace it.
    const mine = ++asked.current;
    // A saved view may name a stage that was removed since: it does not filter.
    const now = type.stages.some((s) => s.id === filters.stage) ? filters : { ...filters, stage: '' };
    try {
      if (layout === 'list') {
        const r = await api<ListAnswer>(`/record-types/${type.id}/items?${qs(now, custom, { skip, take: PAGE })}`);
        if (mine !== asked.current) return;
        setList(r);
        const found = await recordNamesFor(fields ?? [], r.items);
        if (mine !== asked.current) return;
        setNames(found);
      } else {
        const r = await api<{ columns: Column[] }>(`/record-types/${type.id}/board?${qs({ ...filters, stage: '' }, custom, { take: 25 })}`);
        if (mine !== asked.current) return;
        setBoard(r.columns);
      }
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(err);
    }
  }, [type, layout, filters, custom, skip, fields]);
  useEffect(() => {
    // Reloading the list when its filters change is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const cardRows = useMemo(() => (board ?? []).flatMap((c) => c.items), [board]);
  const cards = useCardSetup(typeEntity(typeId), cardRows, layout === 'board');

  const setFilter = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setSkip(0);
    setSelected(new Set());
    setAllMatching(false);
  };
  const onSearch = (v: string) => {
    setSearchText(v);
    if (search.current) clearTimeout(search.current);
    search.current = setTimeout(() => setFilter({ search: v.trim() }), 300);
  };
  const filtered = Object.entries({ ...filters, sort: '', dir: '' }).some(([, v]) => v !== '') || Object.keys(custom).length > 0;
  const view: ViewState = { filters: { ...filters, ...custom }, columns, layout };
  const applyView = (v: SavedView | null) => {
    const f = { ...EMPTY };
    const c: Record<string, string> = {};
    for (const [k, val] of Object.entries(v?.filters ?? {})) {
      if (k in f) f[k as keyof Filters] = val;
      else if (/^cf_[0-9a-f]{10}$/.test(k)) c[k] = val;
    }
    setFilters(f);
    setSearchText(f.search);
    setCustom(c);
    setColumns(v?.columns.length ? v.columns : DEFAULT_COLUMNS);
    setLayout(v?.layout === 'board' ? 'board' : 'list');
    setSkip(0);
  };

  const sortBy = (id: string) => setFilter({ sort: id, dir: filters.sort === id && filters.dir === 'asc' ? 'desc' : 'asc' });
  const save = async (itemId: string, body: Record<string, unknown>) => {
    try {
      await api(`/items/${itemId}`, { method: 'PUT', body });
      await load();
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Could not save');
    }
  };
  const move = (itemId: string, stageId: string) =>
    void once(async () => {
      setProblem('');
      try {
        await api(`/items/${itemId}/stage`, { method: 'POST', body: { stage_id: stageId } });
        await load();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not move the item');
      }
    });
  const bulk = (action: 'assign' | 'delete' | 'stage', extra: Record<string, unknown>) =>
    void once(async () => {
      setProblem('');
      setNotice('');
      try {
        const body = allMatching ? { filter: { ...filters, ...custom }, action, ...extra } : { ids: [...selected], action, ...extra };
        const r = await api<{ updated: number; skipped: { id: string; reason: string }[] }>(`/record-types/${typeId}/items/bulk`, { method: 'POST', body });
        setNotice(`${r.updated} ${r.updated === 1 ? 'item' : 'items'} ${action === 'delete' ? 'moved to the recycle bin' : 'changed'}.${r.skipped.length ? ` ${r.skipped.length} left as they were: ${[...new Set(r.skipped.map((s) => s.reason))].slice(0, 2).join('; ')}` : ''}`);
        setSelected(new Set());
        setAllMatching(false);
        await load();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not change the items');
      }
    });
  const exportFile = async (format: ExportFormat) => {
    setProblem('');
    setNotice('');
    try {
      setNotice(await downloadExport(`/record-types/${typeId}/export`, qs(filters, custom), format));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not export');
    }
  };
  const more = (stageId: string) =>
    void once(async () => {
      const col = board?.find((c) => c.stage.id === stageId);
      if (!col || !type) return;
      try {
        const r = await api<ListAnswer>(`/record-types/${type.id}/items?${qs({ ...filters, stage: stageId, sort: EMPTY.sort, dir: EMPTY.dir }, custom, { skip: col.items.length, take: 25 })}`);
        setBoard((b) => b && b.map((c) => (c.stage.id === stageId ? { ...c, items: [...c.items, ...r.items] } : c)));
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not load more');
      }
    });

  const columnSpecs = useMemo<ColumnSpec[]>(() => [...BASE_COLUMNS.filter((c) => c.id !== 'amount' || type?.has_products), ...(fields ?? []).map((f) => ({ id: f.code, label: f.label }))], [fields, type]);
  const shownColumns = columns.filter((c) => columnSpecs.some((s) => s.id === c));

  if (typeError) {
    const status = typeError instanceof ApiError ? typeError.status : 0;
    if (status === 404 || status === 403) {
      return (
        <div className="mx-auto max-w-design">
          <StateBox title="You don't have access">This record type does not exist, or your role does not let you see its items. Ask an admin to change your role.</StateBox>
        </div>
      );
    }
    return (
      <div className="mx-auto max-w-design">
        <ErrorState error={typeError} what="record type" onRetry={loadType} />
      </div>
    );
  }
  if (!type) return <ListSkeleton />;
  const canAdd = type.levels.add !== 'none';
  const canImport = type.levels.import !== 'none';
  const canExport = type.levels.export !== 'none';
  const canDelete = type.levels.delete !== 'none';
  const nothingAtAll = !filtered && ((layout === 'list' && list?.total === 0) || (layout === 'board' && board?.every((c) => c.total === 0)));
  const choose = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
    setAllMatching(false);
  };
  const count = allMatching ? (list?.total ?? 0) : selected.size;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <TypeBadge type={type} />
        <div className="min-w-0 flex-1">
          <h1 className="text-3xl font-semibold">{type.name}</h1>
          <p className="text-base text-ink-500">
            {layout === 'list' && list ? `${list.total.toLocaleString('en-IN')} ${list.total === 1 ? 'item' : 'items'}${type.has_products && list.amount ? ` · ${rupees(list.amount)}` : ''}` : ' '}
          </p>
        </div>
        <div role="group" aria-label="Layout" className="flex rounded-md border border-line">
          {(['list', 'board'] as const).map((l) => (
            <button key={l} type="button" aria-pressed={layout === l} onClick={() => setLayout(l)} className={cn('px-3 py-1 text-base', layout === l ? 'bg-surface-active font-medium' : 'text-ink-500 hover:bg-surface-subtle')}>
              {l === 'list' ? 'List' : 'Board'}
            </button>
          ))}
        </div>
        {layout === 'board' && <BoardSettings entity={typeEntity(type.id)} />}
        {canImport && <Button onClick={() => setImporting(true)}>Import</Button>}
        {canExport && <ExportMenu onExport={exportFile} disabled={list?.total === 0} />}
        {canManage && (
          <Link href="/settings/record-types" className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base hover:bg-surface-subtle">
            Settings
          </Link>
        )}
        {canAdd && (
          <Button variant="primary" onClick={() => setCreating(true)}>
            New item
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input aria-label={`Search ${type.name}`} className={cn(fieldBase, 'w-64')} placeholder="Search by title" value={searchText} onChange={(e) => onSearch(e.target.value)} />
        {layout === 'list' && (
          <select aria-label="Stage" className={cn(fieldBase, 'w-44')} value={filters.stage} onChange={(e) => setFilter({ stage: e.target.value })}>
            <option value="">Every stage</option>
            {type.stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        <select aria-label="Owner" className={cn(fieldBase, 'w-44')} value={filters.owner} onChange={(e) => setFilter({ owner: e.target.value })}>
          <option value="">Anyone</option>
          <option value="none">Nobody</option>
          {people.filter((p) => p.status !== 'deactivated').map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1 text-sm text-ink-500">
          Created from
          <input type="date" aria-label="Created from" className={cn(fieldBase, 'w-40')} value={filters.from} onChange={(e) => setFilter({ from: e.target.value })} />
        </label>
        <label className="flex items-center gap-1 text-sm text-ink-500">
          to
          <input type="date" aria-label="Created to" className={cn(fieldBase, 'w-40')} value={filters.to} onChange={(e) => setFilter({ to: e.target.value })} />
        </label>
        {filtered && (
          <Button size="sm" variant="ghost" onClick={() => applyView(null)}>
            Clear filters
          </Button>
        )}
      </div>
      <CustomFilters fields={fields ?? []} value={custom} onChange={(c) => { setCustom(c); setSkip(0); }} />
      <SavedViewsBar entity={typeEntity(type.id)} current={view} columns={columnSpecs} onApply={applyView} onColumns={setColumns} />

      {notice && (
        <p role="status" className="rounded-md border border-success-line bg-success-faint p-2 text-sm text-success-strong">
          {notice}
        </p>
      )}
      <RestartProgress entity="item" recordTypeId={typeId} />
      {watchFor && (
        <BulkObserversDialog
          path={`/record-types/${typeId}/items/bulk`}
          target={allMatching ? { filter: { ...filters, ...custom } } : { ids: [...selected] }}
          count={count}
          nouns={['record', 'records']}
          people={people}
          onClose={() => setWatchFor(false)}
          onDone={(msg) => {
            setWatchFor(false);
            setSelected(new Set());
            setAllMatching(false);
            setNotice(msg);
          }}
        />
      )}
      {problem && (
        <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-2 text-sm text-danger-strong">
          {problem}
        </p>
      )}

      {error ? (
        <ErrorState error={error} what={type.name.toLowerCase()} onRetry={() => { void load(); loadType(); }} />
      ) : (layout === 'list' && !list) || (layout === 'board' && !board) ? (
        <ListSkeleton inner />
      ) : nothingAtAll ? (
        <StateBox title={`No ${type.name.toLowerCase()} yet`} action={canAdd || canImport ? <div className="flex justify-center gap-2">{canAdd && <Button variant="primary" onClick={() => setCreating(true)}>Add the first one</Button>}{canImport && <Button onClick={() => setImporting(true)}>Import from Excel</Button>}</div> : undefined}>
          {canAdd ? 'Items you add show here and on the board, by stage.' : 'Nothing here yet that your role lets you see.'}
        </StateBox>
      ) : layout === 'list' && list && list.items.length === 0 ? (
        <StateBox title="Nothing matches" action={<Button onClick={() => applyView(null)}>Clear filters</Button>}>
          No item matches these filters.
        </StateBox>
      ) : layout === 'list' && list ? (
        <>
          {count > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-subtle p-2 text-sm">
              <span className="font-medium">{count.toLocaleString('en-IN')} chosen</span>
              {!allMatching && selected.size === list.items.length && list.total > list.items.length && (
                <button type="button" className="text-primary hover:underline" onClick={() => setAllMatching(true)} disabled={list.total > MAX_BULK}>
                  {list.total > MAX_BULK ? `Choose at most ${MAX_BULK.toLocaleString('en-IN')} at a time` : `Choose all ${list.total.toLocaleString('en-IN')} matching`}
                </button>
              )}
              <select aria-label="Hand over to" className={cn(fieldBase, 'h-8 w-44')} value="" disabled={busy} onChange={(e) => e.target.value && bulk('assign', { owner_id: e.target.value === 'none' ? null : e.target.value })}>
                <option value="">Hand over to…</option>
                {people.filter((p) => p.status !== 'deactivated').map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select aria-label="Move to stage" className={cn(fieldBase, 'h-8 w-44')} value="" disabled={busy} onChange={(e) => e.target.value && bulk('stage', { stage_id: e.target.value })}>
                <option value="">Move to stage…</option>
                {type.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <Button size="sm" disabled={busy} onClick={() => setWatchFor(true)}>
                Observers…
              </Button>
              <RestartRules entity="item" recordTypeId={typeId} count={count} {...(allMatching ? { filter: { ...filters, ...custom } } : { ids: [...selected] })} onStarted={() => { setSelected(new Set()); setAllMatching(false); }} />
              {canDelete && (
                <Button size="sm" variant="danger" disabled={busy} onClick={() => bulk('delete', {})}>
                  Delete
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => { setSelected(new Set()); setAllMatching(false); }}>
                Cancel
              </Button>
            </div>
          )}
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-base">
              <thead className="bg-surface-subtle text-left text-sm text-ink-500">
                <tr>
                  <th className="w-8 px-2 py-2">
                    <input type="checkbox" aria-label="Choose every item on this page" checked={list.items.length > 0 && list.items.every((i) => selected.has(i.id))} onChange={(e) => { setSelected(e.target.checked ? new Set(list.items.map((i) => i.id)) : new Set()); setAllMatching(false); }} />
                  </th>
                  <SortHead id="title" label="Title" filters={filters} onSort={sortBy} />
                  {shownColumns.map((c) => {
                    const f = fields?.find((x) => x.code === c);
                    const sortable = !f || SORTABLE_TYPES.includes(f.type);
                    const label = columnSpecs.find((s) => s.id === c)!.label;
                    return sortable ? <SortHead key={c} id={c} label={label} filters={filters} onSort={sortBy} /> : <th key={c} className="px-2 py-2 font-medium">{label}</th>;
                  })}
                </tr>
              </thead>
              <tbody>
                {list.items.map((it) => (
                  <tr key={it.id} className="border-t border-line-subtle hover:bg-surface-subtle">
                    <td className="px-2 py-2">
                      <input type="checkbox" aria-label={`Choose ${it.title}`} checked={selected.has(it.id)} onChange={(e) => choose(it.id, e.target.checked)} />
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-2">
                        <Link href={`/records/item/${it.id}`} className="font-medium hover:underline">
                          {it.title}
                          {it.focus_at && <span className="ml-1 rounded-sm bg-info-subtle px-1 text-xs font-normal text-info-strong">needs attention</span>}
                        </Link>
                        <InlineCell display="" raw={it.title} canEdit={it.can_edit} label={`Title of ${it.title}`} onSave={(v) => save(it.id, { title: v ?? '' })} />
                      </div>
                    </td>
                    {shownColumns.map((c) => (
                      <td key={c} className="px-2 py-2">
                        <Cell column={c} item={it} type={type} people={people} names={names} fields={fields ?? []} onSave={(body) => save(it.id, body)} onMove={(s) => move(it.id, s)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between text-sm text-ink-500">
            <span>
              {list.total ? `${(skip + 1).toLocaleString('en-IN')}–${Math.min(skip + PAGE, list.total).toLocaleString('en-IN')} of ${list.total.toLocaleString('en-IN')}` : ''}
            </span>
            <span className="flex gap-2">
              <Button size="sm" disabled={skip === 0} onClick={() => setSkip(Math.max(0, skip - PAGE))}>
                Previous
              </Button>
              <Button size="sm" disabled={skip + PAGE >= list.total} onClick={() => setSkip(skip + PAGE)}>
                Next
              </Button>
            </span>
          </div>
        </>
      ) : board ? (
        <div className="grid auto-cols-[minmax(240px,1fr)] grid-flow-col gap-3 overflow-x-auto pb-2">
          {board.map((col) => (
            <section
              key={col.stage.id}
              aria-label={col.stage.name}
              onDragOver={(e) => dragging && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging) move(dragging, col.stage.id);
                setDragging(null);
              }}
              className={cn('flex min-h-48 flex-col gap-2 rounded-lg bg-surface-subtle p-2', dragging && 'ring-1 ring-line-strong')}
            >
              <header className="flex items-center justify-between gap-2 px-1">
                <StatusChip tone={stageTone(col.stage.color, col.stage.semantic === 'won' ? 'success' : col.stage.semantic === 'lost' ? 'danger' : 'neutral')}>{col.stage.name}</StatusChip>
                <span className="text-sm text-ink-500">
                  {col.total}
                  {type.has_products && col.amount ? ` · ${rupees(col.amount)}` : ''}
                </span>
              </header>
              {canAdd && (
                <QuickAdd
                  entity={typeEntity(type.id)}
                  noun="item"
                  stageKey={col.stage.id}
                  stageName={col.stage.name}
                  first={col.stage.id === type.stages[0]?.id}
                  people={people}
                  path={`/record-types/${type.id}/items`}
                  body={{ stage_id: col.stage.id }}
                  onAdded={(name) => {
                    setNotice(`${name} added to ${col.stage.name}.`);
                    void load();
                    void refreshRecordTypes().catch(() => {});
                  }}
                />
              )}
              {col.items.length === 0 && <p className="px-1 text-sm text-ink-400">{filtered ? 'Nothing matches here' : 'Empty'}</p>}
              {col.items.map((it) => (
                <article
                  key={it.id}
                  draggable={it.can_edit}
                  onDragStart={() => setDragging(it.id)}
                  onDragEnd={() => setDragging(null)}
                  className={cn('flex flex-col gap-1 rounded-md border border-line bg-surface p-2', it.can_edit && 'cursor-grab')}
                >
                  <Link href={`/records/item/${it.id}`} className="font-medium hover:underline">
                    {it.title}
                    {it.focus_at && <span className="ml-1 rounded-sm bg-info-subtle px-1 text-xs font-normal text-info-strong">needs attention</span>}
                  </Link>
                  {cards ? <CardFields setup={cards} record={it} people={people} /> : (
                    <p className="text-sm text-ink-500">
                      {it.owner_name ?? 'Nobody'}
                      {type.has_products && it.amount_in_paise ? ` · ${rupees(it.amount_in_paise)}` : ''}
                    </p>
                  )}
                  {it.can_edit && (
                    <MoveSelect label={`Move ${it.title} to`} className={cn(fieldBase, 'h-8 text-sm')} value="" disabled={busy} onMove={(to) => move(it.id, to)}>
                      <option value="">Move to…</option>
                      {type.stages.filter((s) => s.id !== col.stage.id).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </MoveSelect>
                  )}
                </article>
              ))}
              {col.items.length < col.total && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => more(col.stage.id)}>
                  Show more ({col.total - col.items.length})
                </Button>
              )}
            </section>
          ))}
        </div>
      ) : null}

      {importing && (
        <ItemImport
          type={type}
          fields={fields ?? []}
          onClose={() => setImporting(false)}
          onAdded={(text) => {
            setNotice(text);
            void load();
          }}
        />
      )}
      {creating && (
        <NewItemDialog
          type={type}
          people={people}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            void refreshRecordTypes().catch(() => {});
            router.push(`/records/item/${id}`);
          }}
        />
      )}
    </div>
  );
}

function SortHead({ id, label, filters, onSort }: { id: string; label: string; filters: Filters; onSort: (id: string) => void }) {
  const on = filters.sort === id;
  return (
    <th className="px-2 py-2 font-medium" aria-sort={on ? (filters.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="hover:text-ink" onClick={() => onSort(id)}>
        {label}
        {on ? (filters.dir === 'asc' ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );
}

function Cell({ column, item, type, people, names, fields, onSave, onMove }: {
  column: string;
  item: Item;
  type: RecordType;
  people: Person[];
  names: Record<string, string>;
  fields: NonNullable<ReturnType<typeof useCustomFields>>;
  onSave: (body: Record<string, unknown>) => Promise<void>;
  onMove: (stageId: string) => void;
}) {
  switch (column) {
    case 'stage':
      return item.can_edit ? (
        <MoveSelect label={`Stage of ${item.title}`} className={cn(fieldBase, 'h-8 text-sm')} value={item.stage_id} onMove={onMove}>
          {type.stages.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </MoveSelect>
      ) : (
        <StatusChip tone={stageTone(item.stage_color, 'neutral')}>{item.stage_name}</StatusChip>
      );
    case 'owner':
      return (
        <InlineCell
          display={item.owner_name ?? 'Nobody'}
          raw={item.owner_id}
          kind="select"
          options={people.filter((p) => p.status !== 'deactivated').map((p) => ({ value: p.id, label: p.name }))}
          canEdit={item.can_edit}
          label={`Owner of ${item.title}`}
          onSave={(v) => onSave({ owner_id: v })}
        />
      );
    case 'amount':
      return <InlineCell display={inr(item.amount_in_paise)} raw={item.amount_in_paise} kind="money" canEdit={item.can_edit} label={`Amount of ${item.title}`} onSave={(v) => onSave({ amount_in_paise: v })} />;
    case 'created':
      return <span className="text-sm">{formatDay(item.created_at)}</span>;
    case 'updated':
      return <span className="text-sm">{formatDay(item.updated_at)}</span>;
    default: {
      const f = fields.find((x) => x.code === column);
      if (!f) return null;
      const shown = formatCustomValue(f, item.custom?.[f.code], { people, names }) || '—';
      const inline = customInline(f, item.custom?.[f.code]);
      if (!inline) return <span className="text-sm">{shown}</span>;
      return <InlineCell display={shown} raw={inline.raw} kind={inline.kind} options={inline.options} canEdit={item.can_edit} label={`${f.label} of ${item.title}`} onSave={(v) => onSave({ custom: { [f.code]: inline.send(v) } })} />;
    }
  }
}

function ListSkeleton({ inner }: { inner?: boolean }) {
  return (
    <div role="status" aria-label="Loading" className={cn('flex flex-col gap-2', !inner && 'mx-auto max-w-design')}>
      {!inner && <Skeleton className="h-8 w-64" />}
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}
