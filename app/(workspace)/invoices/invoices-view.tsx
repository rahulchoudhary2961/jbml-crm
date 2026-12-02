'use client';

import { useState } from 'react';
import { Button, KpiTile, Card } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatCompactINR, formatINR } from '@/lib/format';
import { invoices, invoiceStats, type Invoice, type InvoiceStatus } from './invoices-data';

const statusColors: Record<InvoiceStatus, string> = {
  Draft: 'bg-surface-muted text-ink-500',
  Sent: 'bg-info-subtle text-info-strong',
  Paid: 'bg-success-subtle text-success-strong',
  Overdue: 'bg-danger-subtle text-danger-strong',
  'Partly paid': 'bg-warning-subtle text-warning-strong',
};

export function InvoicesView() {
  const [tab, setTab] = useState<'invoices' | 'quotes' | 'payments' | 'recurring'>(
    'invoices',
  );
  const [selectedId, setSelectedId] = useState<string | null>(invoices[0].id);

  const selectedInvoice = invoices.find((inv) => inv.id === selectedId);
  const stats = invoiceStats;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Quotes & invoices</h1>
          <p className="text-base text-ink-500">
            GST-ready invoices with UPI, card and net-banking payment links
          </p>
        </div>
        <div className="flex gap-2">
          <Button>New quote</Button>
          <Button variant="primary">New invoice</Button>
        </div>
      </div>

      {/* KPI Cards */}
      {tab === 'invoices' && (
        <div className="grid grid-cols-4 gap-3">
          <KpiTile label="Outstanding" value={formatCompactINR(stats.outstanding.value)} delta={`${stats.outstanding.count} invoices`} />
          <KpiTile
            label="Overdue"
            value={formatCompactINR(stats.overdue.value)}
            delta={`${stats.overdue.count} invoices · oldest ${stats.overdue.oldestDays} days`}
            sentiment="negative"
          />
          <KpiTile label="Paid this month" value={formatCompactINR(stats.paidThisMonth.value)} delta={`${stats.paidThisMonth.count} invoices`} />
          <KpiTile
            label="Average time to pay"
            value={`${stats.avgTimeToPay} days`}
            delta={`down from ${stats.avgTimeToPay + Math.abs(stats.avgTimeToPayChange)} days`}
            trend="down"
            sentiment="positive"
          />
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-6 border-b border-line">
        {(['invoices', 'quotes', 'payments', 'recurring'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              'border-b-2 py-2 text-base font-medium capitalize',
              tab === t ? 'border-primary text-ink' : 'border-transparent text-ink-500',
            )}
          >
            {t}
          </button>
        ))}
      </div>

      {/* Content */}
      {tab === 'invoices' && (
        <div className="flex gap-4">
          {/* Table */}
          <div className="flex-1 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface-subtle text-ink-500">
                <tr>
                  <th className="p-3 text-left">Invoice</th>
                  <th className="p-3 text-left">Client</th>
                  <th className="p-3 text-left">Due</th>
                  <th className="p-3 text-right">Amount</th>
                  <th className="p-3 text-left">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {invoices.map((invoice) => (
                  <tr
                    key={invoice.id}
                    onClick={() => setSelectedId(invoice.id)}
                    className={cn(
                      'cursor-pointer hover:bg-surface-hover',
                      selectedId === invoice.id && 'bg-primary-faint',
                    )}
                  >
                    <td className="whitespace-nowrap p-3">
                      <p className="font-semibold text-ink">{invoice.number}</p>
                      <p className="text-xs text-ink-500">Issued {invoice.issuedDate}</p>
                    </td>
                    <td className="p-3 text-ink-700">{invoice.client}</td>
                    <td className="whitespace-nowrap p-3 text-ink-700">
                      {invoice.dueDate}
                    </td>
                    <td className="whitespace-nowrap p-3 text-right font-semibold text-ink">
                      {formatINR(invoice.amount)}
                    </td>
                    <td className="p-3">
                      <div>
                        <span
                          className={cn(
                            'inline-block rounded-full px-2 py-0.5 text-xs font-medium',
                            statusColors[invoice.status],
                          )}
                        >
                          {invoice.status}
                        </span>
                        {invoice.statusDetail && (
                          <p className="mt-1 text-xs text-ink-500">
                            {invoice.statusDetail}
                          </p>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Right panel: invoice preview */}
          {selectedInvoice && (
            <div className="w-80 rounded-lg border border-line bg-surface-subtle p-4">
              {/* Header */}
              <div className="mb-4 flex items-center gap-3 border-b border-line pb-4">
                <div className="flex h-10 w-10 items-center justify-center rounded bg-surface text-xs font-semibold text-ink-500">
                  [Logo]
                </div>
                <div>
                  <h2 className="text-sm font-semibold">{selectedInvoice.companyName}</h2>
                  <p className="text-xs text-ink-500">
                    {selectedInvoice.companyAddress} · {selectedInvoice.companyGSTIN}
                  </p>
                </div>
              </div>

              {/* Invoice details */}
              <div className="mb-4 space-y-2 text-sm">
                <div>
                  <p className="text-xs text-ink-500">Invoice number</p>
                  <p className="font-semibold">{selectedInvoice.number}</p>
                </div>
                <div>
                  <p className="text-xs text-ink-500">Issued date</p>
                  <p className="font-semibold">{selectedInvoice.issuedDate} 2026</p>
                </div>
              </div>

              {/* Bill to */}
              <div className="mb-4 border-t border-line pt-4">
                <p className="text-xs text-ink-500">Bill to</p>
                <p className="font-semibold text-ink">{selectedInvoice.billedTo}</p>
                <p className="text-xs text-ink-500">
                  {selectedInvoice.billedToAddress} · {selectedInvoice.billedToGSTIN}
                </p>
              </div>

              {/* Line items */}
              {selectedInvoice.lineItems && selectedInvoice.lineItems.length > 0 && (
                <div className="mb-4 border-t border-line pt-4">
                  <div className="space-y-2 text-xs">
                    {selectedInvoice.lineItems.map((item, i) => (
                      <div key={i} className="flex items-start justify-between">
                        <div className="flex-1">
                          <p className="font-medium text-ink">{item.description}</p>
                          {item.quantity > 0 && (
                            <p className="text-ink-500">
                              {item.quantity} {item.unit} × ₹{item.rate}
                            </p>
                          )}
                        </div>
                        <p className="text-right font-medium text-ink">
                          {formatCompactINR(item.amount)}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Totals */}
              <div className="mb-4 border-t border-line pt-4 text-sm">
                {selectedInvoice.discount && selectedInvoice.discount > 0 && (
                  <div className="mb-2 flex justify-between text-ink-500">
                    <span>Discount 5%</span>
                    <span>−{formatCompactINR(selectedInvoice.discount)}</span>
                  </div>
                )}
                {selectedInvoice.taxableValue && (
                  <div className="mb-2 flex justify-between text-ink-700">
                    <span>Taxable value</span>
                    <span>{formatCompactINR(selectedInvoice.taxableValue)}</span>
                  </div>
                )}
                {selectedInvoice.taxRate && selectedInvoice.taxableValue && (
                  <div className="mb-3 flex justify-between border-t border-line pt-2 text-ink-700">
                    <span>IGST {selectedInvoice.taxRate}%</span>
                    <span>
                      {formatCompactINR(
                        (selectedInvoice.taxableValue * selectedInvoice.taxRate) / 100,
                      )}
                    </span>
                  </div>
                )}
                <div className="flex justify-between border-t border-line pt-2 font-semibold text-ink">
                  <span>Total</span>
                  <span>{formatINR(selectedInvoice.amount)}</span>
                </div>
              </div>

              {/* Payment section */}
              <div className="mb-4 border-t border-line pt-4">
                <p className="text-xs font-semibold text-ink-500">Pay online</p>
                <p className="mt-1 font-semibold text-ink">
                  {formatINR(selectedInvoice.amount)}
                </p>
                <p className="text-xs text-ink-500">
                  UPI, cards or net banking · your-domain/pay/{selectedInvoice.number.split('-')[2]}
                </p>
              </div>

              {/* Action buttons */}
              <div className="space-y-2">
                <Button size="sm" className="w-full">
                  Send on WhatsApp
                </Button>
                <Button size="sm" className="w-full">
                  Send by email
                </Button>
                <Button size="sm" className="w-full" disabled title="Download needs PDF generation backend">
                  Download PDF
                </Button>
                <Button size="sm" className="w-full" disabled title="Recording payments needs backend">
                  Record payment
                </Button>
              </div>

              {/* Footer */}
              <p className="mt-4 text-xs text-ink-500">
                When the payment arrives, the invoice is marked paid and the deal moves to
                Won automatically.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Placeholder tabs */}
      {(tab === 'quotes' || tab === 'payments' || tab === 'recurring') && (
        <div className="rounded-lg border border-line bg-surface px-6 py-12 text-center">
          <p className="text-md font-semibold capitalize">
            {tab} view is not built yet
          </p>
          <p className="mt-2 text-base text-ink-500">
            For now, use the Invoices tab to manage payments.
          </p>
        </div>
      )}
    </div>
  );
}
