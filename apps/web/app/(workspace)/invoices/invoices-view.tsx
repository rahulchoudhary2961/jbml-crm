'use client';

import { can, hasRight, useAccess } from '@/lib/access';
import { ProductPicker } from '@/components/crm/ProductPicker';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Boxes } from '@/components/crm/Boxes';
import { CustomFieldInputs, useCustomFieldNodes } from '@/components/crm/CustomFieldInputs';
import { CustomFilters } from '@/components/crm/CustomFilters';
import { ExportMenu } from '@/components/crm/ExportMenu';
import { LayoutFields } from '@/components/crm/LayoutFields';
import { Button, KpiTile, Labeled, Modal, StatusChip, Tabs, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { useCompanyLayout } from '@/lib/company-layout';
import { downloadExport, waNumber, type ExportFormat } from '@/lib/csv';
import { formatCustomValue, recordNamesFor, SORTABLE_TYPES, useCustomFields } from '@/lib/custom-fields';
import { formatDay, parseRupees, rupees, type Pipeline, type Stage } from '@/lib/deals';
import { useFormLayout } from '@/lib/form-layouts';
import { formatCompactINR, plural } from '@/lib/format';
import { GST_SLABS, PAYMENT_METHODS, SEMANTIC_TONE, STATUS_LABEL, STATUS_TONE, shareText, upiLink, type DocumentStage, type Invoice, type InvoiceSummary } from '@/lib/invoices';
import { stageTone } from '@/components/crm/StageColor';
import { MoveSelect } from '@/components/crm/MoveSelect';
import { NewDealDialog, type QuoteStart } from '../deals/new-deal';
import { NewDocumentDialog, type DocumentStart } from './new-document';
import { InvoiceBoard, InvoiceDeadlines, confirmCancelStage } from './invoice-views';
import { activePeople, personById, type Person } from '@/lib/tasks';
import { RecordTimeline } from '@/components/crm/RecordTimeline';
import { createCarried, loadCarried } from '@/components/crm/CarriedFields';
import { ImportDocuments } from '@/components/crm/ImportDocuments';
import { RestartProgress, RestartRules } from '@/components/crm/RestartRules';
import { BulkObserversDialog, Observers } from '@/components/crm/Observers';
import { DocumentsPanel } from '@/components/crm/DocumentsPanel';
import { AutomationPanel } from '@/components/crm/AutomationPanel';
import { WorkflowPanel } from '@/components/crm/WorkflowPanel';
import { Activities } from '@/components/crm/Activities';
import { SavedViewsBar, shownColumns, type ColumnSpec, type SavedView } from '@/components/crm/SavedViews';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { BillChoice } from '@/components/crm/BillChoice';
import { SellerSelect } from '@/components/crm/SellerSelect';
import { sellerName, useOwnCompanies } from '@/lib/own-companies';
import { ContactSelect } from '@/components/crm/ContactSelect';
import { InlineCell, customInline } from '@/components/crm/InlineCell';

interface Product {
  id: string;
  name: string;
  price_in_paise: number;
  gst_rate: string;
  hsn_sac_code: string | null;
  unit: string | null;
}
type Tab = 'invoice' | 'quote';
/** The list, the board by stage, and the deadline view (saved views call it "activities"). */
type Layout = 'list' | 'board' | 'activities';
const LAYOUT_LABEL: Record<Layout, string> = { list: 'List', board: 'Board', activities: 'Deadlines' };

/** What each list can show besides the number, which is always first (CRM-34), and what it starts with. */
const COLUMNS: Record<Tab, ColumnSpec[]> = {
  quote: [
    { id: 'client', label: 'Customer' },
    { id: 'date', label: 'Date' },
    { id: 'valid_until', label: 'Valid until' },
    { id: 'total', label: 'Amount' },
    { id: 'status', label: 'Stage' },
    { id: 'owner', label: 'Owner' },
    { id: 'created', label: 'Created' },
  ],
  invoice: [
    { id: 'client', label: 'Customer' },
    { id: 'date', label: 'Date' },
    { id: 'due', label: 'Due' },
    { id: 'total', label: 'Amount' },
    { id: 'status', label: 'Stage' },
    { id: 'payment', label: 'Payment' },
    { id: 'owner', label: 'Owner' },
    { id: 'created', label: 'Created' },
  ],
};
const USUAL: Record<Tab, string[]> = { quote: ['client', 'date', 'total', 'status', 'owner'], invoice: ['client', 'date', 'due', 'total', 'status', 'owner'] };
/** The sort a column's heading asks the server for, where it is not the column's own name. */
const SORT_OF: Record<string, string> = { client: 'customer', valid_until: 'due' };
const CUSTOM_CODE = /^cf_[0-9a-f]{10}$/;

const PAGE = 50;
interface InvoicePage {
  /** The kind these rows are of: after a change of tab the old kind's rows must not show under the new headings. */
  kind: Tab;
  invoices: InvoiceSummary[];
  total: number;
  /** Documents of this kind before any filter, so "none yet" is told apart from "none match". */
  all_count: number;
  /** The money figures over the invoices that match every filter but the stage (invoices only). */
  stats: { outstanding: number; outstanding_count: number; overdue: number; overdue_count: number; paid_month: number; paid_month_count: number; billed: number; billed_count: number } | null;
}

/** A column heading that sorts the list by it; click again to reverse. */
function SortHead({ id, label, sort, dir, onSort, right }: { id: string; label: string; sort: string; dir: 'asc' | 'desc'; onSort: (id: string) => void; right?: boolean }) {
  return (
    <th className={cn('p-3', right ? 'text-right' : 'text-left')} aria-sort={sort === id ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="font-medium hover:text-ink" onClick={() => onSort(id)}>
        {label}
        {sort === id && <span aria-hidden> {dir === 'asc' ? '▲' : '▼'}</span>}
      </button>
    </th>
  );
}

/** GST quotes and invoices (CRM-09, CRM-11): filtered, sorted and paged by the server, so the lists stay correct with any number of documents (CRM-34). */
export function InvoicesView() {
  const access = useAccess();
  const router = useRouter();
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>(params.get('new') === 'quote' ? 'quote' : 'invoice');
  const [data, setData] = useState<InvoicePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(params.get('open'));
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('any');
  const [owner, setOwner] = useState('any');
  /** Which of our companies issued it: any, main, or one's id (CRM-11). */
  const [seller, setSeller] = useState('any');
  const { data: sellers } = useOwnCompanies();
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [columnsOf, setColumnsOf] = useState(USUAL);
  const [names, setNames] = useState<Record<string, string>>({});
  const [sort, setSort] = useState('date');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(0);
  const [layout, setLayout] = useState<Layout>('list');
  const companyLayout = useCompanyLayout('default_invoice_view', 'list', setLayout);
  const [stages, setStages] = useState<DocumentStage[]>([]);
  const [team, setTeam] = useState<Person[]>([]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [watchFor, setWatchFor] = useState(false);
  const [bulk, setBulk] = useState<'assign' | 'delete' | null>(null);
  const [bulkOwner, setBulkOwner] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [todayIST] = useState(() => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10));
  const created = useRef(false);
  /** The new quote or invoice being written, not saved yet (CRM-39). */
  const [draft, setDraft] = useState<DocumentStart | null>(null);
  const fields = useCustomFields(tab);
  // The editor arranges its fields by this; asked for here, it is known before a document opens.
  useFormLayout(tab);

  /** The filters every request carries; the server does the filtering, sorting and paging. */
  const filterQs = useMemo(() => {
    const qs = new URLSearchParams({ type: tab });
    if (query.trim()) qs.set('search', query.trim());
    // "Not paid" and "Overdue" are filters; anything else is one of this company's stages (a saved view may still hold a plain status, which is a stage's code too).
    if (status === 'unpaid' || status === 'overdue') qs.set('status', status);
    else if (status !== 'any' && (stages.length === 0 || stages.some((s) => s.code === status || s.id === status))) qs.set('stage', status);
    if (owner !== 'any') qs.set('owner', owner);
    // A saved view may name a company deleted since.
    if (seller === 'main' || (seller !== 'any' && (!sellers || sellers.companies.some((c) => c.id === seller)))) qs.set('seller', seller);
    // A saved view may name a custom field that was deleted since: it neither filters nor sorts.
    for (const [code, v] of Object.entries(custom)) if (!fields || fields.some((f) => f.code === code)) qs.set(code, v);
    const sortGone = CUSTOM_CODE.test(sort) && !fields?.some((f) => f.code === sort && SORTABLE_TYPES.includes(f.type));
    if (!sortGone && !(sort === 'date' && dir === 'desc')) {
      qs.set('sort', sort);
      qs.set('dir', dir);
    }
    return qs.toString();
  }, [tab, query, status, owner, seller, sellers, custom, fields, sort, dir, stages]);
  /** The same filters without a sort, for the board and the deadline view, which order their own columns. */
  const viewQs = useMemo(() => {
    const qs = new URLSearchParams(filterQs);
    qs.delete('sort');
    qs.delete('dir');
    return qs.toString();
  }, [filterQs]);

  const asked = useRef(0);
  const load = useCallback(async () => {
    // Only the newest question's answer counts: a slow older one must not replace it.
    const mine = ++asked.current;
    try {
      const answer = await api<Omit<InvoicePage, 'kind'>>(`/invoices/list?${filterQs}&take=${PAGE}&skip=${page * PAGE}`);
      if (mine !== asked.current) return;
      setData({ ...answer, kind: tab });
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(err);
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, [filterQs, page, tab]);
  /** Loads what the list shows now. An editor that is closing still holds the list as it was when it opened. */
  const newest = useRef(load);
  useEffect(() => {
    newest.current = load;
  }, [load]);
  const reload = () => void newest.current();
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  useEffect(() => {
    // This kind of document's stages, for the filter and the editor.
    api<{ stages: DocumentStage[] }>(`/document-stages?kind=${tab}`).then((d) => setStages(d.stages)).catch(() => {});
  }, [tab, data]);
  const loadTeam = useCallback(() => void api<{ people: Person[] }>('/people').then((d) => setTeam(d.people)).catch(() => {}), []);
  useEffect(() => loadTeam(), [loadTeam]);
  useEffect(() => {
    // A different filter, page or kind is a different set of documents: "all matching" no longer means what it did.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAllMatching(false);
  }, [filterQs, page]);

  /** Shows the other kind of document. Its stages and custom fields are its own, so those filters start again. */
  const switchTab = useCallback(
    (t: Tab) => {
      if (t === tab) return;
      setTab(t);
      setStatus('any');
      setCustom({});
      setSort('date');
      setDir('desc');
      setPage(0);
      setTicked(new Set());
      setError(null);
    },
    [tab],
  );

  // Arriving from a contact, company or deal with ?new=invoice&contact=… opens the form with that customer; nothing is stored until Save.
  useEffect(() => {
    const kind = params.get('new');
    if (created.current || (kind !== 'quote' && kind !== 'invoice')) return;
    created.current = true;
    // The address is what asked for the form; it is cleared so that a reload does not ask again.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraft({ kind, contact_id: params.get('contact') ?? undefined, deal_id: params.get('deal') ?? undefined, company_id: params.get('company') ?? undefined });
    router.replace('/invoices');
  }, [params, router]);

  const showing = data?.kind === tab ? data : null;
  const rows = useMemo(() => showing?.invoices ?? [], [showing]);
  const total = showing?.total ?? 0;
  const stats = showing?.stats ?? null;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const safePage = Math.min(page, pages - 1);
  const ids = rows.map((r) => r.id);
  const pageTicked = ids.filter((id) => ticked.has(id));
  const bulkCount = allMatching ? total : pageTicked.length;
  const filtersOn = !!query.trim() || status !== 'any' || owner !== 'any' || seller !== 'any' || Object.keys(custom).length > 0;
  const allColumns: ColumnSpec[] = [...COLUMNS[tab], ...(sellers?.companies.length ? [{ id: 'seller', label: 'My company' }] : []), ...(fields ?? []).map((f) => ({ id: f.code, label: f.label }))];
  const columns = columnsOf[tab];
  const shown = shownColumns(columns, allColumns);
  const linked = (fields ?? []).filter((f) => f.type === 'record' && columns.includes(f.code));
  const linkedKey = linked.map((f) => f.code).join();
  useEffect(() => {
    // The names behind the links to records that the list shows.
    if (!linkedKey || !fields) return;
    let live = true;
    void recordNamesFor(fields.filter((f) => linkedKey.split(',').includes(f.code)), rows).then((n) => live && setNames(n));
    return () => {
      live = false;
    };
  }, [linkedKey, fields, rows]);
  const ownerName = (id: string | null | undefined) => (id ? (personById(team, id)?.name ?? '—') : '—');
  const canEditList = can(access, tab === 'quote' ? 'quote' : 'invoice', 'edit');
  /** Inline edit (CRM-34): the due date through the invoice's own update; the owner through the same check as handing many over. */
  const patchRow = (id: string, part: Partial<InvoiceSummary>) => setData((d) => (d ? { ...d, invoices: d.invoices.map((x) => (x.id === id ? { ...x, ...part } : x)) } : d));
  const saveDue = async (id: string, due: string | number | null) => {
    await api(`/invoices/${id}`, { method: 'PUT', body: { due_date: due } });
    patchRow(id, { due_date: (due as string) ?? null });
  };
  const saveCustom = async (id: string, code: string, value: unknown) => {
    const saved = await api<Invoice>(`/invoices/${id}`, { method: 'PUT', body: { custom: { [code]: value } } });
    patchRow(id, { custom: saved.custom });
  };
  const handOver = async (id: string, owner: string | number | null) => {
    const r = await api<{ updated: number }>('/invoices/bulk', { method: 'POST', body: { ids: [id], action: 'assign', owner_id: owner } });
    if (r.updated === 0) throw new Error('Your role does not let you hand this over');
    patchRow(id, { owner_id: (owner as string) ?? null });
  };

  const sortBy = (key: string) => {
    if (sort === key) setDir(dir === 'asc' ? 'desc' : 'asc');
    else {
      setSort(key);
      setDir(['date', 'total', 'created', 'due'].includes(key) ? 'desc' : 'asc');
    }
    setPage(0);
  };
  const resetFilters = () => {
    setQuery('');
    setStatus('any');
    setOwner('any');
    setSeller('any');
    setCustom({});
    setPage(0);
  };
  const applyView = (v: SavedView | null) => {
    const f = v?.filters ?? {};
    setQuery(f.search ?? '');
    setStatus(f.status ?? 'any');
    setOwner(f.owner ?? 'any');
    setSeller(f.seller ?? 'any');
    setCustom(Object.fromEntries(Object.entries(f).filter(([k, val]) => CUSTOM_CODE.test(k) && val)));
    // A view saved before this list had columns to choose holds none: it opens with the usual ones.
    setColumnsOf((c) => ({ ...c, [tab]: v?.columns.length ? v.columns : USUAL[tab] }));
    if (v?.layout) companyLayout.chosen();
    setLayout(v?.layout === 'board' || v?.layout === 'activities' ? v.layout : v ? 'list' : companyLayout.initial());
    setSort(f.sort || 'date');
    setDir(f.dir === 'asc' ? 'asc' : f.sort && f.dir !== 'desc' ? 'asc' : 'desc');
    setPage(0);
    setTicked(new Set());
  };

  const runBulk = async () => {
    if (!bulk) return;
    const which = allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: pageTicked };
    setBulkBusy(true);
    try {
      const r = await api<{ updated: number; skipped: { id: string }[] }>('/invoices/bulk', {
        method: 'POST',
        body: bulk === 'assign' ? { ...which, action: 'assign', owner_id: bulkOwner || null } : { ...which, action: 'delete' },
      });
      setNotice({
        ok: r.skipped.length === 0,
        text: `${r.updated} ${bulk === 'delete' ? 'deleted' : 'handed over'}.${r.skipped.length ? ` ${r.skipped.length} left as they were${bulk === 'delete' && tab === 'invoice' ? ' (an invoice is cancelled, not deleted)' : ''}.` : ''}`,
      });
      setTicked(new Set());
      setAllMatching(false);
      setBulk(null);
      setBulkOwner('');
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not update them' });
    } finally {
      setBulkBusy(false);
    }
  };

  const exportList = async (format: ExportFormat) => {
    // The server makes the file: this list's filters, only what you may see.
    try {
      const note = await downloadExport(tab === 'quote' ? 'quotes' : 'invoices', filterQs, format);
      if (note) setNotice({ ok: true, text: note });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not export' });
    }
  };

  const isOverdue = (i: InvoiceSummary) => i.invoice_type === 'invoice' && i.payment_status !== 'paid' && i.status !== 'cancelled' && !!i.due_date && i.due_date < todayIST;
  /** Amounts and numbers stand on the right, heading and cell alike. */
  const onRight = (id: string) => id === 'total' || ['money', 'number'].includes(fields?.find((f) => f.code === id)?.type ?? '');
  const heading = (c: ColumnSpec) => {
    const f = fields?.find((x) => x.code === c.id);
    if (f && !SORTABLE_TYPES.includes(f.type)) return <th key={c.id} className="p-3 text-left font-medium">{c.label}</th>;
    return <SortHead key={c.id} id={SORT_OF[c.id] ?? c.id} label={c.label} sort={sort} dir={dir} onSort={sortBy} right={onRight(c.id)} />;
  };
  /** One cell of the list, by its column. */
  const cell = (id: string, i: InvoiceSummary): ReactNode => {
    const editable = !!i.can_edit && canEditList;
    const overdue = isOverdue(i);
    switch (id) {
      case 'client':
        return <td key={id} className="p-3 text-ink-700">{i.bill_to_name ?? '—'}</td>;
      case 'date':
        return <td key={id} className="whitespace-nowrap p-3 text-ink-700">{formatDay(i.invoice_date)}</td>;
      case 'due':
      case 'valid_until':
        return (
          <td key={id} className={cn('whitespace-nowrap p-3', overdue ? 'font-medium text-danger-text' : 'text-ink-700')}>
            <InlineCell label={id === 'due' ? 'Due date' : 'Valid until'} kind="date" display={formatDay(i.due_date)} raw={i.due_date} canEdit={editable} onSave={(v) => saveDue(i.id, v)} />
          </td>
        );
      case 'total':
        return <td key={id} className="whitespace-nowrap p-3 text-right font-medium">{rupees(i.total_in_paise)}</td>;
      case 'status':
        return (
          <td key={id} className="p-3">
            <span className="flex flex-wrap gap-1">
              <StatusChip tone={overdue ? 'danger' : stageTone(i.stage_color, i.stage_semantic ? SEMANTIC_TONE[i.stage_semantic] : STATUS_TONE[i.status] ?? 'neutral')}>{overdue ? 'Overdue' : i.stage_name ?? STATUS_LABEL[i.status] ?? i.status}</StatusChip>
              {i.invoice_type === 'invoice' && i.payment_status === 'partial' && <StatusChip tone="warning">Part paid</StatusChip>}
            </span>
          </td>
        );
      case 'payment':
        return (
          <td key={id} className="whitespace-nowrap p-3 text-ink-700">
            {i.status === 'cancelled' ? '—' : i.payment_status === 'paid' ? 'Paid' : i.payment_status === 'partial' ? `Part paid, ${rupees(i.total_in_paise - i.paid_amount_in_paise)} due` : 'Not paid'}
          </td>
        );
      case 'owner':
        return (
          <td key={id} className="whitespace-nowrap p-3 text-ink-700">
            <InlineCell label="Owner" kind="select" options={activePeople(team).map((p) => ({ value: p.id, label: p.name }))} display={ownerName(i.owner_id)} raw={i.owner_id} canEdit={editable} onSave={(v) => handOver(i.id, v)} />
          </td>
        );
      case 'seller':
        return <td key={id} className="p-3 text-ink-700">{sellerName(sellers, i.own_company_id)}</td>;
      case 'created':
        return <td key={id} className="whitespace-nowrap p-3 text-ink-700">{formatDay(new Date(new Date(i.created_at).getTime() + 330 * 60000).toISOString().slice(0, 10))}</td>;
      default: {
        const f = fields?.find((x) => x.code === id);
        if (!f) return <td key={id} className="p-3" />;
        const text = formatCustomValue(f, i.custom?.[id], { people: team, names }) || '—';
        const inline = customInline(f, i.custom?.[id]);
        return (
          <td key={id} className={cn('max-w-64 p-3 text-ink-700', onRight(id) && 'text-right')}>
            {inline ? <InlineCell display={text} raw={inline.raw} kind={inline.kind} options={inline.options} canEdit={editable} label={`${f.label} of ${i.invoice_number}`} onSave={(v) => saveCustom(i.id, id, inline.send(v))} /> : text}
          </td>
        );
      }
    }
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Quotes &amp; invoices</h1>
          <p className="text-base text-ink-500">GST quotes and invoices with WhatsApp, email and UPI payment links</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(access, tab === 'quote' ? 'quote' : 'invoice', 'export') && <ExportMenu onExport={exportList} disabled={total === 0} />}
          <ImportDocuments key={`import-${tab}`} kind={tab} onAdded={(text) => { setNotice({ ok: true, text }); void reload(); }} />
          {can(access, 'quote', 'add') && <Button onClick={() => setDraft({ kind: 'quote' })}>New quote</Button>}
          {can(access, 'invoice', 'add') && <Button variant="primary" onClick={() => setDraft({ kind: 'invoice' })}>New invoice</Button>}
        </div>
      </div>

      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={cn('flex justify-between rounded-lg border p-3 text-base', notice.ok ? 'border-success-line bg-success-subtle' : 'border-danger-line bg-danger-faint text-danger-strong')}>
          {notice.text}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="px-2">×</button>
        </p>
      )}

      {tab === 'invoice' && stats && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile label="Outstanding" value={formatCompactINR(stats.outstanding / 100)} delta={plural(stats.outstanding_count, 'invoice')} />
          <KpiTile label="Overdue" value={formatCompactINR(stats.overdue / 100)} delta={plural(stats.overdue_count, 'invoice')} sentiment={stats.overdue_count ? 'negative' : 'neutral'} />
          <KpiTile label="Paid this month" value={formatCompactINR(stats.paid_month / 100)} delta={plural(stats.paid_month_count, 'invoice')} />
          <KpiTile label="Total billed" value={formatCompactINR(stats.billed / 100)} delta={plural(stats.billed_count, 'invoice')} />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs tabs={[{ id: 'invoice', label: 'Invoices' }, { id: 'quote', label: 'Quotes' }]} value={tab} onChange={(t) => switchTab(t as Tab)} label="Document type" idPrefix="inv" />
        <div className="flex flex-wrap items-center gap-2">
          <SavedViewsBar
            key={tab}
            entity={tab === 'quote' ? 'quotes' : 'invoices'}
            current={{ filters: { search: query, status, owner, seller, sort: sort === 'date' && dir === 'desc' ? '' : sort, dir: sort === 'date' && dir === 'desc' ? '' : dir, ...custom }, columns, layout }}
            columns={allColumns}
            defaultColumns={USUAL[tab]}
            onApply={applyView}
            onColumns={(c) => setColumnsOf((all) => ({ ...all, [tab]: c }))}
          />
          <div role="group" aria-label="Layout" className="flex">
            {(['list', 'board', 'activities'] as const).map((l, i, all) => (
              <button
                key={l}
                type="button"
                aria-pressed={layout === l}
                onClick={() => { companyLayout.chosen(); setLayout(l); setTicked(new Set()); }}
                className={cn('h-9 border border-line px-3 text-sm font-medium', i === 0 ? 'rounded-l' : i === all.length - 1 ? '-ml-px rounded-r' : '-ml-px', layout === l ? 'bg-ink text-white' : 'bg-surface hover:bg-surface-subtle')}
              >
                {LAYOUT_LABEL[l]}
              </button>
            ))}
          </div>
          <input type="search" aria-label="Search" placeholder="Search number or customer" className={cn(fieldBase, 'w-64')} value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
          <select aria-label="Stage" className={cn(fieldBase, 'w-44')} value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }}>
            <option value="any">Stage: any</option>
            {tab === 'invoice' && <option value="unpaid">Not paid</option>}
            {tab === 'invoice' && <option value="overdue">Overdue</option>}
            {stages.map((s) => <option key={s.id} value={s.code}>{s.name}</option>)}
          </select>
          <select aria-label="Owner" className={cn(fieldBase, 'w-44')} value={owner} onChange={(e) => { setOwner(e.target.value); setPage(0); }}>
            <option value="any">Owner: anyone</option>
            <option value="none">No owner</option>
            {activePeople(team).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {!!sellers?.companies.length && (
            <select aria-label="My company" className={cn(fieldBase, 'w-44')} value={seller} onChange={(e) => { setSeller(e.target.value); setPage(0); }}>
              <option value="any">My company: any</option>
              <option value="main">{sellers.main.name}</option>
              {sellers.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
        </div>
      </div>

      <CustomFilters key={`custom-${tab}`} fields={fields ?? []} value={custom} onChange={(c) => { setCustom(c); setPage(0); }} />

      <RestartProgress key={`restart-${tab}`} entity={tab} />
      {pageTicked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-ink p-2 text-sm text-white">
          <span className="px-2">{allMatching ? `All ${total.toLocaleString('en-IN')} matching selected` : `${pageTicked.length} selected`}</span>
          {!allMatching && total > pageTicked.length && pageTicked.length === rows.length && (
            <Button size="sm" onClick={() => setAllMatching(true)}>Select all {total.toLocaleString('en-IN')} matching</Button>
          )}
          <Button size="sm" onClick={() => { setBulk('assign'); setBulkOwner(''); }}>Hand over to…</Button>
          {tab === 'invoice' && <Button size="sm" onClick={() => setWatchFor(true)}>Observers…</Button>}
          {canEditList && <RestartRules entity={tab} count={bulkCount} {...(allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: pageTicked })} onStarted={() => { setTicked(new Set()); setAllMatching(false); }} />}
          {tab === 'quote' && <Button size="sm" onClick={() => setBulk('delete')}>Delete</Button>}
          <Button size="sm" onClick={() => { setTicked(new Set()); setAllMatching(false); }}>Clear selection</Button>
          {bulk && (
            <span className="flex flex-wrap items-center gap-2 rounded-md bg-surface p-1 text-ink">
              {bulk === 'assign' && (
                <select aria-label="Hand over to" className={cn(fieldBase, 'h-8')} value={bulkOwner} onChange={(e) => setBulkOwner(e.target.value)}>
                  <option value="">Nobody (no owner)</option>
                  {activePeople(team).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              )}
              {bulk === 'delete' && <span className="px-1 text-danger-text">Delete {bulkCount.toLocaleString('en-IN')}? They move to the recycle bin for 30 days.</span>}
              <Button size="sm" variant={bulk === 'delete' ? 'danger' : 'primary'} loading={bulkBusy} onClick={() => void runBulk()}>{bulk === 'delete' ? 'Delete' : 'Apply'}</Button>
              <Button size="sm" onClick={() => setBulk(null)}>Cancel</Button>
            </span>
          )}
        </div>
      )}

      {watchFor && (
        <BulkObserversDialog
          path="/invoices/bulk"
          target={allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: pageTicked }}
          count={bulkCount}
          nouns={['invoice', 'invoices']}
          people={team}
          onClose={() => setWatchFor(false)}
          onDone={(msg) => {
            setWatchFor(false);
            setTicked(new Set());
            setAllMatching(false);
            setNotice({ ok: true, text: msg });
          }}
        />
      )}
      {loading || (!error && !showing) ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading…</div>
      ) : error ? (
        <ErrorState error={error} what={tab === 'quote' ? 'quotes' : 'invoices'} onRetry={() => { reload(); loadTeam(); }} />
      ) : (showing?.all_count ?? 0) === 0 ? (
        <StateBox title={tab === 'quote' ? 'No quotes yet' : 'No invoices yet'} action={can(access, tab, 'add') ? <Button variant="primary" onClick={() => setDraft({ kind: tab })}>{tab === 'quote' ? 'New quote' : 'New invoice'}</Button> : undefined}>
          Set your GSTIN and state in Settings → Company profile so GST splits correctly.
        </StateBox>
      ) : total === 0 ? (
        <StateBox title="Nothing matches" action={filtersOn ? <Button onClick={resetFilters}>Clear filters</Button> : undefined}>
          Try another search or filter.
        </StateBox>
      ) : layout === 'board' ? (
        <InvoiceBoard kind={tab} people={team} onNew={can(access, tab, 'add') ? () => setDraft({ kind: tab }) : undefined} query={viewQs} version={data} canMove={canEditList} onOpen={setOpenId} onNotice={(ok, text) => setNotice({ ok, text })} onChanged={reload} />
      ) : layout === 'activities' ? (
        <InvoiceDeadlines kind={tab} query={viewQs} version={data} onOpen={setOpenId} onNotice={(ok, text) => setNotice({ ok, text })} />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <thead className="bg-surface-subtle text-ink-500">
                <tr>
                  <th className="w-8 p-3">
                    <input type="checkbox" aria-label="Select all on this page" checked={rows.length > 0 && pageTicked.length === rows.length} onChange={(e) => setTicked(e.target.checked ? new Set(ids) : new Set())} />
                  </th>
                  <SortHead id="number" label="Number" sort={sort} dir={dir} onSort={sortBy} />
                  {shown.map(heading)}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((i) => (
                    <tr key={i.id} className={cn('hover:bg-surface-subtle', openId === i.id && 'bg-surface-subtle')}>
                      <td className="p-3"><input type="checkbox" aria-label={`Select ${i.invoice_number}`} checked={ticked.has(i.id)} onChange={(e) => setTicked((s) => { const n = new Set(s); if (e.target.checked) n.add(i.id); else n.delete(i.id); return n; })} /></td>
                      <td className="p-3"><button type="button" className="font-medium text-ink hover:underline" onClick={() => setOpenId(i.id)}>{i.invoice_number}</button></td>
                      {shown.map((c) => cell(c.id, i))}
                    </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-between text-sm">
              <p className="text-ink-500">{safePage * PAGE + 1}–{Math.min((safePage + 1) * PAGE, total)} of {total.toLocaleString('en-IN')}</p>
              <div className="flex gap-2">
                <Button size="sm" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>Previous</Button>
                <Button size="sm" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)}>Next</Button>
              </div>
            </div>
          )}
        </>
      )}

      {draft && (
        <NewDocumentDialog
          start={draft}
          onClose={() => setDraft(null)}
          onCreated={(inv) => {
            setDraft(null);
            switchTab(inv.invoice_type);
            setOpenId(inv.id);
            setNotice({ ok: true, text: `${inv.invoice_type === 'quote' ? 'Quote' : 'Invoice'} ${inv.invoice_number} saved.` });
            void load();
          }}
        />
      )}
      {openId && (
        <InvoiceEditor
          key={openId}
          id={openId}
          onClose={() => setOpenId(null)}
          onChanged={(msg, newId) => {
            if (msg) setNotice({ ok: true, text: msg });
            if (newId) {
              switchTab('invoice');
              setOpenId(newId);
            }
            reload();
          }}
        />
      )}
    </div>
  );
}

