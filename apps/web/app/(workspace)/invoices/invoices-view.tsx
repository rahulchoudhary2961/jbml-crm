'use client';

import { can, useAccess } from '@/lib/access';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CustomFieldInputs } from '@/components/crm/CustomFieldInputs';
import { Button, KpiTile, Labeled, Modal, StatusChip, Tabs, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { downloadText, toCsv, waNumber } from '@/lib/csv';
import { formatDay, parseRupees, rupees } from '@/lib/deals';
import { formatCompactINR } from '@/lib/format';
import { GST_SLABS, PAYMENT_METHODS, STATUS_LABEL, STATUS_TONE, shareText, upiLink, type Invoice, type InvoiceSummary } from '@/lib/invoices';
import { ErrorState, StateBox } from '../tasks/task-ui';
import type { Contact } from '../contacts/contacts-view';

interface Product {
  id: string;
  name: string;
  price_in_paise: number;
  gst_rate: string;
  hsn_sac_code: string | null;
  unit: string | null;
}
type Tab = 'invoice' | 'quote';

/** GST quotes and invoices (CRM-09, CRM-11). */
export function InvoicesView() {
  const access = useAccess();
  const router = useRouter();
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>(params.get('new') === 'quote' ? 'quote' : 'invoice');
  const [list, setList] = useState<InvoiceSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(params.get('open'));
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('any');
  const [todayIST] = useState(() => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10));
  const created = useRef(false);
  const creating = useRef(false);

  const load = useCallback(async () => {
    try {
      setList((await api<{ invoices: InvoiceSummary[] }>(`/invoices?type=${tab}`)).invoices);
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [tab]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const create = useCallback(
    async (type: Tab, link: { contact_id?: string; deal_id?: string } = {}) => {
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
    void create(kind, { contact_id: params.get('contact') ?? undefined, deal_id: params.get('deal') ?? undefined }).then(() => router.replace('/invoices'));
  }, [params, create, router]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter((i) => {
      const overdue = i.invoice_type === 'invoice' && i.payment_status !== 'paid' && i.status !== 'cancelled' && !!i.due_date && i.due_date < todayIST;
      if (status === 'overdue' ? !overdue : status === 'unpaid' ? i.payment_status === 'paid' || i.status === 'cancelled' : status !== 'any' && i.status !== status) return false;
      return !q || `${i.invoice_number} ${i.bill_to_name ?? ''}`.toLowerCase().includes(q);
    });
  }, [list, query, status, todayIST]);

  const stats = useMemo(() => {
    const month = todayIST.slice(0, 7);
    const s = { out: 0, outN: 0, over: 0, overN: 0, paid: 0, paidN: 0, billed: 0 };
    for (const i of list) {
      if (i.invoice_type !== 'invoice' || i.status === 'cancelled') continue;
      s.billed += i.total_in_paise;
      const due = i.total_in_paise - i.paid_amount_in_paise;
      if (i.payment_status !== 'paid' && due > 0) {
        s.out += due;
        s.outN++;
        if (i.due_date && i.due_date < todayIST) {
          s.over += due;
          s.overN++;
        }
      }
      if (i.payment_status === 'paid' && i.last_paid_at && new Date(new Date(i.last_paid_at).getTime() + 330 * 60000).toISOString().startsWith(month)) {
        s.paid += i.total_in_paise;
        s.paidN++;
      }
    }
    return s;
  }, [list, todayIST]);

  const exportCsv = () =>
    downloadText(
      `${tab}s-${todayIST}.csv`,
      toCsv(
        ['Number', 'Date', 'Customer', 'Taxable value', 'GST', 'Total', 'Paid', 'Status', 'Payment'],
        shown.map((i) => [i.invoice_number, i.invoice_date, i.bill_to_name, (i.subtotal_in_paise / 100).toFixed(2), (i.total_tax_in_paise / 100).toFixed(2), (i.total_in_paise / 100).toFixed(2), (i.paid_amount_in_paise / 100).toFixed(2), STATUS_LABEL[i.status] ?? i.status, i.payment_status]),
      ),
    );

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Quotes &amp; invoices</h1>
          <p className="text-base text-ink-500">GST quotes and invoices with WhatsApp, email and UPI payment links</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(access, tab === 'quote' ? 'quote' : 'invoice', 'export') && <Button onClick={exportCsv} disabled={shown.length === 0}>Export</Button>}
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

      {tab === 'invoice' && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile label="Outstanding" value={formatCompactINR(stats.out / 100)} delta={`${stats.outN} invoices`} />
          <KpiTile label="Overdue" value={formatCompactINR(stats.over / 100)} delta={`${stats.overN} invoices`} sentiment="negative" />
          <KpiTile label="Paid this month" value={formatCompactINR(stats.paid / 100)} delta={`${stats.paidN} invoices`} />
          <KpiTile label="Total billed" value={formatCompactINR(stats.billed / 100)} delta={`${list.filter((i) => i.status !== 'cancelled').length} invoices`} />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs tabs={[{ id: 'invoice', label: 'Invoices' }, { id: 'quote', label: 'Quotes' }]} value={tab} onChange={(t) => { setTab(t as Tab); setStatus('any'); }} label="Document type" idPrefix="inv" />
        <div className="flex gap-2">
          <input type="search" aria-label="Search" placeholder="Search number or customer" className={cn(fieldBase, 'w-64')} value={query} onChange={(e) => setQuery(e.target.value)} />
          <select aria-label="Status" className={cn(fieldBase, 'w-44')} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="any">Status: any</option>
            {tab === 'invoice' && <option value="unpaid">Not paid</option>}
            {tab === 'invoice' && <option value="overdue">Overdue</option>}
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
      </div>

      {loading ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading…</div>
      ) : error ? (
        <ErrorState error={error} what={tab === 'quote' ? 'quotes' : 'invoices'} onRetry={() => void load()} />
      ) : list.length === 0 ? (
        <StateBox title={tab === 'quote' ? 'No quotes yet' : 'No invoices yet'} action={<Button variant="primary" onClick={() => void create(tab)}>{tab === 'quote' ? 'New quote' : 'New invoice'}</Button>}>
          Set your GSTIN and state in Settings → Company profile so GST splits correctly.
        </StateBox>
      ) : shown.length === 0 ? (
        <StateBox title="Nothing matches" action={<Button onClick={() => { setQuery(''); setStatus('any'); }}>Clear filters</Button>} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="bg-surface-subtle text-ink-500">
              <tr>
                <th className="p-3 text-left">Number</th>
                <th className="p-3 text-left">Customer</th>
                <th className="p-3 text-left">Date</th>
                {tab === 'invoice' && <th className="p-3 text-left">Due</th>}
                <th className="p-3 text-right">Amount</th>
                <th className="p-3 text-left">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((i) => {
                const overdue = i.invoice_type === 'invoice' && i.payment_status !== 'paid' && i.status !== 'cancelled' && !!i.due_date && i.due_date < todayIST;
                return (
                  <tr key={i.id} className={cn('hover:bg-surface-subtle', openId === i.id && 'bg-surface-subtle')}>
                    <td className="p-3"><button type="button" className="font-medium text-ink hover:underline" onClick={() => setOpenId(i.id)}>{i.invoice_number}</button></td>
                    <td className="p-3 text-ink-700">{i.bill_to_name ?? '—'}</td>
                    <td className="whitespace-nowrap p-3 text-ink-700">{formatDay(i.invoice_date)}</td>
                    {tab === 'invoice' && <td className={cn('whitespace-nowrap p-3', overdue ? 'font-medium text-danger-text' : 'text-ink-700')}>{formatDay(i.due_date)}</td>}
                    <td className="whitespace-nowrap p-3 text-right font-medium">{rupees(i.total_in_paise)}</td>
                    <td className="p-3">
                      <span className="flex flex-wrap gap-1">
                        <StatusChip tone={overdue ? 'danger' : STATUS_TONE[i.status] ?? 'neutral'}>{overdue ? 'Overdue' : STATUS_LABEL[i.status] ?? i.status}</StatusChip>
                        {i.invoice_type === 'invoice' && i.payment_status === 'partial' && <StatusChip tone="warning">Part paid</StatusChip>}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
  const [inv, setInv] = useState<Invoice | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [states, setStates] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [line, setLine] = useState({ product_id: '', description: '', quantity: '1', price: '', gst_rate: '18' });
  const [pay, setPay] = useState<{ amount: string; method: string; ref: string; date: string } | null>(null);
  const [origin] = useState(() => (typeof window === 'undefined' ? '' : window.location.origin));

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
    api<{ contacts: Contact[] }>('/contacts').then((d) => setContacts(d.contacts)).catch(() => {});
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
        <StatusChip tone={STATUS_TONE[inv.status] ?? 'neutral'}>{STATUS_LABEL[inv.status] ?? inv.status}</StatusChip>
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
        <Labeled label="Customer" className="md:col-span-2">
          <select className={fieldClass} disabled={locked} value={inv.contact_id ?? ''} onChange={(e) => void run(() => api(`/invoices/${inv.id}`, { method: 'PUT', body: { contact_id: e.target.value || null } }))}>
            <option value="">Choose a contact…</option>
            {contacts.map((c) => <option key={c.id} value={c.id}>{[c.first_name, c.last_name].filter(Boolean).join(' ')}{c.company_name ? ` · ${c.company_name}` : ''}</option>)}
          </select>
        </Labeled>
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

      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-3">
        <span className="flex gap-2">
          {inv.status === 'draft' && <Button onClick={() => void run(() => api(`/invoices/${inv.id}/status`, { method: 'PUT', body: { status: 'sent' } }), 'Marked as sent.')}>Mark as sent</Button>}
          {isQuote && inv.status !== 'accepted' && inv.status !== 'rejected' && <Button onClick={() => void run(() => api(`/invoices/${inv.id}/status`, { method: 'PUT', body: { status: 'rejected' } }), 'Quote marked rejected.')}>Customer said no</Button>}
        </span>
        {(isQuote || (inv.paid_amount_in_paise === 0 && inv.status !== 'cancelled')) && (
          <Button
            variant="danger"
            onClick={() => {
              if (!confirm(isQuote ? 'Delete this quote? It moves to the recycle bin for 30 days.' : 'Cancel this invoice? Its number stays used so the series has no gaps.')) return;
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
