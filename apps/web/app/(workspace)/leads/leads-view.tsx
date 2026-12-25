'use client';

import { can, hasRight, useAccess } from '@/lib/access';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Boxes } from '@/components/crm/Boxes';
import { ListSelect } from '@/components/crm/ListSelect';
import { Button, Labeled, Modal, StatusChip, Tabs, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { parseRupees, rupees } from '@/lib/deals';
import { amountText, currencyOf, ensureCurrencies, parseAmount, useCurrencies } from '@/lib/currencies';
import { CallLog } from '@/components/crm/CallLog';
import { formatMoney, formatPhone, plural } from '@/lib/format';
import { SavedViewsBar, shownColumns, type ColumnSpec, type SavedView, type ViewLayout } from '@/components/crm/SavedViews';
import { ExportMenu } from '@/components/crm/ExportMenu';
import { BulkProgress } from '@/components/crm/BulkProgress';
import { useBulkRun, type BulkJob, type LeftAlone } from '@/lib/bulk-run';
import { downloadExport, downloadText, otherPoints, rowsToObjects, toCsv, waNumber, type ExportFormat } from '@/lib/csv';
import { readSheet } from '@/lib/sheet';
import { activePeople, formatDate, formatDateTime, personById, type Person } from '@/lib/tasks';
import { ErrorState, NewTaskDialog, PersonAvatar, StateBox } from '../tasks/task-ui';
import { useOnce } from '@/lib/use-once';
import { isAdmin, useMe } from '@/lib/session';
import { ClientField, type ClientValue } from '@/components/crm/ClientPicker';
import { Activities } from '@/components/crm/Activities';
import { LeadActivityBoard, LeadCalendar } from './lead-views';
import { PointsField, cleanPointList, pointsOf, type Point } from '@/components/crm/PointsField';
import { useCustomFieldNodes } from '@/components/crm/CustomFieldInputs';
import { LayoutFields } from '@/components/crm/LayoutFields';
import { CustomFilters } from '@/components/crm/CustomFilters';
import { formatCustomValue, recordNamesFor, SORTABLE_TYPES, useCustomFields } from '@/lib/custom-fields';
import { InlineCell, customInline } from '@/components/crm/InlineCell';
import { useCrmMode } from '@/lib/crm-mode';
import { LeadMoreFilters, NO_MORE, UtmFields, moreCount, moreFromView, moreParams, type LeadMore } from '@/components/crm/LeadMoreFilters';
import { StagesProvider, missingFields, REQUIRABLE, useStages, type LeadStage } from '@/lib/lead-stages';
import { AutomationPanel } from '@/components/crm/AutomationPanel';
import { WorkflowPanel } from '@/components/crm/WorkflowPanel';
import { RowMenu } from '@/components/crm/RowMenu';
import { PersonFilter } from '@/components/crm/PersonFilter';
import { HoverCard } from '@/components/crm/HoverCard';
import { MoveSelect } from '@/components/crm/MoveSelect';
import { useListChannel } from '@/components/crm/useListChannel';
import { ContactSelect, type ContactChoice } from '@/components/crm/ContactSelect';
import { CompanySelect, type CompanyChoice } from '@/components/crm/CompanySelect';

export interface Lead {
  id: string;
  /** Whether this person may change the lead (CRM-34 inline edit): their role allows it and it is not converted. */
  can_edit?: boolean;
  /** Who added the lead and who last changed its details (empty for a web form or a job), and its campaign tags. */
  created_by?: string | null;
  updated_by?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_content?: string | null;
  utm_term?: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  source: string | null;
  status: LeadStatus;
  gstin: string | null;
  owner_id: string | null;
  assigned_rule: string | null;
  notes: string | null;
  company_name: string | null;
  title: string | null;
  website: string | null;
  city: string | null;
  state_code: string | null;
  /** Expected deal value in paise. */
  /** Minor units of `currency` (paise for INR, CRM-42). */
  expected_value: number | null;
  currency?: string;
  /** Why the lead was lost, when it sits in a "lost" stage. */
  lost_reason?: string | null;
  /** Set when the lead asked not to be contacted, or is spam (CRM-26). */
  excluded_at?: string | null;
  /** Set while a new incoming item or a comment from someone else waits for the owner (CRM-32). */
  attention_at?: string | null;
  /** The earliest deadline among the lead's open to-dos, and the Activities column it is in (CRM-33). */
  next_deadline?: string | null;
  activity_bucket?: string | null;
  /** Full person fields (CRM-28). phone and email are the primary entry of phones and emails. */
  salutation?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  address?: string | null;
  source_description?: string | null;
  visible_to_all?: boolean;
  phones?: Point[];
  emails?: Point[];
  /** Custom field values by field code (ADM-13). */
  custom?: Record<string, unknown>;
  /** The client: an existing contact and company, with their names (CRM-28). */
  contact_id?: string | null;
  company_id?: string | null;
  client_contact_name?: string | null;
  client_company_name?: string | null;
  converted_at: string | null;
  converted_contact_id: string | null;
  converted_company_id: string | null;
  converted_deal_id: string | null;
  created_at: string;
  updated_at?: string;
  /** The newest thing that happened on the lead: a note, a change, a call, a message, a to-do added or finished. */
  last_activity_at?: string | null;
  duplicates?: Lead[];
  /** Open to-dos on this lead, and how many are past their deadline (CRM-21). */
  open_tasks?: number;
  overdue_tasks?: number;
  /** Another lead shares its phone, email or GSTIN (CRM-01). */
  is_duplicate?: boolean;
}
/** A stage code. Each company names its own stages (CRM-24). */
type LeadStatus = string;
type Tab = 'all' | 'my' | 'unassigned' | 'in_work' | 'closed' | 'duplicates';

const PAGE = 25;
/** Optional list columns (CRM-03: saved views keep their columns). The lead name is always shown. */
const LEAD_COLUMNS = [
  { id: 'phone', label: 'Phone' },
  { id: 'email', label: 'Email' },
  { id: 'company', label: 'Company' },
  { id: 'city', label: 'City' },
  { id: 'source', label: 'Source' },
  { id: 'status', label: 'Status' },
  { id: 'owner', label: 'Owner' },
  { id: 'value', label: 'Expected value' },
  { id: 'created', label: 'Created' },
  { id: 'activity', label: 'Last activity' },
  { id: 'created_by', label: 'Added by' },
  { id: 'updated_by', label: 'Changed by' },
  { id: 'utm_source', label: 'UTM source' },
  { id: 'utm_medium', label: 'UTM medium' },
  { id: 'utm_campaign', label: 'UTM campaign' },
];
/** Columns the server cannot sort by. */
const UNSORTED = ['created_by', 'updated_by'];
/** Columns that start with the newest or biggest first when a person sorts by them. */
const DOWN_FIRST = ['created', 'activity', 'value'];
const DEFAULT_COLUMNS = ['phone', 'source', 'status', 'owner', 'created'];
/** The "Sort by" choices for the list and the board; a column heading offers the others. */
const SORT_CHOICES = [
  { id: 'created:desc', label: 'Newest first' },
  { id: 'created:asc', label: 'Oldest first' },
  { id: 'activity:desc', label: 'Last activity, latest first' },
  { id: 'activity:asc', label: 'Last activity, quiet longest first' },
  { id: 'value:desc', label: 'Highest value first' },
  { id: 'name:asc', label: 'Name, A to Z' },
];
/** Board cards per column before "show in the list" (keeps a 5,000-lead board fast). */
const BOARD_LIMIT = 100;
const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

type Counter = 'incoming' | 'current' | 'overdue' | 'today' | 'pending' | 'idle';
/**
 * The chips above the list (CRM-21, CRM-32), like Bitrix24's "My items" counters. They count one person's leads by their open items:
 * Incoming (something arrived), Planned (overdue or due within the company's window), and so on. Each number is the list its chip opens.
 */
const COUNTERS: { id: Counter; label: string; tone?: 'good' | 'danger' }[] = [
  { id: 'incoming', label: 'Incoming', tone: 'good' },
  { id: 'current', label: 'Planned', tone: 'danger' },
  { id: 'overdue', label: 'Overdue', tone: 'danger' },
  { id: 'today', label: 'Due today' },
  { id: 'pending', label: 'Upcoming' },
  { id: 'idle', label: 'No to-do', tone: 'danger' },
];
const PERSON = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
interface ListResponse {
  leads: Lead[];
  total: number;
  all_count: number;
  new_this_week: number;
  tabs: Record<Tab, number>;
  counters: Record<Counter, number>;
  /** Whose leads the chips count: the person in the Owner filter, else the one asking. */
  counters_for?: string | null;
  sources: string[];
}
type SortKey = `cf_${string}` | 'name' | 'phone' | 'email' | 'company' | 'city' | 'source' | 'status' | 'owner' | 'value' | 'created' | 'activity' | 'utm_source' | 'utm_medium' | 'utm_campaign';
/** The board shows one page of up to this many leads; the list pages through the rest. */
const BOARD_PAGE = 200;
/** How often an open list checks for leads added by others (the "N new leads" banner). */
const FRESH_MS = 30000;

/** Leads (CRM-01, CRM-03, CRM-04, CRM-05, CRM-20 to CRM-24). Loads the company's stages, then shows the list. */
export function LeadsView() {
  const [stages, setStages] = useState<LeadStage[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const loadStages = useCallback(() => {
    api<{ stages: LeadStage[] }>('/lead-stages')
      .then((d) => {
        setStages(d.stages);
        setError(null);
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    // Loading the stages when the page opens is what this effect is for.
    loadStages();
  }, [loadStages]);
  if (error) return <ErrorState error={error} what="lead stages" onRetry={loadStages} />;
  if (!stages) {
    return (
      <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
        Loading leads…
      </div>
    );
  }
  return (
    <StagesProvider value={stages}>
      <LeadsScreen />
    </StagesProvider>
  );
}

/** The list itself. The server filters, sorts and pages. */
function LeadsScreen() {
  const access = useAccess();
  const currencies = useCurrencies();
  const canEditLeads = can(access, 'lead', 'edit');
  // Without leads (CRM-38) the company keeps the leads it has but adds no new ones.
  const noNewLeads = useCrmMode() === 'simple';
  const params = useSearchParams();
  const { stages, manual, name: stageName, tone: stageTone } = useStages();
  const [moveDialog, setMoveDialog] = useState<{ lead: Lead; stage: LeadStage } | null>(null);
  const [bulkReason, setBulkReason] = useState('');
  const [bulkDialog, setBulkDialog] = useState<'convert' | 'task' | 'observers' | 'merge' | null>(null);
  const [copyFrom, setCopyFrom] = useState<Lead | null>(null);
  const [convertOnOpen, setConvertOnOpen] = useState(false);
  const [excluded, setExcluded] = useState('');
  const [repeat, setRepeat] = useState('');
  const [more, setMore] = useState<LeadMore>(NO_MORE);
  // Custom fields (ADM-13): their filters, columns and the names of linked records shown in them.
  const customDefs = useCustomFields('lead');
  const cfs = useMemo(() => customDefs ?? [], [customDefs]);
  const allColumns = useMemo(() => [...LEAD_COLUMNS, ...cfs.map((c) => ({ id: c.code, label: c.label }))], [cfs]);
  const [cfFilter, setCfFilter] = useState<Record<string, string>>({});
  const [cfNames, setCfNames] = useState<Record<string, string>>({});
  const [data, setData] = useState<ListResponse | null>(null);

  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('any');
  const [source, setSource] = useState('any');
  const [owner, setOwner] = useState('any');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [counter, setCounter] = useState<Counter | ''>('');
  const [sort, setSort] = useState<SortKey>('created');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(0);
  const [columns, setColumns] = useState<string[]>(DEFAULT_COLUMNS);
  const [layout, setLayout] = useState<ViewLayout>('list');
  const [dragId, setDragId] = useState<string | null>(null);
  const [overStatus, setOverStatus] = useState<LeadStatus | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** "Select all N matching" chosen: bulk actions then use the filters, not the ticked ids. */
  const [allMatching, setAllMatching] = useState(false);
  const [bulk, setBulk] = useState<'assign' | 'status' | 'delete' | null>(null);
  const [bulkValue, setBulkValue] = useState('');
  const [openId, setOpenId] = useState<string | null>(params.get('open'));
  const [fetchedOpen, setFetchedOpen] = useState<Lead | null>(null);
  const [openFailed, setOpenFailed] = useState<string | null>(null);
  const [fresh, setFresh] = useState(0);
  const openParam = params.get('open');
  useEffect(() => {
    // A search result opened while already on this page: follow the URL.
    if (openParam) setOpenId(openParam);
  }, [openParam]);
  const [newOpen, setNewOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [formsOpen, setFormsOpen] = useState(false);
  const latest = useRef(0);
  const known = useRef(0);
  /** The Owner filter as it was before a chip chose a person, so turning the chip off brings it back. */
  const ownerBefore = useRef<string | null>(null);

  // The search box waits for a pause in typing before asking the server.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ((prev) => (prev === search.trim() ? prev : search.trim()));
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  /** The filters as the server wants them (CRM-03). */
  const filterParams = useCallback(() => {
    // A saved view may name a stage or a custom field that was removed since: it neither filters nor sorts.
    const has = (code: string, sorting = false) => !customDefs || customDefs.some((c) => c.code === code && (!sorting || SORTABLE_TYPES.includes(c.type)));
    // Until the fields are known the list keeps its usual order: asking for a sort that is gone would be refused.
    const sortGone = /^cf_/.test(sort) && !(customDefs && has(sort, true));
    const statusGone = status !== 'any' && stages.length > 0 && !stages.some((s) => s.code === status);
    return {
      tab, search: q, status: statusGone ? 'any' : status, source, owner, from, to, counter, excluded, repeat,
      sort: sortGone ? 'created' : sort, dir: sortGone ? 'desc' : dir,
      ...moreParams(more), ...Object.fromEntries(Object.entries(cfFilter).filter(([code]) => has(code))),
    };
  }, [tab, q, status, source, owner, from, to, counter, excluded, repeat, sort, dir, more, cfFilter, customDefs, stages]);

  /** quiet: a refresh nobody asked for. It updates the counts, but never slips leads added by others under the reader: the banner does. */
  const load = useCallback(async (quiet?: boolean) => {
    const mine = ++latest.current;
    try {
      const qs = new URLSearchParams();
      // Newest first is the default and is left to the server, which puts leads in focus on top. Only a sort the person chose is sent.
      const params = filterParams();
      const defaultOrder = params.sort === 'created' && params.dir === 'desc';
      for (const [k, v] of Object.entries(params)) if (v && v !== 'any' && v !== 'all' && !(defaultOrder && (k === 'sort' || k === 'dir'))) qs.set(k, v);
      // The Activities and Calendar layouts load their own data; the list is asked only for the counts above it.
      const take = layout === 'board' ? BOARD_PAGE : layout === 'list' ? PAGE : 1;
      qs.set('take', String(take));
      qs.set('skip', String(layout === 'list' ? page * PAGE : 0));
      const d = await api<ListResponse>(`/leads?${qs}`);
      // A slower, older answer must not replace a newer one.
      if (mine !== latest.current) return;
      if (d.leads.length === 0 && page > 0 && d.total > 0) return setPage(Math.max(0, Math.ceil(d.total / PAGE) - 1));
      setError(null);
      if (quiet && (layout === 'list' || layout === 'board') && known.current && d.all_count > known.current) {
        setData((prev) => (prev ? { ...d, leads: prev.leads } : d));
        setFresh(d.all_count - known.current);
        return;
      }
      setData(d);
      known.current = d.all_count;
      setFresh(0);
    } catch (err) {
      if (mine === latest.current) setError(err);
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, [filterParams, layout, page]);

  // The chips and the list follow what happens elsewhere (an enquiry, a reminder): refresh every minute and when the tab comes back.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void load(true);
    };
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);

  useEffect(() => {
    // Loading data from the API when the filters change is what this effect is for.
    void load();
  }, [load]);

  const loadPeople = useCallback(() => {
    api<{ people: Person[]; me: string }>('/people')
      .then((d) => {
        setPeople(d.people);
        setMe(d.me);
      })
      .catch(() => {});
  }, []);
  useEffect(() => loadPeople(), [loadPeople]);

  const leads = useMemo(() => data?.leads ?? [], [data]);
  // Roles that read everyone's leads can look at each person's counters; the others see their own.
  const seeEveryone = access?.levels.lead.read === 'all';
  const countersFor = data?.counters_for ?? me;
  // The Activities and Calendar views take the list's filters too, but choose their own columns, sort and paging.
  const viewQuery = useMemo(() => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filterParams())) if (v && v !== 'any' && v !== 'all' && !['sort', 'dir'].includes(k)) qs.set(k, v);
    return qs.toString();
  }, [filterParams]);
  // Everyone's counters use the list's filters (but not the owner or the chip), so a cell is the list it opens.
  const teamQuery = useMemo(() => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filterParams())) if (v && v !== 'any' && v !== 'all' && !['owner', 'counter', 'sort', 'dir'].includes(k)) qs.set(k, v);
    return qs.toString();
  }, [filterParams]);
  useEffect(() => {
    const shown = cfs.filter((c) => c.type === 'record' && columns.includes(c.code));
    if (!shown.length) return;
    void recordNamesFor(shown, leads).then(setCfNames);
  }, [cfs, columns, leads]);
  const total = data?.total ?? 0;

  // Other open tabs tell this one when a lead changed, so a list never goes stale beside a panel (Bitrix24 does the same through localStorage, §3.6).
  const reload = useCallback(() => void load(), [load]);
  const announce = useListChannel('crm-leads', reload);

  // Leads added by others show as a banner you click, never by rows jumping while you read (§9.4).
  useEffect(() => {
    const id = setInterval(() => {
      if (document.hidden) return;
      api<ListResponse>('/leads?take=1')
        .then((d) => setFresh(Math.max(0, d.all_count - known.current)))
        .catch(() => {});
    }, FRESH_MS);
    return () => clearInterval(id);
  }, []);

  const open = leads.find((l) => l.id === openId) ?? (fetchedOpen?.id === openId ? fetchedOpen : null);
  const refreshOpen = useCallback(() => {
    if (!openId) return Promise.resolve();
    return api<Lead>(`/leads/${openId}`)
      .then((l) => {
        setFetchedOpen(l);
        setOpenFailed(null);
      })
      .catch((err) => {
        setFetchedOpen(null);
        setOpenFailed(err instanceof Error ? err.message : 'Please try again.');
      });
  }, [openId]);
  useEffect(() => {
    // The open lead may be on another page of the list: fetch it by id.
    if (openId && !leads.some((l) => l.id === openId)) void refreshOpen();
  }, [openId, leads, refreshOpen]);

  /** Reload this list and tell other open tabs. */
  const afterChange = useCallback(async () => {
    await Promise.all([load(), refreshOpen()]);
    announce();
  }, [load, refreshOpen, announce]);

  /** Inline edit (CRM-34): one field through the lead's own update, then that row is patched in place. The stage keeps its own bar. */
  const saveLead = async (id: string, body: Record<string, unknown>) => {
    const next = await api<Lead>(`/leads/${id}`, { method: 'PUT', body });
    setData((d) => (d ? { ...d, leads: d.leads.map((x) => (x.id === id ? { ...x, ...next, can_edit: x.can_edit } : x)) } : d));
    // The counts and chips follow the change, here and in other tabs.
    void load(true);
    announce();
  };

  const pages = Math.max(1, Math.ceil(total / PAGE));
  const safePage = Math.min(page, pages - 1);
  const filtersOn = !!q || status !== 'any' || source !== 'any' || owner !== 'any' || !!from || !!to || !!counter || !!excluded || !!repeat || moreCount(more) > 0 || Object.keys(cfFilter).length > 0;
  const sources = data?.sources ?? [];
  const selectedIds = useMemo(() => [...selected], [selected]);
  const bulkCount = allMatching ? total : selectedIds.length;

  /** Any change to what is asked for goes back to page 1 and drops the selection. */
  const refilter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(0);
    setSelected(new Set());
    setAllMatching(false);
  };

  /** A chip counts one person's leads, so choosing it also chooses that person: then the list is exactly what the chip counted. */
  const pickCounter = (c: Counter | '', person: string | null | undefined, force = false) => {
    setCounter(c);
    if (c && person && (force || !PERSON.test(owner))) {
      ownerBefore.current ??= owner;
      setOwner(person);
    } else if (!c && ownerBefore.current !== null) {
      setOwner(ownerBefore.current);
      ownerBefore.current = null;
    }
    setPage(0);
    setSelected(new Set());
    setAllMatching(false);
  };

  /** The Owner filter chosen by hand (the box, "Items of", or a click on a name). */
  const chooseOwner = (v: string) => {
    ownerBefore.current = null;
    refilter(setOwner)(v);
  };

  const resetFilters = () => {
    ownerBefore.current = null;
    setTab('all');
    setSearch('');
    setQ('');
    setStatus('any');
    setSource('any');
    setOwner('any');
    setFrom('');
    setTo('');
    setCounter('');
    setExcluded('');
    setRepeat('');
    setMore(NO_MORE);
    setCfFilter({});
    setPage(0);
    setSelected(new Set());
    setAllMatching(false);
  };

  /** Show a saved view (or the plain list when null). Unknown values fall back to "any". */
  const applyView = (v: SavedView | null) => {
    ownerBefore.current = null;
    const f = v?.filters ?? {};
    const tabs: Tab[] = ['all', 'my', 'unassigned', 'in_work', 'closed', 'duplicates'];
    const sorts: SortKey[] = ['name', 'phone', 'email', 'company', 'city', 'source', 'status', 'owner', 'value', 'created', 'activity', 'utm_source', 'utm_medium', 'utm_campaign'];
    setTab(tabs.includes(f.tab as Tab) ? (f.tab as Tab) : 'all');
    setSearch(f.search ?? '');
    setQ(f.search ?? '');
    setStatus(f.status ?? 'any');
    setSource(f.source ?? 'any');
    setOwner(f.owner ?? 'any');
    setFrom(f.from ?? '');
    setTo(f.to ?? '');
    // A view saved when "planned" meant "a to-do for later" now opens "Upcoming".
    const savedCounter = f.counter === 'planned' ? 'pending' : f.counter;
    setCounter(COUNTERS.some((c) => c.id === savedCounter) ? (savedCounter as Counter) : '');
    setExcluded(f.excluded ?? '');
    setRepeat(f.repeat ?? '');
    setMore(moreFromView(f));
    setCfFilter(Object.fromEntries(Object.entries(f).filter(([k, v]) => /^cf_[0-9a-f]{10}$/.test(k) && typeof v === 'string' && v)) as Record<string, string>);
    const s = sorts.includes(f.sort as SortKey) || /^cf_[0-9a-f]{10}$/.test(f.sort ?? '') ? (f.sort as SortKey) : 'created';
    setSort(s);
    setDir(f.dir === 'asc' || f.dir === 'desc' ? f.dir : DOWN_FIRST.includes(s) ? 'desc' : 'asc');
    setColumns(v ? v.columns : DEFAULT_COLUMNS);
    setLayout(v?.layout ?? 'list');
    setPage(0);
    setSelected(new Set());
    setAllMatching(false);
  };

  /** Click a column heading: sort by it, click again to reverse. */
  const sortBy = (key: SortKey) => {
    if (sort === key) setDir(dir === 'asc' ? 'desc' : 'asc');
    else {
      setSort(key);
      setDir(DOWN_FIRST.includes(key) ? 'desc' : 'asc');
    }
    setPage(0);
  };

  /**
   * Stage bar, board and panel: set the lead's stage (CRM-03). A stage that needs fields the lead lacks, or a
   * "lost" stage that needs a reason, opens a short form first (Bitrix24 does the same, crm-modules.md §2.6, §2.15).
   * Each move is logged on the lead's timeline (CRM-20).
   */
  const moveTo = async (id: string, next: LeadStatus) => {
    const lead = leads.find((l) => l.id === id);
    const stage = stages.find((x) => x.code === next);
    if (!lead || !stage || lead.status === next) return;
    if (lead.status === 'converted') return setNotice({ tone: 'error', text: `${lead.name} is converted; its stage cannot change.` });
    // Moving to "converted" is converting: open the lead with the convert form (Bitrix24's last step on the stage bar, §3.5).
    if (next === 'converted') {
      setConvertOnOpen(true);
      return setOpenId(id);
    }
    if (stage.semantic === 'lost' || missingFields(stage, lead).length) return setMoveDialog({ lead, stage });
    setData((d) => (d ? { ...d, leads: d.leads.map((l) => (l.id === id ? { ...l, status: next } : l)) } : d));
    try {
      await api(`/leads/${id}`, { method: 'PUT', body: { status: next } });
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'Could not move the lead' });
    }
    await afterChange();
  };

  const group = useBulkRun('leads', () => void afterChange());
  /**
   * Starts a group action on the ticked rows, or on every lead matching the filters (CRM-03), which the server lists first. It runs in
   * batches that can be stopped (CRM-25); its progress and result show above the list. False when another one is still running.
   */
  const startGroup = (job: Omit<BulkJob, 'noun' | 'ids'>): boolean => {
    const filter = { ...filterParams(), sort: undefined, dir: undefined };
    const ids: BulkJob['ids'] = allMatching ? () => api<{ ids: string[]; total: number }>('/leads/bulk-ids', { method: 'POST', body: { filter } }) : selectedIds;
    if (!group.start({ ...job, noun: 'lead', ids })) {
      setNotice({ tone: 'error', text: 'Another group action is still running. Wait for it to end, or stop it first.' });
      return false;
    }
    setNotice(null);
    setSelected(new Set());
    setAllMatching(false);
    return true;
  };
  /** One batch of an action that changes leads. */
  const bulkBatch = (action: Record<string, unknown>): BulkJob['run'] => async (ids, run) => {
    const r = await api<{ updated: number; skipped?: LeftAlone[] }>('/leads/bulk', { method: 'POST', body: { ids, run, ...action } });
    return { done: r.updated, skipped: r.skipped };
  };

  /** Actions with no questions to ask: do not contact (CRM-26). On the selection, or on one lead from its row menu. */
  const runDirect = async (action: 'exclude' | 'include' | 'show' | 'hide', ids?: string[]) => {
    const body = action === 'show' || action === 'hide' ? { action: 'visibility', visible_to_all: action === 'show' } : { action };
    const done = { exclude: 'marked do not contact', include: 'allowed to be contacted again', show: 'made visible to everyone', hide: 'hidden from people who only see shared records' }[action];
    const label = { exclude: 'Marking do not contact', include: 'Allowing contact again', show: 'Making visible to everyone', hide: 'Hiding from others' }[action];
    if (!ids) return void startGroup({ label, doneText: (n) => `${plural(n, 'lead')} ${done}.`, run: bulkBatch(body) });
    try {
      const r = await api<{ updated: number }>('/leads/bulk', { method: 'POST', body: { ids, ...body } });
      setNotice({ tone: 'ok', text: `${plural(r.updated, 'lead')} ${done}.` });
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'Could not update the leads' });
    }
    await afterChange();
  };

  const deleteRow = async (lead: Lead) => {
    if (!(await confirmAction(`Delete ${lead.name}? It moves to the recycle bin for 30 days.`))) return;
    try {
      await api(`/leads/${lead.id}`, { method: 'DELETE' });
      setNotice({ tone: 'ok', text: 'Lead moved to the recycle bin.' });
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'Could not delete the lead' });
    }
    await afterChange();
  };

  const runBulk = () => {
    const stage = stages.find((x) => x.code === bulkValue);
    if (bulk === 'status' && stage?.semantic === 'lost' && !bulkReason.trim()) return setNotice({ tone: 'error', text: `Write why these leads are lost before moving them to “${stage.name}”.` });
    const who = bulkValue ? (personById(people, bulkValue)?.name ?? 'the person') : '';
    const started =
      bulk === 'assign'
        ? startGroup({ label: who ? `Assigning to ${who}` : 'Removing the owner', doneText: (n) => (who ? `${plural(n, 'lead')} given to ${who}.` : `${plural(n, 'lead')} left without an owner.`), run: bulkBatch({ action: 'assign', owner_id: bulkValue || null }) })
        : bulk === 'status'
          ? startGroup({ label: `Moving to ${stage?.name ?? 'the stage'}`, doneText: (n) => `${plural(n, 'lead')} moved to ${stage?.name ?? 'the stage'}.`, run: bulkBatch({ action: 'status', status: bulkValue, lost_reason: bulkReason }) })
          : startGroup({ label: 'Deleting', doneText: (n) => `${plural(n, 'lead')} deleted. They stay in the recycle bin for 30 days.`, run: bulkBatch({ action: 'delete' }) });
    if (!started) return;
    setBulk(null);
    setBulkValue('');
    setBulkReason('');
  };

  /** Exports every lead matching the filters (up to 5,000), not just the page on screen. */
  const exportList = async (format: ExportFormat) => {
    try {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(filterParams())) if (v && v !== 'any' && v !== 'all') qs.set(k, v);
      const note = await downloadExport('leads', String(qs), format);
      if (note) setNotice({ tone: 'ok', text: note });
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'Could not export the leads' });
    }
  };

  /** The chosen columns in the person's own order (CRM-34): the headings and the cells both follow this one list. */
  const listColumns = shownColumns(columns, allColumns);
  const leadCell = (col: ColumnSpec, l: Lead) => {
    const canEdit = !!l.can_edit && canEditLeads;
    const td = (body: ReactNode, className = 'text-ink-700') => (
      <td key={col.id} className={cn('p-3', className)}>
        {body}
      </td>
    );
    switch (col.id) {
      case 'phone':
        return td(l.phone ? <a href={`tel:${l.phone}`} className="hover:underline">{formatPhone(l.phone)}</a> : '—', 'whitespace-nowrap text-ink-700');
      case 'email':
        return td(l.email ? <a href={`mailto:${l.email}`} className="hover:underline">{l.email}</a> : '—');
      case 'company':
        return td(<InlineCell label="Company" display={l.company_name ?? '—'} raw={l.company_name} canEdit={canEdit} onSave={(v) => saveLead(l.id, { company_name: v })} />);
      case 'city':
        return td(<InlineCell label="City" display={l.city ?? '—'} raw={l.city} canEdit={canEdit} onSave={(v) => saveLead(l.id, { city: v })} />);
      case 'source':
        return td(l.source ?? '—');
      case 'status':
        return td(<StageBar lead={l} canConvert={canEditLeads} onMove={(id, st) => void moveTo(id, st)} />, '');
      case 'owner': {
        const o = personById(people, l.owner_id);
        return td(
          <InlineCell
            label="Owner"
            kind="select"
            options={activePeople(people).map((p) => ({ value: p.id, label: p.name }))}
            raw={l.owner_id}
            canEdit={canEdit}
            onSave={(v) => saveLead(l.id, { owner_id: v })}
            display={
              o ? (
                <PersonFilter name={o.name} onFilter={() => chooseOwner(o.id)}>
                  <PersonAvatar person={o} />
                  {o.name}
                </PersonFilter>
              ) : (
                <span className="text-ink-500">Unassigned</span>
              )
            }
          />,
          'whitespace-nowrap',
        );
      }
      case 'value': {
        const cur = currencyOf(currencies, l.currency);
        return td(
          <InlineCell label="Expected value" kind="money" display={l.expected_value ? formatMoney(l.expected_value, cur) : '—'} raw={l.expected_value} canEdit={canEdit && cur.decimals === 2} onSave={(v) => saveLead(l.id, { expected_value: v })} />,
          'whitespace-nowrap text-right text-ink-700',
        );
      }
      case 'created':
        return td(formatDate(l.created_at), 'whitespace-nowrap text-ink-500');
      case 'activity':
        return td(l.last_activity_at ? formatDateTime(l.last_activity_at) : '—', 'whitespace-nowrap text-ink-500');
      case 'created_by':
      case 'updated_by': {
        const k = col.id;
        const who = personById(people, l[k]);
        return td(
          who ? (
            <PersonFilter name={who.name} onFilter={() => { setMore((m) => ({ ...m, [k]: who.id })); setPage(0); setSelected(new Set()); setAllMatching(false); }}>
              {who.name}
            </PersonFilter>
          ) : '—',
          'whitespace-nowrap text-ink-700',
        );
      }
      case 'utm_source':
      case 'utm_medium':
      case 'utm_campaign':
        return td(l[col.id] ?? '—');
      default: {
        const c = cfs.find((x) => x.code === col.id);
        if (!c) return td('—');
        const shown = formatCustomValue(c, l.custom?.[c.code], { people, names: cfNames }) || '—';
        const edit = customInline(c, l.custom?.[c.code]);
        return td(edit ? <InlineCell label={c.label} kind={edit.kind} options={edit.options} raw={edit.raw} display={shown} canEdit={canEdit} onSave={(v) => saveLead(l.id, { custom: { [c.code]: edit.send(v) } })} /> : shown);
      }
    }
  };

  const tabs = (
    [
      ['all', 'All leads'],
      ['my', 'My leads'],
      ['unassigned', 'Unassigned'],
      ['in_work', 'In work'],
      ['closed', 'Closed'],
      ['duplicates', 'Duplicates'],
    ] as const
  ).map(([id, label]) => ({ id, label, count: data?.tabs[id] ?? 0 }));

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      {noNewLeads && (
        <p role="status" className="rounded-md border border-line bg-surface-subtle p-3 text-base text-ink-700">
          Leads are turned off. New enquiries become deals with a contact. The leads below are kept: convert or close them. You can switch back in{' '}
          <Link href="/settings/crm" className="text-primary hover:underline">
            CRM settings
          </Link>
          .
        </p>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Leads</h1>
          <p className="text-base text-ink-500">
            {data?.all_count ?? 0} leads · {data?.new_this_week ?? 0} new this week
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(access, 'lead', 'import') && !noNewLeads && <Button onClick={() => setImportOpen(true)}>Import from Excel</Button>}
          {can(access, 'lead', 'export') && <ExportMenu onExport={exportList} disabled={total === 0} />}
          <Link href="/settings/forms" className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle">Web forms</Link>
          <Link href="/settings/assignment" className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle">
            Assignment rules
          </Link>
          {can(access, 'lead', 'add') && !noNewLeads && (
            <Button variant="primary" onClick={() => setNewOpen(true)}>
              New lead
            </Button>
          )}
        </div>
      </div>

      {notice && (
        <div role={notice.tone === 'ok' ? 'status' : 'alert'} className={cn('flex items-center justify-between rounded-lg border p-3 text-base', notice.tone === 'ok' ? 'border-success-line bg-success-subtle' : 'border-danger-line bg-danger-faint text-danger-strong')}>
          {notice.text}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="px-2">
            ×
          </button>
        </div>
      )}

      {openFailed && openId && !open && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">
          <span>We couldn&apos;t open that lead. {openFailed}</span>
          <span className="flex gap-2">
            <Button size="sm" onClick={() => void refreshOpen()}>Try again</Button>
            <Button size="sm" onClick={() => setOpenId(null)}>Close</Button>
          </span>
        </div>
      )}

      {fresh > 0 && (
        <button
          type="button"
          onClick={() => void load()}
          className="rounded-lg border border-info-line bg-info-subtle p-2 text-left text-base font-medium hover:underline"
        >
          {fresh} new lead{fresh === 1 ? '' : 's'} added by others. Click to show {fresh === 1 ? 'it' : 'them'}.
        </button>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <SavedViewsBar
          entity="leads"
          current={{ filters: { ...cfFilter, ...moreParams(more), tab, search: q, status, source, owner, from, to, counter, excluded, repeat, sort: sort === 'created' ? '' : sort, dir: sort === 'created' ? (dir === 'desc' ? '' : dir) : dir === 'asc' && !DOWN_FIRST.includes(sort) ? '' : dir }, columns, layout }}
          columns={allColumns}
          defaultColumns={DEFAULT_COLUMNS}
          onApply={applyView}
          onColumns={setColumns}
        />
        <div className="flex flex-wrap items-center gap-2">
        {(layout === 'list' || layout === 'board') && (
          <label className="flex items-center gap-1 text-sm text-ink-500">
            Sort by
            <select
              className="h-7 rounded border border-line bg-surface px-2 text-sm text-ink focus-visible:outline-none focus-visible:ring"
              value={`${sort}:${dir}`}
              onChange={(e) => {
                const [key, way] = e.target.value.split(':');
                setSort(key as SortKey);
                setDir(way as 'asc' | 'desc');
                setPage(0);
              }}
            >
              {SORT_CHOICES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
              {!SORT_CHOICES.some((c) => c.id === `${sort}:${dir}`) && (
                <option value={`${sort}:${dir}`}>
                  {sort === 'name' ? 'Lead' : (allColumns.find((c) => c.id === sort)?.label ?? 'Column')} {dir === 'asc' ? '▲' : '▼'}
                </option>
              )}
            </select>
          </label>
        )}
        <div role="group" aria-label="Layout" className="flex">
          {(['list', 'board', 'activities', 'calendar'] as const).map((l, i, all) => (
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
      </div>

      <Tabs tabs={tabs} value={tab} onChange={(id) => refilter(setTab)(id as Tab)} label="Lead views" idPrefix="leads" />

      <div role="group" aria-label="Filter by to-dos" className="flex flex-wrap items-center gap-2">
        {seeEveryone ? (
          <label className="flex items-center gap-1 text-sm text-ink-500">
            Items of
            <select aria-label="Counters for" className={field} value={countersFor ?? ''} onChange={(e) => chooseOwner(e.target.value)}>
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
        {COUNTERS.map((c) => {
          const n = data?.counters[c.id] ?? 0;
          const on = counter === c.id;
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={on}
              onClick={() => pickCounter(on ? '' : c.id, countersFor)}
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
      {seeEveryone && <TeamCounters version={data} query={teamQuery} onPick={(personId, c) => pickCounter(c, personId, true)} />}

      <div className="flex flex-wrap items-center gap-2">
        <input type="search" aria-label="Search leads" placeholder="Search name, company, email, phone, GSTIN" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); setSelected(new Set()); setAllMatching(false); }} className={cn(field, 'min-w-56 flex-1')} />
        <select aria-label="Status" className={field} value={status} onChange={(e) => refilter(setStatus)(e.target.value)}>
          <option value="any">Status: any</option>
          {stages.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name}
            </option>
          ))}
        </select>
        <select aria-label="Source" className={field} value={source} onChange={(e) => refilter(setSource)(e.target.value)}>
          <option value="any">Source: any</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select aria-label="Owner" className={field} value={owner} onChange={(e) => chooseOwner(e.target.value)}>
          <option value="any">Owner: anyone</option>
          <option value="none">Unassigned</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select aria-label="Do not contact" className={field} value={excluded} onChange={(e) => refilter(setExcluded)(e.target.value)}>
          <option value="">Contact: all</option>
          <option value="hide">Hide do not contact</option>
          <option value="only">Do not contact only</option>
        </select>
        <select aria-label="Repeat lead" className={field} value={repeat} onChange={(e) => refilter(setRepeat)(e.target.value)}>
          <option value="">Repeat lead: any</option>
          <option value="yes">Repeat leads only</option>
          <option value="no">New clients only</option>
        </select>
        <label className="flex items-center gap-1 text-sm text-ink-500">
          From
          <input type="date" className={field} value={from} onChange={(e) => refilter(setFrom)(e.target.value)} />
        </label>
        <label className="flex items-center gap-1 text-sm text-ink-500">
          to
          <input type="date" className={field} value={to} onChange={(e) => refilter(setTo)(e.target.value)} />
        </label>
        <CustomFilters fields={cfs} value={cfFilter} onChange={refilter(setCfFilter)} />
        <LeadMoreFilters value={more} onChange={(patch) => { setMore((m) => ({ ...m, ...patch })); setPage(0); setSelected(new Set()); setAllMatching(false); }} people={people} />
        {filtersOn && (
          <Button size="sm" onClick={resetFilters}>
            Clear filters
          </Button>
        )}
      </div>

      <BulkProgress run={group.run} onStop={group.stop} onResume={group.resume} onDismiss={group.dismiss} />

      {bulkCount > 0 && !group.busy && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-ink p-2 text-sm text-white">
          <span className="px-2">
            {allMatching ? `All ${total.toLocaleString('en-IN')} matching leads selected` : `${selected.size} selected`}
          </span>
          {!allMatching && total > selected.size && selected.size >= leads.length && leads.length > 0 && (
            <Button size="sm" onClick={() => setAllMatching(true)}>
              Select all {total.toLocaleString('en-IN')} matching
            </Button>
          )}
          <Button size="sm" onClick={() => { setBulk('assign'); setBulkValue(me); }}>
            Assign to…
          </Button>
          <Button size="sm" onClick={() => { setBulk('status'); setBulkValue(manual.find((x) => x.code !== 'new')?.code ?? manual[0]?.code ?? ''); setBulkReason(''); }}>
            Change stage
          </Button>
          <Button size="sm" onClick={() => setBulkDialog('convert')}>
            Convert…
          </Button>
          <Button size="sm" disabled={allMatching || selected.size < 2 || selected.size > 20 || leads.filter((l) => selected.has(l.id)).length !== selected.size} title="Pick 2 to 20 leads on this page" onClick={() => setBulkDialog('merge')}>
            Merge…
          </Button>
          <Button size="sm" onClick={() => setBulkDialog('task')}>
            Create task…
          </Button>
          <Button size="sm" onClick={() => setBulkDialog('observers')}>
            Add observers…
          </Button>
          <Button size="sm" onClick={() => void runDirect('exclude')}>
            Do not contact
          </Button>
          <Button size="sm" onClick={() => void runDirect('include')}>
            Allow contact
          </Button>
          <Button size="sm" onClick={() => void runDirect('show')}>
            Visible to everyone
          </Button>
          <Button size="sm" onClick={() => void runDirect('hide')}>
            Hide from others
          </Button>
          <Button size="sm" onClick={() => setBulk('delete')}>
            Delete
          </Button>
          <Button size="sm" onClick={() => { setSelected(new Set()); setAllMatching(false); }}>
            Clear selection
          </Button>
          {bulk && (
            <span className="flex flex-wrap items-center gap-2 rounded-md bg-surface p-1 text-ink">
              {bulk === 'assign' && (
                <select aria-label="Assign to" className={cn(field, 'h-8')} value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                  <option value="">Nobody (unassign)</option>
                  {activePeople(people).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              {bulk === 'status' && (
                <>
                  <select aria-label="New stage" className={cn(field, 'h-8')} value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                    {manual.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  {stages.find((x) => x.code === bulkValue)?.semantic === 'lost' && (
                    <input aria-label="Why are they lost?" placeholder="Why are they lost?" className={cn(field, 'h-8')} value={bulkReason} onChange={(e) => setBulkReason(e.target.value)} />
                  )}
                </>
              )}
              {bulk === 'delete' && <span className="px-1 text-danger-text">Delete {bulkCount.toLocaleString('en-IN')} lead{bulkCount === 1 ? '' : 's'}? They move to the recycle bin for 30 days.</span>}
              <Button size="sm" variant={bulk === 'delete' ? 'danger' : 'primary'} onClick={runBulk}>
                {bulk === 'delete' ? 'Delete' : 'Apply'}
              </Button>
              <Button size="sm" onClick={() => setBulk(null)}>
                Cancel
              </Button>
            </span>
          )}
        </div>
      )}

      {loading ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading leads…
        </div>
      ) : error ? (
        <ErrorState error={error} what="leads" onRetry={() => { void load(); loadPeople(); }} />
      ) : (data?.all_count ?? 0) === 0 ? (
        <StateBox
          title="No leads yet"
          action={
            <span className="flex flex-wrap justify-center gap-2">
              {!noNewLeads && (
                <Button variant="primary" onClick={() => setNewOpen(true)}>
                  Add a lead
                </Button>
              )}
              {!noNewLeads && <Button onClick={() => setImportOpen(true)}>Import from Excel</Button>}
              {hasRight(access, 'crm_settings') && <Button onClick={() => setFormsOpen(true)}>Make a web form</Button>}
            </span>
          }
        >
          Add leads by hand, import a sheet, or put a form on your website so enquiries arrive here on their own.
        </StateBox>
      ) : layout === 'activities' ? (
        <LeadActivityBoard query={viewQuery} version={data} people={people} canMove={can(access, 'lead', 'edit')} onOpen={setOpenId} onNotice={(tone, text) => setNotice({ tone, text })} />
      ) : layout === 'calendar' ? (
        <LeadCalendar
          query={viewQuery}
          version={data}
          fields={cfs.filter((c) => c.type === 'date' || c.type === 'datetime')}
          canEdit={can(access, 'lead', 'edit')}
          onOpen={setOpenId}
          onNotice={(tone, text) => setNotice({ tone, text })}
          onChanged={() => void load()}
        />
      ) : leads.length === 0 ? (
        <StateBox title="No leads match" action={filtersOn || tab !== 'all' ? <Button onClick={resetFilters}>Clear filters</Button> : undefined}>
          {tab === 'duplicates' ? 'No two leads share a phone, email or GSTIN.' : counter ? 'No leads have this kind of to-do right now.' : 'Try another view, search or filter.'}
        </StateBox>
      ) : layout === 'board' ? (
        <>
        {total > leads.length && (
          <p role="status" className="text-sm text-ink-500">
            The board shows the first {leads.length} of {total.toLocaleString('en-IN')} leads. Narrow the filters, or use the list to see the rest.
          </p>
        )}
        <div className="flex gap-3 overflow-x-auto pb-2" aria-label="Leads by status">
          {stages.map((stg) => {
            const st = stg.code;
            const col = leads.filter((l) => l.status === st);
            const value = col.reduce((sum, l) => sum + (Number(l.expected_value) || 0), 0);
            return (
              <section
                key={st}
                aria-label={`${stageName(st)}: ${col.length} leads`}
                onDragOver={(e) => {
                  if (!dragId) return;
                  e.preventDefault();
                  setOverStatus(st);
                }}
                onDragLeave={() => setOverStatus(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOverStatus(null);
                  if (dragId) void moveTo(dragId, st);
                  setDragId(null);
                }}
                className={cn('flex w-64 shrink-0 flex-col gap-2 rounded-lg border bg-surface-subtle p-2', overStatus === st ? 'border-ink' : 'border-line')}
              >
                <header className="flex items-center justify-between px-1">
                  <StatusChip tone={stageTone(st)}>{stageName(st)}</StatusChip>
                  <span className="text-sm text-ink-500">
                    {col.length}
                    {value > 0 && ` · ${rupees(value)}`}
                  </span>
                </header>
                {col.length === 0 && <p className="px-1 py-4 text-center text-sm text-ink-500">No leads</p>}
                {col.slice(0, BOARD_LIMIT).map((l) => {
                  const o = personById(people, l.owner_id);
                  return (
                    <article
                      key={l.id}
                      data-card={l.id}
                      draggable={l.status !== 'converted'}
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        // Firefox starts a drag only when data is set.
                        e.dataTransfer.setData('text/plain', l.id);
                        setDragId(l.id);
                      }}
                      onDragEnd={() => setDragId(null)}
                      className={cn('rounded-md border border-line bg-surface p-2 text-sm shadow-sm', l.status !== 'converted' && 'cursor-grab', dragId === l.id && 'opacity-50')}
                    >
                      <button type="button" onClick={() => setOpenId(l.id)} className="text-left font-medium text-ink hover:underline">
                        {l.name}
                      </button>
                      <p className="text-xs text-ink-500">{[l.company_name, l.phone].filter(Boolean).join(' · ') || '—'}</p>
                      {sort === 'activity' && l.last_activity_at && <p className="text-xs text-ink-500">Last activity {formatDateTime(l.last_activity_at)}</p>}
                      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-ink-500">
                        <span className="flex items-center gap-1">
                          {o ? <PersonAvatar person={o} /> : 'Unassigned'}
                        </span>
                        {l.expected_value ? <span>{formatMoney(l.expected_value, currencyOf(currencies, l.currency))}</span> : <span>{formatDate(l.created_at)}</span>}
                      </div>
                      {l.status !== 'converted' && (
                        <div className="mt-1 flex items-center gap-1 text-xs text-ink-500">
                          <MoveSelect
                            label={`Move ${l.name} to`}
                            cardId={l.id}
                            className="h-7 w-full rounded border border-line bg-surface px-1 text-xs"
                            value={l.status}
                            onMove={(to) => moveTo(l.id, to)}
                          >
                            {manual.map((s) => (
                              <option key={s.code} value={s.code}>
                                {s.name}
                              </option>
                            ))}
                            {canEditLeads && <option value="converted">Convert…</option>}
                          </MoveSelect>
                        </div>
                      )}
                    </article>
                  );
                })}
                {col.length > BOARD_LIMIT && (
                  <button type="button" className="px-1 text-left text-sm text-primary hover:underline" onClick={() => { setStatus(st); setLayout('list'); }}>
                    {col.length - BOARD_LIMIT} more — show in the list
                  </button>
                )}
              </section>
            );
          })}
        </div>
        </>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <thead className="bg-surface-subtle text-ink-500">
                <tr>
                  <th className="w-10 p-3">
                    <input
                      type="checkbox"
                      aria-label="Select all leads on this page"
                      checked={leads.length > 0 && leads.every((l) => selected.has(l.id))}
                      onChange={(e) => {
                        setAllMatching(false);
                        setSelected(e.target.checked ? new Set(leads.map((l) => l.id)) : new Set());
                      }}
                    />
                  </th>
                  <SortHead id="name" label="Lead" sort={sort} dir={dir} onSort={sortBy} />
                  {listColumns.map((c) => {
                    const custom = cfs.find((x) => x.code === c.id);
                    // A column the server cannot sort by (a list, a person…) gets a plain heading.
                    if (UNSORTED.includes(c.id) || (custom && !SORTABLE_TYPES.includes(custom.type))) {
                      return (
                        <th key={c.id} scope="col" className="p-3 text-left font-medium">
                          {c.label}
                        </th>
                      );
                    }
                    return <SortHead key={c.id} id={c.id as SortKey} label={c.label} sort={sort} dir={dir} onSort={sortBy} right={c.id === 'value'} />;
                  })}
                  <th scope="col" className="w-10 p-3">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {leads.map((l) => {
                  const o = personById(people, l.owner_id);
                  return (
                    <tr key={l.id} className={cn('hover:bg-surface-subtle', openId === l.id && 'bg-surface-subtle')}>
                      <td className="p-3">
                        <input
                          type="checkbox"
                          aria-label={`Select ${l.name}`}
                          checked={selected.has(l.id)}
                          onChange={() => {
                            const next = new Set(selected);
                            if (next.has(l.id)) next.delete(l.id);
                            else next.add(l.id);
                            setSelected(next);
                          }}
                        />
                      </td>
                      <td className="p-3">
                        <HoverCard
                          rows={[
                            ['Company', l.company_name],
                            ['Phone', l.phone],
                            ['Email', l.email],
                            ['Stage', stageName(l.status)],
                            ['Owner', o?.name ?? 'Unassigned'],
                            ['Value', l.expected_value ? rupees(l.expected_value) : null],
                            ['Next to-do', l.next_deadline ? formatDate(l.next_deadline) : null],
                            ['Source', l.source],
                            ['Created', formatDate(l.created_at)],
                          ]}
                        >
                          <button type="button" onClick={() => setOpenId(l.id)} className="text-left font-medium text-ink hover:underline">
                            {l.name}
                          </button>
                        </HoverCard>
                        <p className="text-xs text-ink-500">
                          {[l.company_name, l.email].filter(Boolean).join(' · ')}
                          {l.attention_at && <span className="ml-1 rounded-sm bg-info-subtle px-1 text-info-strong">needs attention</span>}
                          {l.is_duplicate && <span className="ml-1 rounded-sm bg-warning-subtle px-1 text-warning-strong">possible duplicate</span>}
                          {l.excluded_at && <span className="ml-1 rounded-sm bg-danger-faint px-1 text-danger-strong">do not contact</span>}
                          {(l.contact_id || l.company_id) && <span className="ml-1 rounded-sm bg-info-subtle px-1 text-info-strong">repeat lead</span>}
                          {!!l.open_tasks && (
                            <span className={cn('ml-1 rounded-sm px-1', l.overdue_tasks ? 'bg-danger-faint text-danger-strong' : 'bg-surface-subtle text-ink-500')}>
                              {l.overdue_tasks ? `${l.overdue_tasks} overdue to-do${l.overdue_tasks === 1 ? '' : 's'}` : `${l.open_tasks} to-do${l.open_tasks === 1 ? '' : 's'}`}
                            </span>
                          )}
                        </p>
                      </td>
                      {listColumns.map((c) => leadCell(c, l))}
                      <td className="p-1">
                        <RowMenu
                          name={l.name}
                          actions={[
                            { label: 'Open', onSelect: () => setOpenId(l.id) },
                            { label: 'Copy lead', onSelect: () => setCopyFrom(l) },
                            ...(l.status !== 'converted' ? [{ label: 'Convert…', onSelect: () => { setConvertOnOpen(true); setOpenId(l.id); } }] : []),
                            { label: l.excluded_at ? 'Allow contact' : 'Do not contact', onSelect: () => void runDirect(l.excluded_at ? 'include' : 'exclude', [l.id]) },
                            { label: 'Delete', danger: true, onSelect: () => void deleteRow(l) },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between text-sm">
            <p className="text-ink-500">
              {safePage * PAGE + 1}–{Math.min((safePage + 1) * PAGE, total)} of {total.toLocaleString('en-IN')}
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
        </>
      )}

      {open && (
        <LeadPanel
          key={open.id}
          lead={open}
          people={people}
          me={me}
          startConverting={convertOnOpen}
          onClose={() => {
            setOpenId(null);
            setConvertOnOpen(false);
          }}
          onChanged={(msg) => {
            if (msg) setNotice({ tone: 'ok', text: msg });
            void afterChange();
          }}
          onOpen={setOpenId}
        />
      )}
      {moveDialog && (
        <MoveLeadDialog
          lead={moveDialog.lead}
          stage={moveDialog.stage}
          people={people}
          onClose={() => setMoveDialog(null)}
          onDone={(msg) => {
            setMoveDialog(null);
            setNotice({ tone: 'ok', text: msg });
            void afterChange();
          }}
        />
      )}
      {bulkDialog && (
        <BulkActionDialog
          kind={bulkDialog}
          onStart={(job) => {
            if (startGroup(job)) setBulkDialog(null);
          }}
          count={bulkCount}
          people={people}
          me={me}
          picked={leads.filter((l) => selected.has(l.id))}
          onClose={() => setBulkDialog(null)}
          onDone={(msg, tone) => {
            setBulkDialog(null);
            setSelected(new Set());
            setAllMatching(false);
            setNotice({ tone, text: msg });
            void afterChange();
          }}
        />
      )}
      {(newOpen || copyFrom) && (
        <NewLeadDialog
          initial={copyFrom ?? undefined}
          people={people}
          onClose={() => {
            setNewOpen(false);
            setCopyFrom(null);
          }}
          onCreated={(lead) => {
            setNewOpen(false);
            setCopyFrom(null);
            const dups = lead.duplicates?.length ?? 0;
            setNotice({
              tone: 'ok',
              text: `Lead added${lead.assigned_rule ? ` and given to ${personById(people, lead.owner_id)?.name ?? 'an owner'} by the rule “${lead.assigned_rule}”` : ''}.${dups ? ` It may be a duplicate of ${dups} other lead${dups === 1 ? '' : 's'}.` : ''}`,
            });
            void afterChange().then(() => setOpenId(lead.id));
          }}
        />
      )}
      {importOpen && (
        <ImportDialog
          onClose={() => setImportOpen(false)}
          onDone={(msg) => {
            setImportOpen(false);
            setNotice({ tone: 'ok', text: msg });
            void afterChange();
          }}
        />
      )}
      {formsOpen && <FormsDialog onClose={() => setFormsOpen(false)} />}
    </div>
  );
}

interface TimelineEntry {
  id: string;
  activity_type: 'created' | 'status_change' | 'owner_change' | 'updated' | 'note' | 'merged' | 'converted' | 'enquiry';
  old_value: string | null;
  new_value: string | null;
  body: string | null;
  user_name: string | null;
  new_owner_name: string | null;
  old_owner_name: string | null;
  old_stage: string | null;
  new_stage: string | null;
  created_at: string;
}
interface TimelineTask {
  id: string;
  number: number;
  title: string;
  status: string;
  deadline: string | null;
}

/** One line of history in words (CRM-20). Edits name the fields, never their values. */
function describe(a: TimelineEntry): string {
  switch (a.activity_type) {
    case 'created':
      return `Lead added${a.new_value ? ` from ${a.new_value}` : ''}`;
    case 'status_change':
      return `Stage changed from ${a.old_stage ?? a.old_value} to ${a.new_stage ?? a.new_value}${a.body ? ` (${a.body})` : ''}`;
    case 'enquiry':
      return `New enquiry${a.new_value ? ` from ${a.new_value}` : ''}${a.body ? `: ${a.body}` : ''}`;
    case 'owner_change':
      return `Owner changed${a.old_owner_name ? ` from ${a.old_owner_name}` : ''} to ${a.new_owner_name ?? 'nobody'}${a.body ? ` (${a.body})` : ''}`;
    default:
      return a.body ?? a.activity_type;
  }
}
/** The lead's history, to-dos and notes in one place, newest first (CRM-20, CRM-05). */
function LeadTimeline({ lead }: { lead: Lead }) {
  const [tl, setTl] = useState<{ activities: TimelineEntry[]; tasks: TimelineTask[]; converted_deal_id: string | null } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState('');
  const [tick, setTick] = useState(0);
  const [nowMs] = useState(() => Date.now());
  const [, once] = useOnce();
  useEffect(() => {
    let live = true;
    api<NonNullable<typeof tl>>(`/leads/${lead.id}/timeline`)
      .then((d) => {
        if (!live) return;
        setTl(d);
        setError(null);
      })
      .catch((err) => live && setError(err));
    return () => {
      live = false;
    };
  }, [lead.id, lead.updated_at, lead.status, tick]);

  const addNote = async () => {
    setNoteError('');
    try {
      await api(`/leads/${lead.id}/notes`, { method: 'POST', body: { body: note } });
      setNote('');
      setTick((t) => t + 1);
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : 'Could not add the note');
    }
  };

  return (
    <section aria-label="History" className="flex flex-col gap-3 border-t border-line pt-3">
      <h3 className="text-lg font-semibold">History</h3>
      {lead.status === 'converted' && tl?.converted_deal_id && (
        <p className="text-sm text-ink-500">
          This history was copied to the deal.{' '}
          <Link className="text-primary hover:underline" href={`/deals/${tl.converted_deal_id}`}>
            Open the deal
          </Link>
        </p>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void once(addNote); }} className="flex flex-wrap items-start gap-2">
        <textarea aria-label="Add a note" placeholder="Write a note about this lead" className="min-h-10 min-w-56 flex-1 rounded-md border border-line bg-surface px-3 py-2 text-base" value={note} onChange={(e) => setNote(e.target.value)} />
        <Button type="submit" disabled={!note.trim()}>
          Add note
        </Button>
      </form>
      {noteError && <p role="alert" className="text-sm text-danger-text">{noteError}</p>}
      {error ? (
        <ErrorState error={error} what="the history" onRetry={() => setTick((t) => t + 1)} />
      ) : !tl ? (
        <p role="status" className="text-sm text-ink-500">Loading history…</p>
      ) : (
        <>
          {tl.tasks.length > 0 && (
            <div>
              <h4 className="text-sm font-medium text-ink-500">To-dos</h4>
              <ul className="flex flex-col gap-1 text-sm">
                {tl.tasks.map((t) => {
                  const overdue = t.status !== 'done' && t.deadline && new Date(t.deadline).getTime() < nowMs;
                  return (
                    <li key={t.id} className="flex flex-wrap items-center gap-2">
                      <Link className={cn('text-primary hover:underline', t.status === 'done' && 'line-through text-ink-500')} href={`/tasks/${t.id}`}>
                        {t.title}
                      </Link>
                      <span className={overdue ? 'text-danger-text' : 'text-ink-500'}>
                        {t.status === 'done' ? 'Done' : t.deadline ? `${overdue ? 'Overdue, ' : 'Due '}${formatDate(t.deadline)}` : 'No deadline'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {tl.activities.length === 0 ? (
            <p className="text-sm text-ink-500">Nothing has happened on this lead yet. Notes, status changes and edits will show here.</p>
          ) : (
            <ol className="flex flex-col gap-2">
              {tl.activities.map((a) => (
                <li key={a.id} className="rounded-md border border-line p-2 text-sm">
                  <p className={cn(a.activity_type === 'note' && 'whitespace-pre-wrap')}>
                    {a.activity_type === 'note' && <span className="mr-1 font-medium">Note:</span>}
                    {describe(a)}
                  </p>
                  <p className="text-xs text-ink-500">
                    {a.user_name ?? 'System'} · {formatDateTime(a.created_at)}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}


/**
 * The group actions that need a few answers first: convert many, merge selected, create a task for each, add observers
 * (Bitrix24 group actions, crm-modules.md §2.3). All but merging go on as a run that can be stopped (onStart).
 */
function BulkActionDialog({ kind, onStart, count, people, me, picked, onClose, onDone }: {
  kind: 'convert' | 'task' | 'observers' | 'merge';
  onStart: (job: Omit<BulkJob, 'noun' | 'ids'>) => void;
  count: number;
  people: Person[];
  me: string;
  picked: Lead[];
  onClose: () => void;
  onDone: (msg: string, tone: 'ok' | 'error') => void;
}) {
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const [make, setMake] = useState({ create_contact: true, create_company: true, create_deal: true });
  const [task, setTask] = useState({ title: '', date: '', responsible_id: '' });
  const [watchers, setWatchers] = useState<Set<string>>(new Set());
  const [keep, setKeep] = useState(picked[0]?.id ?? '');
  // Which pipeline the new deals go to; empty is the company's default.
  const [pipelines, setPipelines] = useState<{ id: string; name: string; access?: { add?: string } }[]>([]);
  const [pipelineId, setPipelineId] = useState('');
  useEffect(() => {
    if (kind === 'convert') api<typeof pipelines>('/deals/pipelines').then(setPipelines).catch(() => setPipelines([]));
  }, [kind]);

  const submit = async () => {
    setError('');
    try {
      if (kind === 'convert') {
        if (!make.create_contact && !make.create_company && !make.create_deal) return setError('Choose at least one of contact, company or deal to create.');
        const options = { ...make, pipeline_id: (make.create_deal && pipelineId) || undefined };
        return onStart({
          label: 'Converting leads',
          doneText: (n) => `${plural(n, 'lead')} converted.`,
          batchSize: 20,
          run: async (ids) => {
            const r = await api<{ converted: number; skipped: LeftAlone[] }>('/leads/bulk-convert', { method: 'POST', body: { ids, options } });
            return { done: r.converted, skipped: r.skipped };
          },
        });
      }
      if (kind === 'task') {
        if (!task.title.trim()) return setError('Give the task a title.');
        const body = { title: task.title.trim(), deadline: task.date ? `${task.date}T18:00:00+05:30` : null, responsible_id: task.responsible_id || undefined };
        return onStart({
          label: 'Creating tasks',
          doneText: (n) => `${plural(n, 'task')} created. Find them in My tasks and on each lead’s history.`,
          batchSize: 20,
          // Sending a batch twice would give its leads a second task.
          repeatable: false,
          run: async (ids, run) => {
            const r = await api<{ created: number; skipped?: LeftAlone[] }>('/leads/bulk-task', { method: 'POST', body: { ids, run, ...body } });
            return { done: r.created, skipped: r.skipped };
          },
        });
      }
      if (kind === 'observers') {
        if (watchers.size === 0) return setError('Choose at least one person.');
        const user_ids = [...watchers];
        const who = user_ids.length === 1 ? (personById(people, user_ids[0])?.name ?? 'One person') : `${user_ids.length} people`;
        return onStart({
          label: 'Adding observers',
          doneText: (n) => `${who} now watching ${plural(n, 'lead')}.`,
          run: async (ids, run) => {
            const r = await api<{ updated: number; skipped?: LeftAlone[] }>('/leads/bulk', { method: 'POST', body: { ids, run, action: 'observers', user_ids } });
            return { done: r.updated, skipped: r.skipped };
          },
        });
      }
      const r = await api<{ merged: number }>('/leads/merge', { method: 'POST', body: { keep_id: keep, merge_ids: picked.filter((l) => l.id !== keep).map((l) => l.id) } });
      onDone(`Merged ${plural(r.merged, 'lead')} into ${picked.find((l) => l.id === keep)?.name ?? 'the kept lead'}.`, 'ok');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not finish');
    }
  };

  const titles = { convert: `Convert ${plural(count, 'lead')}`, task: `Create a task for ${plural(count, 'lead')}`, observers: `Add observers to ${plural(count, 'lead')}`, merge: `Merge ${plural(picked.length, 'lead')}` };
  return (
    <Modal title={titles[kind]} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void once(submit); }} className="flex flex-col gap-3">
        {kind === 'convert' && (
          <>
            <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
              <legend className="text-sm text-ink-500">Create from each lead</legend>
              {([['create_contact', 'Contact'], ['create_company', 'Company'], ['create_deal', 'Deal']] as const).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 text-base">
                  <input type="checkbox" checked={make[k]} onChange={(e) => setMake({ ...make, [k]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </fieldset>
            {make.create_deal && pipelines.length > 1 && (
              <Labeled label="Pipeline">
                <select className={cn(field, 'w-full')} value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
                  <option value="">Default pipeline</option>
                  {pipelines.filter((p) => p.access?.add !== 'none').map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Labeled>
            )}
            <p className="text-sm text-ink-500">Each lead uses its own details. A lead that may already be in your CRM, or that lacks something a new record must have (a required field, a value, a close date), is left alone and named with the reason, so you can convert it on its own.</p>
          </>
        )}
        {kind === 'task' && (
          <>
            <Labeled label="Task title">
              <input autoFocus className={cn(field, 'w-full')} value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} placeholder="Send brochure" />
            </Labeled>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Labeled label="Deadline (optional)">
                <input type="date" className={cn(field, 'w-full')} value={task.date} onChange={(e) => setTask({ ...task, date: e.target.value })} />
              </Labeled>
              <Labeled label="Responsible">
                <select className={cn(field, 'w-full')} value={task.responsible_id} onChange={(e) => setTask({ ...task, responsible_id: e.target.value })}>
                  <option value="">Each lead’s owner (or me)</option>
                  {activePeople(people).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id === me ? `${p.name} (me)` : p.name}
                    </option>
                  ))}
                </select>
              </Labeled>
            </div>
            <p className="text-sm text-ink-500">Each lead gets its own task, named after the lead, so it shows on that lead’s history.</p>
          </>
        )}
        {kind === 'observers' && (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm text-ink-500">People who should follow these leads and hear when their stage changes</legend>
            {activePeople(people).map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-base">
                <input
                  type="checkbox"
                  checked={watchers.has(p.id)}
                  onChange={(e) => {
                    const next = new Set(watchers);
                    if (e.target.checked) next.add(p.id);
                    else next.delete(p.id);
                    setWatchers(next);
                  }}
                />
                {p.name}
              </label>
            ))}
          </fieldset>
        )}
        {kind === 'merge' && (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm text-ink-500">Keep which lead? Empty fields are filled from the others, their to-dos and history move to it, and the others are removed.</legend>
            {picked.map((l) => (
              <label key={l.id} className="flex items-center gap-2 text-base">
                <input type="radio" name="keep" checked={keep === l.id} onChange={() => setKeep(l.id)} />
                <span>
                  {l.name}
                  <span className="text-sm text-ink-500"> · {[l.phone, l.email, l.company_name].filter(Boolean).join(' · ') || '—'}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {kind === 'convert' ? 'Convert' : kind === 'task' ? 'Create tasks' : kind === 'observers' ? 'Add observers' : 'Merge'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** People who follow a lead and hear when its stage changes (CRM-25). */
function ObserversRow({ lead, people, onChanged }: { lead: Lead; people: Person[]; onChanged: (msg?: string) => void }) {
  const [observers, setObservers] = useState<{ user_id: string; name: string }[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ observers: { user_id: string; name: string }[] }>(`/leads/${lead.id}/observers`)
      .then((d) => setObservers(d.observers))
      .catch(() => setObservers([]));
  }, [lead.id]);
  const save = async () => {
    setError('');
    try {
      const d = await api<{ observers: { user_id: string; name: string }[] }>(`/leads/${lead.id}/observers`, { method: 'PUT', body: { user_ids: [...picked] } });
      setObservers(d.observers);
      setEditing(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the observers');
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-ink-500">Observers:</span>
      {observers === null ? <span className="text-ink-500">Loading…</span> : observers.length === 0 ? <span className="text-ink-500">none</span> : observers.map((o) => <span key={o.user_id} className="rounded-full bg-surface-subtle px-2 py-0.5">{o.name}</span>)}
      {!editing && (
        <button type="button" className="text-primary hover:underline" onClick={() => { setPicked(new Set((observers ?? []).map((o) => o.user_id))); setEditing(true); }}>
          Change
        </button>
      )}
      {editing && (
        <span className="flex w-full flex-col gap-1 rounded-md border border-line p-2">
          {activePeople(people).map((p) => (
            <label key={p.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={picked.has(p.id)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(p.id);
                  else next.delete(p.id);
                  setPicked(next);
                }}
              />
              {p.name}
            </label>
          ))}
          {error && <span role="alert" className="text-danger-text">{error}</span>}
          <span className="flex gap-2">
            <Button size="sm" variant="primary" onClick={() => void save()}>
              Save observers
            </Button>
            <Button size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </span>
        </span>
      )}
    </div>
  );
}

/** A sortable column heading: click to sort, click again to reverse. */
function SortHead({ id, label, sort, dir, onSort, right }: { id: SortKey; label: string; sort: SortKey; dir: 'asc' | 'desc'; onSort: (k: SortKey) => void; right?: boolean }) {
  const on = sort === id;
  return (
    <th scope="col" aria-sort={on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cn('p-3', right ? 'text-right' : 'text-left')}>
      <button type="button" onClick={() => onSort(id)} className="inline-flex items-center gap-1 font-medium hover:text-ink">
        {label}
        <span aria-hidden className={on ? 'text-ink' : 'text-line'}>
          {on ? (dir === 'asc' ? '▲' : '▼') : '↕'}
        </span>
      </button>
    </th>
  );
}

/** The lead's stages as clickable steps on each row, like Bitrix24's stage bar (crm-modules.md §2.6). */
function StageBar({ lead, canConvert, onMove }: { lead: Lead; canConvert: boolean; onMove: (id: string, status: LeadStatus) => void }) {
  const { manual, name, tone } = useStages();
  if (lead.status === 'converted') return <StatusChip tone={tone('converted')}>{name('converted')}</StatusChip>;
  // Many stages do not fit as a row of buttons: use a menu then.
  if (manual.length > 6) {
    return (
      <select aria-label={`Stage of ${lead.name}`} className="h-7 rounded border border-line bg-surface px-1 text-xs" value={lead.status} onChange={(e) => onMove(lead.id, e.target.value)}>
        {manual.map((s) => (
          <option key={s.code} value={s.code}>
            {s.name}
          </option>
        ))}
        {canConvert && <option value="converted">Convert…</option>}
      </select>
    );
  }
  const at = manual.findIndex((st) => st.code === lead.status);
  return (
    <div className="flex w-40 flex-col">
      <div role="group" aria-label={`Stage of ${lead.name}`} className="flex gap-0.5">
        {manual.map((st, i) => (
          // The button is taller than the bar it draws, so it is easy to hit.
          <button
            key={st.code}
            type="button"
            title={`Move to ${st.name}`}
            aria-label={st.name}
            aria-pressed={lead.status === st.code}
            onClick={() => onMove(lead.id, st.code)}
            className="group flex h-6 min-w-0 flex-1 items-center"
          >
            <span className={cn('h-2 w-full rounded-full transition-colors', i <= at ? 'bg-ink group-hover:bg-ink-700' : 'bg-surface-active group-hover:bg-ink-400')} />
          </button>
        ))}
        {canConvert && (
          <button type="button" title="Convert to a deal or contact" aria-label="Convert…" onClick={() => onMove(lead.id, 'converted')} className="group flex h-6 min-w-0 flex-1 items-center">
            <span className="h-2 w-full rounded-full bg-success-subtle transition-colors group-hover:bg-success" />
          </button>
        )}
      </div>
      <span className="truncate text-xs text-ink-700">{name(lead.status)}</span>
    </div>
  );
}

/**
 * Asks for what a stage needs before a lead can enter it: the fields it requires and, for a "lost" stage, why
 * (CRM-24). Saves the fields and the move together.
 */
function MoveLeadDialog({ lead, stage, people, onClose, onDone }: { lead: Lead; stage: LeadStage; people: Person[]; onClose: () => void; onDone: (msg: string) => void }) {
  const missing = missingFields(stage, lead);
  const [values, setValues] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const submit = async () => {
    setError('');
    const body: Record<string, unknown> = { status: stage.code };
    for (const f of missing) {
      const v = (values[f] ?? '').trim();
      if (!v) return setError(`Enter the ${REQUIRABLE[f] ?? f}.`);
      if (f === 'expected_value') {
        const paise = parseRupees(v);
        if (!paise) return setError('Enter the expected value in rupees, like 1,50,000');
        body[f] = paise;
      } else body[f] = v;
    }
    if (stage.semantic === 'lost') {
      if (!reason.trim()) return setError('Tell us why the lead is lost.');
      body.lost_reason = reason.trim();
    }
    try {
      await api(`/leads/${lead.id}`, { method: 'PUT', body });
      onDone(`${lead.name} moved to ${stage.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move the lead');
    }
  };
  return (
    <Modal title={`Move ${lead.name} to ${stage.name}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void once(submit); }} className="flex flex-col gap-3">
        {missing.length > 0 && <p className="text-base text-ink-700">“{stage.name}” needs these filled in first.</p>}
        {missing.map((f) => (
          <Labeled key={f} label={REQUIRABLE[f] ?? f}>
            {f === 'owner_id' ? (
              <select className={cn(field, 'w-full')} value={values[f] ?? ''} onChange={(e) => setValues({ ...values, [f]: e.target.value })}>
                <option value="">Choose an owner</option>
                {activePeople(people).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            ) : (
              <input autoFocus={f === missing[0]} className={cn(field, 'w-full')} inputMode={f === 'expected_value' ? 'decimal' : undefined} placeholder={f === 'expected_value' ? '1,50,000' : undefined} value={values[f] ?? ''} onChange={(e) => setValues({ ...values, [f]: e.target.value })} />
            )}
          </Labeled>
        ))}
        {stage.semantic === 'lost' && (
          <Labeled label="Why is it lost?">
            <textarea autoFocus={missing.length === 0} className="min-h-16 w-full rounded-md border border-line bg-surface px-3 py-2 text-base" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Budget too small, chose a competitor, wrong number…" />
          </Labeled>
        )}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            Move
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** A lead's client as the picker shows it. */
function clientOf(l?: Lead): ClientValue {
  return {
    contact: l?.contact_id ? { id: l.contact_id, name: l.client_contact_name ?? 'Contact' } : null,
    company: l?.company_id ? { id: l.company_id, name: l.client_company_name ?? 'Company' } : null,
  };
}

function NewLeadDialog({ initial, people, onClose, onCreated }: { initial?: Lead; people: Person[]; onClose: () => void; onCreated: (l: Lead) => void }) {
  // Copy lead: starts from an existing lead's details. Its history, to-dos and stage are not copied.
  const [form, setForm] = useState({
    salutation: initial?.salutation ?? '',
    first_name: initial ? (initial.first_name ?? initial.name) : '',
    last_name: initial ? [initial.last_name, '(copy)'].filter(Boolean).join(' ') : '',
    phones: pointsOf(initial?.phones, initial?.phone) as Point[],
    emails: pointsOf(initial?.emails, initial?.email) as Point[],
    address: initial?.address ?? '',
    source_description: initial?.source_description ?? '',
    visible_to_all: initial?.visible_to_all ?? true,
    custom: (initial?.custom ?? {}) as Record<string, unknown>,
    company_name: initial?.company_name ?? '',
    title: initial?.title ?? '',
    source: initial?.source ?? 'Manual',
    gstin: initial?.gstin ?? '',
    owner_id: initial?.owner_id ?? '',
    notes: initial?.notes ?? '',
    utm_source: initial?.utm_source ?? '',
    utm_medium: initial?.utm_medium ?? '',
    utm_campaign: initial?.utm_campaign ?? '',
    utm_content: initial?.utm_content ?? '',
    utm_term: initial?.utm_term ?? '',
  });
  const [client, setClient] = useState<ClientValue>(clientOf(initial));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      onCreated(await api<Lead>('/leads', { method: 'POST', body: { ...form, phones: cleanPointList(form.phones), emails: cleanPointList(form.emails), custom: form.custom, owner_id: form.owner_id || undefined, gstin: form.gstin || undefined, contact_id: client.contact?.id, company_id: client.company?.id } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the lead');
    } finally {
      setSaving(false);
    }
  };
  const cust = useCustomFieldNodes('lead', form.custom, (custom) => setForm({ ...form, custom }), 'new');
  return (
    <Modal title={initial ? `Copy of ${initial.name}` : 'New lead'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void once(async () => submit(e)); }} className="flex flex-col gap-3">
        <LayoutFields
          entity="lead"
          customNodes={cust.nodes}
          mustShow={cust.mustShow}
          nodes={{
            client: {
              wide: true,
              node: (
                <ClientField
                  label="Client (optional): an existing contact or company"
                  value={client}
                  onChange={setClient}
                  onPick={({ contact, company }) =>
                    // Fill only what the form leaves empty, as Bitrix24 does; typed values stay.
                    setForm((f) => ({
                      ...f,
                      salutation: f.salutation || contact?.salutation || '',
                      first_name: f.first_name || (contact ? contact.first_name : company?.name ?? ''),
                      last_name: f.last_name || contact?.last_name || '',
                      phones: cleanPointList(f.phones).length ? f.phones : pointsOf(contact?.phones, contact?.phone),
                      emails: cleanPointList(f.emails).length ? f.emails : pointsOf(contact?.emails, contact?.email),
                      title: f.title || contact?.title || '',
                      company_name: f.company_name || contact?.company_name || company?.name || '',
                      gstin: f.gstin || company?.gstin || '',
                    }))
                  }
                />
              ),
            },
            salutation: { node: <Labeled label="Salutation"><ListSelect list="salutation" value={form.salutation} onChange={(v) => setForm({ ...form, salutation: v })} empty="None" className="w-full" /></Labeled> },
            first_name: { node: <Labeled label="First name"><input autoFocus required={!form.last_name.trim()} className={cn(field, 'w-full')} value={form.first_name} onChange={set('first_name')} /></Labeled> },
            last_name: { node: <Labeled label="Last name"><input className={cn(field, 'w-full')} value={form.last_name} onChange={set('last_name')} /></Labeled> },
            phones: { node: <PointsField kind="phone" value={form.phones} onChange={(phones) => setForm({ ...form, phones })} /> },
            emails: { node: <PointsField kind="email" value={form.emails} onChange={(emails) => setForm({ ...form, emails })} /> },
            company_name: { node: <Labeled label="Company (optional)"><input className={cn(field, 'w-full')} value={form.company_name} onChange={set('company_name')} /></Labeled> },
            title: { node: <Labeled label="Designation (optional)"><input className={cn(field, 'w-full')} value={form.title} onChange={set('title')} placeholder="Purchase manager" /></Labeled> },
            source: { node: <Labeled label="Source"><ListSelect list="source" value={form.source} onChange={(v) => setForm({ ...form, source: v })} empty="Not set" className="w-full" /></Labeled> },
            gstin: { node: <Labeled label="GSTIN (optional)"><input className={cn(field, 'w-full uppercase')} value={form.gstin} onChange={set('gstin')} maxLength={15} /></Labeled> },
            owner: {
              node: (
                <Labeled label="Owner">
                  <select className={cn(field, 'w-full')} value={form.owner_id} onChange={set('owner_id')}>
                    <option value="">Let the assignment rules decide</option>
                    {activePeople(people).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </Labeled>
              ),
            },
            address: { wide: true, node: <Labeled label="Address"><input className={cn(field, 'w-full')} value={form.address} onChange={set('address')} placeholder="Street, area, city, PIN" /></Labeled> },
            source_description: { wide: true, node: <Labeled label="Source description"><input className={cn(field, 'w-full')} value={form.source_description} onChange={set('source_description')} placeholder="Which campaign, who referred them…" /></Labeled> },
            notes: { wide: true, node: <Labeled label="Notes"><textarea className="min-h-16 w-full rounded-md border border-line bg-surface px-3 py-2 text-base" value={form.notes} onChange={set('notes')} /></Labeled> },
            visible_to_all: {
              wide: true,
              node: (
                <label className="flex items-center gap-2 text-base">
                  <input type="checkbox" checked={form.visible_to_all} onChange={(e) => setForm({ ...form, visible_to_all: e.target.checked })} />
                  Visible to everyone in the company
                </label>
              ),
            },
          }}
        />
        <UtmFields value={form} onChange={(k, v) => setForm({ ...form, [k]: v })} />
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Adding…' : 'Add lead'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Lead details: edit, contact, convert (CRM-05), add a task, delete. */
function LeadPanel({
  lead,
  people,
  me,
  startConverting,
  onClose,
  onChanged,
  onOpen,
}: {
  lead: Lead;
  people: Person[];
  me: string;
  startConverting?: boolean;
  onClose: () => void;
  onChanged: (msg?: string) => void;
  onOpen: (id: string) => void;
}) {
  const converted = lead.status === 'converted';
  const access = useAccess();
  // A change to an activity writes a line on the timeline, so the timeline reloads.
  const [timelineKey, setTimelineKey] = useState(0);
  const { manual, byCode, name, tone } = useStages();
  const currencies = useCurrencies();
  const [lostReason, setLostReason] = useState('');
  const leadCurrency = lead.currency ?? 'INR';
  const [form, setForm] = useState({
    currency: leadCurrency,
    salutation: lead.salutation ?? '',
    first_name: lead.first_name ?? lead.name,
    last_name: lead.last_name ?? '',
    phones: pointsOf(lead.phones, lead.phone) as Point[],
    emails: pointsOf(lead.emails, lead.email) as Point[],
    address: lead.address ?? '',
    source_description: lead.source_description ?? '',
    visible_to_all: lead.visible_to_all ?? true,
    custom: (lead.custom ?? {}) as Record<string, unknown>,
    company_name: lead.company_name ?? '',
    title: lead.title ?? '',
    website: lead.website ?? '',
    city: lead.city ?? '',
    source: lead.source ?? '',
    gstin: lead.gstin ?? '',
    expected: amountText(lead.expected_value, currencyOf(currencies, leadCurrency).decimals),
    status: lead.status,
    owner_id: lead.owner_id ?? '',
    notes: lead.notes ?? '',
    utm_source: lead.utm_source ?? '',
    utm_medium: lead.utm_medium ?? '',
    utm_campaign: lead.utm_campaign ?? '',
    utm_content: lead.utm_content ?? '',
    utm_term: lead.utm_term ?? '',
  });
  const [client, setClient] = useState<ClientValue>(clientOf(lead));
  const [error, setError] = useState('');
  const [converting, setConverting] = useState(!!startConverting);
  const [taskOpen, setTaskOpen] = useState(false);
  const [duplicates, setDuplicates] = useState<Lead[]>([]);
  const [merging, setMerging] = useState<string | null>(null);
  useEffect(() => {
    // Other leads sharing this one's phone, email or GSTIN (CRM-01), fetched when the panel opens.
    const qs = new URLSearchParams();
    // Every phone and email counts, not only the primary one (CRM-28).
    const phones = pointsOf(lead.phones, lead.phone).map((p) => p.value);
    const emails = pointsOf(lead.emails, lead.email).map((p) => p.value);
    if (phones.length) qs.set('phones', phones.join(','));
    if (emails.length) qs.set('emails', emails.join(','));
    if (lead.gstin) qs.set('gstin', lead.gstin);
    if (![...qs.keys()].length) return;
    api<{ duplicates: Lead[] }>(`/leads/check-duplicates?${qs}`)
      .then((d) => setDuplicates(d.duplicates.filter((x) => x.id !== lead.id)))
      .catch(() => setDuplicates([]));
  }, [lead.id, lead.phone, lead.email, lead.phones, lead.emails, lead.gstin, lead.updated_at]);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  const wa = waNumber(lead.phone);

  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  const save = async () => {
    setError('');
    const { status, expected: expectedText, phones, emails, currency, ...rest } = form;
    const cur = currencyOf(currencies, currency);
    const expected = expectedText.trim() ? parseAmount(expectedText, cur.decimals) : null;
    if (expectedText.trim() && expected === null) return setError(cur.code === 'INR' ? 'Enter the expected value in rupees, like 1,50,000' : `Enter the expected value in ${cur.code}`);
    // A new currency with the amount left as it was: the server converts it at today's rate (CRM-42).
    const currencyChanged = currency !== leadCurrency;
    const sameAmount = expectedText === amountText(lead.expected_value, currencyOf(currencies, leadCurrency).decimals);
    try {
      await api(`/leads/${lead.id}`, {
        method: 'PUT',
        body: { ...rest, ...(converted ? {} : { status, ...(byCode.get(status)?.semantic === 'lost' && status !== lead.status ? { lost_reason: lostReason } : {}) }), ...(currencyChanged ? { currency } : {}), ...(currencyChanged && sameAmount ? {} : { expected_value: expected }), owner_id: form.owner_id || null, gstin: form.gstin || null, phones: cleanPointList(phones), emails: cleanPointList(emails), custom: form.custom, contact_id: client.contact?.id ?? null, company_id: client.company?.id ?? null },
      });
      onChanged('Lead saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };

  const cust = useCustomFieldNodes('lead', form.custom, (custom) => setForm({ ...form, custom }), form.status);
  const linkBtn = 'inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-subtle';
  return (
    <Modal title={lead.name} onClose={onClose} wide>
      <div className="flex flex-wrap gap-2">
        {wa ? (
          <>
            <a className={linkBtn} href={`https://wa.me/${wa}?text=${encodeURIComponent(`Hello ${lead.name.split(' ')[0]},`)}`} target="_blank" rel="noreferrer">
              WhatsApp
            </a>
            <a className={linkBtn} href={`tel:+${wa}`}>
              Call
            </a>
          </>
        ) : (
          <span className="text-sm text-ink-500">Add a phone number to call or WhatsApp.</span>
        )}
        {lead.email && (
          <a className={linkBtn} href={`mailto:${lead.email}`}>
            Email
          </a>
        )}
        {!converted && <Button onClick={() => setTaskOpen(true)}>Add task</Button>}
        <Button
          onClick={() =>
            void api('/leads/bulk', { method: 'POST', body: { ids: [lead.id], action: lead.excluded_at ? 'include' : 'exclude' } })
              .then(() => onChanged(lead.excluded_at ? 'This lead can be contacted again.' : 'Marked do not contact.'))
              .catch((err) => setError(err instanceof Error ? err.message : 'Could not update the lead'))
          }
        >
          {lead.excluded_at ? 'Allow contact' : 'Do not contact'}
        </Button>
        {!converted && (
          <Button variant="primary" onClick={() => setConverting((c) => !c)}>
            Convert
          </Button>
        )}
      </div>

      {lead.excluded_at && (
        <p role="status" className="rounded-md border border-danger-line bg-danger-faint p-2 text-sm text-danger-strong">
          Do not contact: this lead asked not to be contacted, or is spam. Campaigns and call lists leave it out.
        </p>
      )}
      {(lead.contact_id || lead.company_id) && !converted && (
        <p role="status" className="rounded-md border border-info-line bg-info-faint p-2 text-sm text-info-strong">
          Repeat lead: {[lead.client_contact_name, lead.client_company_name].filter(Boolean).join(' at ') || 'this client'} is already in your CRM. Converting makes a deal for them.
        </p>
      )}
      <ObserversRow lead={lead} people={people} onChanged={() => onChanged()} />

      {converted && (
        <div className="flex flex-col gap-1 rounded-md border border-line bg-surface-subtle p-3 text-base">
          <p className="font-medium">
            Converted{lead.converted_at ? ` on ${formatDate(lead.converted_at)}` : ''}. Work on what it became:
          </p>
          <div className="flex flex-wrap gap-3">
            {lead.converted_contact_id && (
              <Link className="text-primary hover:underline" href={`/contacts?open=${lead.converted_contact_id}`}>
                Contact
              </Link>
            )}
            {lead.converted_company_id && (
              <Link className="text-primary hover:underline" href={`/contacts?company=${lead.converted_company_id}`}>
                Company
              </Link>
            )}
            {lead.converted_deal_id && (
              <Link className="text-primary hover:underline" href={`/deals/${lead.converted_deal_id}`}>
                Deal
              </Link>
            )}
            {!lead.converted_contact_id && !lead.converted_deal_id && <span className="text-ink-500">The records it became were deleted.</span>}
          </div>
        </div>
      )}

      {lead.lost_reason && byCode.get(lead.status)?.semantic === 'lost' && (
        <p className="text-sm text-ink-700">
          <span className="font-medium">Lost:</span> {lead.lost_reason}
        </p>
      )}
      {lead.assigned_rule && (
        <p className="text-sm text-ink-500">
          Given to {personById(people, lead.owner_id)?.name ?? 'its owner'} by the rule “{lead.assigned_rule}”.
        </p>
      )}
      {duplicates.length > 0 && (
        <div className="rounded-md border border-warning-line bg-warning-faint p-3 text-sm">
          <p className="font-medium text-warning-strong">Possible duplicate of:</p>
          <ul>
            {duplicates.map((d) => (
              <li key={d.id}>
                <button type="button" className="text-primary hover:underline" onClick={() => onOpen(d.id)}>
                  {d.name}
                </button>{' '}
                · {d.phone ?? d.email ?? d.gstin} · {formatDate(d.created_at)}
                {!converted && d.status !== 'converted' && (
                  <button
                    type="button"
                    disabled={merging === d.id}
                    className="ml-2 text-primary hover:underline disabled:opacity-50"
                    onClick={async () => {
                      if (!(await confirmAction(`Merge ${d.name} into ${lead.name}? Empty fields are filled from ${d.name}, its to-dos and history move here, and ${d.name} is removed.`))) return;
                      setMerging(d.id);
                      api<{ merged: number }>('/leads/merge', { method: 'POST', body: { keep_id: lead.id, merge_ids: [d.id] } })
                        .then(() => onChanged(`Merged ${d.name} into ${lead.name}.`))
                        .catch((err) => setError(err instanceof Error ? err.message : 'Could not merge'))
                        .finally(() => setMerging(null));
                    }}
                  >
                    {merging === d.id ? 'Merging…' : 'Merge into this lead'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {converting && (
        <ConvertLead
          lead={lead}
          onDone={(msg) => {
            onClose();
            onChanged(msg);
          }}
        />
      )}

      <form onSubmit={(e) => { e.preventDefault(); void once(save); }} className="flex flex-col gap-3">
        <LayoutFields
          entity="lead"
          customNodes={cust.nodes}
          mustShow={cust.mustShow}
          nodes={{
            salutation: { node: <Labeled label="Salutation"><ListSelect list="salutation" value={form.salutation} onChange={(v) => setForm({ ...form, salutation: v })} empty="None" className="w-full" /></Labeled> },
            first_name: { node: <Labeled label="First name"><input required={!form.last_name.trim()} className={cn(field, 'w-full')} value={form.first_name} onChange={set('first_name')} /></Labeled> },
            last_name: { node: <Labeled label="Last name"><input className={cn(field, 'w-full')} value={form.last_name} onChange={set('last_name')} /></Labeled> },
            status: {
              node: (
                <div className="flex flex-col gap-3">
                  <Labeled label="Status">
                    {converted ? (
                      <span className="h-9 py-2">
                        <StatusChip tone={tone('converted')}>{name('converted')}</StatusChip>
                      </span>
                    ) : (
                      <select className={cn(field, 'w-full')} value={form.status} onChange={set('status')}>
                        {manual.map((s) => (
                          <option key={s.code} value={s.code}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </Labeled>
                  {!converted && byCode.get(form.status)?.semantic === 'lost' && form.status !== lead.status && (
                    <Labeled label="Why is it lost?">
                      <input className={cn(field, 'w-full')} value={lostReason} onChange={(e) => setLostReason(e.target.value)} placeholder="Budget too small, chose a competitor…" />
                    </Labeled>
                  )}
                </div>
              ),
            },
            client: { wide: true, node: <ClientField label="Client" value={client} onChange={setClient} /> },
            company_name: { node: <Labeled label="Company"><input className={cn(field, 'w-full')} value={form.company_name} onChange={set('company_name')} /></Labeled> },
            title: { node: <Labeled label="Designation"><input className={cn(field, 'w-full')} value={form.title} onChange={set('title')} /></Labeled> },
            phones: { node: <PointsField kind="phone" value={form.phones} onChange={(phones) => setForm({ ...form, phones })} /> },
            emails: { node: <PointsField kind="email" value={form.emails} onChange={(emails) => setForm({ ...form, emails })} /> },
            address: { wide: true, node: <Labeled label="Address"><input className={cn(field, 'w-full')} value={form.address} onChange={set('address')} placeholder="Street, area, city, PIN" /></Labeled> },
            city: { node: <Labeled label="City"><input className={cn(field, 'w-full')} value={form.city} onChange={set('city')} /></Labeled> },
            website: { node: <Labeled label="Website"><input className={cn(field, 'w-full')} value={form.website} onChange={set('website')} placeholder="example.in" /></Labeled> },
            source: { node: <Labeled label="Source"><ListSelect list="source" value={form.source} onChange={(v) => setForm({ ...form, source: v })} empty="Not set" className="w-full" /></Labeled> },
            source_description: { node: <Labeled label="Source description"><input className={cn(field, 'w-full')} value={form.source_description} onChange={set('source_description')} placeholder="Which campaign, who referred them…" /></Labeled> },
            gstin: { node: <Labeled label="GSTIN"><input className={cn(field, 'w-full uppercase')} value={form.gstin} onChange={set('gstin')} maxLength={15} /></Labeled> },
            expected_value: {
              node: (
                <div className="flex gap-2">
                  <Labeled label={`Expected deal value (${currencyOf(currencies, form.currency).symbol})`}>
                    <input inputMode="decimal" className={cn(field, 'w-full')} value={form.expected} onChange={set('expected')} placeholder={form.currency === 'INR' ? '1,50,000' : '1,500'} />
                  </Labeled>
                  {(currencies?.currencies.filter((c) => c.is_active || c.code === leadCurrency).length ?? 0) > 1 && (
                    <Labeled label="Currency">
                      <select className={cn(field, 'w-24')} value={form.currency} onChange={set('currency')}>
                        {currencies!.currencies.filter((c) => c.is_active || c.code === leadCurrency).map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
                      </select>
                    </Labeled>
                  )}
                </div>
              ),
            },
            owner: {
              node: (
                <Labeled label="Owner">
                  <select className={cn(field, 'w-full')} value={form.owner_id} onChange={set('owner_id')}>
                    <option value="">Unassigned</option>
                    {people.filter((p) => p.status !== 'deactivated' || p.id === lead.owner_id).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id === me ? `${p.name} (me)` : p.name}
                      </option>
                    ))}
                  </select>
                </Labeled>
              ),
            },
            notes: { wide: true, node: <Labeled label="Notes"><textarea className="min-h-20 w-full rounded-md border border-line bg-surface px-3 py-2 text-base" value={form.notes} onChange={set('notes')} /></Labeled> },
            visible_to_all: {
              wide: true,
              node: (
                <label className="flex items-center gap-2 text-base">
                  <input type="checkbox" checked={form.visible_to_all} onChange={(e) => setForm({ ...form, visible_to_all: e.target.checked })} />
                  Visible to everyone in the company
                </label>
              ),
            },
          }}
        />
        <UtmFields value={form} onChange={(k, v) => setForm({ ...form, [k]: v })} />
        <p className="text-sm text-ink-500">
          Added {formatDate(lead.created_at)}{personById(people, lead.created_by) ? ` by ${personById(people, lead.created_by)?.name}` : ''}
          {personById(people, lead.updated_by) ? `. Last changed by ${personById(people, lead.updated_by)?.name}` : ''}
        </p>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-between">
          <Button
            type="button"
            variant="danger"
            onClick={async () => {
              if (await confirmAction(`Delete ${lead.name}? It moves to the recycle bin for 30 days.`)) {
                void api(`/leads/${lead.id}`, { method: 'DELETE' }).then(() => {
                  onClose();
                  onChanged('Lead moved to the recycle bin.');
                });
              }
            }}
          >
            Delete lead
          </Button>
          <Button type="submit" variant="primary">
            Save
          </Button>
        </div>
      </form>

      <Boxes entity="lead" boxes={{
        activities: <Activities type="lead" id={lead.id} people={people} canEdit={!converted && can(access, 'lead', 'edit')} onChanged={() => { setTimelineKey((k) => k + 1); onChanged(); }} />,
        automation: <AutomationPanel type="lead" id={lead.id} refreshKey={`${lead.status}-${timelineKey}`} />,
        workflows: <WorkflowPanel type="lead" id={lead.id} refreshKey={`${lead.status}-${timelineKey}`} />,
        calls: <CallLog type="lead" id={lead.id} people={people} canCall={!converted} onChanged={() => setTimelineKey((k) => k + 1)} />,
        history: <LeadTimeline key={timelineKey} lead={lead} />,
      }} />

      {taskOpen && (
        <LeadTaskDialog lead={lead} people={people} me={me} onClose={() => setTaskOpen(false)} onCreated={() => onChanged('Task added. Find it in My tasks.')} />
      )}
    </Modal>
  );
}

interface MatchContact {
  id: string;
  first_name: string;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  company_id: string | null;
  company_name: string | null;
}
interface MatchCompany {
  id: string;
  name: string;
  gstin: string | null;
}
interface ConvertPreview {
  values: {
    company: { name: string } | null;
    deal: { name: string; value: number | null; pipeline_id: string | null };
  };
  matches: { contacts: MatchContact[]; companies: MatchCompany[]; hidden?: { contacts: HiddenMatch[]; companies: HiddenMatch[] } };
  /** Custom fields of the lead that a new record of each kind has no field for (ADM-13). */
  custom_unmatched?: { contact: string[]; company: string[]; deal: string[] };
  /** Required custom fields (codes) a new record would lack; a deal's by pipeline, because its first stage may ask for more (CRM-05). */
  missing?: { contact: string[]; company: string[]; deal: Record<string, string[]> };
  /** first_stage_required: fields a new deal must have to enter the pipeline (CRM-06). */
  pipelines: { id: string; name: string; first_stage_id?: string | null; first_stage_required: string[] }[];
}

/** A match in a record the person's role does not show: only who has it. */
type HiddenMatch = { id: string; owner_name: string | null };
function HiddenNote({ items, what }: { items: HiddenMatch[] | undefined; what: string }) {
  if (!items?.length) return null;
  const owners = [...new Set(items.map((h) => h.owner_name).filter(Boolean))];
  return (
    <p className="text-sm text-warning-strong">
      {what} may already be in your CRM, {owners.length ? `with ${owners.join(' and ')}. Ask them before you create another.` : 'in a record your role does not show. Ask an admin before you create another.'}
    </p>
  );
}

/**
 * Convert in one step (CRM-05). The form starts from the lead's values, shows people
 * and companies already in the CRM with the same phone, email, GSTIN or name, and lets
 * the user reuse them instead of creating duplicates.
 */
function ConvertLead({ lead, onDone }: { lead: Lead; onDone: (msg: string) => void }) {
  const [preview, setPreview] = useState<ConvertPreview | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [contactChoice, setContactChoice] = useState<string>('new');
  const [companyChoice, setCompanyChoice] = useState<string>('new');
  /** A record chosen by search, when the one wanted is not among the likely matches (Bitrix24's "select from list"). */
  const [pickedContact, setPickedContact] = useState<ContactChoice | null>(null);
  const [pickedCompany, setPickedCompany] = useState<CompanyChoice | null>(null);
  const me = useMe();
  const [createFields, setCreateFields] = useState(false);
  const [conv, setConv] = useState({ company_name: '', create_contact: true, create_company: true, create_deal: true, deal_name: '', value: '', pipeline_id: '', close: '' });
  const [busy, once] = useOnce();
  const pipeline = preview?.pipelines.find((p) => p.id === conv.pipeline_id);
  const required = pipeline?.first_stage_required ?? [];
  const cur = currencyOf(useCurrencies(), lead.currency);
  /** What the lead cannot fill in for the new records: asked here, so the conversion never ends in "fill in …" with nowhere to do it. */
  const [custom, setCustom] = useState<Record<'contact' | 'company' | 'deal', Record<string, unknown>>>({ contact: {}, company: {}, deal: {} });
  const contactFields = useCustomFieldNodes('contact', custom.contact, (v) => setCustom((c) => ({ ...c, contact: v })));
  const companyFields = useCustomFieldNodes('company', custom.company, (v) => setCustom((c) => ({ ...c, company: v })));
  const dealFields = useCustomFieldNodes('deal', custom.deal, (v) => setCustom((c) => ({ ...c, deal: v })), pipeline?.first_stage_id);
  /** A repeat lead's client is already in the CRM, so it converts only into a deal for that client (CRM-30). */
  const repeat = !!(lead.contact_id || lead.company_id);
  const asked = {
    contact: !repeat && conv.create_contact && contactChoice === 'new' ? (preview?.missing?.contact ?? []) : [],
    company: !repeat && conv.create_company && companyChoice === 'new' && conv.company_name.trim() ? (preview?.missing?.company ?? []) : [],
    deal: repeat || conv.create_deal ? (preview?.missing?.deal[conv.pipeline_id] ?? []) : [],
  };
  /** The typed values of one new record, only for the fields that were asked for. */
  const typedFor = (kind: 'contact' | 'company' | 'deal') => {
    const entries = asked[kind].filter((code) => custom[kind][code] !== undefined).map((code) => [code, custom[kind][code]]);
    return entries.length ? Object.fromEntries(entries) : undefined;
  };
  const askFor = (kind: 'contact' | 'company' | 'deal', nodes: Record<string, { node: ReactNode; wide?: boolean }>) =>
    asked[kind].length > 0 && (
      <div role="group" aria-label={`Required for a new ${kind}`} className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {asked[kind].map((code) => nodes[code] && <div key={code} className={cn(nodes[code].wide && 'md:col-span-2')}>{nodes[code].node}</div>)}
      </div>
    );
  const clientName = [lead.client_contact_name, lead.client_company_name].filter(Boolean).join(' at ') || 'its client';

  useEffect(() => {
    // The currency's decimals are needed to write the amount, so the list of currencies comes first.
    Promise.all([api<ConvertPreview>(`/leads/${lead.id}/convert-preview`), ensureCurrencies().catch(() => null)])
      .then(([p, list]) => {
        setPreview(p);
        setConv({
          company_name: p.values.company?.name ?? '',
          create_contact: true,
          create_company: true,
          create_deal: true,
          deal_name: p.values.deal.name,
          value: amountText(p.values.deal.value, currencyOf(list, lead.currency).decimals),
          pipeline_id: p.values.deal.pipeline_id ?? '',
          close: '',
        });
        // The likeliest match is preselected; the user can still choose "create new".
        if (p.matches.contacts[0]) setContactChoice(p.matches.contacts[0].id);
        if (p.matches.companies[0]) setCompanyChoice(p.matches.companies[0].id);
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : 'Could not load the lead'));
  }, [lead.id, lead.currency]);

  const convert = async () => {
    setError('');
    if (!repeat && !conv.create_contact && !conv.create_company && !conv.create_deal) return setError('Choose at least one of contact, company or deal to create.');
    const value = !conv.value.trim() ? 0 : cur.code === 'INR' ? parseRupees(conv.value) : parseAmount(conv.value, cur.decimals);
    if (value === null) return setError(`Enter the deal value as an amount in ${cur.code}, like ${cur.code === 'INR' ? '1,50,000' : '150,000'}`);
    if (repeat) {
      if (required.includes('expected_close_date') && !conv.close) return setError('This pipeline needs an expected close date for new deals.');
      if (required.includes('value') && !value) return setError('This pipeline needs a deal value for new deals.');
      try {
        await api(`/leads/${lead.id}/convert`, {
          method: 'POST',
          body: { create_deal: true, deal_name: conv.deal_name, deal_value_in_paise: value, pipeline_id: conv.pipeline_id || undefined, expected_close_date: conv.close || undefined, deal_custom: typedFor('deal'), create_custom_fields: createFields || undefined },
        });
        return onDone(`${lead.name} is now a deal for ${clientName} on the Deals board.`);
      } catch (err) {
        return setError(err instanceof Error ? err.message : 'Could not convert');
      }
    }
    if (conv.create_deal && required.includes('expected_close_date') && !conv.close) return setError('This pipeline needs an expected close date for new deals.');
    if (conv.create_deal && required.includes('value') && !value) return setError('This pipeline needs a deal value for new deals.');
    if (conv.create_deal && required.includes('contact_id') && !conv.create_contact) return setError('This pipeline needs a contact for new deals. Tick “Contact” above.');
    if (conv.create_contact && contactChoice === 'pick' && !pickedContact) return setError('Choose the contact to use, or create a new one.');
    if (conv.create_company && companyChoice === 'pick' && !pickedCompany) return setError('Choose the company to use, or create a new one.');
    const match = preview?.matches.contacts.find((c) => c.id === contactChoice);
    const contact = !conv.create_contact ? undefined : contactChoice === 'pick' && pickedContact ? { id: pickedContact.id, first_name: pickedContact.name.split(' · ')[0] } : match;
    const company = !conv.create_company ? undefined : companyChoice === 'pick' && pickedCompany ? pickedCompany : preview?.matches.companies.find((c) => c.id === companyChoice);
    try {
      // A company name typed here was not part of the check above: look it up before creating it.
      const typed = conv.company_name.trim();
      if (!company && conv.create_company && typed && preview && !preview.matches.companies.some((c) => c.name.toLowerCase() === typed.toLowerCase())) {
        const found = (await api<{ duplicates: MatchCompany[] }>(`/companies/check-duplicates?${new URLSearchParams({ name: typed })}`)).duplicates;
        if (found.length) {
          setPreview({ ...preview, matches: { ...preview.matches, companies: [...found, ...preview.matches.companies] } });
          setCompanyChoice(found[0].id);
          return setError(`${found[0].name} is already in your CRM. Use it, or choose “Create a new company”.`);
        }
      }
      const r = await api<{ deal: { id: string } | null; company_created: boolean }>(`/leads/${lead.id}/convert`, {
        method: 'POST',
        body: {
          contact_id: contact?.id,
          company_id: company?.id,
          // With an existing contact and no company typed, the contact's own company is used.
          company_name: company || !conv.create_company || (contact && !typed) ? undefined : typed,
          create_contact: conv.create_contact,
          create_company: conv.create_company && !(contact && !typed && !company),
          create_deal: conv.create_deal,
          deal_name: conv.deal_name,
          deal_value_in_paise: value,
          pipeline_id: conv.pipeline_id || undefined,
          expected_close_date: conv.close || undefined,
          contact_custom: typedFor('contact'),
          company_custom: typedFor('company'),
          deal_custom: typedFor('deal'),
          // The user has seen the matches above and chosen.
          skip_duplicate_check: true,
          create_custom_fields: createFields || undefined,
        },
      });
      const who = contact ? `${lead.name} was linked to ${contact.first_name}` : `${lead.name} is now a contact`;
      const where = company ? ` at ${company.name}` : conv.company_name.trim() ? ` at ${conv.company_name.trim()}` : '';
      onDone(`${who}${where}${r.deal ? ' with a new deal on the Deals board' : ''}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not convert');
    }
  };

  if (loadError) return <p role="alert" className="text-sm text-danger-text">{loadError}</p>;
  if (!preview) return <p role="status" className="text-sm text-ink-500">Checking for people and companies already in your CRM…</p>;
  const { contacts, companies } = preview.matches;
  const radio = 'flex items-start gap-2 text-base';
  return (
    <section className="flex flex-col gap-3 rounded-md border border-line bg-surface-subtle p-3" aria-label="Convert lead">
      {repeat ? (
        <p className="text-base">
          <span className="font-medium">Repeat lead.</span> {clientName} is already in your CRM, so this lead becomes a deal for them. No new contact or company is made.
        </p>
      ) : (
        <p className="text-base font-medium">Turn this lead into a contact, a company and a deal in one step</p>
      )}

      {!repeat && (<>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
        <legend className="text-sm text-ink-500">Create from this lead</legend>
        {([['create_contact', 'Contact'], ['create_company', 'Company'], ['create_deal', 'Deal']] as const).map(([k, label]) => (
          <label key={k} className="flex items-center gap-2 text-base">
            <input type="checkbox" checked={conv[k]} onChange={(e) => setConv({ ...conv, [k]: e.target.checked })} />
            {label}
          </label>
        ))}
      </fieldset>

      {conv.create_contact && (
        <fieldset className={cn('flex flex-col gap-1 rounded-md border p-2', contacts.length > 0 ? 'border-warning-line bg-warning-faint' : 'border-line')}>
          <legend className={cn('px-1 text-sm font-medium', contacts.length > 0 ? 'text-warning-strong' : 'text-ink-500')}>{contacts.length > 0 ? 'This person may already be a contact' : 'Contact'}</legend>
          {contactChoice === 'new' && <HiddenNote items={preview.matches.hidden?.contacts} what="This person" />}
          {contacts.map((c) => (
            <label key={c.id} className={radio}>
              <input type="radio" name="contact" checked={contactChoice === c.id} onChange={() => setContactChoice(c.id)} />
              <span>
                Use {c.first_name} {c.last_name ?? ''}
                <span className="text-sm text-ink-500"> · {[c.phone, c.email, c.company_name].filter(Boolean).join(' · ')}</span>
              </span>
            </label>
          ))}
          <label className={radio}>
            <input type="radio" name="contact" checked={contactChoice === 'new'} onChange={() => setContactChoice('new')} />
            Create a new contact
          </label>
          {askFor('contact', contactFields.nodes)}
          <label className={radio}>
            <input type="radio" name="contact" checked={contactChoice === 'pick'} onChange={() => setContactChoice('pick')} />
            Use another existing contact
          </label>
          {contactChoice === 'pick' && <ContactSelect value={pickedContact} onChange={setPickedContact} />}
        </fieldset>
      )}

      {conv.create_company && (
        <fieldset className={cn('flex flex-col gap-1 rounded-md border p-2', companies.length > 0 ? 'border-warning-line bg-warning-faint' : 'border-line')}>
          <legend className={cn('px-1 text-sm font-medium', companies.length > 0 ? 'text-warning-strong' : 'text-ink-500')}>{companies.length > 0 ? 'This company may already exist' : 'Company'}</legend>
          {companyChoice === 'new' && conv.company_name.trim() && <HiddenNote items={preview.matches.hidden?.companies} what="This company" />}
          {companies.map((c) => (
            <label key={c.id} className={radio}>
              <input type="radio" name="company" checked={companyChoice === c.id} onChange={() => setCompanyChoice(c.id)} />
              <span>
                Use {c.name}
                {c.gstin && <span className="text-sm text-ink-500"> · {c.gstin}</span>}
              </span>
            </label>
          ))}
          <label className={radio}>
            <input type="radio" name="company" checked={companyChoice === 'new'} onChange={() => setCompanyChoice('new')} />
            Create a new company
          </label>
          {companyChoice === 'new' && (
            <input aria-label="New company name" placeholder="Leave empty for none" className={cn(field, 'w-full')} value={conv.company_name} onChange={(e) => setConv({ ...conv, company_name: e.target.value })} />
          )}
          {askFor('company', companyFields.nodes)}
          <label className={radio}>
            <input type="radio" name="company" checked={companyChoice === 'pick'} onChange={() => setCompanyChoice('pick')} />
            Use another existing company
          </label>
          {companyChoice === 'pick' && <CompanySelect value={pickedCompany} onChange={setPickedCompany} />}
        </fieldset>
      )}
      {lead.gstin && companyChoice === 'new' && conv.company_name.trim() && (
        <p className="text-sm text-ink-500">The company gets the lead’s GSTIN {lead.gstin}, its state and PAN.</p>
      )}
      </>)}

      {(() => {
        // Custom fields of the lead that a new record has no field for: an admin can have them made (ADM-13).
        const un = preview?.custom_unmatched;
        const names = repeat ? [...(un?.deal ?? [])] : [...new Set([...(conv.create_contact && contactChoice === 'new' ? un?.contact ?? [] : []), ...(conv.create_company && companyChoice === 'new' ? un?.company ?? [] : []), ...(conv.create_deal ? un?.deal ?? [] : [])])];
        if (!names.length) return null;
        return isAdmin(me) ? (
          <label className="flex items-start gap-2 rounded-md border border-line bg-surface-subtle p-3 text-sm">
            <input type="checkbox" className="mt-1" checked={createFields} onChange={(e) => setCreateFields(e.target.checked)} />
            <span>
              Also create the custom fields the new records lack, so these values carry over: <strong>{names.join(', ')}</strong>.
            </span>
          </label>
        ) : (
          <p className="rounded-md border border-line bg-surface-subtle p-3 text-sm text-ink-500">These custom fields have no matching field on the new records, so their values stay on the lead: {names.join(', ')}. An admin can create them.</p>
        );
      })()}
      {(repeat || conv.create_deal) && (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <Labeled label="Deal name">
            <input className={cn(field, 'w-full')} value={conv.deal_name} onChange={(e) => setConv({ ...conv, deal_name: e.target.value })} />
          </Labeled>
          <Labeled label={`Deal value (${cur.symbol})${required.includes('value') ? ', required' : ''}`}>
            <input inputMode="decimal" className={cn(field, 'w-full')} value={conv.value} onChange={(e) => setConv({ ...conv, value: e.target.value })} placeholder="1,50,000" />
          </Labeled>
          <Labeled label={required.includes('expected_close_date') ? 'Expected close date, required' : 'Expected close date'}>
            <input type="date" className={cn(field, 'w-full')} value={conv.close} required={required.includes('expected_close_date')} onChange={(e) => setConv({ ...conv, close: e.target.value })} />
          </Labeled>
          {preview.pipelines.length > 1 && (
            <Labeled label="Pipeline">
              <select className={cn(field, 'w-full')} value={conv.pipeline_id} onChange={(e) => setConv({ ...conv, pipeline_id: e.target.value })}>
                {preview.pipelines.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Labeled>
          )}
        </div>
      )}
      {askFor('deal', dealFields.nodes)}
      {repeat && required.includes('contact_id') && !lead.contact_id && <p className="text-sm text-warning-strong">This pipeline needs a contact for new deals. Choose one under Client on this lead first.</p>}
      <p className="text-sm text-ink-500">
        {repeat || conv.create_deal ? 'The lead’s notes and tasks move to the deal.' : 'The lead’s tasks move to the contact; its notes stay on the lead.'}
      </p>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div>
        <Button variant="primary" disabled={busy} onClick={() => void once(convert)}>
          {busy ? 'Converting…' : 'Convert lead'}
        </Button>
      </div>
    </section>
  );
}

/** A follow-up task linked to the lead (TSK-01 "links to records"). */
function LeadTaskDialog({ lead, people, me, onClose, onCreated }: { lead: Lead; people: Person[]; me: string; onClose: () => void; onCreated: () => void }) {
  const [defaults] = useState(() => ({
    title: `Follow up with ${lead.name}`,
    responsible_id: lead.owner_id ?? me,
    related_type: 'lead',
    related_id: lead.id,
  }));
  return <NewTaskDialog open onClose={onClose} onCreated={onCreated} people={people} me={me} projects={[]} defaults={defaults} />;
}

/** Import leads from an Excel or CSV file (CRM-01). */
function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  // A column named like a custom field fills it (links to records cannot be imported).
  const importable = (useCustomFields('lead') ?? []).filter((c) => c.type !== 'record');
  const [rows, setRows] = useState<Record<string, string>[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [missing, setMissing] = useState<string[]>([]);
  const [allowDuplicates, setAllowDuplicates] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ created: number; duplicates: { row: number; name: string }[]; errors: { row: number; message: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const read = async (file: File) => {
    setError('');
    setResult(null);
    // Whatever goes wrong below, the file chosen before this one must not stay ready to import.
    setRows(null);
    setFileName(file.name);
    let cells: string[][];
    try {
      cells = await readSheet(file);
    } catch (err) {
      return setError(err instanceof Error ? err.message : 'This file could not be read.');
    }
    const customAliases = Object.fromEntries(importable.map((c) => [c.code, [c.label]]));
    const { objects: raw, missing } = rowsToObjects(cells, {
      ...customAliases,
      name: ['name', 'full name', 'lead name', 'customer', 'contact name'],
      phone: ['phone', 'mobile', 'phone number', 'mobile number', 'whatsapp', 'contact number'],
      email: ['email', 'email address', 'e-mail'],
      phone2: ['phone 2', 'mobile 2', 'second phone', 'alternate phone', 'alternate number', 'alternate mobile'],
      email2: ['email 2', 'second email', 'alternate email'],
      other_phones: ['other phones', 'other phone', 'more phones'],
      other_emails: ['other emails', 'other email', 'more emails'],
      source: ['source', 'lead source'],
      gstin: ['gstin', 'gst', 'gst number', 'gstin number'],
      company_name: ['company', 'company name', 'organisation', 'organization', 'firm', 'business name'],
      title: ['title', 'designation', 'job title'],
      city: ['city', 'town'],
    });
    if (missing.includes('name')) return setError('The first row must have a "Name" column. Download the template to see the layout.');
    if (!raw.length) return setError('The file has headings but no rows under them.');
    // Only the main columns are worth a warning; company, title and city are extras.
    setMissing(missing.filter((m) => ['phone', 'email', 'source', 'gstin'].includes(m)));
    // Custom field columns move into each row's custom values.
    const codes = new Set(importable.map((c) => c.code));
    setRows(
      raw.map((r) => {
        const row: Record<string, unknown> = {};
        const custom: Record<string, string> = {};
        for (const [k, v] of Object.entries(r as Record<string, string>)) {
          if (codes.has(k)) {
            if (v) custom[k] = v;
          } else row[k] = v;
        }
        // A lead can have several numbers and emails: a second column, and the "Other …" columns of our own export (CRM-28).
        const { phone2, email2, other_phones, other_emails, ...rest } = row as Record<string, string>;
        const phones = otherPoints(phone2, other_phones);
        const emails = otherPoints(email2, other_emails);
        return { ...rest, ...(phones.length ? { phones } : {}), ...(emails.length ? { emails } : {}), custom } as unknown as Record<string, string>;
      }),
    );
  };

  const upload = async () => {
    if (!rows) return;
    setBusy(true);
    setError('');
    try {
      const r = await api<NonNullable<typeof result>>('/leads/import', { method: 'POST', body: { rows, allowDuplicates } });
      setResult(r);
      if (r.duplicates.length === 0 && r.errors.length === 0) onDone(`${plural(r.created, 'lead')} imported.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Import leads from Excel" onClose={onClose}>
      <p className="text-base text-ink-700">
        Use a sheet with the columns Name, Phone, Email, Source and GSTIN, as an Excel (.xlsx) or CSV file. The first sheet is read. Up to 5,000 rows at a time.
        A lead with more numbers or emails can have Phone 2 and Email 2, and any others in Other phones and Other emails, separated by a semicolon. A file exported from Leads fits as it is.
      </p>
      <div>
        <Button size="sm" onClick={() => downloadText('leads-template.csv', toCsv(['Name', 'Company', 'Designation', 'City', 'Phone', 'Phone 2', 'Other phones', 'Email', 'Email 2', 'Other emails', 'Source', 'GSTIN', ...importable.map((c) => c.label)], [['Asha Rao', 'Rao Textiles', 'Owner', 'Surat', '98765 43210', '98765 43211', '', 'asha@example.in', 'accounts@example.in', '', 'Trade fair', '', ...importable.map(() => '')]]))}>
          Download template
        </Button>
      </div>
      <input type="file" accept=".csv,text/csv,.xlsx,.xls" aria-label="Choose an Excel or CSV file" onClick={(e) => { e.currentTarget.value = ''; }} onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
      {rows && (
        <div className="rounded-md border border-line bg-surface-subtle p-3 text-base">
          <p>
            <span className="font-medium">{fileName}</span>: {plural(rows.length, 'row')} ready.
            {missing.length > 0 && ` No ${missing.join(', ')} column — those will be empty.`}
          </p>
          <p className="text-sm text-ink-500">First row: {Object.values(rows[0] ?? {}).flatMap((v: unknown) => (v && typeof v === 'object' ? Object.values(v) : [v])).filter(Boolean).join(' · ')}</p>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={allowDuplicates} onChange={(e) => setAllowDuplicates(e.target.checked)} />
            Import rows even if a lead with the same phone, email or GSTIN exists
          </label>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {result && (
        <div role="status" className="rounded-md border border-line p-3 text-base">
          <p className="font-medium">{plural(result.created, 'lead')} imported.</p>
          {result.duplicates.length > 0 && (
            <p className="text-sm text-ink-700">
              Skipped {result.duplicates.length} duplicate{result.duplicates.length === 1 ? '' : 's'} ({result.duplicates.length === 1 ? 'row' : 'rows'} {result.duplicates.slice(0, 10).map((d) => d.row).join(', ')}
              {result.duplicates.length > 10 ? '…' : ''}).
            </p>
          )}
          {result.errors.length > 0 && (
            <p className="text-sm text-danger-text">
              {result.errors.length} row{result.errors.length === 1 ? '' : 's'} had problems: {result.errors.slice(0, 5).map((e) => `row ${e.row}: ${e.message}`).join('; ')}
            </p>
          )}
          <Button size="sm" className="mt-2" onClick={() => onDone(`${plural(result.created, 'lead')} imported.`)}>
            Done
          </Button>
        </div>
      )}
      {!result && (
        <div className="flex justify-end">
          <Button variant="primary" disabled={!rows || busy} onClick={() => void upload()}>
            {busy ? 'Importing…' : rows ? `Import ${plural(rows.length, 'lead')}` : 'Import leads'}
          </Button>
        </div>
      )}
    </Modal>
  );
}

interface LeadForm {
  id: string;
  key: string;
  name: string;
  thank_you: string | null;
  is_active: boolean;
  submissions: number;
}

/** Web forms that put website enquiries straight into Leads (CRM-01). */
function FormsDialog({ onClose }: { onClose: () => void }) {
  const [forms, setForms] = useState<LeadForm[] | null>(null);
  const [name, setName] = useState('Website enquiry');
  const [error, setError] = useState('');
  const [origin] = useState(() => (typeof window === 'undefined' ? '' : window.location.origin));
  const load = useCallback(async () => {
    try {
      setForms((await api<{ forms: LeadForm[] }>('/lead-forms')).forms);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load forms');
    }
  }, []);
  useEffect(() => {
    // Loading data from the API when the dialog opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const [, once] = useOnce();
  const act = (fn: () => Promise<unknown>) =>
    // One change at a time: a double click must not create two forms.
    once(async () => {
      setError('');
      try {
        await fn();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Something went wrong');
      }
      await load();
    });
  return (
    <Modal title="Lead forms" onClose={onClose} wide>
      <p className="text-base text-ink-700">Share a form link or put it on your website. Every submission becomes a lead here, and the assignment rules give it an owner.</p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => api('/lead-forms', { method: 'POST', body: { name } }));
        }}
      >
        <Labeled label="Form name">
          <input className={cn(field, 'w-64')} value={name} onChange={(e) => setName(e.target.value)} required />
        </Labeled>
        <Button type="submit" variant="primary">
          Create form
        </Button>
      </form>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {forms === null ? (
        <p role="status" className="text-ink-500">Loading…</p>
      ) : forms.length === 0 ? (
        <p className="text-ink-500">No forms yet.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {forms.map((f) => {
            const url = `${origin}/f/${f.key}`;
            const embed = `<iframe src="${url}" width="100%" height="520" style="border:0"></iframe>`;
            return (
              <li key={f.id} className="flex flex-col gap-2 rounded-md border border-line p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">
                    {f.name} <span className="text-sm font-normal text-ink-500">· {f.submissions} submission{f.submissions === 1 ? '' : 's'}</span>
                  </p>
                  <span className="flex gap-2">
                    <StatusChip tone={f.is_active ? 'success' : 'neutral'}>{f.is_active ? 'Live' : 'Off'}</StatusChip>
                    <Button size="sm" onClick={() => void act(() => api(`/lead-forms/${f.id}`, { method: 'PUT', body: { is_active: !f.is_active } }))}>
                      {f.is_active ? 'Turn off' : 'Turn on'}
                    </Button>
                    <Button size="sm" onClick={async () => (await confirmAction(`Delete the form “${f.name}”? Its link stops working.`)) && void act(() => api(`/lead-forms/${f.id}`, { method: 'DELETE' }))}>
                      Delete
                    </Button>
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input readOnly aria-label="Form link" value={url} className={cn(field, 'min-w-0 flex-1 text-sm')} onFocus={(e) => e.target.select()} />
                  <Button size="sm" onClick={() => void navigator.clipboard?.writeText(url)}>
                    Copy link
                  </Button>
                  <a className="inline-flex h-8 items-center rounded-md border border-line px-3 text-sm font-medium hover:bg-surface-subtle" href={url} target="_blank" rel="noreferrer">
                    Open
                  </a>
                  <Button size="sm" onClick={() => void navigator.clipboard?.writeText(embed)}>
                    Copy website code
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

interface PersonCounters {
  owner_id: string;
  name: string | null;
  incoming: number;
  current: number;
  overdue: number;
  idle: number;
}

/** Each person's counters side by side, for roles that read everyone's leads (CRM-32). Each number opens that person's list for that chip. */
function TeamCounters({ version, query, onPick }: { version: unknown; query: string; onPick: (personId: string, counter: Counter) => void }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<PersonCounters[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!open) return;
    api<{ people: PersonCounters[] }>(`/leads/counters?${query}`)
      .then((d) => {
        setRows(d.people);
        setError(null);
      })
      .catch(setError);
  }, [open, version, query]);
  const cols: { id: Counter & keyof PersonCounters; label: string }[] = [
    { id: 'incoming', label: 'Incoming' },
    { id: 'current', label: 'Planned' },
    { id: 'overdue', label: 'Overdue' },
    { id: 'idle', label: 'No to-do' },
  ];
  return (
    <details className="text-sm" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer text-ink-500">Everyone&apos;s counters</summary>
      {error ? (
        <p role="alert" className="text-danger-text">
          Could not load the counters. They load again when you reopen this.
        </p>
      ) : rows === null ? (
        <p role="status" className="text-ink-500">
          Loading…
        </p>
      ) : rows.length === 0 ? (
        <p className="text-ink-500">Nobody has anything waiting.</p>
      ) : (
        <table className="mt-1 text-left">
          <thead>
            <tr className="text-ink-500">
              <th className="pr-4 font-medium">Person</th>
              {cols.map((c) => (
                <th key={c.id} className="pr-4 font-medium">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.owner_id}>
                <td className="pr-4">{p.name ?? 'Someone'}</td>
                {cols.map((c) => (
                  <td key={c.id} className="pr-4 tabular-nums">
                    {p[c.id] > 0 ? (
                      <button type="button" className="text-primary hover:underline" onClick={() => onPick(p.owner_id, c.id)}>
                        {p[c.id]}
                      </button>
                    ) : (
                      '0'
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}