/** The fields around the items that are saved one by one, when the person leaves them. */
type TextKey = 'invoice_date' | 'due_date' | 'notes' | 'terms_conditions';

/**
 * The editor's fields around the items (ADM-13). With a form layout, all of them in its sections, above the items. Without one, the
 * built-in arrangement: the customer and dates above the items ("top"), custom fields, notes and terms below them ("bottom").
 * What was typed lives in the editor, so it stays when a layout loads or changes.
 */
function DocumentFields({
  inv,
  locked,
  states,
  part,
  text,
  onText,
  onLeave,
  onSave,
  custom,
  onCustom,
  saveCustom,
}: {
  inv: Invoice;
  locked: boolean;
  states: Record<string, string>;
  part: 'all' | 'top' | 'bottom';
  text: (key: TextKey) => string;
  onText: (key: TextKey, value: string) => void;
  onLeave: (key: TextKey) => void;
  onSave: (body: Record<string, unknown>) => void;
  custom: Record<string, unknown>;
  onCustom: (values: Record<string, unknown>) => void;
  /** Set while custom fields hold something not saved yet. */
  saveCustom: (() => void) | null;
}) {
  const isQuote = inv.invoice_type === 'quote';
  const cust = useCustomFieldNodes(inv.invoice_type, custom, onCustom);
  const day = (key: 'invoice_date' | 'due_date', label: string) => (
    <Labeled label={label}>
      <input type="date" className={fieldClass} disabled={locked} value={text(key)} onChange={(e) => onText(key, e.target.value)} onBlur={() => onLeave(key)} />
    </Labeled>
  );
  const area = (key: 'notes' | 'terms_conditions', label: string) => (
    <Labeled label={label}>
      <textarea className="min-h-12 rounded-md border border-line bg-surface px-3 py-2 text-base" disabled={locked} value={text(key)} onChange={(e) => onText(key, e.target.value)} onBlur={() => onLeave(key)} />
    </Labeled>
  );
  const customer = (
    <div role="group" aria-label="Customer" className="flex flex-col gap-1">
      <span className="text-sm font-medium text-ink-700">Customer</span>
      <ContactSelect disabled={locked} value={inv.contact_id ? { id: inv.contact_id, name: inv.bill_to_name ?? 'Contact' } : null} onChange={(c) => onSave({ contact_id: c?.id ?? null })} />
      <SellerSelect
        disabled={locked}
        value={inv.own_company_id ?? null}
        onChange={async (id) => {
          const kind = isQuote ? 'quote' : 'invoice';
          if (await confirmAction(`This ${kind} gets the next number of the other company, so ${inv.invoice_number} no longer names it, and its GST is worked out again.${inv.status === 'draft' ? '' : ` It is not a draft any more: send the customer the new ${kind}.`}`, { confirmLabel: 'Change company' })) onSave({ own_company_id: id });
        }}
      />
      <BillChoice contactId={inv.contact_id ?? undefined} disabled={locked} value={inv.bill_to_set} onChange={(id) => onSave({ detail_set_id: id })} />
    </div>
  );
  const billed = (
    <div className="text-sm text-ink-500">
      {!inv.contact_id && inv.bill_to_name && <p>Billed to {inv.bill_to_name}</p>}
      {inv.bill_to_gstin && <p>Customer’s GSTIN {inv.bill_to_gstin}</p>}
      {inv.bill_to_address && <p className="whitespace-pre-wrap">{inv.bill_to_address}</p>}
    </div>
  );
  const place = (
    <Labeled label="Place of supply">
      <select className={fieldClass} disabled={locked} value={inv.place_of_supply ?? ''} onChange={(e) => onSave({ place_of_supply: e.target.value || null })}>
        <option value="">Not set</option>
        {Object.entries(states).map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}
      </select>
    </Labeled>
  );
  const date = day('invoice_date', 'Date');
  const last = day('due_date', isQuote ? 'Valid until' : 'Due date');
  const notes = area('notes', 'Notes for the customer');
  const terms = area('terms_conditions', 'Terms');
  const saveButton = saveCustom && (
    <div>
      <Button size="sm" disabled={locked} onClick={saveCustom}>Save custom fields</Button>
    </div>
  );

  if (part === 'top')
    return (
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="md:col-span-2">{customer}</div>
        {place}
        {date}
        {last}
        {billed}
      </div>
    );
  if (part === 'bottom')
    return (
      <>
        <fieldset disabled={locked} className="contents">
          <CustomFieldInputs entity={inv.invoice_type} values={custom} onChange={onCustom} />
          {saveButton}
        </fieldset>
        {notes}
        {terms}
      </>
    );
  return (
    <fieldset disabled={locked} aria-label="Details" className="flex min-w-0 flex-col gap-2">
      <LayoutFields
        entity={inv.invoice_type}
        nodes={{
          contact_id: { node: <div className="flex flex-col gap-1">{customer}{billed}</div>, wide: true },
          place_of_supply: { node: place },
          invoice_date: { node: date },
          due_date: { node: last },
          notes: { node: notes, wide: true },
          terms_conditions: { node: terms, wide: true },
        }}
        customNodes={cust.nodes}
        mustShow={cust.mustShow}
      />
      {saveButton}
    </fieldset>
  );
}

