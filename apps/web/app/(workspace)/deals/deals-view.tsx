'use client';

import { can, hasRight, useAccess } from '@/lib/access';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ListSelect } from '@/components/crm/ListSelect';
import { DealActivityBoard, DealCalendar } from './deal-views';
import { CustomFieldInputs } from '@/components/crm/CustomFieldInputs';
import { exportCustom, formatCustomValue, recordNamesFor, useCustomFields } from '@/lib/custom-fields';
import { StageColorSelect, StageDot } from '@/components/crm/StageColor';
import { Button, Labeled, Modal, Tabs, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { formatDay, parseRupees, REPEAT_LABEL, REQUIRABLE, rupees, type Deal, type Pipeline, type Stage } from '@/lib/deals';
import { activePeople, personById, type Person } from '@/lib/tasks';
import { downloadText, toCsv } from '@/lib/csv';
import { SavedViewsBar, type SavedView, type ViewLayout } from '@/components/crm/SavedViews';
import { ErrorState, PersonAvatar, StateBox } from '../tasks/task-ui';
import type { Contact } from '../contacts/contacts-view';
import { useOnce } from '@/lib/use-once';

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
const PAGE = 50;

/** Deals: pipeline board and list with filters, saved views and bulk actions (CRM-03, CRM-06). */
type DealCounter = 'incoming' | 'current' | 'overdue' | 'idle';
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
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [pipelineId, setPipelineId] = useState('');
  const [pipeline, setPipeline] = useState<(Pipeline & { stages: Stage[] }) | null>(null);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [view, setView] = useState<View>('open');
  const [query, setQuery] = useState('');
  const [owner, setOwner] = useState('any');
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

  const loadBoard = useCallback(async () => {
    if (!pipelineId) return;
    try {
      const [p, d] = await Promise.all([
        api<Pipeline & { stages: Stage[] }>(`/deals/pipelines/${pipelineId}`),
        api<Deal[]>(`/deals/pipeline/${pipelineId}?status=${view}`),
      ]);
      setPipeline(p);
      setDeals(d);
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [pipelineId, view]);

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

  // Every filter except the owner and the chips: what the chips count within.
  const base = useMemo(() => {
    const q = query.trim().toLowerCase();
    return deals.filter((d) => {
      if (stageFilter !== 'any' && d.stage_id !== stageFilter) return false;
      if (repeat !== 'any' && (repeat === 'new' ? !!d.repeat_kind : d.repeat_kind !== repeat)) return false;
      const close = d.expected_close_date?.slice(0, 10) ?? '';
      if (closeFrom && (!close || close < closeFrom)) return false;
      if (closeTo && (!close || close > closeTo)) return false;
      return !q || `${d.name} ${d.contact_name ?? ''} ${d.company_name ?? ''} ${d.source ?? ''}`.toLowerCase().includes(q);
    });
  }, [deals, query, stageFilter, repeat, closeFrom, closeTo]);
  // The chips count one person's deals: the one in the Owner filter, else the one asking. A chip sets the owner too, so its number is its list.
  const countersFor = PERSON.test(owner) ? owner : me;
  const seeEveryone = access?.levels.deal.read === 'all';
  const counts = useMemo(() => {
    const mine = base.filter((d) => d.owner_id === countersFor);
    return Object.fromEntries(DEAL_COUNTERS.map((c) => [c.id, mine.filter((d) => c.flag(d)).length])) as Record<DealCounter, number>;
  }, [base, countersFor]);
  const shown = useMemo(
    () =>
      base.filter((d) => {
        if (owner === 'none' ? d.owner_id : owner !== 'any' && d.owner_id !== owner) return false;
        const c = DEAL_COUNTERS.find((x) => x.id === counter);
        return !c || c.flag(d);
      }),
    [base, owner, counter],
  );
  const pickCounter = (c: DealCounter | '') => {
    setCounter(c);
    if (c && countersFor && !PERSON.test(owner)) setOwner(countersFor);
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
  const filtersOn = !!query.trim() || owner !== 'any' || stageFilter !== 'any' || !!closeFrom || !!closeTo;
  const resetFilters = () => {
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
    setDeals((ds) => ds.map((d) => (d.id === deal.id ? { ...d, stage_id: stageId } : d)));
    try {
      await api(`/deals/${deal.id}`, { method: 'PUT', body: { stage_id: stageId } });
      setNotice(null);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not move the deal' });
    }
    await loadBoard();
  };

  const runBulk = async () => {
    if (!bulk) return;
    // Only deals still in the list: a filter changed after selecting must not reach hidden rows.
    const ids = visibleSelected;
    const body =
      bulk === 'assign'
        ? { ids, action: 'assign', owner_id: bulkValue || null }
        : bulk === 'stage'
          ? { ids, action: 'stage', stage_id: bulkValue }
          : bulk === 'delete'
            ? { ids, action: 'delete' }
            : { ids, action: 'status', status: bulk, lost_reason: bulk === 'lost' ? bulkValue : undefined };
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
      setBulk(null);
      setBulkValue('');
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not update the deals' });
    } finally {
      setBulkBusy(false);
    }
    await loadBoard();
  };

  const exportCsv = async () => {
    const names = await recordNamesFor(cfs, shown);
    downloadText(
      `deals-${new Date().toISOString().slice(0, 10)}.csv`,
      toCsv(
        ['Deal', 'Company', 'Contact', 'Stage', 'Value (₹)', 'Win %', 'Owner', 'Expected close', 'Source', 'Status', ...cfs.map((c) => c.label)],
        shown.map((d) => [
          d.name, d.company_name, d.contact_name, stageName(d.stage_id), ((d.value ?? 0) / 100).toFixed(2), d.win_probability,
          personById(people, d.owner_id)?.name ?? '', formatDay(d.expected_close_date), d.source, d.status,
          ...exportCustom(cfs, d.custom, { people, names }),
        ]),
      ),
    );
  };

  const stageName = (id: string | null) => pipeline?.stages.find((s) => s.id === id)?.name ?? '—';
  const total = shown.reduce((s, d) => s + (d.value ?? 0), 0);
  const weighted = shown.reduce((s, d) => s + Math.round(((d.value ?? 0) * (d.win_probability ?? 0)) / 100), 0);
  // Won and lost deals have no stage to drag between, so they always show as a list.
  // Won and lost deals are always a list, except on the calendar, where their dates are as useful as an open deal's.
  const asList = layout === 'list' || (view !== 'open' && layout !== 'calendar');
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const safePage = Math.min(page, pages - 1);
  const pageRows = shown.slice(safePage * PAGE, safePage * PAGE + PAGE);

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
            {shown.length} {view} deal{shown.length === 1 ? '' : 's'} · {rupees(total)}
            {view === 'open' && ` · ${rupees(weighted)} weighted by win probability`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(access, 'deal', 'export') && (
            <Button onClick={() => void exportCsv()} disabled={shown.length === 0}>
              Export
            </Button>
          )}
          {hasRight(access, 'stages') && <Button onClick={() => setEditStages(true)}>Edit pipeline</Button>}
          {can(access, 'deal', 'add') && (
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
          current={{ filters: { pipeline_id: pipelineId, status: view, search: query, owner, stage: stageFilter, close_from: closeFrom, close_to: closeTo, repeat, counter }, columns, layout }}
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
            <select aria-label="Counters for" className={cn(fieldBase, 'w-48')} value={countersFor} onChange={(e) => { setOwner(e.target.value); setPage(0); }}>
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
          <select aria-label="Owner" className={cn(fieldBase, 'w-48')} value={owner} onChange={(e) => { setOwner(e.target.value); setPage(0); }}>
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
            {visibleSelected.length} selected{selected.size > visibleSelected.length && ` (${selected.size - visibleSelected.length} hidden by filters, left out)`}
          </span>
          <Button size="sm" onClick={() => { setBulk('assign'); setBulkValue(''); }}>Assign to…</Button>
          <Button size="sm" onClick={() => { setBulk('stage'); setBulkValue(pipeline?.stages[0]?.id ?? ''); }}>Move to stage…</Button>
          {view !== 'won' && <Button size="sm" onClick={() => setBulk('won')}>Mark won</Button>}
          {view !== 'lost' && <Button size="sm" onClick={() => { setBulk('lost'); setBulkValue(''); }}>Mark lost</Button>}
          {view !== 'open' && <Button size="sm" onClick={() => setBulk('open')}>Reopen</Button>}
          <Button size="sm" onClick={() => setBulk('delete')}>Delete</Button>
          <Button size="sm" onClick={() => setSelected(new Set())}>Clear selection</Button>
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
              {bulk === 'won' && <span className="px-1">Mark {visibleSelected.length} deals as won?</span>}
              {bulk === 'open' && <span className="px-1">Reopen {visibleSelected.length} deals?</span>}
              {bulk === 'delete' && <span className="px-1 text-danger-text">Delete {visibleSelected.length} deals? They move to the recycle bin for 30 days, with their timelines.</span>}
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
      ) : deals.length === 0 && view === 'open' ? (
        <StateBox title="No open deals" action={<Button variant="primary" onClick={() => setNewOpen(true)}>New deal</Button>}>
          Create a deal here, from a contact, or by converting a lead.
        </StateBox>
      ) : shown.length === 0 ? (
        <StateBox title={deals.length === 0 ? `No ${view} deals` : 'No deals match'} action={filtersOn ? <Button onClick={resetFilters}>Clear filters</Button> : undefined}>
          {deals.length === 0 ? `Deals you mark ${view} show here.` : 'Try another search or filter.'}
        </StateBox>
      ) : layout === 'calendar' ? (
        <DealCalendar
          deals={shown}
          fields={cfs.filter((c) => c.type === 'date' || c.type === 'datetime')}
          canEdit={can(access, 'deal', 'edit')}
          onNotice={(ok, text) => setNotice({ ok, text })}
          onChanged={() => void loadBoard()}
        />
      ) : layout === 'activities' && view === 'open' ? (
        <DealActivityBoard deals={shown} people={people} canMove={can(access, 'deal', 'edit')} onNotice={(ok, text) => setNotice({ ok, text })} onChanged={() => void loadBoard()} />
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
                  <th className="p-3 text-left">Deal</th>
                  {allColumns.filter((c) => columns.includes(c.id)).map((c) => (
                    <th key={c.id} className={cn('p-3', c.id === 'value' || c.id === 'probability' ? 'text-right' : 'text-left')}>
                      {c.label}
                    </th>
                  ))}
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
                        <Link href={`/deals/${d.id}`} className="font-medium text-ink hover:underline">
                          {d.name}
                        </Link>
                        {d.status === 'lost' && d.lost_reason && <p className="text-xs text-ink-500">Reason: {d.lost_reason}</p>}
                      </td>
                      {columns.includes('company') && <td className="p-3 text-ink-700">{d.company_name ?? '—'}</td>}
                      {columns.includes('contact') && <td className="p-3 text-ink-700">{d.contact_name ?? '—'}</td>}
                      {columns.includes('stage') && <td className="whitespace-nowrap p-3 text-ink-700">{stageName(d.stage_id)}</td>}
                      {columns.includes('value') && <td className="whitespace-nowrap p-3 text-right font-medium">{rupees(d.value)}</td>}
                      {columns.includes('probability') && <td className="p-3 text-right text-ink-700">{d.win_probability}%</td>}
                      {columns.includes('owner') && (
                        <td className="whitespace-nowrap p-3">
                          {o ? (
                            <span className="flex items-center gap-2">
                              <PersonAvatar person={o} />
                              {o.name}
                            </span>
                          ) : (
                            <span className="text-ink-500">No owner</span>
                          )}
                        </td>
                      )}
                      {columns.includes('close') && <td className="whitespace-nowrap p-3 text-ink-700">{formatDay(d.expected_close_date)}</td>}
                      {columns.includes('source') && <td className="p-3 text-ink-700">{d.source ?? '—'}</td>}
                      {columns.includes('updated') && <td className="whitespace-nowrap p-3 text-ink-500">{formatDay(d.updated_at)}</td>}
                      {cfs.filter((c) => columns.includes(c.code)).map((c) => (
                        <td key={c.code} className="p-3 text-ink-700">
                          {formatCustomValue(c, d.custom?.[c.code], { people, names: cfNames }) || '—'}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-between text-sm">
              <p className="text-ink-500">
                {safePage * PAGE + 1}–{Math.min((safePage + 1) * PAGE, shown.length)} of {shown.length}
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
            const col = shown.filter((d) => (d.stage_id ?? pipeline.stages[0]?.id) === stage.id);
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
                  const deal = deals.find((d) => d.id === e.dataTransfer.getData('text/plain'));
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
                    {col.length} · {rupees(col.reduce((s, d) => s + (d.value ?? 0), 0))}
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
                      <span className="font-semibold">{rupees(d.value)}</span>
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
  const [f, setF] = useState({ name: '', value: '', contact_id: contactId ?? '', expected_close_date: '', owner_id: '', deal_type: '', stage_id: pipeline.stages[0]?.id ?? '' });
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
    const value = parseRupees(f.value);
    if (f.value && value === null) return setError('Enter the value in rupees, e.g. 1,50,000');
    try {
      onCreated(
        await api<Deal>('/deals', {
          method: 'POST',
          body: { name: f.name, value, pipeline_id: pipeline.id, stage_id: f.stage_id, contact_id: f.contact_id || undefined, expected_close_date: f.expected_close_date || undefined, owner_id: f.owner_id || undefined, deal_type: f.deal_type || undefined, custom },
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
        <Labeled label="Value (₹)">
          <input inputMode="decimal" className={fieldClass} value={f.value} onChange={set('value')} placeholder="1,50,000" />
        </Labeled>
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
              {!pipeline.is_default && (
                <Button onClick={async () => { await api(`/deals/pipelines/${pipeline.id}`, { method: 'PUT', body: { is_default: true } }); onSaved(null, `${pipeline.name} is now the default pipeline.`); }}>
                  Make default
                </Button>
              )}
              <Button
                variant="danger"
                onClick={async () => {
                  if (!confirm(`Delete the pipeline “${pipeline.name}”?`)) return;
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
