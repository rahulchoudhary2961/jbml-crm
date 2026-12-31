'use client';

import { can, hasRight, useAccess } from '@/lib/access';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DealActivityBoard, DealCalendar } from './deal-views';
import { NewDealDialog } from './new-deal';
import { BoardSettings, CardFields, QuickAdd, useCardSetup } from '@/components/crm/BoardFields';
import { MoveSelect } from '@/components/crm/MoveSelect';
import { CustomFilters } from '@/components/crm/CustomFilters';
import { ExportMenu } from '@/components/crm/ExportMenu';
import { ImportDeals } from '@/components/crm/ImportDeals';
import { formatCustomValue, recordNamesFor, SORTABLE_TYPES, useCustomFields } from '@/lib/custom-fields';
import { StageColorSelect, StageDot } from '@/components/crm/StageColor';
import { Button, Labeled, Modal, StatusChip, Tabs, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, ApiError } from '@/lib/api';
import { useCompanyLayout } from '@/lib/company-layout';
import { useDisplay, when } from '@/lib/display-settings';
import { finalStages, formatDay, stageNameOf, REPEAT_LABEL, REQUIRABLE, rupees, type Deal, type Pipeline, type Stage } from '@/lib/deals';
import { currencyOf, money, useCurrencies } from '@/lib/currencies';
import { formatMoney } from '@/lib/format';
import { activePeople, personById, type Person } from '@/lib/tasks';
import { downloadExport, type ExportFormat } from '@/lib/csv';
import { useFormLayout } from '@/lib/form-layouts';
import { InlineCell, customInline } from '@/components/crm/InlineCell';
import { SavedViewsBar, shownColumns, type ColumnSpec, type SavedView, type ViewLayout } from '@/components/crm/SavedViews';
import { ErrorState, PersonAvatar, StateBox } from '../tasks/task-ui';
import { useOnce } from '@/lib/use-once';
import { RestoreName } from '@/components/crm/RestoreName';
import { RowMenu } from '@/components/crm/RowMenu';
import { PersonFilter } from '@/components/crm/PersonFilter';
import { HoverCard } from '@/components/crm/HoverCard';
import { useListChannel } from '@/components/crm/useListChannel';
import { BulkTaskDialog } from '@/components/crm/BulkTaskDialog';
import { RestartProgress, RestartRules } from '@/components/crm/RestartRules';
import { MergeButton } from '@/components/crm/MergeRecords';
import { BulkObserversDialog } from '@/components/crm/Observers';

