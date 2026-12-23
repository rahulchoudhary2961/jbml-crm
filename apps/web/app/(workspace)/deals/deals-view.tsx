'use client';

import { can, hasRight, useAccess } from '@/lib/access';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ListSelect } from '@/components/crm/ListSelect';
import { DealActivityBoard, DealCalendar } from './deal-views';
import { CustomFieldInputs } from '@/components/crm/CustomFieldInputs';
import { formatCustomValue, recordNamesFor, SORTABLE_TYPES, useCustomFields } from '@/lib/custom-fields';
import { StageColorSelect, StageDot } from '@/components/crm/StageColor';
import { Button, Labeled, Modal, Tabs, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { formatDay, parseRupees, REPEAT_LABEL, REQUIRABLE, rupees, type Deal, type Pipeline, type Stage } from '@/lib/deals';
import { currencyOf, money, parseAmount, useCurrencies } from '@/lib/currencies';
import { formatMoney } from '@/lib/format';
import { activePeople, personById, type Person } from '@/lib/tasks';
import { downloadExport } from '@/lib/csv';
import { InlineCell, customInline } from '@/components/crm/InlineCell';
import { SavedViewsBar, type SavedView, type ViewLayout } from '@/components/crm/SavedViews';
import { ErrorState, PersonAvatar, StateBox } from '../tasks/task-ui';
import type { Contact } from '../contacts/contacts-view';
import { useOnce } from '@/lib/use-once';
import { RowMenu } from '@/components/crm/RowMenu';
import { PersonFilter } from '@/components/crm/PersonFilter';
import { HoverCard } from '@/components/crm/HoverCard';
import { useListChannel } from '@/components/crm/useListChannel';
import { BulkTaskDialog } from '@/components/crm/BulkTaskDialog';

type View = 'open' | 'won' | 'lost';
type BulkAction = 'assign' | 'stage' | 'won' | 'lost' | 'open' | 'delete';

/** Optional list columns (CRM-03). The deal name is always shown. */
const DEAL_COLUMNS = [
  { id: 'company', label: 'Company' },
  { id: 'contact', label: 'Contact' },
  { id: 'stage', label: 'Stage' },
  { id: 'value', label: 'Value' },
  { id: 'probability', label: 'Win %' },
  { id: 'owner', label: 'Owner' },
  { id: 'close', label: 'Expected close' },
  { id: 'source', label: 'Source' },
  { id: 'updated', label: 'Last change' },
];
const DEFAULT_COLUMNS = ['company', 'stage', 'value', 'owner', 'close'];
/** The most deals one export takes: a page at a time, up to here. */
const PAGE = 50;

/** Deals: pipeline board and list with filters, saved views and bulk actions (CRM-03, CRM-06). */
type DealCounter = 'incoming' | 'current' | 'overdue' | 'idle';
/** What GET /deals returns (CRM-34): one page, the real total, the chips' counts, and totals for roles that may see them. */
interface DealList {
  deals: Deal[];
  total: number;
  /** Deals in this pipeline and status before any other filter, so "none yet" is told apart from "none match". */
  all_count: number;
  counters: Record<string, number>;
  counters_for: string | null;
  sums: { value: number; weighted: number } | null;
}
/** One board column: its real total and value (null without the right to see totals) and the first cards. */
interface StageData {
  total: number;
  value: number | null;
  deals: Deal[];
}
const PERSON = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The chips above the board (CRM-32), after Bitrix24's "My items": each is a flag the server worked out for the deal, so the board never decides what "due soon" means. */
const DEAL_COUNTERS: { id: DealCounter; label: string; tone?: 'good' | 'danger'; flag: (d: Deal) => boolean }[] = [
  { id: 'incoming', label: 'Incoming', tone: 'good', flag: (d) => !!d.has_incoming },
  { id: 'current', label: 'Planned', tone: 'danger', flag: (d) => !!d.is_current },
  { id: 'overdue', label: 'Overdue', tone: 'danger', flag: (d) => !!d.is_overdue },
  { id: 'idle', label: 'No to-do', tone: 'danger', flag: (d) => !!d.is_idle },
];

export function DealsView() {
  const access = useAccess();
  const router = useRouter();
  const currencies = useCurrencies();
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [pipelineId, setPipelineId] = useState('');
  const [pipeline, setPipeline] = useState<(Pipeline & { stages: Stage[] }) | null>(null);
  // Adding is decided pipeline by pipeline (CRM-36): the roles' general deal right, then this pipeline's own.
  const canAddHere = can(access, 'deal', 'add') && (pipelines.find((p) => p.id === pipelineId)?.access?.add ?? 'all') !== 'none';
  const [listData, setListData] = useState<DealList | null>(null);
  const canEditDeals = can(access, 'deal', 'edit');
  /** Inline edit (CRM-34): one field through the deal's own update, then that row is patched in place. Stage and status stay on the board and the deal page, which handle required fields and the won/lost reason. */
  const saveDeal = async (id: string, body: Record<string, unknown>) => {
    const next = await api<Deal>(`/deals/${id}`, { method: 'PUT', body });
    setListData((d) => (d ? { ...d, deals: d.deals.map((x) => (x.id === id ? { ...x, ...next, can_edit: x.can_edit } : x)) } : d));
    // The counts, totals and chips follow the change, here and in other tabs.
    void loadBoard();
    announce();
  };
  const [boardData, setBoardData] = useState<Record<string, StageData> | null>(null);
  const [allMatching, setAllMatching] = useState(false);
  // How many cards each board column asks for; a refresh keeps what "Show more" opened.
  const stageTake = useRef(25);
  const [people, setPeople] = useState<Person[]>([]);
  const [view, setView] = useState<View>('open');
  const [query, setQuery] = useState('');
  const [owner, setOwner] = useState('any');
  /** The Owner filter as it was before a chip chose a person, so turning the chip off brings it back. */
  const ownerBefore = useRef<string | null>(null);
  const chooseOwner = (v: string) => {
    ownerBefore.current = null;
    setOwner(v);
    setPage(0);
  };
  /** The list's order (CRM-03). Empty is the default, which puts deals in focus first. */
  const [sort, setSort] = useState<{ by: string; dir: 'asc' | 'desc' } | null>(null);
  const sortBy = (by: string) => {
    setSort((s) => (s?.by === by ? { by, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { by, dir: ['value', 'probability', 'updated'].includes(by) ? 'desc' : 'asc' }));
    setPage(0);
  };
  const [taskFor, setTaskFor] = useState(false);
  const [stageFilter, setStageFilter] = useState('any');
  const [repeat, setRepeat] = useState('any');
  const [counter, setCounter] = useState<DealCounter | ''>('');
  const [me, setMe] = useState('');
  const [closeFrom, setCloseFrom] = useState('');
  const [closeTo, setCloseTo] = useState('');
  const [layout, setLayout] = useState<ViewLayout>('board');
  const [columns, setColumns] = useState<string[]>(DEFAULT_COLUMNS);
  // Custom fields (ADM-13) can be list columns too, and go into the export.
  const customDefs = useCustomFields('deal');
  const cfs = useMemo(() => customDefs ?? [], [customDefs]);
  const allColumns = useMemo(() => [...DEAL_COLUMNS, ...cfs.map((c) => ({ id: c.code, label: c.label }))], [cfs]);
  const [cfNames, setCfNames] = useState<Record<string, string>>({});
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<BulkAction | null>(null);
  const [bulkValue, setBulkValue] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; details?: string[] } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [editStages, setEditStages] = useState(false);
  const [over, setOver] = useState<string | null>(null);

  const loadPipelines = useCallback(async () => {
    try {
      const list = await api<Pipeline[]>('/deals/pipelines');
      setPipelines(list);
      setPipelineId((cur) => (cur && list.some((p) => p.id === cur) ? cur : (list.find((p) => p.is_default) ?? list[0])?.id ?? ''));
      if (list.length === 0) setLoading(false);
    } catch (err) {
      setError(err);
      setLoading(false);
    }
  }, []);

  // The filters every request carries: the server filters, sorts and pages, so the browser only ever holds a page.
  const filterQs = useMemo(() => {
    const qs = new URLSearchParams();
    const f: Record<string, string> = { pipeline_id: pipelineId, status: view, search: query.trim(), owner, stage: stageFilter, close_from: closeFrom, close_to: closeTo, repeat, counter };
    for (const [k, v] of Object.entries(f)) if (v && v !== 'any') qs.set(k, v);
    return qs.toString();
  }, [pipelineId, view, query, owner, stageFilter, closeFrom, closeTo, repeat, counter]);
  const asListLayout = layout === 'list' || (view !== 'open' && layout !== 'calendar' && layout !== 'activities');

  const loadBoard = useCallback(async () => {
    if (!pipelineId) return;
    try {
      const wantBoard = layout === 'board' && view === 'open';
      // The list call also carries the chips' counts and the totals, so it runs for every layout; only the list needs a full page.
      const [p, l, b] = await Promise.all([
        api<Pipeline & { stages: Stage[] }>(`/deals/pipelines/${pipelineId}`),
        api<DealList>(`/deals?${filterQs}${asListLayout && sort ? `&sort=${sort.by}&dir=${sort.dir}` : ''}&take=${asListLayout ? PAGE : 1}&skip=${asListLayout ? page * PAGE : 0}`),
        wantBoard ? api<{ stages: Record<string, StageData> }>(`/deals/board?${filterQs}&take=${stageTake.current}`) : Promise.resolve(null),
      ]);
      setPipeline(p);
      setListData(l);
      setBoardData(b ? b.stages : null);
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [pipelineId, view, layout, page, filterQs, asListLayout, sort]);
  // Other open tabs say when a deal changed (crm-modules.md §3.6).
  const reload = useCallback(() => void loadBoard(), [loadBoard]);
  const announce = useListChannel('crm-deals', reload);

  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPipelines();
    api<{ people: Person[]; me: string }>('/people').then((d) => { setPeople(d.people); setMe(d.me); }).catch(() => {});
  }, [loadPipelines]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadBoard();
  }, [loadBoard]);

  // The chips count one person's deals: the one in the Owner filter, else the one asking. A chip sets the owner too, so its number is its list.
  const countersFor = listData?.counters_for ?? me;
  const seeEveryone = access?.levels.deal.read === 'all';
  const counts = (listData?.counters ?? {}) as Record<DealCounter, number>;
  /** The deals on screen: the list's page, or every board column's loaded cards. */
  const shown = useMemo(() => (layout === 'board' && view === 'open' ? Object.values(boardData ?? {}).flatMap((st) => st.deals) : (listData?.deals ?? [])), [layout, view, boardData, listData]);
  const pickCounter = (c: DealCounter | '') => {
    setCounter(c);
    if (c && countersFor && !PERSON.test(owner)) {
      ownerBefore.current ??= owner;
      setOwner(countersFor);
    } else if (!c && ownerBefore.current !== null) {
      setOwner(ownerBefore.current);
      ownerBefore.current = null;
    }
    setPage(0);
  };

  // The chips follow what happens elsewhere: refresh every minute and when the tab comes back.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void loadBoard();
    };
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [loadBoard]);

  useEffect(() => {
    const shownRecords = cfs.filter((c) => c.type === 'record' && columns.includes(c.code));
    if (shownRecords.length) void recordNamesFor(shownRecords, shown).then(setCfNames);
  }, [cfs, columns, shown]);

  const visibleSelected = useMemo(() => shown.filter((d) => selected.has(d.id)).map((d) => d.id), [shown, selected]);
  const bulkCount = allMatching ? (listData?.total ?? 0) : visibleSelected.length;
  const filtersOn = !!query.trim() || owner !== 'any' || stageFilter !== 'any' || !!closeFrom || !!closeTo || repeat !== 'any' || !!counter;
  useEffect(() => {
    // A different filter, page or layout is a different set of deals: "all matching" no longer means what it did.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAllMatching(false);
  }, [filterQs, page, layout]);

  const resetFilters = () => {
    ownerBefore.current = null;
    setQuery('');
    setOwner('any');
    setStageFilter('any');
    setCloseFrom('');
    setCloseTo('');
    setPage(0);
  };

  /** Show a saved view, or the plain board when null. */
  const applyView = (v: SavedView | null) => {
    const f = v?.filters ?? {};
    if (f.pipeline_id && pipelines.some((p) => p.id === f.pipeline_id)) setPipelineId(f.pipeline_id);
    setView(f.status === 'won' || f.status === 'lost' ? f.status : 'open');
    setQuery(f.search ?? '');
    ownerBefore.current = null;
    setSort(f.sort ? { by: f.sort, dir: f.dir === 'desc' ? 'desc' : 'asc' } : null);
    setOwner(f.owner ?? 'any');
    setStageFilter(f.stage ?? 'any');
    setCloseFrom(f.close_from ?? '');
    setCloseTo(f.close_to ?? '');
    setRepeat(f.repeat ?? 'any');
    setCounter(DEAL_COUNTERS.some((c) => c.id === f.counter) ? (f.counter as DealCounter) : '');
    setColumns(v ? v.columns : DEFAULT_COLUMNS);
    setLayout(v?.layout ?? 'board');
    setSelected(new Set());
    setPage(0);
  };

  const move = async (deal: Deal, stageId: string) => {
    if (deal.stage_id === stageId) return;
    try {
      await api(`/deals/${deal.id}`, { method: 'PUT', body: { stage_id: stageId } });
      setNotice(null);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not move the deal' });
    }
    await loadBoard();
    announce();
  };

  const runBulk = async () => {
    if (!bulk) return;
    // Only deals still in the list: a filter changed after selecting must not reach hidden rows.
    const which = allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: visibleSelected };
    const body =
      bulk === 'assign'
        ? { ...which, action: 'assign', owner_id: bulkValue || null }
        : bulk === 'stage'
          ? { ...which, action: 'stage', stage_id: bulkValue }
          : bulk === 'delete'
            ? { ...which, action: 'delete' }
            : { ...which, action: 'status', status: bulk, lost_reason: bulk === 'lost' ? bulkValue : undefined };
    setBulkBusy(true);
    try {
      const r = await api<{ updated: number; skipped: { id: string; name: string; reason: string }[] }>('/deals/bulk', { method: 'POST', body });
      const verb = bulk === 'delete' ? 'deleted' : 'updated';
      setNotice({
        ok: r.skipped.length === 0,
        text: `${r.updated} deal${r.updated === 1 ? '' : 's'} ${verb}.${r.skipped.length ? ` ${r.skipped.length} left as they were:` : ''}`,
        details: r.skipped.slice(0, 20).map((s) => `${s.name}: ${s.reason}`),
      });
      setSelected(new Set(r.skipped.map((s) => s.id)));
      setAllMatching(false);
      setBulk(null);
      setBulkValue('');
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not update the deals' });
    } finally {
      setBulkBusy(false);
    }
    await loadBoard();
    announce();
  };

  /** "Visible to everyone" for the ticked deals, or all matching (Bitrix24's "make public"). */
  const setVisible = async (visible: boolean) => {
    const which = allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: visibleSelected };
    try {
      const r = await api<{ updated: number }>('/deals/bulk', { method: 'POST', body: { ...which, action: 'visibility', visible_to_all: visible } });
      setNotice({ ok: true, text: `${r.updated} deal${r.updated === 1 ? '' : 's'} ${visible ? 'made visible to everyone' : 'hidden from people who only see shared records'}.` });
      setSelected(new Set());
      setAllMatching(false);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not update the deals' });
    }
    await loadBoard();
    announce();
  };

  const deleteRow = async (deal: Deal) => {
    if (!(await confirmAction(`Delete ${deal.name}? It moves to the recycle bin for 30 days.`))) return;
    try {
      await api(`/deals/${deal.id}`, { method: 'DELETE' });
      setNotice({ ok: true, text: 'Deal moved to the recycle bin.' });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not delete the deal' });
    }
    await loadBoard();
    announce();
  };

  const exportCsv = async () => {
    // The server makes the file: this list's filters, only what you may see.
    try {
      const note = await downloadExport('deals', filterQs);
      if (note) setNotice({ ok: true, text: note });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not export the deals' });
    }
  };

  /** "Show more" in one board column: the next deals of that stage, in the order the board uses. */
  const moreInStage = async (stageId: string, have: number) => {
    try {
      const r = await api<DealList>(`/deals?${filterQs}&stage=${stageId}&take=25&skip=${have}`);
      setBoardData((b) => (b ? { ...b, [stageId]: { ...(b[stageId] ?? { total: r.total, value: null }), deals: [...(b[stageId]?.deals ?? []), ...r.deals] } } : b));
      stageTake.current = Math.max(stageTake.current, have + r.deals.length);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not load more' });
    }
  };

  const stageName = (id: string | null) => pipeline?.stages.find((s) => s.id === id)?.name ?? '—';
  const matching = listData?.total ?? 0;
  // Won and lost deals have no stage to drag between, so they always show as a list.
  // Won and lost deals are always a list, except on the calendar, where their dates are as useful as an open deal's.
  const asList = layout === 'list' || (view !== 'open' && layout !== 'calendar');
  const pages = Math.max(1, Math.ceil(matching / PAGE));
  const safePage = Math.min(page, pages - 1);
  const pageRows = listData?.deals ?? [];

  if (loading) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading deals…</div>;
  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="deals" onRetry={() => void loadPipelines()} /></div>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-3xl font-semibold">Deals</h1>
            <select
              aria-label="Pipeline"
              className={cn(fieldBase, 'w-auto')}
              value={pipelineId}
              onChange={(e) => {
                setPipelineId(e.target.value);
                setStageFilter('any');
                setSelected(new Set());
              }}
            >
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <p className="text-base text-ink-500">
            {matching.toLocaleString('en-IN')} {view} deal{matching === 1 ? '' : 's'}
            {listData?.sums && ` · ${rupees(listData.sums.value)}`}
            {listData?.sums && view === 'open' && ` · ${rupees(listData.sums.weighted)} weighted by win probability`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(access, 'deal', 'export') && (
            <Button onClick={() => void exportCsv()} disabled={matching === 0}>
              Export
            </Button>
          )}
          <Link href="/deals/recurring" className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle">
            Recurring deals
          </Link>
          {hasRight(access, 'stages') && <Button onClick={() => setEditStages(true)}>Edit pipeline</Button>}
          {canAddHere && (
            <Button variant="primary" onClick={() => setNewOpen(true)} disabled={!pipeline}>
              New deal
            </Button>
          )}
        </div>
      </div>

      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={cn('flex justify-between gap-2 rounded-lg border p-3 text-base', notice.ok ? 'border-success-line bg-success-subtle' : 'border-danger-line bg-danger-faint text-danger-strong')}>
          <div>
            {notice.text}
            {notice.details && notice.details.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-sm">
                {notice.details.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="self-start px-2">×</button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <SavedViewsBar
          entity="deals"
          current={{ filters: { pipeline_id: pipelineId, status: view, search: query, owner, stage: stageFilter, close_from: closeFrom, close_to: closeTo, repeat, counter, sort: sort?.by ?? '', dir: sort?.dir ?? '' }, columns, layout }}
          columns={allColumns}
          onApply={applyView}
          onColumns={setColumns}
        />
        <div role="group" aria-label="Layout" className="flex">
          {(['board', 'list', 'activities', 'calendar'] as const).map((l, i, all) => (
            <button
              key={l}
              type="button"
              aria-pressed={layout === l}
              onClick={() => setLayout(l)}
              className={cn('h-7 border border-line px-3 text-sm font-medium', i === 0 ? 'rounded-l' : i === all.length - 1 ? '-ml-px rounded-r' : '-ml-px', layout === l ? 'bg-ink text-white' : 'bg-surface hover:bg-surface-subtle')}
            >
              {l === 'list' ? 'List' : l === 'board' ? 'Board' : l === 'activities' ? 'Activities' : 'Calendar'}
            </button>
          ))}
        </div>
      </div>

      <div role="group" aria-label="Filter by to-dos" className="flex flex-wrap items-center gap-2">
        {seeEveryone ? (
          <label className="flex items-center gap-1 text-sm text-ink-500">
            Items of
            <select aria-label="Counters for" className={cn(fieldBase, 'w-48')} value={countersFor} onChange={(e) => chooseOwner(e.target.value)}>
              {activePeople(people).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === me ? `${p.name} (me)` : p.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="text-sm text-ink-500">My items:</span>
        )}
        {DEAL_COUNTERS.map((c) => {
          const n = counts[c.id] ?? 0;
          const on = counter === c.id;
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={on}
              onClick={() => pickCounter(on ? '' : c.id)}
              className={cn(
                'h-7 rounded-full border px-3 text-sm font-medium',
                on ? 'border-ink bg-ink text-white' : 'border-line bg-surface hover:bg-surface-subtle',
                !on && c.tone === 'danger' && n > 0 && 'border-danger-line text-danger-text',
                !on && c.tone === 'good' && n > 0 && 'border-success-line text-success-strong',
              )}
            >
              {c.label} <span className="tabular-nums">{n}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          tabs={[
            { id: 'open', label: 'Open' },
            { id: 'won', label: 'Won' },
            { id: 'lost', label: 'Lost' },
          ]}
          value={view}
          onChange={(v) => {
            setView(v as View);
            setSelected(new Set());
            setPage(0);
          }}
          label="Deal status"
          idPrefix="deals"
        />
        <div className="flex flex-wrap items-center gap-2">
          <input type="search" aria-label="Search deals" placeholder="Search deal, contact, company, source" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} className={cn(fieldBase, 'w-64')} />
          <select aria-label="Owner" className={cn(fieldBase, 'w-48')} value={owner} onChange={(e) => chooseOwner(e.target.value)}>
            <option value="any">Owner: anyone</option>
            <option value="none">No owner</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select aria-label="Stage" className={cn(fieldBase, 'w-48')} value={stageFilter} onChange={(e) => { setStageFilter(e.target.value); setPage(0); }}>
            <option value="any">Stage: any</option>
            {pipeline?.stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select aria-label="Repeat sales" className={cn(fieldBase, 'w-48')} value={repeat} onChange={(e) => { setRepeat(e.target.value); setPage(0); }}>
            <option value="any">Repeat: any</option>
            <option value="deal">Repeat deals</option>
            <option value="enquiry">Repeat enquiries</option>
            <option value="new">New clients</option>
          </select>
          <label className="flex items-center gap-1 text-sm text-ink-500">
            Closing from
            <input type="date" className={fieldBase} value={closeFrom} onChange={(e) => { setCloseFrom(e.target.value); setPage(0); }} />
          </label>
          <label className="flex items-center gap-1 text-sm text-ink-500">
            to
            <input type="date" className={fieldBase} value={closeTo} onChange={(e) => { setCloseTo(e.target.value); setPage(0); }} />
          </label>
          {filtersOn && (
            <Button size="sm" onClick={resetFilters}>
              Clear filters
            </Button>
          )}
        </div>
      </div>

      {asList && visibleSelected.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-ink p-2 text-sm text-white">
          <span className="px-2">
            {allMatching ? `All ${matching.toLocaleString('en-IN')} matching deals selected` : `${visibleSelected.length} selected`}
            {!allMatching && selected.size > visibleSelected.length && ` (${selected.size - visibleSelected.length} hidden by filters, left out)`}
          </span>
          {!allMatching && matching > visibleSelected.length && visibleSelected.length === pageRows.length && (
            <Button size="sm" onClick={() => setAllMatching(true)}>
              Select all {matching.toLocaleString('en-IN')} matching
            </Button>
          )}
          <Button size="sm" onClick={() => { setBulk('assign'); setBulkValue(''); }}>Assign to…</Button>
          <Button size="sm" onClick={() => { setBulk('stage'); setBulkValue(pipeline?.stages[0]?.id ?? ''); }}>Move to stage…</Button>
          {view !== 'won' && <Button size="sm" onClick={() => setBulk('won')}>Mark won</Button>}
          {view !== 'lost' && <Button size="sm" onClick={() => { setBulk('lost'); setBulkValue(''); }}>Mark lost</Button>}
          {view !== 'open' && <Button size="sm" onClick={() => setBulk('open')}>Reopen</Button>}
          <Button size="sm" onClick={() => setTaskFor(true)}>Create task…</Button>
          <Button size="sm" onClick={() => void setVisible(true)}>Visible to everyone</Button>
          <Button size="sm" onClick={() => void setVisible(false)}>Hide from others</Button>
          <Button size="sm" onClick={() => setBulk('delete')}>Delete</Button>
          {visibleSelected.length === 1 && !allMatching && can(access, 'quote', 'add') && (
            <Link href={`/invoices?new=quote&deal=${visibleSelected[0]}`} className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-ink hover:bg-surface-subtle">
              New quote
            </Link>
          )}
          <Button size="sm" onClick={() => { setSelected(new Set()); setAllMatching(false); }}>Clear selection</Button>
          {bulk && (
            <span className="flex flex-wrap items-center gap-2 rounded-md bg-surface p-1 text-ink">
              {bulk === 'assign' && (
                <select aria-label="Assign to" className={cn(fieldBase, 'h-8')} value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                  <option value="">Nobody (no owner)</option>
                  {activePeople(people).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              {bulk === 'stage' && (
                <select aria-label="Move to stage" className={cn(fieldBase, 'h-8')} value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                  {pipeline?.stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
              {bulk === 'lost' && (
                <input aria-label="Reason lost" placeholder="Reason (optional)" className={cn(fieldBase, 'h-8 w-56')} value={bulkValue} onChange={(e) => setBulkValue(e.target.value)} />
              )}
              {bulk === 'won' && <span className="px-1">Mark {bulkCount} deals as won?</span>}
              {bulk === 'open' && <span className="px-1">Reopen {bulkCount} deals?</span>}
              {bulk === 'delete' && <span className="px-1 text-danger-text">Delete {bulkCount} deals? They move to the recycle bin for 30 days, with their timelines.</span>}
              <Button size="sm" variant={bulk === 'delete' ? 'danger' : 'primary'} loading={bulkBusy} onClick={() => void runBulk()}>
                {bulk === 'delete' ? 'Delete' : 'Apply'}
              </Button>
              <Button size="sm" onClick={() => setBulk(null)}>
                Cancel
              </Button>
            </span>
          )}
        </div>
      )}

      {!pipeline ? (
        <StateBox title="No pipeline yet" action={<Button onClick={() => setEditStages(true)}>Create a pipeline</Button>} />
      ) : (listData?.all_count ?? 0) === 0 && view === 'open' ? (
        <StateBox title="No open deals" action={canAddHere ? <Button variant="primary" onClick={() => setNewOpen(true)}>New deal</Button> : undefined}>
          Create a deal here, from a contact, or by converting a lead.
        </StateBox>
      ) : layout === 'calendar' ? (
        <DealCalendar
          query={filterQs}
          version={listData}
          fields={cfs.filter((c) => c.type === 'date' || c.type === 'datetime')}
          canEdit={can(access, 'deal', 'edit')}
          onNotice={(ok, text) => setNotice({ ok, text })}
          onChanged={() => void loadBoard()}
        />
      ) : layout === 'activities' && view === 'open' ? (
        <DealActivityBoard query={filterQs} version={listData} people={people} canMove={can(access, 'deal', 'edit')} onNotice={(ok, text) => setNotice({ ok, text })} onChanged={() => void loadBoard()} />
      ) : matching === 0 ? (
        <StateBox title={(listData?.all_count ?? 0) === 0 ? `No ${view} deals` : 'No deals match'} action={filtersOn ? <Button onClick={resetFilters}>Clear filters</Button> : undefined}>
          {(listData?.all_count ?? 0) === 0 ? `Deals you mark ${view} show here.` : 'Try another search or filter.'}
        </StateBox>
      ) : asList ? (
        <>
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <thead className="bg-surface-subtle text-ink-500">
                <tr>
                  <th className="w-10 p-3">
                    <input
                      type="checkbox"
                      aria-label="Select all deals in this list"
                      checked={shown.length > 0 && shown.every((d) => selected.has(d.id))}
                      onChange={(e) => setSelected(e.target.checked ? new Set(shown.map((d) => d.id)) : new Set())}
                    />
                  </th>
                  <SortHead id="name" label="Deal" sort={sort} onSort={sortBy} />
                  {allColumns.filter((c) => columns.includes(c.id)).map((c) => {
                    const custom = cfs.find((x) => x.code === c.id);
                    // A custom field the server cannot sort by gets a plain heading.
                    if (custom && !SORTABLE_TYPES.includes(custom.type)) {
                      return (
                        <th key={c.id} scope="col" className="p-3 text-left font-medium">
                          {c.label}
                        </th>
                      );
                    }
                    return <SortHead key={c.id} id={c.id} label={c.label} sort={sort} onSort={sortBy} right={c.id === 'value' || c.id === 'probability'} />;
                  })}
                  <th scope="col" className="w-10 p-3">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {pageRows.map((d) => {
                  const o = personById(people, d.owner_id);
                  return (
                    <tr key={d.id} className="hover:bg-surface-subtle">
                      <td className="p-3">
                        <input
                          type="checkbox"
                          aria-label={`Select ${d.name}`}
                          checked={selected.has(d.id)}
                          onChange={() => {
                            const next = new Set(selected);
                            if (next.has(d.id)) next.delete(d.id);
                            else next.add(d.id);
                            setSelected(next);
                          }}
                        />
                      </td>
                      <td className="p-3">
                        <HoverCard
                          rows={[
                            ['Company', d.company_name],
                            ['Contact', d.contact_name],
                            ['Stage', stageName(d.stage_id)],
                            ['Value', rupees(d.value)],
                            ['Win %', `${d.win_probability}%`],
                            ['Owner', o?.name ?? 'No owner'],
                            ['Expected close', d.expected_close_date ? formatDay(d.expected_close_date) : null],
                            ['Source', d.source],
                          ]}
                        >
                          <Link href={`/deals/${d.id}`} className="font-medium text-ink hover:underline">
                            {d.name}
                          </Link>
                        </HoverCard>
                        {d.status === 'lost' && d.lost_reason && <p className="text-xs text-ink-500">Reason: {d.lost_reason}</p>}
                      </td>
                      {columns.includes('company') && <td className="p-3 text-ink-700">{d.company_name ?? '—'}</td>}
                      {columns.includes('contact') && <td className="p-3 text-ink-700">{d.contact_name ?? '—'}</td>}
                      {columns.includes('stage') && (
                        <td className="whitespace-nowrap p-3 text-ink-700">
                          {/* The server applies the stage's rules (required fields), and its reason shows under the cell. */}
                          <InlineCell label="Stage" kind="select" options={pipeline.stages.map((s) => ({ value: s.id, label: s.name }))} raw={d.stage_id} display={stageName(d.stage_id)} canEdit={!!d.can_edit && canEditDeals && d.status === 'open'} onSave={(v) => saveDeal(d.id, { stage_id: v })} />
                        </td>
                      )}
                      {columns.includes('value') && (
                        <td className="whitespace-nowrap p-3 text-right font-medium">
                          <InlineCell label="Value" kind="money" display={formatMoney(d.value, currencyOf(currencies, d.currency))} raw={d.value} canEdit={!!d.can_edit && canEditDeals && currencyOf(currencies, d.currency).decimals === 2} onSave={(v) => saveDeal(d.id, { value: v ?? 0 })} />
                        </td>
                      )}
                      {columns.includes('probability') && (
                        <td className="p-3 text-right text-ink-700">
                          <InlineCell label="Win probability" kind="number" display={`${d.win_probability}%`} raw={d.win_probability} canEdit={!!d.can_edit && canEditDeals} onSave={(v) => saveDeal(d.id, { win_probability: v ?? 0 })} />
                        </td>
                      )}
                      {columns.includes('owner') && (
                        <td className="whitespace-nowrap p-3">
                          <InlineCell
                            label="Owner"
                            kind="select"
                            options={activePeople(people).map((p) => ({ value: p.id, label: p.name }))}
                            raw={d.owner_id}
                            canEdit={!!d.can_edit && canEditDeals}
                            onSave={(v) => saveDeal(d.id, { owner_id: v })}
                            display={
                              o ? (
                                <PersonFilter name={o.name} onFilter={() => chooseOwner(o.id)}>
                                  <PersonAvatar person={o} />
                                  {o.name}
                                </PersonFilter>
                              ) : (
                                <span className="text-ink-500">No owner</span>
                              )
                            }
                          />
                        </td>
                      )}
                      {columns.includes('close') && (
                        <td className="whitespace-nowrap p-3 text-ink-700">
                          <InlineCell label="Expected close" kind="date" display={formatDay(d.expected_close_date)} raw={d.expected_close_date} canEdit={!!d.can_edit && canEditDeals} onSave={(v) => saveDeal(d.id, { expected_close_date: v })} />
                        </td>
                      )}
                      {columns.includes('source') && <td className="p-3 text-ink-700">{d.source ?? '—'}</td>}
                      {columns.includes('updated') && <td className="whitespace-nowrap p-3 text-ink-500">{formatDay(d.updated_at)}</td>}
                      {cfs.filter((c) => columns.includes(c.code)).map((c) => (
                        <td key={c.code} className="p-3 text-ink-700">
                          {(() => {
                            const shown = formatCustomValue(c, d.custom?.[c.code], { people, names: cfNames }) || '—';
                            const edit = customInline(c, d.custom?.[c.code]);
                            return edit ? <InlineCell label={c.label} kind={edit.kind} options={edit.options} raw={edit.raw} display={shown} canEdit={!!d.can_edit && canEditDeals} onSave={(v) => saveDeal(d.id, { custom: { [c.code]: edit.send(v) } })} /> : shown;
                          })()}
                        </td>
                      ))}
                      <td className="p-1">
                        <RowMenu
                          name={d.name}
                          actions={[
                            { label: 'Open', onSelect: () => router.push(`/deals/${d.id}`) },
                            ...(can(access, 'deal', 'delete') ? [{ label: 'Delete', danger: true, onSelect: () => void deleteRow(d) }] : []),
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-between text-sm">
              <p className="text-ink-500">
                {safePage * PAGE + 1}–{Math.min((safePage + 1) * PAGE, matching)} of {matching.toLocaleString('en-IN')}
              </p>
              <div className="flex gap-2">
                <Button size="sm" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
                  Previous
                </Button>
                <Button size="sm" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)}>
                  Next
                </Button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2">
          {pipeline.stages.map((stage) => {
            const first = pipeline.stages[0]?.id === stage.id;
            // Deals with no stage show in the first column.
            const sd = boardData?.[stage.id];
            const orphan = first ? boardData?.none : undefined;
            const col = [...(sd?.deals ?? []), ...(orphan?.deals ?? [])];
            const colTotal = (sd?.total ?? 0) + (orphan?.total ?? 0);
            const colValue = sd?.value == null && orphan?.value == null ? null : (sd?.value ?? 0) + (orphan?.value ?? 0);
            return (
              <section
                key={stage.id}
                aria-label={`${stage.name} stage`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(stage.id);
                }}
                onDragLeave={() => setOver(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const deal = shown.find((d) => d.id === e.dataTransfer.getData('text/plain'));
                  if (deal) void move(deal, stage.id);
                }}
                className={cn('flex min-w-56 flex-1 flex-col gap-2 self-start rounded-lg bg-surface-subtle p-2', over === stage.id && 'ring')}
              >
                <div className="px-1">
                  <h2 className="flex items-center gap-2 text-md font-semibold">
                    <StageDot color={stage.color} />
                    {stage.name}
                  </h2>
                  <p className="text-xs text-ink-500">
                    {colTotal.toLocaleString('en-IN')}{colValue !== null && ` · ${rupees(colValue)}`}
                    {stage.win_probability !== null ? ` · ${stage.win_probability}%` : ''}
                  </p>
                  {stage.required_fields?.length > 0 && <p className="text-xs text-ink-500">Needs: {stage.required_fields.map((f) => REQUIRABLE[f] ?? f).join(', ')}</p>}
                </div>
                {col.map((d) => (
                  <article
                    key={d.id}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', d.id)}
                    className="group flex cursor-grab flex-col gap-1 rounded-lg border border-line bg-surface p-3"
                  >
                    <Link href={`/deals/${d.id}`} className="text-md font-semibold text-ink hover:underline">
                      {d.name}
                    </Link>
                    <p className="text-sm text-ink-500">{d.company_name ?? d.contact_name ?? 'No contact yet'}</p>
                    {d.attention_at && <span className="w-fit rounded-sm bg-info-subtle px-1 text-xs text-info-strong">needs attention</span>}
                    {d.repeat_kind && <span className="w-fit rounded-sm bg-info-subtle px-1 text-xs text-info-strong">{REPEAT_LABEL[d.repeat_kind]}</span>}
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-semibold" title={d.currency && d.currency !== 'INR' ? money(currencies, d.value, d.currency, d.value_inr) : undefined}>{formatMoney(d.value, currencyOf(currencies, d.currency))}</span>
                      <span className="flex items-center gap-1 text-ink-500">
                        {d.expected_close_date && formatDay(d.expected_close_date)}
                        <PersonAvatar person={personById(people, d.owner_id)} />
                      </span>
                    </div>
                    <label className="hidden items-center gap-2 text-xs text-ink-500 group-focus-within:flex group-hover:flex">
                      Move to
                      <select className="h-7 flex-1 rounded-md border border-line bg-surface px-1 text-xs" value={d.stage_id ?? ''} onChange={(e) => void move(d, e.target.value)}>
                        {pipeline.stages.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </article>
                ))}
                {col.length < colTotal && (
                  <Button size="sm" onClick={() => void moreInStage(stage.id, col.length)}>
                    Show more ({(colTotal - col.length).toLocaleString('en-IN')} left)
                  </Button>
                )}
              </section>
            );
          })}
        </div>
      )}

      {newOpen && pipeline && (
        <NewDealDialog
          pipeline={pipeline}
          people={people}
          onClose={() => setNewOpen(false)}
          onCreated={(d) => router.push(`/deals/${d.id}`)}
        />
      )}
      {taskFor && (
        <BulkTaskDialog
          kind="deals"
          target={allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: visibleSelected }}
          count={bulkCount}
          people={people}
          onClose={() => setTaskFor(false)}
          onDone={(msg) => {
            setTaskFor(false);
            setSelected(new Set());
            setAllMatching(false);
            setNotice({ ok: true, text: msg });
          }}
        />
      )}
      {editStages && (
        <PipelineEditor
          pipeline={pipeline}
          onClose={() => setEditStages(false)}
          onSaved={(id, msg) => {
            setEditStages(false);
            setNotice({ ok: true, text: msg });
            if (id) setPipelineId(id);
            void loadPipelines().then(loadBoard);
          }}
        />
      )}
    </div>
  );
}

export function NewDealDialog({
  pipeline,
  people,
  contactId,
  onClose,
  onCreated,
}: {
  pipeline: Pipeline & { stages: Stage[] };
  people: Person[];
  contactId?: string;
  onClose: () => void;
  onCreated: (d: Deal) => void;
}) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [f, setF] = useState({ name: '', value: '', contact_id: contactId ?? '', expected_close_date: '', owner_id: '', deal_type: '', stage_id: pipeline.stages[0]?.id ?? '', currency: 'INR' });
  // A choice only when the company has more than rupees (CRM-42).
  const currencies = useCurrencies();
  const usable = currencies?.currencies.filter((c) => c.is_active) ?? [];
  const currency = currencyOf(currencies, f.currency);
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ contacts: Contact[] }>('/contacts').then((d) => setContacts(d.contacts)).catch(() => {});
  }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = f.currency === 'INR' ? parseRupees(f.value) : parseAmount(f.value, currency.decimals);
    if (f.value && value === null) return setError(f.currency === 'INR' ? 'Enter the value in rupees, e.g. 1,50,000' : `Enter the value in ${f.currency}, e.g. 1,500`);
    try {
      onCreated(
        await api<Deal>('/deals', {
          method: 'POST',
          body: { name: f.name, value, pipeline_id: pipeline.id, stage_id: f.stage_id, contact_id: f.contact_id || undefined, expected_close_date: f.expected_close_date || undefined, owner_id: f.owner_id || undefined, deal_type: f.deal_type || undefined, currency: f.currency === 'INR' ? undefined : f.currency, custom },
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the deal');
    }
  };
  return (
    <Modal title="New deal" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void once(async () => save(e)); }} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Labeled label="Deal name" className="md:col-span-2">
          <input autoFocus required className={fieldClass} value={f.name} onChange={set('name')} placeholder="200 m silk for Bangalore Silks" />
        </Labeled>
        <div className="flex gap-2">
          <Labeled label={`Value (${currency.symbol})`} className="min-w-0 flex-1">
            <input inputMode="decimal" className={fieldClass} value={f.value} onChange={set('value')} placeholder={f.currency === 'INR' ? '1,50,000' : '1,500'} />
          </Labeled>
          {usable.length > 1 && (
            <Labeled label="Currency">
              <select className={cn(fieldBase, 'w-24')} value={f.currency} onChange={set('currency')}>
                {usable.map((c) => (
                  <option key={c.code} value={c.code}>{c.code}</option>
                ))}
              </select>
            </Labeled>
          )}
        </div>
        <Labeled label="Expected close date">
          <input type="date" className={fieldClass} value={f.expected_close_date} onChange={set('expected_close_date')} />
        </Labeled>
        <Labeled label="Deal type">
          <ListSelect list="deal_type" value={f.deal_type} onChange={(v) => setF({ ...f, deal_type: v })} empty="Not set" className="w-full" />
        </Labeled>
        <Labeled label="Contact">
          <select className={fieldClass} value={f.contact_id} onChange={set('contact_id')}>
            <option value="">None yet</option>
            {contacts.map((c) => (
              <option key={c.id} value={c.id}>
                {[c.first_name, c.last_name].filter(Boolean).join(' ')}{c.company_name ? ` · ${c.company_name}` : ''}
              </option>
            ))}
          </select>
        </Labeled>
        <Labeled label="Stage">
          <select className={fieldClass} value={f.stage_id} onChange={set('stage_id')}>
            {pipeline.stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Labeled>
        <Labeled label="Owner">
          <select className={fieldClass} value={f.owner_id} onChange={set('owner_id')}>
            <option value="">Me</option>
            {activePeople(people).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Labeled>
        <div className="md:col-span-2">
          <CustomFieldInputs entity="deal" stageKey={f.stage_id} values={custom} onChange={setCustom} />
        </div>
        {error && <p role="alert" className="text-sm text-danger-text md:col-span-2">{error}</p>}
        <div className="flex justify-end md:col-span-2">
          <Button type="submit" variant="primary">Create deal</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Rename, add, reorder and remove stages; set win probability and required fields (CRM-06). */
function PipelineEditor({ pipeline, onClose, onSaved }: { pipeline: (Pipeline & { stages: Stage[] }) | null; onClose: () => void; onSaved: (newId: string | null, msg: string) => void }) {
  const [name, setName] = useState(pipeline?.name ?? '');
  const [stages, setStages] = useState<Partial<Stage>[]>(pipeline?.stages ?? []);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const update = (i: number, patch: Partial<Stage>) => setStages(stages.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const moveStage = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= stages.length) return;
    const next = [...stages];
    [next[i], next[j]] = [next[j], next[i]];
    setStages(next);
  };
  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  const save = async () => {
    setError('');
    try {
      if (!pipeline) return;
      if (name.trim() && name !== pipeline.name) await api(`/deals/pipelines/${pipeline.id}`, { method: 'PUT', body: { name } });
      await api(`/deals/pipelines/${pipeline.id}/stages`, {
        method: 'PUT',
        body: { stages: stages.map((s) => ({ id: s.id, name: s.name, win_probability: s.win_probability ?? undefined, required_fields: s.required_fields ?? [], color: s.color ?? null })) },
      });
      onSaved(null, 'Pipeline saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };
  return (
    <Modal title="Edit pipeline" onClose={onClose} wide>
      {pipeline && (
        <>
          <Labeled label="Pipeline name">
            <input className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} />
          </Labeled>
          <p className="text-sm text-ink-500">Deals in a removed stage move to the first stage. Required fields must be filled before a deal can enter that stage.</p>
          <ol className="flex flex-col gap-2">
            {stages.map((s, i) => (
              <li key={s.id ?? `new-${i}`} className="flex flex-col gap-2 rounded-md border border-line p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input aria-label="Stage name" className={cn(fieldBase, 'w-48')} value={s.name ?? ''} onChange={(e) => update(i, { name: e.target.value })} />
                  <label className="flex items-center gap-1 text-sm">
                    Win %
                    <input aria-label="Win probability" type="number" min={0} max={100} className={cn(fieldBase, 'w-20')} value={s.win_probability ?? ''} onChange={(e) => update(i, { win_probability: e.target.value === '' ? null : Number(e.target.value) })} />
                  </label>
                  <StageColorSelect label={`Colour of ${s.name || 'stage'}`} value={s.color} onChange={(c) => update(i, { color: c })} />
                  <Button size="sm" onClick={() => moveStage(i, -1)} aria-label="Move up">↑</Button>
                  <Button size="sm" onClick={() => moveStage(i, 1)} aria-label="Move down">↓</Button>
                  <Button size="sm" onClick={() => setStages(stages.filter((_, j) => j !== i))} disabled={stages.length <= 1}>Remove</Button>
                </div>
                <div className="flex flex-wrap gap-3 text-sm">
                  <span className="text-ink-500">Needs:</span>
                  {Object.entries(REQUIRABLE).map(([k, label]) => (
                    <label key={k} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={(s.required_fields ?? []).includes(k)}
                        onChange={(e) => update(i, { required_fields: e.target.checked ? [...(s.required_fields ?? []), k] : (s.required_fields ?? []).filter((x) => x !== k) })}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </li>
            ))}
          </ol>
          <div className="flex gap-2">
            <input aria-label="New stage name" placeholder="New stage" className={cn(fieldBase, 'w-48')} value={newName} onChange={(e) => setNewName(e.target.value)} />
            <Button size="sm" onClick={() => { if (newName.trim()) { setStages([...stages, { name: newName.trim(), required_fields: [] }]); setNewName(''); } }}>
              Add stage
            </Button>
          </div>
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-3">
            <span className="flex gap-2">
              <Button
                onClick={async () => {
                  const n = prompt('Name of the new pipeline', 'Exports');
                  if (!n) return;
                  try {
                    const p = await api<Pipeline>('/deals/pipelines', { method: 'POST', body: { name: n } });
                    onSaved(p.id, `Pipeline “${n}” created.`);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not create');
                  }
                }}
              >
                New pipeline
              </Button>
              <Button
                onClick={async () => {
                  const n = prompt('Name of the copy', `${pipeline.name} (copy)`);
                  if (!n) return;
                  try {
                    const p = await api<Pipeline>(`/deals/pipelines/${pipeline.id}/copy`, { method: 'POST', body: { name: n } });
                    onSaved(p.id, `Pipeline “${n}” created with the stages, permissions and form layout of ${pipeline.name}.`);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not copy');
                  }
                }}
              >
                Copy pipeline
              </Button>
              {!pipeline.is_default && (
                <Button onClick={async () => { await api(`/deals/pipelines/${pipeline.id}`, { method: 'PUT', body: { is_default: true } }); onSaved(null, `${pipeline.name} is now the default pipeline.`); }}>
                  Make default
                </Button>
              )}
              <Button
                variant="danger"
                disabled={pipeline.is_default}
                title={pipeline.is_default ? 'Make another pipeline the default first' : undefined}
                onClick={async () => {
                  if (!(await confirmAction(`Delete the pipeline “${pipeline.name}”?`))) return;
                  try {
                    await api(`/deals/pipelines/${pipeline.id}`, { method: 'DELETE' });
                    onSaved('', 'Pipeline deleted.');
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not delete');
                  }
                }}
              >
                Delete pipeline
              </Button>
            </span>
            <Button variant="primary" onClick={() => void once(save)}>Save</Button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** A sortable column heading: click to sort, click again to reverse. */
function SortHead({ id, label, sort, onSort, right }: { id: string; label: string; sort: { by: string; dir: 'asc' | 'desc' } | null; onSort: (id: string) => void; right?: boolean }) {
  const on = sort?.by === id;
  return (
    <th scope="col" aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cn('p-3', right ? 'text-right' : 'text-left')}>
      <button type="button" onClick={() => onSort(id)} className="inline-flex items-center gap-1 font-medium hover:text-ink">
        {label}
        <span aria-hidden className={on ? 'text-ink' : 'text-line'}>
          {on ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}
        </span>
      </button>
    </th>
  );
}