/** Edit lines and details, share, record payments, convert, cancel. */
function InvoiceEditor({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: (msg?: string, newId?: string) => void }) {
  const access = useAccess();
  // Without this right a line is a product at its own price (CRM-09).
  const mayPrice = hasRight(access, 'catalog_crm_price');
  const [inv, setInv] = useState<Invoice | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [stages, setStages] = useState<DocumentStage[]>([]);
  const kind = inv?.invoice_type;
  useEffect(() => {
    if (!kind) return;
    api<{ stages: DocumentStage[] }>(`/document-stages?kind=${kind}`).then((d) => setStages(d.stages)).catch(() => {});
  }, [kind]);
  const [states, setStates] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [browsing, setBrowsing] = useState(false);
  const [line, setLine] = useState({ product_id: '', description: '', quantity: '1', price: '', gst_rate: '18' });
  const [pay, setPay] = useState<{ amount: string; method: string; ref: string; date: string } | null>(null);
  const [origin] = useState(() => (typeof window === 'undefined' ? '' : window.location.origin));
  const router = useRouter();
  /** The form for a deal made from this quote, once what it needs has loaded. */
  const [making, setMaking] = useState<{ quote: QuoteStart; pipelines: Pipeline[]; first: Pipeline & { stages: Stage[] }; people: Person[] } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [docTick, setDocTick] = useState(0);

  const load = useCallback(async () => {
    try {
      setInv(await api<Invoice>(`/invoices/${id}`));
      setLoadError(null);
    } catch (err) {
      setLoadError(err);
    }
  }, [id]);
  useEffect(() => {
    // Loading data from the API when the editor opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    api<{ products: Product[] }>('/products').then((d) => setProducts(d.products)).catch(() => {});
    api<{ states: Record<string, string> }>('/company').then((d) => setStates(d.states)).catch(() => {});
  }, [load]);

  const makeDeal = async () => {
    if (preparing) return;
    setPreparing(true);
    setError('');
    try {
      const [quote, all, team] = await Promise.all([api<QuoteStart>(`/deals/from-quote/${id}`), api<Pipeline[]>('/deals/pipelines'), api<{ people: Person[] }>('/people')]);
      const pipelines = all.filter((p) => (p.access?.add ?? 'all') !== 'none');
      const chosen = pipelines.find((p) => p.is_default) ?? pipelines[0];
      if (!chosen) throw new Error('There is no pipeline where your role may add deals.');
      setMaking({ quote, pipelines, first: await api<Pipeline & { stages: Stage[] }>(`/deals/pipelines/${chosen.id}`), people: team.people });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the deal form');
    } finally {
      setPreparing(false);
    }
  };
  /** Before the invoice is made: the quote's custom fields that invoices lack can be made too (ADM-13). */
  const offerFields = async (quoteId: string) => {
    const source = { from: 'quote', id: quoteId, to: 'invoice' } as const;
    const { unmatched } = await loadCarried(source);
    if (!unmatched.length || !hasRight(access, 'fields')) return;
    if (await confirmAction(`Invoices have no field for ${unmatched.join(', ')}. Create ${unmatched.length === 1 ? 'it' : 'them'} so the values come along?`, { confirmLabel: 'Create and continue', cancelLabel: 'Continue without' })) await createCarried(source);
  };

  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const acting = useRef(false);
  /** Makes one change after the ones before it, and says whether it worked, so that a refused one keeps what was typed. */
  const inTurn = (fn: () => Promise<unknown>, msg?: string): Promise<boolean> => {
    // Cleared when asked, not when its turn comes: that would wipe the reason the change before it was refused.
    setError('');
    const p = queue.current.then(async () => {
      try {
        const r = await fn();
        if (r && typeof r === 'object' && 'line_items' in r) setInv(r as Invoice);
        else await load();
        onChanged(msg);
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Something went wrong');
        return false;
      }
    });
    queue.current = p;
    return p;
  };
  const run = async (fn: () => Promise<unknown>, msg?: string): Promise<boolean> => {
    // One button at a time: a double click must not add a line or a payment twice. A field that is still saving is waited for.
    if (acting.current) return false;
    acting.current = true;
    try {
      return await inTurn(fn, msg);
    } finally {
      acting.current = false;
    }
  };

  // What is typed and not saved yet; every other field shows what the server has.
  const [typed, setTyped] = useState<Partial<Record<TextKey, string>>>({});
  const [typedCustom, setTypedCustom] = useState<Record<string, unknown>>({});
  const leave = (key: TextKey) => {
    const value = typed[key];
    if (value === undefined || !inv) return;
    const forget = () => setTyped((t) => (t[key] === value ? Object.fromEntries(Object.entries(t).filter(([k]) => k !== key)) : t));
    // A quote or an invoice always has a date: an emptied one goes back to the saved one.
    if ((value.trim() || null) === (inv[key] ?? null) || (key === 'invoice_date' && !value)) return forget();
    void inTurn(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { [key]: value.trim() || null } })).then((ok) => ok && forget());
  };
  const hasLayout = !!useFormLayout(kind ?? 'invoice')?.layout;
  const leaveAll = useRef(() => {});
  useEffect(() => {
    leaveAll.current = () => (Object.keys(typed) as TextKey[]).forEach(leave);
  });
  useEffect(() => {
    // Another layout draws the fields anew, so the one being typed in is left without a word: it is saved here.
    leaveAll.current();
  }, [hasLayout]);

  if (!inv) return <Modal title={loadError ? 'Could not open it' : 'Loading…'} onClose={onClose} wide>{loadError ? <ErrorState error={loadError} what="quote or invoice" onRetry={() => void load()} /> : <p role="status">Loading…</p>}</Modal>;

  const isQuote = inv.invoice_type === 'quote';
  const mayEdit = can(access, isQuote ? 'quote' : 'invoice', 'edit');
  const locked = !mayEdit || inv.status === 'cancelled' || (!isQuote && inv.paid_amount_in_paise > 0);
  const due = inv.total_in_paise - inv.paid_amount_in_paise;
  const printUrl = `${origin}/print/invoice/${inv.id}`;
  const text = shareText(inv, printUrl);
  const wa = waNumber(inv.bill_to_phone);
  const upi = upiLink(inv);
  const moveTo = async (stage_id: string) => {
    if (!(await confirmCancelStage(inv.invoice_type, stages.find((s) => s.id === stage_id)))) return;
    void run(() => api(`/invoices/${inv.id}/stage`, { method: 'PUT', body: { stage_id } }), 'Stage changed.');
  };
  const markSent = () => {
    if (inv.status === 'draft' && mayEdit) void run(() => api(`/invoices/${inv.id}/status`, { method: 'PUT', body: { status: 'sent' } }));
  };
  const customNow: Record<string, unknown> = { ...inv.custom, ...(locked ? {} : typedCustom) };
  const saveCustom = () => {
    const sent = typedCustom;
    void run(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { custom: sent } }), 'Custom fields saved.').then(
      (ok) => ok && setTypedCustom((now) => Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== sent[k]))),
    );
  };
  const fieldsAround = (part: 'all' | 'top' | 'bottom') => (
    <DocumentFields
      inv={inv}
      locked={locked}
      states={states}
      part={part}
      text={(key) => (locked ? undefined : typed[key]) ?? inv[key] ?? ''}
      onText={(key, value) => setTyped((t) => ({ ...t, [key]: value }))}
      onLeave={leave}
      onSave={(body) => void inTurn(() => api(`/invoices/${inv.id}`, { method: 'PUT', body }))}
      custom={customNow}
      onCustom={(values) => setTypedCustom((t) => ({ ...t, ...Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== customNow[k])) }))}
      saveCustom={!locked && Object.keys(typedCustom).length > 0 ? saveCustom : null}
    />
  );

  return (
    <Modal title={`${isQuote ? 'Quote' : 'Invoice'} ${inv.invoice_number}`} onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip tone={stageTone(inv.stage_color, inv.stage_semantic ? SEMANTIC_TONE[inv.stage_semantic] : STATUS_TONE[inv.status] ?? 'neutral')}>{inv.stage_name ?? STATUS_LABEL[inv.status] ?? inv.status}</StatusChip>
        {stages.length > 0 && !locked && inv.status !== 'paid' && (
          <div className="flex items-center gap-1 text-sm text-ink-500">
            Stage
            <MoveSelect label="Move to stage" className="h-8 rounded-md border border-line bg-surface px-2 text-sm text-ink" value={inv.stage_id ?? ''} onMove={moveTo}>
              {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </MoveSelect>
          </div>
        )}
        {!isQuote && inv.status !== 'paid' && <StatusChip tone={inv.payment_status === 'paid' ? 'success' : inv.payment_status === 'partial' ? 'warning' : 'neutral'}>{inv.payment_status === 'paid' ? 'Paid' : inv.payment_status === 'partial' ? 'Part paid' : 'Unpaid'}</StatusChip>}
        {inv.import_number && <span className="text-sm text-ink-500">Imported as {inv.import_number}</span>}
        {inv.deal_id && <Link href={`/deals/${inv.deal_id}`} className="text-sm text-primary hover:underline">Deal: {inv.deal_name}</Link>}
      </div>

      <div className="flex flex-wrap gap-2">
        <a href={`/print/invoice/${inv.id}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-subtle">Print / PDF</a>
        <a
          href={wa ? `https://wa.me/${wa}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`}
          target="_blank"
          rel="noreferrer"
          onClick={markSent}
          className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-subtle"
        >
          Send on WhatsApp
        </a>
        <a
          href={`mailto:${inv.bill_to_email ?? ''}?subject=${encodeURIComponent(`${isQuote ? 'Quote' : 'Invoice'} ${inv.invoice_number} from ${inv.seller.name}`)}&body=${encodeURIComponent(text)}`}
          onClick={markSent}
          className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-subtle"
        >
          Send by email
        </a>
        {!isQuote && mayEdit && due > 0 && inv.status !== 'cancelled' && (
          <Button variant="primary" onClick={() => setPay({ amount: (due / 100).toFixed(2), method: 'upi', ref: '', date: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10) })}>Record payment</Button>
        )}
        {isQuote && !inv.deal_id && mayEdit && can(access, 'deal', 'add') && <Button loading={preparing} onClick={() => void makeDeal()}>Make a deal</Button>}
        {isQuote && !inv.has_invoice && mayEdit && can(access, 'invoice', 'add') && (
          <Button variant="primary" onClick={() => void run(async () => { await offerFields(inv.id); const n = await api<Invoice>(`/invoices/${inv.id}/convert`, { method: 'POST' }); onChanged(`Invoice ${n.invoice_number} created from the quote.`, n.id); })}>
            Turn into invoice
          </Button>
        )}
      </div>
      {making && <NewDealDialog {...making} onClose={() => setMaking(null)} onCreated={(d) => router.push(`/deals/${d.id}`)} />}
      {!isQuote && <Observers key={`o-${inv.id}`} kind="invoice" id={inv.id} canEdit={mayEdit} />}
      {!inv.seller.state && (
        <p className="rounded-md border border-warning-line bg-warning-faint p-2 text-sm text-warning-strong">
          {inv.seller.name} has no GST state yet. <Link href="/settings/company" className="underline">Add your GSTIN</Link> so this splits CGST/SGST vs IGST correctly.
        </p>
      )}
      {upi && <p className="text-sm text-ink-500">UPI link for the amount due is included when you share it.</p>}

      {pay && (
        <form
          className="grid grid-cols-1 gap-2 rounded-md border border-line bg-surface-subtle p-3 md:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            const paise = parseRupees(pay.amount);
            if (!paise) return setError('Enter the amount received');
            void run(() => api(`/invoices/${inv.id}/payments`, { method: 'POST', body: { amount_in_paise: paise, payment_method: pay.method, transaction_id: pay.ref, paid_at: pay.date } }), `Payment of ${rupees(paise)} recorded.`).then((ok) => ok && setPay(null));
          }}
        >
          <Labeled label="Amount (₹)"><input className={fieldClass} value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></Labeled>
          <Labeled label="Method">
            <select className={fieldClass} value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
              {Object.entries(PAYMENT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Labeled>
          <Labeled label="UTR / cheque no."><input className={fieldClass} value={pay.ref} onChange={(e) => setPay({ ...pay, ref: e.target.value })} /></Labeled>
          <Labeled label="Date"><input type="date" className={fieldClass} value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></Labeled>
          <div className="flex gap-2 md:col-span-4">
            <Button type="submit" variant="primary" size="sm">Save payment</Button>
            <Button size="sm" onClick={() => setPay(null)}>Cancel</Button>
          </div>
        </form>
      )}

      {hasLayout ? fieldsAround('all') : fieldsAround('top')}

      <div className="overflow-x-auto rounded-md border border-line">
        <table className="w-full text-sm">
          <thead className="bg-surface-subtle text-ink-500">
            <tr>
              <th className="p-2 text-left">Item</th>
              <th className="p-2 text-left">HSN/SAC</th>
              <th className="p-2 text-right">Qty</th>
              <th className="p-2 text-right">Rate</th>
              <th className="p-2 text-right">GST</th>
              <th className="p-2 text-right">Amount</th>
              <th className="p-2"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {inv.line_items.length === 0 && (
              <tr><td colSpan={7} className="p-3 text-center text-ink-500">No items yet. Add a product or a line below.</td></tr>
            )}
            {inv.line_items.map((l) => (
              <tr key={l.id}>
                <td className="p-2">{l.description}</td>
                <td className="p-2 text-ink-500">{l.hsn_sac_code ?? '—'}</td>
                <td className="p-2 text-right">
                  {locked ? Number(l.quantity) : (
                    <input aria-label={`Quantity of ${l.description}`} className="h-7 w-20 rounded-md border border-line px-1 text-right" defaultValue={Number(l.quantity)} onBlur={(e) => Number(e.target.value) !== Number(l.quantity) && void inTurn(() => api(`/invoices/${inv.id}/line-items/${l.id}`, { method: 'PUT', body: { quantity: Number(e.target.value) } }))} />
                  )}
                  {l.unit ? ` ${l.unit}` : ''}
                </td>
                <td className="p-2 text-right">{rupees(l.unit_price_in_paise)}</td>
                <td className="p-2 text-right">{Number(l.gst_rate)}%</td>
                <td className="p-2 text-right font-medium">{rupees(l.line_total_in_paise)}</td>
                <td className="p-2 text-right">
                  {!locked && <button type="button" aria-label={`Remove ${l.description}`} className="px-1 text-ink-500 hover:text-danger-text" onClick={() => void run(() => api(`/invoices/${inv.id}/line-items/${l.id}`, { method: 'DELETE' }))}>×</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {browsing && (
        <ProductPicker
          onClose={() => setBrowsing(false)}
          onPick={(p) => {
            setProducts((all) => (all.some((x) => x.id === p.id) ? all : [...all, p as unknown as Product]));
            setLine({ ...line, product_id: p.id, description: p.name, price: String(p.price_in_paise / 100), gst_rate: String(Number(p.gst_rate)) });
            setBrowsing(false);
          }}
        />
      )}
      {!locked && (
        <form
          className="grid grid-cols-2 items-end gap-2 rounded-md border border-line p-2 md:grid-cols-6"
          onSubmit={(e) => {
            e.preventDefault();
            const body = line.product_id
              ? { product_id: line.product_id, quantity: Number(line.quantity), ...(line.price ? { unit_price_in_paise: parseRupees(line.price) } : {}) }
              : { description: line.description, quantity: Number(line.quantity), unit_price_in_paise: parseRupees(line.price) ?? 0, gst_rate: Number(line.gst_rate) };
            void run(() => api(`/invoices/${inv.id}/line-items`, { method: 'POST', body })).then((ok) => ok && setLine({ product_id: '', description: '', quantity: '1', price: '', gst_rate: '18' }));
          }}
        >
          <Labeled label="Product" className="col-span-2">
            <select className={fieldClass} value={line.product_id} onChange={(e) => {
              const p = products.find((x) => x.id === e.target.value);
              setLine({ ...line, product_id: e.target.value, description: p?.name ?? line.description, price: p ? String(p.price_in_paise / 100) : line.price, gst_rate: p ? String(Number(p.gst_rate)) : line.gst_rate });
            }}>
              <option value="">{mayPrice ? 'Type an item instead…' : 'Choose a product'}</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name} · {rupees(p.price_in_paise)} · {Number(p.gst_rate)}%</option>)}
            </select>
          </Labeled>
          {products.length > 0 && <Button size="sm" onClick={() => setBrowsing(true)}>Browse sections</Button>}
          {!line.product_id && mayPrice && (
            <Labeled label="Description" className="col-span-2">
              <input className={fieldClass} value={line.description} onChange={(e) => setLine({ ...line, description: e.target.value })} required />
            </Labeled>
          )}
          <Labeled label="Qty"><input inputMode="decimal" className={fieldClass} value={line.quantity} onChange={(e) => setLine({ ...line, quantity: e.target.value })} required /></Labeled>
          <Labeled label="Rate (₹)"><input inputMode="decimal" className={fieldClass} value={line.price} onChange={(e) => setLine({ ...line, price: e.target.value })} required={!line.product_id} disabled={!mayPrice} title={mayPrice ? undefined : 'Your role does not let you change the price'} /></Labeled>
          {!line.product_id && mayPrice && (
            <Labeled label="GST %">
              <select className={fieldClass} value={line.gst_rate} onChange={(e) => setLine({ ...line, gst_rate: e.target.value })}>
                {GST_SLABS.map((g) => <option key={g} value={g}>{g}%</option>)}
              </select>
            </Labeled>
          )}
          <Button type="submit" size="sm" disabled={!line.product_id && !mayPrice}>Add line</Button>
          {products.length === 0 && <p className="col-span-2 text-xs text-ink-500 md:col-span-6">Tip: add your products in <Link href="/catalog" className="text-primary underline">Catalog</Link> so price, GST and HSN fill in by themselves.</p>}
        </form>
      )}

      <dl className="ml-auto grid w-72 grid-cols-2 gap-1 text-sm">
        <dt className="text-ink-500">Taxable value</dt><dd className="text-right">{rupees(inv.subtotal_in_paise)}</dd>
        {inv.igst_amount_in_paise > 0 ? (
          <><dt className="text-ink-500">IGST</dt><dd className="text-right">{rupees(inv.igst_amount_in_paise)}</dd></>
        ) : (
          <>
            <dt className="text-ink-500">CGST</dt><dd className="text-right">{rupees(inv.cgst_amount_in_paise)}</dd>
            <dt className="text-ink-500">SGST</dt><dd className="text-right">{rupees(inv.sgst_amount_in_paise)}</dd>
          </>
        )}
        <dt className="font-semibold">Total</dt><dd className="text-right font-semibold">{rupees(inv.total_in_paise)}</dd>
        {!isQuote && inv.paid_amount_in_paise > 0 && (
          <><dt className="text-ink-500">Paid</dt><dd className="text-right">{rupees(inv.paid_amount_in_paise)}</dd><dt className="font-semibold">Due</dt><dd className="text-right font-semibold">{rupees(due)}</dd></>
        )}
      </dl>

      {inv.payments.length > 0 && (
        <section aria-label="Payments">
          <p className="mb-1 text-sm font-semibold">Payments</p>
          <ul className="text-sm">
            {inv.payments.map((p) => (
              <li key={p.id}>{formatDay(p.paid_at.slice(0, 10))} · {rupees(p.amount_in_paise)} · {PAYMENT_METHODS[p.payment_method ?? ''] ?? p.payment_method ?? '—'}{p.transaction_id ? ` · ${p.transaction_id}` : ''}</li>
            ))}
          </ul>
        </section>
      )}

      {!hasLayout && fieldsAround('bottom')}

      <Boxes entity={inv.invoice_type} boxes={{
        documents: <DocumentsPanel type={inv.invoice_type} id={inv.id} onChanged={() => setDocTick((n) => n + 1)} />,
        automation: <AutomationPanel type={inv.invoice_type} id={inv.id} refreshKey={`${inv.stage_id}-${inv.status}-${docTick}`} />,
        workflows: <WorkflowPanel type={inv.invoice_type} id={inv.id} refreshKey={`${inv.stage_id}-${inv.status}-${docTick}`} />,
        activities: <Activities type="invoice" id={inv.id} canEdit={!locked && mayEdit} />,
        history: <RecordTimeline type="invoice" id={inv.id} canEdit={mayEdit} refreshKey={`${inv.status}-${inv.payment_status}-${inv.paid_amount_in_paise}-${inv.contact_id}-${docTick}`} />,
      }} />

      {error && <p role="alert" className="sticky bottom-0 z-10 rounded-md border border-danger-line bg-danger-faint p-2 text-sm text-danger-strong">{error}</p>}
      <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-3">
        <span className="flex gap-2">
          {mayEdit && inv.status === 'draft' && <Button onClick={() => void run(() => api(`/invoices/${inv.id}/status`, { method: 'PUT', body: { status: 'sent' } }), 'Marked as sent.')}>Mark as sent</Button>}
          {mayEdit && isQuote && inv.status !== 'accepted' && inv.status !== 'rejected' && <Button onClick={() => void run(() => api(`/invoices/${inv.id}/status`, { method: 'PUT', body: { status: 'rejected' } }), 'Quote marked rejected.')}>Customer said no</Button>}
        </span>
        {(isQuote ? can(access, 'quote', 'delete') : mayEdit && inv.paid_amount_in_paise === 0 && inv.status !== 'cancelled') && (
          <Button
            variant="danger"
            onClick={async () => {
              if (!(await confirmAction(isQuote ? 'Delete this quote? It moves to the recycle bin for 30 days.' : 'Cancel this invoice? Its number stays used so the series has no gaps.'))) return;
              void api(`/invoices/${inv.id}`, { method: 'DELETE' }).then(() => {
                onChanged(isQuote ? 'Quote moved to the recycle bin.' : 'Invoice cancelled.');
                if (isQuote) onClose();
                else void load();
              }).catch((err: Error) => setError(err.message));
            }}
          >
            {isQuote ? 'Delete quote' : 'Cancel invoice'}
          </Button>
        )}
      </div>
    </Modal>
  );
}