type View = 'open' | 'won' | 'lost';
type BulkAction = 'assign' | 'stage' | 'pipeline' | 'won' | 'lost' | 'open' | 'delete';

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
/** Deals on one page of the list. */
const PAGE = 50;
/** A custom field's code: a saved view keeps its custom filters under these keys, next to the usual ones. */
const CUSTOM_CODE = /^cf_[0-9a-f]{10}$/;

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
  const [chosenSort, setSort] = useState<{ by: string; dir: 'asc' | 'desc' } | null>(null);
  const sortBy = (by: string) => {
    setSort((s) => (s?.by === by ? { by, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { by, dir: ['value', 'probability', 'updated'].includes(by) ? 'desc' : 'asc' }));
    setPage(0);
  };
  const [taskFor, setTaskFor] = useState(false);
  const [watchFor, setWatchFor] = useState(false);
  const [stageFilter, setStageFilter] = useState('any');
  const [repeat, setRepeat] = useState('any');
  const [counter, setCounter] = useState<DealCounter | ''>('');
  const [me, setMe] = useState('');
  const [closeFrom, setCloseFrom] = useState('');
  const [closeTo, setCloseTo] = useState('');
  /** Filters on custom fields (ADM-13), by field code. */
  const [customFilters, setCustomFilters] = useState<Record<string, string>>({});
  const [layout, setLayout] = useState<ViewLayout>('board');
  const display = useDisplay();
  const companyLayout = useCompanyLayout('default_deal_view', 'board', setLayout);
  const [columns, setColumns] = useState<string[]>(DEFAULT_COLUMNS);
  // Custom fields (ADM-13) can be list columns too, and go into the export.
  const customDefs = useCustomFields('deal');
  const cfs = useMemo(() => customDefs ?? [], [customDefs]);
  const allColumns = useMemo(() => [...DEAL_COLUMNS, ...cfs.map((c) => ({ id: c.code, label: c.label }))], [cfs]);
  // A field that was deleted, or that this person may not see, no longer filters or sorts: a saved view that used it still opens.
  const custom = useMemo(() => (customDefs ? Object.fromEntries(Object.entries(customFilters).filter(([k]) => cfs.some((c) => c.code === k))) : customFilters), [customDefs, cfs, customFilters]);
  const sort = customDefs && chosenSort && CUSTOM_CODE.test(chosenSort.by) && !cfs.some((c) => c.code === chosenSort.by) ? null : chosenSort;
  // Asked for early, so the New deal form opens in its own arrangement at once.
  useFormLayout('deal', pipelineId || null);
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
  /** A card is being dragged: the final stages show below the board. */
  const [dragging, setDragging] = useState(false);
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

  // A saved view may name a stage that was removed since: it does not filter.
  const stageGone = pipeline?.id === pipelineId && stageFilter !== 'any' && ![...pipeline.stages, ...finalStages(pipeline)].some((s) => s.id === stageFilter);
  // The filters every request carries: the server filters, sorts and pages, so the browser only ever holds a page.
  const filterQs = useMemo(() => {
    const qs = new URLSearchParams();
    const f: Record<string, string> = { pipeline_id: pipelineId, status: view, search: query.trim(), owner, stage: stageGone ? 'any' : stageFilter, close_from: closeFrom, close_to: closeTo, repeat, counter, ...custom };
    for (const [k, v] of Object.entries(f)) if (v && v !== 'any') qs.set(k, v);
    return qs.toString();
  }, [pipelineId, view, query, owner, stageFilter, closeFrom, closeTo, repeat, counter, custom, stageGone]);
  const sortQs = sort ? `&sort=${sort.by}&dir=${sort.dir}` : '';
  const asListLayout = layout === 'list' || (view !== 'open' && layout !== 'calendar' && layout !== 'activities');

  const asked = useRef(0);
  const loadBoard = useCallback(async () => {
    if (!pipelineId) return;
    // Only the newest question's answer counts: a slow older one must not replace it.
    const mine = ++asked.current;
    try {
      const wantBoard = layout === 'board' && view === 'open';
      // The list call also carries the chips' counts and the totals, so it runs for every layout; only the list needs a full page.
      const [p, l, b] = await Promise.all([
        api<Pipeline & { stages: Stage[] }>(`/deals/pipelines/${pipelineId}`),
        api<DealList>(`/deals?${filterQs}${asListLayout ? sortQs : ''}&take=${asListLayout ? PAGE : 1}&skip=${asListLayout ? page * PAGE : 0}`),
        wantBoard ? api<{ stages: Record<string, StageData> }>(`/deals/board?${filterQs}&take=${stageTake.current}`) : Promise.resolve(null),
      ]);
      if (mine !== asked.current) return;
      // Deals left the list and this page is past its end: show the last page there is.
      if (asListLayout && page > 0 && l.deals.length === 0) setPage(Math.max(0, Math.ceil(l.total / PAGE) - 1));
      setPipeline(p);
      setListData(l);
      setBoardData(b ? b.stages : null);
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(err);
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, [pipelineId, view, layout, page, filterQs, asListLayout, sortQs]);
  // Other open tabs say when a deal changed (crm-modules.md §3.6).
  const reload = useCallback(() => void loadBoard(), [loadBoard]);
  const announce = useListChannel('crm-deals', reload);

  const loadPeople = useCallback(() => void api<{ people: Person[]; me: string }>('/people').then((d) => { setPeople(d.people); setMe(d.me); }).catch(() => {}), []);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPipelines();
    loadPeople();
  }, [loadPipelines, loadPeople]);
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
  const cards = useCardSetup('deal', shown, layout === 'board' && view === 'open');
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
  const filtersOn = !!query.trim() || owner !== 'any' || stageFilter !== 'any' || !!closeFrom || !!closeTo || repeat !== 'any' || !!counter || Object.keys(custom).length > 0;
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
    setRepeat('any');
    setCounter('');
    setCustomFilters({});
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
    setCustomFilters(Object.fromEntries(Object.entries(f).filter(([k, val]) => CUSTOM_CODE.test(k) && val)));
    setRepeat(f.repeat ?? 'any');
    setCounter(DEAL_COUNTERS.some((c) => c.id === f.counter) ? (f.counter as DealCounter) : '');
    setColumns(v ? v.columns : DEFAULT_COLUMNS);
    if (v?.layout) companyLayout.chosen();
    setLayout(v?.layout ?? companyLayout.initial());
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
          : bulk === 'pipeline'
          ? { ...which, action: 'pipeline', pipeline_id: bulkValue }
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

  const exportList = async (format: ExportFormat) => {
    // The server makes the file: this list's filters and order, only what you may see.
    try {
      const note = await downloadExport('deals', `${filterQs}${asList ? sortQs : ''}`, format);
      if (note) setNotice({ ok: true, text: note });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not export the deals' });
    }
  };

  /** "Show more" in one board column: the next deals of that stage, in the order the board uses. */
  const moreInStage = async (stageId: string) => {
    const mine = boardData?.[stageId];
    const have = mine?.deals.length ?? 0;
    if (have >= (mine?.total ?? 0)) {
      // What is left in this column has no stage: ask the board for longer columns.
      stageTake.current += 25;
      return loadBoard();
    }
    try {
      // The column's stage takes the place of a stage filter that is on.
      const qs = new URLSearchParams(filterQs);
      qs.set('stage', stageId);
      const r = await api<DealList>(`/deals?${qs}&take=25&skip=${have}`);
      setBoardData((b) => (b ? { ...b, [stageId]: { ...(b[stageId] ?? { total: r.total, value: null }), deals: [...(b[stageId]?.deals ?? []), ...r.deals] } } : b));
      stageTake.current = Math.max(stageTake.current, have + r.deals.length);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not load more' });
    }
  };

  const finals = finalStages(pipeline);
  const otherPipelines = pipelines.filter((p) => p.id !== pipelineId && (p.access?.add ?? 'all') !== 'none');
  const matching = listData?.total ?? 0;
  // Won and lost deals have no stage to drag between, so they always show as a list.
  // Won and lost deals are always a list, except on the calendar, where their dates are as useful as an open deal's.
  const asList = layout === 'list' || (view !== 'open' && layout !== 'calendar');
  const pages = Math.max(1, Math.ceil(matching / PAGE));
  const safePage = Math.min(page, pages - 1);
  const pageRows = listData?.deals ?? [];

  const shownCols = shownColumns(columns, allColumns);
  /** Amounts and numbers stand on the right, heading and cell alike. */
  const onRight = (id: string) => id === 'value' || id === 'probability' || ['money', 'number'].includes(cfs.find((c) => c.code === id)?.type ?? '');
  const heading = (c: ColumnSpec) => {
    const def = cfs.find((x) => x.code === c.id);
    // A custom field the server cannot sort by gets a plain heading.
    if (def && !SORTABLE_TYPES.includes(def.type)) return <th key={c.id} scope="col" className="p-3 text-left font-medium">{c.label}</th>;
    return <SortHead key={c.id} id={c.id} label={c.label} sort={sort} onSort={sortBy} right={onRight(c.id)} />;
  };
  /** One cell of the list, by its column. Stage changes obey the stage's rules on the server, and its reason shows under the cell. */
  const cell = (id: string, d: Deal): ReactNode => {
    const canEdit = !!d.can_edit && canEditDeals;
    const o = personById(people, d.owner_id);
    const cur = currencyOf(currencies, d.currency);
    switch (id) {
      case 'company':
        return <td key={id} className="p-3 text-ink-700">{d.company_name ?? '—'}</td>;
      case 'contact':
        return <td key={id} className="p-3 text-ink-700">{d.contact_name ?? '—'}</td>;
      case 'stage':
        return (
          <td key={id} className="whitespace-nowrap p-3 text-ink-700">
            <InlineCell label="Stage" kind="select" options={(pipeline?.stages ?? []).map((s) => ({ value: s.id, label: s.name }))} raw={d.stage_id} display={stageNameOf(d, pipeline)} canEdit={canEdit && d.status === 'open'} onSave={(v) => saveDeal(d.id, { stage_id: v })} />
          </td>
        );
      case 'value':
        return (
          <td key={id} className="whitespace-nowrap p-3 text-right font-medium">
            <InlineCell label="Value" kind="money" display={formatMoney(d.value, cur)} raw={d.value} canEdit={canEdit && cur.decimals === 2} onSave={(v) => saveDeal(d.id, { value: v ?? 0 })} />
          </td>
        );
      case 'probability':
        return (
          <td key={id} className="p-3 text-right text-ink-700">
            <InlineCell label="Win probability" kind="number" display={`${d.win_probability}%`} raw={d.win_probability} canEdit={canEdit} onSave={(v) => saveDeal(d.id, { win_probability: v ?? 0 })} />
          </td>
        );
      case 'owner':
        return (
          <td key={id} className="whitespace-nowrap p-3">
            <InlineCell
              label="Owner"
              kind="select"
              options={activePeople(people).map((p) => ({ value: p.id, label: p.name }))}
              raw={d.owner_id}
              canEdit={canEdit}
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
        );
      case 'close':
        return (
          <td key={id} className="whitespace-nowrap p-3 text-ink-700">
            <InlineCell label="Expected close" kind="date" display={formatDay(d.expected_close_date)} raw={d.expected_close_date} canEdit={canEdit} onSave={(v) => saveDeal(d.id, { expected_close_date: v })} />
          </td>
        );
      case 'source':
        return <td key={id} className="p-3 text-ink-700">{d.source ?? '—'}</td>;
      case 'updated':
        return <td key={id} className="whitespace-nowrap p-3 text-ink-500">{when(display, d.updated_at, formatDay)}</td>;
      default: {
        const def = cfs.find((c) => c.code === id);
        if (!def) return <td key={id} className="p-3" />;
        const text = formatCustomValue(def, d.custom?.[id], { people, names: cfNames }) || '—';
        const inline = customInline(def, d.custom?.[id]);
        return (
          <td key={id} className={cn('p-3 text-ink-700', onRight(id) && 'text-right')}>
            {inline ? <InlineCell label={def.label} kind={inline.kind} options={inline.options} raw={inline.raw} display={text} canEdit={canEdit} onSave={(v) => saveDeal(d.id, { custom: { [id]: inline.send(v) } })} /> : text}
          </td>
        );
      }
    }
  };

  if (loading) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading deals…</div>;
  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="deals" onRetry={() => { void loadPipelines().then(loadBoard); loadPeople(); }} /></div>;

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
                setPage(0);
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
          <ImportDeals pipelines={pipelines} pipelineId={pipelineId} onAdded={(text) => { setNotice({ ok: true, text }); void loadBoard(); announce(); }} />
          {can(access, 'deal', 'export') && (
            <ExportMenu onExport={exportList} disabled={matching === 0} />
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
          current={{ filters: { pipeline_id: pipelineId, status: view, search: query, owner, stage: stageFilter, close_from: closeFrom, close_to: closeTo, repeat, counter, sort: sort?.by ?? '', dir: sort?.dir ?? '', ...custom }, columns, layout }}
          columns={allColumns}
          defaultColumns={DEFAULT_COLUMNS}
          onApply={applyView}
          onColumns={setColumns}
        />
        {layout === 'board' && view === 'open' && <span className="ml-auto"><BoardSettings entity="deal" /></span>}
        <div role="group" aria-label="Layout" className="flex">
          {(['board', 'list', 'activities', 'calendar'] as const).map((l, i, all) => (
            <button
              key={l}
              type="button"
              aria-pressed={layout === l}
              onClick={() => { companyLayout.chosen(); setLayout(l); }}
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
            {(view === 'open' ? pipeline?.stages : view === 'lost' ? finals.slice(1) : [])?.map((s) => (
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

      <CustomFilters fields={cfs} value={custom} onChange={(c) => { setCustomFilters(c); setPage(0); }} />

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
          {otherPipelines.length > 0 && <Button size="sm" onClick={() => { setBulk('pipeline'); setBulkValue(otherPipelines[0].id); }}>Move to pipeline…</Button>}
          {view !== 'won' && <Button size="sm" onClick={() => setBulk('won')}>Mark won</Button>}
          {view !== 'lost' && <Button size="sm" onClick={() => { setBulk('lost'); setBulkValue(''); }}>Mark lost</Button>}
          {view !== 'open' && <Button size="sm" onClick={() => setBulk('open')}>Reopen</Button>}
          <Button size="sm" onClick={() => setTaskFor(true)}>Create task…</Button>
          <Button size="sm" onClick={() => setWatchFor(true)}>Observers…</Button>
          {canEditDeals && <RestartRules entity="deal" count={bulkCount} {...(allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: visibleSelected })} onStarted={() => { setSelected(new Set()); setAllMatching(false); }} />}
          {!allMatching && <MergeButton kind="deal" ids={visibleSelected} onMerged={(text) => { setNotice({ ok: true, text }); setSelected(new Set()); void loadBoard(); announce(); }} />}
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
                  {finals.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
              {bulk === 'pipeline' && (
                <label className="flex items-center gap-2 px-1">
                  To the first stage of
                  <select className={cn(fieldBase, 'h-8')} value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                    {otherPipelines.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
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
                  {shownCols.map(heading)}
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
                            ['Stage', stageNameOf(d, pipeline)],
                            ['Value', money(currencies, d.value, d.currency, d.value_inr)],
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
                      {shownCols.map((c) => cell(c.id, d))}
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
        <>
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
                {canAddHere && (
                  <QuickAdd
                    entity="deal"
                    noun="deal"
                    stageKey={stage.id}
                    stageName={stage.name}
                    first={first}
                    required={stage.required_fields}
                    people={people}
                    path="/deals"
                    body={{ pipeline_id: pipeline.id, stage_id: stage.id }}
                    onAdded={(name) => {
                      setNotice({ ok: true, text: `${name} added to ${stage.name}.` });
                      void loadBoard();
                    }}
                  />
                )}
                {col.map((d) => (
                  <article
                    key={d.id}
                    draggable
                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', d.id); setTimeout(() => setDragging(true)); }}
                    onDragEnd={() => setDragging(false)}
                    data-card={d.id}
                    className="group flex cursor-grab flex-col gap-1 rounded-lg border border-line bg-surface p-3"
                  >
                    <Link href={`/deals/${d.id}`} className="text-md font-semibold text-ink hover:underline">
                      {d.name}
                    </Link>
                    {!cards && <p className="text-sm text-ink-500">{d.company_name ?? d.contact_name ?? 'No contact yet'}</p>}
                    {d.attention_at && <span className="w-fit rounded-sm bg-info-subtle px-1 text-xs text-info-strong">needs attention</span>}
                    {d.repeat_kind && <span className="w-fit rounded-sm bg-info-subtle px-1 text-xs text-info-strong">{REPEAT_LABEL[d.repeat_kind]}</span>}
                    {cards ? <CardFields setup={cards} record={d} people={people} /> : (
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-semibold" title={d.currency && d.currency !== 'INR' ? money(currencies, d.value, d.currency, d.value_inr) : undefined}>{formatMoney(d.value, currencyOf(currencies, d.currency))}</span>
                      <span className="flex items-center gap-1 text-ink-500">
                        {d.expected_close_date && formatDay(d.expected_close_date)}
                        <PersonAvatar person={personById(people, d.owner_id)} />
                      </span>
                    </div>
                    )}
                    <div className="hidden items-center gap-2 text-xs text-ink-500 group-focus-within:flex group-hover:flex">
                      Move to
                      <MoveSelect label={`Move ${d.name} to`} cardId={d.id} className="h-7 flex-1 rounded-md border border-line bg-surface px-1 text-xs" value={d.stage_id ?? ''} onMove={(to) => move(d, to)}>
                        {pipeline.stages.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                        <optgroup label="Close the deal">
                          {finals.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </optgroup>
                      </MoveSelect>
                    </div>
                  </article>
                ))}
                {col.length < colTotal && (
                  <Button size="sm" onClick={() => void moreInStage(stage.id)}>
                    Show more ({(colTotal - col.length).toLocaleString('en-IN')} left)
                  </Button>
                )}
              </section>
            );
          })}
        </div>
        {/* While a card is dragged, the final stages show below the board: dropping it on one closes the deal. */}
        {dragging && (
          <div className="sticky bottom-0 flex gap-3 overflow-x-auto rounded-lg border border-line bg-surface p-3">
            {finals.map((s) => (
              <div
                key={s.id}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(s.id);
                }}
                onDragLeave={() => setOver(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  setDragging(false);
                  const deal = shown.find((d) => d.id === e.dataTransfer.getData('text/plain'));
                  if (deal) void move(deal, s.id);
                }}
                className={cn('flex min-w-40 flex-1 items-center justify-center gap-2 rounded-lg p-4 text-base font-medium', s.id === 'won' ? 'bg-success-subtle' : 'bg-surface-subtle', over === s.id && 'ring')}
              >
                <StageDot color={s.color ?? (s.id === 'won' ? 'success' : 'danger')} />
                {s.name}
              </div>
            ))}
          </div>
        )}
        </>
      )}

      <RestartProgress entity="deal" />
      {newOpen && pipeline && (
        <NewDealDialog
          pipelines={pipelines.filter((p) => (p.access?.add ?? 'all') !== 'none')}
          first={pipeline}
          people={people}
          onClose={() => setNewOpen(false)}
          onCreated={(d) => router.push(`/deals/${d.id}`)}
        />
      )}
      {watchFor && (
        <BulkObserversDialog
          path="/deals/bulk"
          target={allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: visibleSelected }}
          count={bulkCount}
          nouns={['deal', 'deals']}
          people={people}
          onClose={() => setWatchFor(false)}
          onDone={(msg) => {
            setWatchFor(false);
            setSelected(new Set());
            setAllMatching(false);
            setNotice({ ok: true, text: msg });
          }}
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
          pipelines={pipelines}
          mayArrange={hasRight(access, 'pipelines')}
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

/** Rename, add, reorder and remove stages; set win probability and required fields (CRM-06). */
function PipelineEditor({ pipeline, pipelines, mayArrange, onClose, onSaved }: { pipeline: (Pipeline & { stages: Stage[] }) | null; pipelines: Pipeline[]; mayArrange: boolean; onClose: () => void; onSaved: (newId: string | null, msg: string) => void }) {
  const [name, setName] = useState(pipeline?.name ?? '');
  const [stages, setStages] = useState<Partial<Stage>[]>(pipeline?.stages ?? []);
  const [newName, setNewName] = useState('');
  const [finals, setFinals] = useState<{ id?: string; name: string; color?: string | null }[]>(finalStages(pipeline));
  const [newLost, setNewLost] = useState('');
  const [order, setOrder] = useState(pipelines);
  /** The copy being set up: its name and what it brings. */
  const [copying, setCopying] = useState<{ name: string; stages: boolean; permissions: boolean; layout: boolean } | null>(null);
  const [error, setError] = useState('');
  const [atLimit, setAtLimit] = useState(false);
  const update = (i: number, patch: Partial<Stage>) => setStages(stages.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const moveStage = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= stages.length) return;
    const next = [...stages];
    [next[i], next[j]] = [next[j], next[i]];
    setStages(next);
  };
  const setFinal = (i: number, patch: { name?: string; color?: string | null }) => setFinals(finals.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const movePipeline = (i: number, by: number) => {
    const next = [...order];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setOrder(next);
  };
  // One save at a time: a double click must not create two records.
  const [busy, once] = useOnce();
  const copy = async () => {
    if (!pipeline || !copying) return;
    setError('');
    try {
      const p = await api<Pipeline>(`/deals/pipelines/${pipeline.id}/copy`, { method: 'POST', body: copying });
      const brought = [copying.stages && 'stages', copying.permissions && 'permissions', copying.layout && 'form layout'].filter(Boolean).join(', ');
      onSaved(p.id, `Pipeline “${p.name}” created${brought ? ` with the ${brought} of ${pipeline.name}` : ''}.`);
    } catch (err) {
      setAtLimit(err instanceof ApiError && err.status === 402);
      setError(err instanceof Error ? err.message : 'Could not copy');
    }
  };
  const save = async () => {
    setError('');
    try {
      if (!pipeline) return;
      if (name.trim() && name !== pipeline.name) await api(`/deals/pipelines/${pipeline.id}`, { method: 'PUT', body: { name } });
      await api(`/deals/pipelines/${pipeline.id}/stages`, {
        method: 'PUT',
        body: {
          stages: stages.map((s) => ({ id: s.id, name: s.name, win_probability: s.win_probability ?? undefined, required_fields: s.required_fields ?? [], color: s.color ?? null })),
          won: { name: finals[0].name, color: finals[0].color ?? null },
          lost: { name: finals[1].name, color: finals[1].color ?? null },
          lost_stages: finals.slice(2).map((s) => ({ id: s.id, name: s.name, color: s.color ?? null })),
        },
      });
      if (order.some((p, i) => p.id !== pipelines[i].id)) await api('/deals/pipelines/order', { method: 'PUT', body: { ids: order.map((p) => p.id) } });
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
                  <RestoreName name={s.name ?? ''} original={s.default_name} onRestore={(name) => update(i, { name })} />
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
          <section aria-label="Final stages" className="flex flex-col gap-2 border-t border-line pt-3">
            <h3 className="text-md font-semibold">Final stages</h3>
            <p className="text-sm text-ink-500">Where a deal ends. Several lost stages show why deals are lost. Deals in a removed one stay lost.</p>
            <ol className="flex flex-col gap-2">
              {finals.map((s, i) => (
                <li key={s.id ?? `new-${i}`} className="flex flex-wrap items-center gap-2 rounded-md border border-line p-2">
                  <StatusChip tone={i === 0 ? 'success' : 'neutral'}>{i === 0 ? 'Won' : 'Lost'}</StatusChip>
                  <input aria-label={i === 0 ? 'Won stage name' : 'Lost stage name'} className={cn(fieldBase, 'w-48')} value={s.name} onChange={(e) => setFinal(i, { name: e.target.value })} />
                  <StageColorSelect label={`Colour of ${s.name || 'stage'}`} value={s.color} onChange={(c) => setFinal(i, { color: c })} />
                  {i > 1 && <Button size="sm" onClick={() => setFinals(finals.filter((_, j) => j !== i))}>Remove</Button>}
                </li>
              ))}
            </ol>
            <div className="flex gap-2">
              <input aria-label="New lost stage name" placeholder="Price too high" className={cn(fieldBase, 'w-48')} value={newLost} onChange={(e) => setNewLost(e.target.value)} />
              <Button size="sm" onClick={() => { if (newLost.trim()) { setFinals([...finals, { name: newLost.trim() }]); setNewLost(''); } }}>
                Add lost stage
              </Button>
            </div>
          </section>
          {mayArrange && order.length > 1 && (
            <section aria-label="Order of pipelines" className="flex flex-col gap-2 border-t border-line pt-3">
              <h3 className="text-md font-semibold">Order of pipelines</h3>
              <ol className="flex flex-col gap-1">
                {order.map((p, i) => (
                  <li key={p.id} className="flex items-center gap-2 text-base">
                    <Button size="sm" disabled={i === 0} onClick={() => movePipeline(i, -1)} aria-label={`Move ${p.name} up`}>↑</Button>
                    <Button size="sm" disabled={i === order.length - 1} onClick={() => movePipeline(i, 1)} aria-label={`Move ${p.name} down`}>↓</Button>
                    {p.name}
                    {p.is_default && <span className="text-sm text-ink-500">default</span>}
                  </li>
                ))}
              </ol>
            </section>
          )}
          {copying && (
            <section aria-label="Copy pipeline" className="flex flex-col gap-2 rounded-md border border-line bg-surface-subtle p-3">
              <Labeled label="Name of the copy"><input className={fieldClass} value={copying.name} onChange={(e) => setCopying({ ...copying, name: e.target.value })} /></Labeled>
              <fieldset className="flex flex-wrap gap-4 text-base">
                <legend className="mb-1 text-sm text-ink-500">What it brings</legend>
                {([['stages', 'Stages'], ['permissions', 'Permissions'], ['layout', 'Form layout']] as const).map(([k, label]) => (
                  <label key={k} className="flex items-center gap-1">
                    <input type="checkbox" checked={copying[k]} onChange={(e) => setCopying({ ...copying, [k]: e.target.checked })} />
                    {label}
                  </label>
                ))}
              </fieldset>
              {!copying.stages && <p className="text-sm text-ink-500">It starts with the usual stages: New, Qualified, Proposal sent and Negotiation.</p>}
              <div className="flex gap-2">
                <Button size="sm" variant="primary" loading={busy} disabled={!copying.name.trim()} onClick={() => void once(copy)}>Create the copy</Button>
                <Button size="sm" onClick={() => setCopying(null)}>Cancel</Button>
              </div>
            </section>
          )}
          {error && (
            <p role="alert" className="text-sm text-danger-text">
              {error}
              {atLimit && <>{' '}<Link href="/settings/billing" className="font-medium text-primary underline">See plans</Link></>}
            </p>
          )}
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
                    setAtLimit(err instanceof ApiError && err.status === 402);
                    setError(err instanceof Error ? err.message : 'Could not create');
                  }
                }}
              >
                New pipeline
              </Button>
              <Button onClick={() => setCopying({ name: `${pipeline.name} (copy)`, stages: true, permissions: true, layout: true })}>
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
