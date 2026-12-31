'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { BillChoice } from '@/components/crm/BillChoice';
import { CarriedFields } from '@/components/crm/CarriedFields';
import { CompanySelect, type CompanyChoice } from '@/components/crm/CompanySelect';
import { SellerSelect } from '@/components/crm/SellerSelect';
import { ContactSelect, type ContactChoice } from '@/components/crm/ContactSelect';
import { useCustomFieldNodes } from '@/components/crm/CustomFieldInputs';
import { LayoutFields } from '@/components/crm/LayoutFields';
import { Button, Labeled, Modal, fieldClass } from '@/components/ui';
import { can, hasRight, useAccess } from '@/lib/access';
import { api } from '@/lib/api';
import { customPayload, useCustomFields } from '@/lib/custom-fields';
import { parseRupees, rupees } from '@/lib/deals';
import { GST_SLABS, type Invoice } from '@/lib/invoices';
import { useOnce } from '@/lib/use-once';
import { StateBox } from '../tasks/task-ui';

type Kind = 'quote' | 'invoice';
export interface DocumentStart {
  kind: Kind;
  contact_id?: string;
  company_id?: string;
  deal_id?: string;
}
interface Product {
  id: string;
  name: string;
  price_in_paise: number;
  gst_rate: string;
}
interface Line {
  key: number;
  product_id: string;
  description: string;
  quantity: string;
  price: string;
  gst_rate: string;
}
const blank = (key: number): Line => ({ key, product_id: '', description: '', quantity: '1', price: '', gst_rate: '18' });
const isBlank = (l: Line) => !l.product_id && !l.description.trim() && !l.price.trim();

/**
 * A new quote or invoice (CRM-39, CRM-11). Nothing is stored and no number is used until it is saved: closing the form leaves no trace.
 * Opened from a contact, company or deal, it starts with that customer; a deal also brings its product lines.
 */
