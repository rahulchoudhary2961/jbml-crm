'use client';

import { can, useAccess } from '@/lib/access';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CustomFieldInputs } from '@/components/crm/CustomFieldInputs';
import { Button, KpiTile, Labeled, Modal, StatusChip, Tabs, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { downloadExport, waNumber } from '@/lib/csv';
import { formatDay, parseRupees, rupees } from '@/lib/deals';
import { formatCompactINR, plural } from '@/lib/format';
import { GST_SLABS, PAYMENT_METHODS, SEMANTIC_TONE, STATUS_LABEL, STATUS_TONE, shareText, upiLink, type DocumentStage, type Invoice, type InvoiceSummary } from '@/lib/invoices';
import { stageTone } from '@/components/crm/StageColor';
import { InvoiceBoard, InvoiceDeadlines } from './invoice-views';
import { activePeople, personById, type Person } from '@/lib/tasks';
import { RecordTimeline } from '@/components/crm/RecordTimeline';
import { DocumentsPanel } from '@/components/crm/DocumentsPanel';
import { AutomationPanel } from '@/components/crm/AutomationPanel';
import { WorkflowPanel } from '@/components/crm/WorkflowPanel';
import { Activities } from '@/components/crm/Activities';
import { SavedViewsBar, type SavedView } from '@/components/crm/SavedViews';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { ContactSelect } from '@/components/crm/ContactSelect';
import { InlineCell } from '@/components/crm/InlineCell';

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

const PAGE = 50;
/** The most documents one export takes: a page at a time, up to here. */
interface InvoicePage {
  invoices: InvoiceSummary[];
  total: number;
  /** Documents of this kind before any filter, so "none yet" is told apart from "none match". */
  all_count: number;
  /** The money figures over every invoice the person may see (invoices only). */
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
  const [sort, setSort] = useState('date');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(0);
  const [layout, setLayout] = useState<Layout>('list');
  const [stages, setStages] = useState<DocumentStage[]>([]);
  const [team, setTeam] = useState<Person[]>([]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [bulk, setBulk] = useState<'assign' | 'delete' | null>(null);
  const [bulkOwner, setBulkOwner] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [todayIST] = useState(() => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10));
  const created = useRef(false);
  const creating = useRef(false);

  /** The filters every request carries; the server does the filtering, sorting and paging. */
  const filterQs = useMemo(() => {
    const qs = new URLSearchParams({ type: tab });
    if (query.trim()) qs.set('search', query.trim());
    // "Not paid" and "Overdue" are filters; anything else is one of this company's stages (a saved view may still hold a plain status, which is a stage's code too).
    if (status === 'unpaid' || status === 'overdue') qs.set('status', status);
    else if (status !== 'any') qs.set('stage', status);
    if (owner !== 'any') qs.set('owner', owner);
    if (!(sort === 'date' && dir === 'desc')) {
      qs.set('sort', sort);
      qs.set('dir', dir);
    }
    return qs.toString();
  }, [tab, query, status, owner, sort, dir]);
  /** The same filters without a sort, for the board and the deadline view, which order their own columns. */
  const viewQs = useMemo(() => {
    const qs = new URLSearchParams(filterQs);
    qs.delete('sort');
    qs.delete('dir');
    return qs.toString();
  }, [filterQs]);

  const load = useCallback(async () => {
    try {
      setData(await api<InvoicePage>(`/invoices/list?${filterQs}&take=${PAGE}&skip=${page * PAGE}`));
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [filterQs, page]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  useEffect(() => {
    // This kind of document's stages, for the filter and the editor.
    api<{ stages: DocumentStage[] }>(`/document-stages?kind=${tab}`).then((d) => setStages(d.stages)).catch(() => {});
  }, [tab, data]);
  useEffect(() => {
    api<{ people: Person[] }>('/people').then((d) => setTeam(d.people)).catch(() => {});
  }, []);
  useEffect(() => {
    // A different filter, page or kind is a different set of documents: "all matching" no longer means what it did.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAllMatching(false);
  }, [filterQs, page]);

  const create = useCallback(
    async (type: Tab, link: { contact_id?: string; deal_id?: string; company_id?: string } = {}) => {
      // A double click must not use up two invoice numbers.
      if (creating.current) return;
      creating.current = true;
      try {
        const inv = await api<Invoice>('/invoices', { method: 'POST', body: { invoice_type: type, ...link } });
        setTab(type);
        setOpenId(inv.id);
        setNotice({ ok: true, text: `${type === 'quote' ? 'Quote' : 'Invoice'} ${inv.invoice_number} created. Add items below.` });
        await load();
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not create' });
      } finally {
        creating.current = false;
      }
    },
    [load],
  );

  // Arriving from a contact or deal with ?new=invoice&contact=… creates the document once.
  useEffect(() => {
    const kind = params.get('new');
    if (created.current || (kind !== 'quote' && kind !== 'invoice')) return;
    created.current = true;
    void create(kind, { contact_id: params.get('contact') ?? undefined, deal_id: params.get('deal') ?? undefined, company_id: params.get('company') ?? undefined }).then(() => router.replace('/invoices'));
  }, [params, create, router]);

  const rows = data?.invoices ?? [];
  const total = data?.total ?? 0;
  const stats = data?.stats ?? null;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const safePage = Math.min(page, pages - 1);
  const ids = rows.map((r) => r.id);
  const pageTicked = ids.filter((id) => ticked.has(id));
  const bulkCount = allMatching ? total : pageTicked.length;
  const filtersOn = !!query.trim() || status !== 'any' || owner !== 'any';
  const ownerName = (id: string | null | undefined) => (id ? (personById(team, id)?.name ?? '—') : '—');
  const canEditList = can(access, tab === 'quote' ? 'quote' : 'invoice', 'edit');
  /** Inline edit (CRM-34): the due date through the invoice's own update; the owner through the same check as handing many over. */
  const patchRow = (id: string, part: Partial<InvoiceSummary>) => setData((d) => (d ? { ...d, invoices: d.invoices.map((x) => (x.id === id ? { ...x, ...part } : x)) } : d));
  const saveDue = async (id: string, due: string | number | null) => {
    await api(`/invoices/${id}`, { method: 'PUT', body: { due_date: due } });
    patchRow(id, { due_date: (due as string) ?? null });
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
    setPage(0);
  };
  const switchTab = (t: Tab) => {
    setTab(t);
    setStatus('any');
    setSort('date');
    setDir('desc');
    setPage(0);
    setTicked(new Set());
  };
  const applyView = (v: SavedView | null) => {
    const f = v?.filters ?? {};
    setQuery(f.search ?? '');
    setStatus(f.status ?? 'any');
    setOwner(f.owner ?? 'any');
    setLayout(v?.layout === 'board' || v?.layout === 'activities' ? v.layout : 'list');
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

  const exportCsv = async () => {
    // The server makes the file: this list's filters, only what you may see.
    try {
      const note = await downloadExport(tab === 'quote' ? 'quotes' : 'invoices', filterQs);
      if (note) setNotice({ ok: true, text: note });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not export' });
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
          {can(access, tab === 'quote' ? 'quote' : 'invoice', 'export') && <Button onClick={() => void exportCsv()} disabled={total === 0}>Export</Button>}
          {can(access, 'quote', 'add') && <Button onClick={() => void create('quote')}>New quote</Button>}
          {can(access, 'invoice', 'add') && <Button variant="primary" onClick={() => void create('invoice')}>New invoice</Button>}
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
            current={{ filters: { search: query, status, owner, sort: sort === 'date' && dir === 'desc' ? '' : sort, dir: sort === 'date' && dir === 'desc' ? '' : dir }, columns: [], layout }}
            columns={[]}
            noColumns
            onApply={applyView}
            onColumns={() => undefined}
          />
          <div role="group" aria-label="Layout" className="flex">
            {(['list', 'board', 'activities'] as const).map((l, i, all) => (
              <button
                key={l}
                type="button"
                aria-pressed={layout === l}
                onClick={() => { setLayout(l); setTicked(new Set()); }}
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
        </div>
      </div>

      {pageTicked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-ink p-2 text-sm text-white">
          <span className="px-2">{allMatching ? `All ${total.toLocaleString('en-IN')} matching selected` : `${pageTicked.length} selected`}</span>
          {!allMatching && total > pageTicked.length && pageTicked.length === rows.length && (
            <Button size="sm" onClick={() => setAllMatching(true)}>Select all {total.toLocaleString('en-IN')} matching</Button>
          )}
          <Button size="sm" onClick={() => { setBulk('assign'); setBulkOwner(''); }}>Hand over to…</Button>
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

      {loading ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading…</div>
      ) : error ? (
        <ErrorState error={error} what={tab === 'quote' ? 'quotes' : 'invoices'} onRetry={() => void load()} />
      ) : (data?.all_count ?? 0) === 0 ? (
        <StateBox title={tab === 'quote' ? 'No quotes yet' : 'No invoices yet'} action={<Button variant="primary" onClick={() => void create(tab)}>{tab === 'quote' ? 'New quote' : 'New invoice'}</Button>}>
          Set your GSTIN and state in Settings → Company profile so GST splits correctly.
        </StateBox>
      ) : total === 0 ? (
        <StateBox title="Nothing matches" action={filtersOn ? <Button onClick={resetFilters}>Clear filters</Button> : undefined}>
          Try another search or filter.
        </StateBox>
      ) : layout === 'board' ? (
        <InvoiceBoard kind={tab} query={viewQs} version={data} canMove={canEditList} onOpen={setOpenId} onNotice={(ok, text) => setNotice({ ok, text })} onChanged={() => void load()} />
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
                  <SortHead id="customer" label="Customer" sort={sort} dir={dir} onSort={sortBy} />
                  <SortHead id="date" label="Date" sort={sort} dir={dir} onSort={sortBy} />
                  {tab === 'invoice' && <SortHead id="due" label="Due" sort={sort} dir={dir} onSort={sortBy} />}
                  <SortHead id="total" label="Amount" sort={sort} dir={dir} onSort={sortBy} right />
                  <SortHead id="status" label="Stage" sort={sort} dir={dir} onSort={sortBy} />
                  <SortHead id="owner" label="Owner" sort={sort} dir={dir} onSort={sortBy} />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((i) => {
                  const overdue = i.invoice_type === 'invoice' && i.payment_status !== 'paid' && i.status !== 'cancelled' && !!i.due_date && i.due_date < todayIST;
                  return (
                    <tr key={i.id} className={cn('hover:bg-surface-subtle', openId === i.id && 'bg-surface-subtle')}>
                      <td className="p-3"><input type="checkbox" aria-label={`Select ${i.invoice_number}`} checked={ticked.has(i.id)} onChange={(e) => setTicked((s) => { const n = new Set(s); if (e.target.checked) n.add(i.id); else n.delete(i.id); return n; })} /></td>
                      <td className="p-3"><button type="button" className="font-medium text-ink hover:underline" onClick={() => setOpenId(i.id)}>{i.invoice_number}</button></td>
                      <td className="p-3 text-ink-700">{i.bill_to_name ?? '—'}</td>
                      <td className="whitespace-nowrap p-3 text-ink-700">{formatDay(i.invoice_date)}</td>
                      {tab === 'invoice' && (
                        <td className={cn('whitespace-nowrap p-3', overdue ? 'font-medium text-danger-text' : 'text-ink-700')}>
                          <InlineCell label="Due date" kind="date" display={formatDay(i.due_date)} raw={i.due_date} canEdit={!!i.can_edit && canEditList} onSave={(v) => saveDue(i.id, v)} />
                        </td>
                      )}
                      <td className="whitespace-nowrap p-3 text-right font-medium">{rupees(i.total_in_paise)}</td>
                      <td className="p-3">
                        <span className="flex flex-wrap gap-1">
                          <StatusChip tone={overdue ? 'danger' : stageTone(i.stage_color, i.stage_semantic ? SEMANTIC_TONE[i.stage_semantic] : STATUS_TONE[i.status] ?? 'neutral')}>{overdue ? 'Overdue' : i.stage_name ?? STATUS_LABEL[i.status] ?? i.status}</StatusChip>
                          {i.invoice_type === 'invoice' && i.payment_status === 'partial' && <StatusChip tone="warning">Part paid</StatusChip>}
                        </span>
                      </td>
                      <td className="whitespace-nowrap p-3 text-ink-700">
                        <InlineCell label="Owner" kind="select" options={activePeople(team).map((p) => ({ value: p.id, label: p.name }))} display={ownerName(i.owner_id)} raw={i.owner_id} canEdit={!!i.can_edit && canEditList} onSave={(v) => handOver(i.id, v)} />
                      </td>
                    </tr>
                  );
                })}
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

      {openId && (
        <InvoiceEditor
          key={openId}
          id={openId}
          onClose={() => setOpenId(null)}
          onChanged={(msg, newId) => {
            if (msg) setNotice({ ok: true, text: msg });
            if (newId) {
              setTab('invoice');
              setOpenId(newId);
            }
            void load();
          }}
        />
      )}
    </div>
  );
}

/** Edit lines and details, share, record payments, convert, cancel. */
/** The quote's or invoice's custom fields, saved with a button because they are edited together (ADM-13). */
function InvoiceCustomFields({ inv, locked, run }: { inv: Invoice; locked: boolean; run: (fn: () => Promise<unknown>, ok?: string) => Promise<unknown> }) {
  const [values, setValues] = useState<Record<string, unknown>>((inv.custom ?? {}) as Record<string, unknown>);
  const [dirty, setDirty] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <CustomFieldInputs
        entity={inv.invoice_type}
        values={values}
        onChange={(v) => {
          setValues(v);
          setDirty(true);
        }}
      />
      {dirty && (
        <div>
          <Button size="sm" disabled={locked} onClick={() => void run(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { custom: values } }), 'Custom fields saved.').then(() => setDirty(false))}>
            Save custom fields
          </Button>
        </div>
      )}
    </div>
  );
}

function InvoiceEditor({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: (msg?: string, newId?: string) => void }) {
  const access = useAccess();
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
  const [line, setLine] = useState({ product_id: '', description: '', quantity: '1', price: '', gst_rate: '18' });
  const [pay, setPay] = useState<{ amount: string; method: string; ref: string; date: string } | null>(null);
  const [origin] = useState(() => (typeof window === 'undefined' ? '' : window.location.origin));
  const [docTick, setDocTick] = useState(0);

  const load = useCallback(async () => {
    try {
      setInv(await api<Invoice>(`/invoices/${id}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load');
    }
  }, [id]);
  useEffect(() => {
    // Loading data from the API when the editor opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    api<{ products: Product[] }>('/products').then((d) => setProducts(d.products)).catch(() => {});
    api<{ states: Record<string, string> }>('/company').then((d) => setStates(d.states)).catch(() => {});
  }, [load]);

  const inFlight = useRef(false);
  const run = async (fn: () => Promise<unknown>, msg?: string) => {
    // One change at a time: a double click must not add a line or a payment twice.
    if (inFlight.current) return;
    inFlight.current = true;
    setError('');
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'line_items' in r) setInv(r as Invoice);
      else await load();
      onChanged(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      inFlight.current = false;
    }
  };

  if (!inv) return <Modal title="Loading…" onClose={onClose} wide>{error ? <p role="alert" className="text-danger-text">{error}</p> : <p role="status">Loading…</p>}</Modal>;

  const isQuote = inv.invoice_type === 'quote';
  const locked = inv.status === 'cancelled' || (!isQuote && inv.paid_amount_in_paise > 0);
  const due = inv.total_in_paise - inv.paid_amount_in_paise;
  const printUrl = `${origin}/print/invoice/${inv.id}`;
  const text = shareText(inv, printUrl);
  const wa = waNumber(inv.bill_to_phone);
  const upi = upiLink(inv);
  const markSent = () => (inv.status === 'draft' ? api(`/invoices/${inv.id}/status`, { method: 'PUT', body: { status: 'sent' } }).then(() => onChanged()) : Promise.resolve());

  return (
    <Modal title={`${isQuote ? 'Quote' : 'Invoice'} ${inv.invoice_number}`} onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip tone={stageTone(inv.stage_color, inv.stage_semantic ? SEMANTIC_TONE[inv.stage_semantic] : STATUS_TONE[inv.status] ?? 'neutral')}>{inv.stage_name ?? STATUS_LABEL[inv.status] ?? inv.status}</StatusChip>
        {stages.length > 0 && !locked && inv.status !== 'paid' && (
          <label className="flex items-center gap-1 text-sm text-ink-500">
            Stage
            <select aria-label="Move to stage" className="h-8 rounded-md border border-line bg-surface px-2 text-sm text-ink" value={inv.stage_id ?? ''} onChange={(e) => void run(() => api(`/invoices/${inv.id}/stage`, { method: 'PUT', body: { stage_id: e.target.value } }), 'Stage changed.')}>
              {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        )}
        {!isQuote && inv.status !== 'paid' && <StatusChip tone={inv.payment_status === 'paid' ? 'success' : inv.payment_status === 'partial' ? 'warning' : 'neutral'}>{inv.payment_status === 'paid' ? 'Paid' : inv.payment_status === 'partial' ? 'Part paid' : 'Unpaid'}</StatusChip>}
        {inv.deal_id && <Link href={`/deals/${inv.deal_id}`} className="text-sm text-primary hover:underline">Deal: {inv.deal_name}</Link>}
      </div>

      <div className="flex flex-wrap gap-2">
        <a href={`/print/invoice/${inv.id}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-subtle">Print / PDF</a>
        <a
          href={wa ? `https://wa.me/${wa}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`}
          target="_blank"
          rel="noreferrer"
          onClick={() => void markSent()}
          className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-subtle"
        >
          Send on WhatsApp
        </a>
        <a
          href={`mailto:${inv.bill_to_email ?? ''}?subject=${encodeURIComponent(`${isQuote ? 'Quote' : 'Invoice'} ${inv.invoice_number} from ${inv.seller.name}`)}&body=${encodeURIComponent(text)}`}
          onClick={() => void markSent()}
          className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-subtle"
        >
          Send by email
        </a>
        {!isQuote && due > 0 && inv.status !== 'cancelled' && (
          <Button variant="primary" onClick={() => setPay({ amount: (due / 100).toFixed(2), method: 'upi', ref: '', date: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10) })}>Record payment</Button>
        )}
        {isQuote && inv.status !== 'accepted' && (
          <Button variant="primary" onClick={() => void run(async () => { const n = await api<Invoice>(`/invoices/${inv.id}/convert`, { method: 'POST' }); onChanged(`Invoice ${n.invoice_number} created from the quote.`, n.id); })}>
            Turn into invoice
          </Button>
        )}
      </div>
      {!inv.seller.state && (
        <p className="rounded-md border border-warning-line bg-warning-faint p-2 text-sm text-warning-strong">
          Your company has no GST state yet. <Link href="/settings/company" className="underline">Add your GSTIN</Link> so this splits CGST/SGST vs IGST correctly.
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
            void run(() => api(`/invoices/${inv.id}/payments`, { method: 'POST', body: { amount_in_paise: paise, payment_method: pay.method, transaction_id: pay.ref, paid_at: pay.date } }), `Payment of ${rupees(paise)} recorded.`).then(() => setPay(null));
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

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div role="group" aria-label="Customer" className="flex flex-col gap-1 md:col-span-2">
          <span className="text-sm font-medium text-ink-700">Customer</span>
          <ContactSelect
            disabled={locked}
            value={inv.contact_id ? { id: inv.contact_id, name: inv.bill_to_name ?? 'Contact' } : null}
            onChange={(c) => void run(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { contact_id: c?.id ?? null } }))}
          />
        </div>
        <Labeled label="Place of supply">
          <select className={fieldClass} disabled={locked} value={inv.place_of_supply ?? ''} onChange={(e) => void run(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { place_of_supply: e.target.value || null } }))}>
            <option value="">Not set</option>
            {Object.entries(states).map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}
          </select>
        </Labeled>
        <Labeled label="Date">
          <input type="date" className={fieldClass} disabled={locked} defaultValue={inv.invoice_date} key={`d-${inv.invoice_date}`} onBlur={(e) => e.target.value !== inv.invoice_date && void run(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { invoice_date: e.target.value } }))} />
        </Labeled>
        <Labeled label={isQuote ? 'Valid until' : 'Due date'}>
          <input type="date" className={fieldClass} disabled={locked} defaultValue={inv.due_date ?? ''} key={`u-${inv.due_date}`} onBlur={(e) => (e.target.value || null) !== inv.due_date && void run(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { due_date: e.target.value || null } }))} />
        </Labeled>
        <div className="text-sm text-ink-500">
          {!inv.contact_id && inv.bill_to_name && <p>Billed to {inv.bill_to_name}</p>}
          {inv.bill_to_gstin && <p>GSTIN {inv.bill_to_gstin}</p>}
          {inv.bill_to_address && <p className="whitespace-pre-wrap">{inv.bill_to_address}</p>}
        </div>
      </div>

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
              <th className="p-2" />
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
                    <input aria-label={`Quantity of ${l.description}`} className="h-7 w-20 rounded-md border border-line px-1 text-right" defaultValue={Number(l.quantity)} onBlur={(e) => Number(e.target.value) !== Number(l.quantity) && void run(() => api(`/invoices/${inv.id}/line-items/${l.id}`, { method: 'PUT', body: { quantity: Number(e.target.value) } }))} />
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

      {!locked && (
        <form
          className="grid grid-cols-2 items-end gap-2 rounded-md border border-line p-2 md:grid-cols-6"
          onSubmit={(e) => {
            e.preventDefault();
            const body = line.product_id
              ? { product_id: line.product_id, quantity: Number(line.quantity), ...(line.price ? { unit_price_in_paise: parseRupees(line.price) } : {}) }
              : { description: line.description, quantity: Number(line.quantity), unit_price_in_paise: parseRupees(line.price) ?? 0, gst_rate: Number(line.gst_rate) };
            void run(() => api(`/invoices/${inv.id}/line-items`, { method: 'POST', body })).then(() => setLine({ product_id: '', description: '', quantity: '1', price: '', gst_rate: '18' }));
          }}
        >
          <Labeled label="Product" className="col-span-2">
            <select className={fieldClass} value={line.product_id} onChange={(e) => {
              const p = products.find((x) => x.id === e.target.value);
              setLine({ ...line, product_id: e.target.value, description: p?.name ?? line.description, price: p ? String(p.price_in_paise / 100) : line.price, gst_rate: p ? String(Number(p.gst_rate)) : line.gst_rate });
            }}>
              <option value="">Type an item instead…</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name} · {rupees(p.price_in_paise)} · {Number(p.gst_rate)}%</option>)}
            </select>
          </Labeled>
          {!line.product_id && (
            <Labeled label="Description" className="col-span-2">
              <input className={fieldClass} value={line.description} onChange={(e) => setLine({ ...line, description: e.target.value })} required />
            </Labeled>
          )}
          <Labeled label="Qty"><input inputMode="decimal" className={fieldClass} value={line.quantity} onChange={(e) => setLine({ ...line, quantity: e.target.value })} required /></Labeled>
          <Labeled label="Rate (₹)"><input inputMode="decimal" className={fieldClass} value={line.price} onChange={(e) => setLine({ ...line, price: e.target.value })} required={!line.product_id} /></Labeled>
          {!line.product_id && (
            <Labeled label="GST %">
              <select className={fieldClass} value={line.gst_rate} onChange={(e) => setLine({ ...line, gst_rate: e.target.value })}>
                {GST_SLABS.map((g) => <option key={g} value={g}>{g}%</option>)}
              </select>
            </Labeled>
          )}
          <Button type="submit" size="sm">Add line</Button>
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

      <InvoiceCustomFields key={`${inv.id}-${inv.status}`} inv={inv} locked={locked} run={run} />
      <Labeled label="Notes for the customer">
        <textarea className="min-h-12 rounded-md border border-line bg-surface px-3 py-2 text-base" disabled={locked} defaultValue={inv.notes ?? ''} key={`n-${inv.notes}`} onBlur={(e) => (e.target.value || null) !== inv.notes && void run(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { notes: e.target.value } }))} />
      </Labeled>
      <Labeled label="Terms">
        <textarea className="min-h-12 rounded-md border border-line bg-surface px-3 py-2 text-base" disabled={locked} defaultValue={inv.terms_conditions ?? ''} key={`t-${inv.terms_conditions}`} onBlur={(e) => (e.target.value || null) !== inv.terms_conditions && void run(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { terms_conditions: e.target.value } }))} />
      </Labeled>

      <DocumentsPanel type={inv.invoice_type} id={inv.id} onChanged={() => setDocTick((n) => n + 1)} />
      <AutomationPanel type={inv.invoice_type} id={inv.id} refreshKey={`${inv.stage_id}-${inv.status}-${docTick}`} />
      <WorkflowPanel type={inv.invoice_type} id={inv.id} refreshKey={`${inv.stage_id}-${inv.status}-${docTick}`} />
      <Activities type="invoice" id={inv.id} canEdit={!locked && can(access, isQuote ? 'quote' : 'invoice', 'edit')} />
      <RecordTimeline type="invoice" id={inv.id} canEdit={can(access, isQuote ? 'quote' : 'invoice', 'edit')} refreshKey={`${inv.status}-${inv.payment_status}-${inv.paid_amount_in_paise}-${inv.contact_id}-${docTick}`} />

      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-3">
        <span className="flex gap-2">
          {inv.status === 'draft' && <Button onClick={() => void run(() => api(`/invoices/${inv.id}/status`, { method: 'PUT', body: { status: 'sent' } }), 'Marked as sent.')}>Mark as sent</Button>}
          {isQuote && inv.status !== 'accepted' && inv.status !== 'rejected' && <Button onClick={() => void run(() => api(`/invoices/${inv.id}/status`, { method: 'PUT', body: { status: 'rejected' } }), 'Quote marked rejected.')}>Customer said no</Button>}
        </span>
        {(isQuote || (inv.paid_amount_in_paise === 0 && inv.status !== 'cancelled')) && (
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
