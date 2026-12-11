'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { formatDay, rupees } from '@/lib/deals';
import { amountInWords, upiLink, type Invoice } from '@/lib/invoices';

/** Printable GST quote or tax invoice (CRM-11). Use the browser's "Save as PDF". */
export function PrintInvoice({ id }: { id: string }) {
  const [inv, setInv] = useState<Invoice | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<Invoice>(`/invoices/${id}`).then(setInv).catch((e: Error) => setError(e.message));
  }, [id]);

  if (error) return <p role="alert" className="p-8 text-danger-text">{error}</p>;
  if (!inv) return <p role="status" className="p-8 text-ink-500">Loading…</p>;

  const isQuote = inv.invoice_type === 'quote';
  const intra = inv.igst_amount_in_paise === 0;
  const s = inv.seller;
  const upi = upiLink(inv);
  // Tax per rate, as GST invoices show it.
  const byRate = new Map<number, { taxable: number }>();
  for (const l of inv.line_items) {
    const r = Number(l.gst_rate);
    byRate.set(r, { taxable: (byRate.get(r)?.taxable ?? 0) + l.line_total_in_paise });
  }

  return (
    <div className="min-h-screen bg-surface-subtle py-6 print:bg-surface print:py-0">
      <div className="mx-auto mb-4 flex max-w-3xl justify-end gap-2 print:hidden">
        <button type="button" onClick={() => window.print()} className="h-9 rounded-md bg-ink px-4 text-base font-medium text-white">
          Print / Save as PDF
        </button>
      </div>
      <article className="mx-auto flex max-w-3xl flex-col gap-4 bg-surface p-8 text-sm text-ink print:p-0">
        <header className="flex justify-between gap-4 border-b border-line pb-4">
          <div>
            <h1 className="text-2xl font-semibold">{s.name}</h1>
            {s.address && <p className="whitespace-pre-wrap">{s.address}</p>}
            {s.gstin && <p>GSTIN: {s.gstin}</p>}
            {s.state_name && <p>State: {s.state_name} ({s.state})</p>}
            {(s.phone || s.email) && <p>{[s.phone, s.email].filter(Boolean).join(' · ')}</p>}
          </div>
          <div className="text-right">
            <p className="text-xl font-semibold uppercase">{isQuote ? 'Quotation' : 'Tax invoice'}</p>
            <p>No. {inv.invoice_number}</p>
            <p>Date: {formatDay(inv.invoice_date)}</p>
            {inv.due_date && <p>{isQuote ? 'Valid until' : 'Due'}: {formatDay(inv.due_date)}</p>}
            {inv.status === 'cancelled' && <p className="font-semibold text-danger-text">CANCELLED</p>}
          </div>
        </header>

        <section className="flex justify-between gap-4">
          <div>
            <p className="text-xs uppercase text-ink-500">Bill to</p>
            <p className="font-medium">{inv.bill_to_name ?? '—'}</p>
            {inv.bill_to_address && <p className="whitespace-pre-wrap">{inv.bill_to_address}</p>}
            {inv.bill_to_gstin && <p>GSTIN: {inv.bill_to_gstin}</p>}
            {inv.bill_to_phone && <p>{inv.bill_to_phone}</p>}
          </div>
          <div className="text-right">
            <p className="text-xs uppercase text-ink-500">Place of supply</p>
            <p>{inv.place_of_supply_name ? `${inv.place_of_supply_name} (${inv.place_of_supply})` : '—'}</p>
          </div>
        </section>

        <table className="w-full border-collapse">
          <thead>
            <tr className="border-y border-line text-left">
              <th className="py-2">#</th>
              <th className="py-2">Item</th>
              <th className="py-2">HSN/SAC</th>
              <th className="py-2 text-right">Qty</th>
              <th className="py-2 text-right">Rate</th>
              <th className="py-2 text-right">GST</th>
              <th className="py-2 text-right">Taxable value</th>
            </tr>
          </thead>
          <tbody>
            {inv.line_items.map((l, i) => (
              <tr key={l.id} className="border-b border-line">
                <td className="py-2">{i + 1}</td>
                <td className="py-2">{l.description}</td>
                <td className="py-2">{l.hsn_sac_code ?? ''}</td>
                <td className="py-2 text-right">{Number(l.quantity)} {l.unit ?? ''}</td>
                <td className="py-2 text-right">{rupees(l.unit_price_in_paise)}</td>
                <td className="py-2 text-right">{Number(l.gst_rate)}%</td>
                <td className="py-2 text-right">{rupees(l.line_total_in_paise)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="flex justify-between gap-6">
          <table className="text-xs">
            <thead>
              <tr className="text-left text-ink-500">
                <th className="pr-4">Rate</th>
                <th className="pr-4 text-right">Taxable</th>
                {intra ? <><th className="pr-4 text-right">CGST</th><th className="text-right">SGST</th></> : <th className="text-right">IGST</th>}
              </tr>
            </thead>
            <tbody>
              {[...byRate.entries()].map(([rate, v]) => {
                const tax = Math.round((v.taxable * rate) / 100);
                return (
                  <tr key={rate}>
                    <td className="pr-4">{rate}%</td>
                    <td className="pr-4 text-right">{rupees(v.taxable)}</td>
                    {intra ? <><td className="pr-4 text-right">{rupees(Math.round(tax / 2))}</td><td className="text-right">{rupees(tax - Math.round(tax / 2))}</td></> : <td className="text-right">{rupees(tax)}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <dl className="grid w-64 grid-cols-2 gap-1">
            <dt>Taxable value</dt><dd className="text-right">{rupees(inv.subtotal_in_paise)}</dd>
            {intra ? (
              <><dt>CGST</dt><dd className="text-right">{rupees(inv.cgst_amount_in_paise)}</dd><dt>SGST</dt><dd className="text-right">{rupees(inv.sgst_amount_in_paise)}</dd></>
            ) : (
              <><dt>IGST</dt><dd className="text-right">{rupees(inv.igst_amount_in_paise)}</dd></>
            )}
            <dt className="border-t border-line pt-1 font-semibold">Total</dt><dd className="border-t border-line pt-1 text-right font-semibold">{rupees(inv.total_in_paise)}</dd>
            {!isQuote && inv.paid_amount_in_paise > 0 && (
              <><dt>Paid</dt><dd className="text-right">{rupees(inv.paid_amount_in_paise)}</dd><dt className="font-semibold">Balance due</dt><dd className="text-right font-semibold">{rupees(inv.total_in_paise - inv.paid_amount_in_paise)}</dd></>
            )}
          </dl>
        </div>
        <p className="italic">{amountInWords(inv.total_in_paise)}</p>

        {(s.bank_details || s.upi_id) && !isQuote && (
          <section>
            <p className="text-xs uppercase text-ink-500">How to pay</p>
            {s.bank_details && <p className="whitespace-pre-wrap">{s.bank_details}</p>}
            {s.upi_id && (
              <p>
                UPI: {s.upi_id}
                {upi && (
                  <>
                    {' '}· <a href={upi} className="text-primary underline print:no-underline">Pay {rupees(inv.total_in_paise - inv.paid_amount_in_paise)} by UPI</a>
                  </>
                )}
              </p>
            )}
          </section>
        )}
        {inv.notes && <p className="whitespace-pre-wrap">{inv.notes}</p>}
        {inv.terms_conditions && (
          <section>
            <p className="text-xs uppercase text-ink-500">Terms</p>
            <p className="whitespace-pre-wrap">{inv.terms_conditions}</p>
          </section>
        )}
        <footer className="mt-8 flex justify-end">
          <div className="text-center">
            <p>For {s.name}</p>
            <p className="mt-10 border-t border-line pt-1 text-xs text-ink-500">Authorised signatory</p>
          </div>
        </footer>
      </article>
    </div>
  );
}