export function NewDocumentDialog({ start, onClose, onCreated }: { start: DocumentStart; onClose: () => void; onCreated: (inv: Invoice) => void }) {
  const { kind } = start;
  const isQuote = kind === 'quote';
  const access = useAccess();
  const [contact, setContact] = useState<ContactChoice | null>(null);
  const [company, setCompany] = useState<CompanyChoice | null>(null);
  const [deal, setDeal] = useState<{ id: string; name: string } | null>(null);
  const [fromDeal, setFromDeal] = useState(true);
  const [starting, setStarting] = useState(!!(start.contact_id || start.company_id || start.deal_id));
  const [startError, setStartError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [states, setStates] = useState<Record<string, string>>({});
  const [products, setProducts] = useState<Product[]>([]);
  const [f, setF] = useState(() => ({ place_of_supply: '', invoice_date: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10), notes: '', terms_conditions: '' }));
  /** null until the person touches it: a quote then gets the company's usual validity. */
  const [lastDay, setLastDay] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([blank(0)]);
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  /** undefined until somebody chooses: the customer's default details are used. */
  /** undefined until somebody chooses: the default seller issues it. */
  const [seller, setSeller] = useState<string | null | undefined>(undefined);
  const [detailSet, setDetailSet] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const fields = useCustomFields(kind);
  const cust = useCustomFieldNodes(kind, custom, setCustom);

  useEffect(() => {
    api<{ products: Product[] }>('/products').then((d) => setProducts(d.products)).catch(() => {});
    api<{ states: Record<string, string> }>('/company').then((d) => setStates(d.states)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!start.contact_id && !start.company_id && !start.deal_id) return;
    let live = true;
    const load = async () => {
      let contactId = start.contact_id;
      let companyId = start.company_id;
      if (start.deal_id) {
        const d = await api<{ id: string; name: string; contact_id: string | null; company_id: string | null }>(`/deals/${start.deal_id}`);
        if (live) setDeal({ id: d.id, name: d.name });
        contactId ??= d.contact_id ?? undefined;
        companyId ??= d.company_id ?? undefined;
      }
      const [person, firm] = await Promise.all([
        contactId ? api<{ id: string; display_name?: string | null; first_name: string; last_name: string | null }>(`/contacts/${contactId}`) : null,
        companyId ? api<{ id: string; name: string }>(`/companies/${companyId}`) : null,
      ]);
      if (!live) return;
      if (person) setContact({ id: person.id, name: person.display_name ?? [person.first_name, person.last_name].filter(Boolean).join(' ') });
      if (firm) setCompany({ id: firm.id, name: firm.name });
      setStartError('');
      setStarting(false);
    };
    load().catch((err) => {
      if (live) setStartError(err instanceof Error ? err.message : 'Could not load the customer');
    });
    return () => {
      live = false;
    };
  }, [start, attempt]);

  // Without the right to set prices a line comes from the catalogue, at its price (CRM-09).
  const mayPrice = hasRight(access, 'catalog_crm_price');
  const title = isQuote ? 'New quote' : 'New invoice';
  if (access && !can(access, kind, 'add'))
    return (
      <Modal title={title} onClose={onClose}>
        <StateBox title="No access">Your role does not let you add {isQuote ? 'quotes' : 'invoices'}. Ask an admin for access.</StateBox>
      </Modal>
    );
  if (starting)
    return (
      <Modal title={title} onClose={onClose}>
        {startError ? (
          <div className="flex flex-col gap-3">
            <p role="alert" className="text-base text-danger-text">{startError}</p>
            <div><Button onClick={() => { setStartError(''); setAttempt((n) => n + 1); }}>Try again</Button></div>
          </div>
        ) : (
          <p role="status">Loading…</p>
        )}
      </Modal>
    );

  const patch = (key: number, part: Partial<Line>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...part } : l)));
  const used = lines.filter((l) => !isBlank(l));
  const taxable = used.reduce((sum, l) => {
    const n = Math.round(Number(l.quantity) * (parseRupees(l.price) ?? 0));
    return sum + (Number.isFinite(n) ? n : 0);
  }, 0);

  const save = async () => {
    setError('');
    const items: Record<string, unknown>[] = [];
    for (const [i, l] of used.entries()) {
      const price = parseRupees(l.price);
      const quantity = Number(l.quantity);
      if (!l.description.trim()) return setError(`Item ${i + 1}: describe the item or pick a product`);
      if (!(quantity > 0)) return setError(`Item ${i + 1}: the quantity must be more than 0`);
      if (price === null) return setError(`Item ${i + 1}: enter the rate in rupees, e.g. 1,250`);
      items.push({ product_id: l.product_id || undefined, description: l.description, quantity, unit_price_in_paise: price, gst_rate: Number(l.gst_rate) });
    }
    try {
      onCreated(
        await api<Invoice>('/invoices', {
          method: 'POST',
          body: {
            invoice_type: kind,
            contact_id: contact?.id,
            company_id: contact ? undefined : company?.id,
            deal_id: deal?.id,
            from_deal: deal ? fromDeal : undefined,
            invoice_date: f.invoice_date || undefined,
            due_date: lastDay === null ? undefined : lastDay || null,
            detail_set_id: detailSet,
            own_company_id: seller,
            place_of_supply: f.place_of_supply || undefined,
            notes: f.notes || undefined,
            terms_conditions: f.terms_conditions || undefined,
            custom: customPayload(fields ?? [], custom),
            line_items: items,
          },
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save it');
    }
  };

  const area = (key: 'notes' | 'terms_conditions', label: string, hint?: string) => (
    <Labeled label={label}>
      <textarea className="min-h-12 rounded-md border border-line bg-surface px-3 py-2 text-base" placeholder={hint} value={f[key]} onChange={(e) => setF((x) => ({ ...x, [key]: e.target.value }))} />
    </Labeled>
  );

  return (
    <Modal title={title} onClose={onClose} wide>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void once(save);
        }}
        onKeyDown={(e) => {
          // Enter in a field moves nothing and saves nothing: an invoice number is only used by the Save button.
          if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault();
        }}
      >
        <p className="text-sm text-ink-500">The number is given when you save. Close this and nothing is kept.</p>
        <SellerSelect value={seller} onChange={setSeller} hint="The number and the GST go by this company. It cannot be changed after saving." />
        <LayoutFields
          entity={kind}
          customNodes={cust.nodes}
          mustShow={cust.mustShow}
          nodes={{
            contact_id: {
              wide: true,
              node: (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div role="group" aria-label="Customer" className="flex flex-col gap-1">
                    <span className="text-sm font-medium text-ink-700">Customer</span>
                    <ContactSelect value={contact} onChange={(c) => { setContact(c); setDetailSet(undefined); }} />
                  </div>
                  <div role="group" aria-label="Company" className="flex flex-col gap-1">
                    <span className="text-sm font-medium text-ink-700">Company</span>
                    <CompanySelect value={company} onChange={(c) => { setCompany(c); if (!contact) setDetailSet(undefined); }} />
                    <p className="text-xs text-ink-500">{contact ? 'Billed to the customer and the company on their contact.' : 'With no customer, the company is billed directly.'}</p>
                  </div>
                  <BillChoice contactId={contact?.id} companyId={contact ? undefined : company?.id} value={detailSet} onChange={setDetailSet} />
                </div>
              ),
            },
            place_of_supply: {
              node: (
                <Labeled label="Place of supply">
                  <select className={fieldClass} value={f.place_of_supply} onChange={(e) => setF((x) => ({ ...x, place_of_supply: e.target.value }))}>
                    <option value="">The customer’s state</option>
                    {Object.entries(states).map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}
                  </select>
                </Labeled>
              ),
            },
            invoice_date: { node: <Labeled label="Date"><input type="date" required className={fieldClass} value={f.invoice_date} onChange={(e) => setF((x) => ({ ...x, invoice_date: e.target.value }))} /></Labeled> },
            due_date: {
              node: (
                <div className="flex flex-col gap-1">
                  <Labeled label={isQuote ? 'Valid until' : 'Due date'}><input type="date" min={f.invoice_date} className={fieldClass} value={lastDay ?? ''} onChange={(e) => setLastDay(e.target.value)} /></Labeled>
                  {isQuote && lastDay === null && <p className="text-xs text-ink-500">Left empty, your usual quote validity is used.</p>}
                </div>
              ),
            },
            notes: { wide: true, node: area('notes', 'Notes for the customer') },
            terms_conditions: { wide: true, node: area('terms_conditions', 'Terms', 'Left empty, your company’s usual terms are used') },
          }}
        />

        {deal && <CarriedFields key={kind} source={{ from: 'deal', id: deal.id, to: kind }} onValues={(v) => setCustom((c) => ({ ...v, ...c }))} />}
        <section aria-label="Items" className="flex flex-col gap-2">
          <h3 className="border-b border-line pb-1 text-sm font-medium text-ink-700">Items</h3>
          {deal && (
            <label className="flex items-center gap-2 text-base">
              <input type="checkbox" checked={fromDeal} onChange={(e) => setFromDeal(e.target.checked)} />
              Bring the products of the deal “{deal.name}”
            </label>
          )}
          {lines.map((l, i) => (
            <div key={l.key} role="group" aria-label={`Item ${i + 1}`} className="grid grid-cols-2 items-end gap-2 rounded-md border border-line p-2 md:grid-cols-12">
              <Labeled label="Product" className="col-span-2 md:col-span-3">
                <select
                  className={fieldClass}
                  value={l.product_id}
                  onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    patch(l.key, p ? { product_id: p.id, description: p.name, price: String(p.price_in_paise / 100), gst_rate: String(Number(p.gst_rate)) } : { product_id: '' });
                  }}
                >
                  <option value="">{mayPrice ? 'Type an item' : 'Choose a product'}</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.name} · {rupees(p.price_in_paise)}</option>)}
                </select>
              </Labeled>
              <Labeled label="Description" className="col-span-2 md:col-span-3"><input className={fieldClass} maxLength={255} value={l.description} onChange={(e) => patch(l.key, { description: e.target.value })} /></Labeled>
              <Labeled label="Qty" className="md:col-span-1"><input inputMode="decimal" className={fieldClass} value={l.quantity} onChange={(e) => patch(l.key, { quantity: e.target.value })} /></Labeled>
              <Labeled label="Rate (₹)" className="md:col-span-2"><input inputMode="decimal" className={fieldClass} disabled={!mayPrice} value={l.price} onChange={(e) => patch(l.key, { price: e.target.value })} /></Labeled>
              <Labeled label="GST %" className="md:col-span-2">
                <select className={fieldClass} value={l.gst_rate} onChange={(e) => patch(l.key, { gst_rate: e.target.value })}>
                  {[...new Set([...GST_SLABS.map(String), l.gst_rate])].map((g) => <option key={g} value={g}>{g}%</option>)}
                </select>
              </Labeled>
              <Button type="button" size="sm" aria-label={`Remove item ${i + 1}`} onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))}>×</Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" size="sm" onClick={() => setLines((all) => [...all, blank(Math.max(-1, ...all.map((l) => l.key)) + 1)])}>Add item</Button>
            <p className="text-sm text-ink-500">Taxable value of these items: <span className="font-medium text-ink">{rupees(taxable)}</span>. GST is worked out when you save.</p>
          </div>
          {products.length === 0 && <p className="text-xs text-ink-500">Tip: add your products in <Link href="/catalog" className="text-primary underline">Catalog</Link> so price, GST and HSN fill in by themselves.</p>}
        </section>

        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>{isQuote ? 'Save quote' : 'Save invoice'}</Button>
        </div>
      </form>
    </Modal>
  );
}
