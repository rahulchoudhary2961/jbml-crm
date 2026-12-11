'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button, KpiTile } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatCompactINR, formatINR } from '@/lib/format';
import { apiFetch } from '@/lib/api-client';

const statusColors: Record<string, string> = {
  draft: 'bg-surface-muted text-ink-500',
  sent: 'bg-info-subtle text-info-strong',
  paid: 'bg-success-subtle text-success-strong',
  overdue: 'bg-danger-subtle text-danger-strong',
  partial: 'bg-warning-subtle text-warning-strong',
};

interface LineItem {
  id: string;
  description: string;
  quantity: number;
  unit_price_in_paise: number;
  gst_rate: number;
  line_total_in_paise: number;
}

interface Invoice {
  id: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  status: string;
  total_in_paise: number;
  cgst_amount_in_paise: number;
  sgst_amount_in_paise: number;
  igst_amount_in_paise: number;
  subtotal_in_paise: number;
  payment_status: string;
  paid_amount_in_paise: number;
  last_paid_at?: string | null;
  line_items?: LineItem[];
}

export function InvoicesView() {
  const [tab, setTab] = useState<'invoices' | 'quotes' | 'payments' | 'recurring'>(
    'invoices',
  );
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  // Today's date in IST (YYYY-MM-DD), fixed when the page opens.
  const [todayIST] = useState(() =>
    new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10),
  );

  const stats = useMemo(() => {
    const monthIST = todayIST.slice(0, 7);
    const toIstDate = (iso: string) =>
      new Date(new Date(iso).getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
    const s = {
      outstanding: { value: 0, count: 0 },
      overdue: { value: 0, count: 0 },
      paidThisMonth: { value: 0, count: 0 },
    };
    for (const inv of invoices) {
      const due = (inv.total_in_paise || 0) - (inv.paid_amount_in_paise || 0);
      if (inv.payment_status !== 'paid' && due > 0) {
        s.outstanding.value += due;
        s.outstanding.count++;
        if (inv.due_date && inv.due_date < todayIST) {
          s.overdue.value += due;
          s.overdue.count++;
        }
      }
      if (
        inv.payment_status === 'paid' &&
        inv.last_paid_at &&
        toIstDate(inv.last_paid_at).startsWith(monthIST)
      ) {
        s.paidThisMonth.value += inv.total_in_paise || 0;
        s.paidThisMonth.count++;
      }
    }
    return s;
  }, [invoices, todayIST]);

  useEffect(() => {
    const fetchInvoices = async () => {
      try {
        const data = await apiFetch('/api/invoices?type=invoice');
        setInvoices(data.invoices || []);
        if (data.invoices?.length > 0) {
          setSelectedId(data.invoices[0].id);
        }
      } catch (error) {
        console.error('Failed to fetch invoices:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchInvoices();
  }, []);

  useEffect(() => {
    const fetchSelected = async () => {
      if (!selectedId) return;
      try {
        const data = await apiFetch(`/api/invoices/${selectedId}`);
        setSelectedInvoice(data);
      } catch (error) {
        console.error('Failed to fetch invoice:', error);
      }
    };

    fetchSelected();
  }, [selectedId]);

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
          <KpiTile
            label="Outstanding"
            value={formatCompactINR(stats.outstanding.value / 100)}
            delta={`${stats.outstanding.count} invoices`}
          />
          <KpiTile
            label="Overdue"
            value={formatCompactINR(stats.overdue.value / 100)}
            delta={`${stats.overdue.count} invoices`}
            sentiment="negative"
          />
          <KpiTile
            label="Paid this month"
            value={formatCompactINR(stats.paidThisMonth.value / 100)}
            delta={`${stats.paidThisMonth.count} invoices`}
          />
          <KpiTile
            label="Total Revenue"
            value={formatCompactINR(invoices.reduce((sum, inv) => sum + (inv.total_in_paise || 0), 0) / 100)}
            delta={`${invoices.length} invoices`}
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
            {loading ? (
              <p className="p-4 text-ink-500">Loading invoices...</p>
            ) : invoices.length === 0 ? (
              <p className="p-4 text-ink-500">No invoices yet. Create one to get started.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-surface-subtle text-ink-500">
                  <tr>
                    <th className="p-3 text-left">Invoice</th>
                    <th className="p-3 text-left">Date</th>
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
                        <p className="font-semibold text-ink">{invoice.invoice_number}</p>
                      </td>
                      <td className="p-3 text-ink-700">
                        {invoice.invoice_date ? new Date(invoice.invoice_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                      </td>
                      <td className="whitespace-nowrap p-3 text-ink-700">
                        {invoice.due_date ? new Date(invoice.due_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                      </td>
                      <td className="whitespace-nowrap p-3 text-right font-semibold text-ink">
                        {formatINR(invoice.total_in_paise / 100)}
                      </td>
                      <td className="p-3">
                        <span
                          className={cn(
                            'inline-block rounded-full px-2 py-0.5 text-xs font-medium capitalize',
                            statusColors[invoice.status] || 'bg-surface-muted text-ink-500',
                          )}
                        >
                          {invoice.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Right panel: invoice preview */}
          {selectedInvoice && (
            <div className="w-80 rounded-lg border border-line bg-surface-subtle p-4">
              {/* Header */}
              <div className="mb-4 border-b border-line pb-4">
                <h2 className="text-sm font-semibold">Invoice Details</h2>
              </div>

              {/* Invoice details */}
              <div className="mb-4 space-y-2 text-sm">
                <div>
                  <p className="text-xs text-ink-500">Invoice number</p>
                  <p className="font-semibold">{selectedInvoice.invoice_number}</p>
                </div>
                <div>
                  <p className="text-xs text-ink-500">Issued date</p>
                  <p className="font-semibold">
                    {selectedInvoice.invoice_date ? new Date(selectedInvoice.invoice_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                  </p>
                </div>
                {selectedInvoice.due_date && (
                  <div>
                    <p className="text-xs text-ink-500">Due date</p>
                    <p className="font-semibold">
                      {new Date(selectedInvoice.due_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </p>
                  </div>
                )}
              </div>

              {/* Line items */}
              {selectedInvoice.line_items && selectedInvoice.line_items.length > 0 && (
                <div className="mb-4 border-t border-line pt-4">
                  <p className="mb-2 text-xs font-semibold text-ink-500">Line items</p>
                  <div className="space-y-2 text-xs">
                    {selectedInvoice.line_items.map((item) => (
                      <div key={item.id} className="flex items-start justify-between">
                        <div className="flex-1">
                          <p className="font-medium text-ink">{item.description}</p>
                          {item.quantity > 0 && (
                            <p className="text-ink-500">
                              {item.quantity} × ₹{formatINR(item.unit_price_in_paise / 100)}
                            </p>
                          )}
                        </div>
                        <p className="text-right font-medium text-ink">
                          {formatINR(item.line_total_in_paise / 100)}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Totals */}
              <div className="mb-4 border-t border-line pt-4 text-sm">
                <div className="mb-2 flex justify-between text-ink-700">
                  <span>Subtotal</span>
                  <span>{formatINR(selectedInvoice.subtotal_in_paise / 100)}</span>
                </div>
                {(selectedInvoice.cgst_amount_in_paise || 0) > 0 && (
                  <div className="mb-2 flex justify-between text-ink-700">
                    <span>CGST</span>
                    <span>{formatINR(selectedInvoice.cgst_amount_in_paise / 100)}</span>
                  </div>
                )}
                {(selectedInvoice.sgst_amount_in_paise || 0) > 0 && (
                  <div className="mb-2 flex justify-between text-ink-700">
                    <span>SGST</span>
                    <span>{formatINR(selectedInvoice.sgst_amount_in_paise / 100)}</span>
                  </div>
                )}
                {(selectedInvoice.igst_amount_in_paise || 0) > 0 && (
                  <div className="mb-2 flex justify-between text-ink-700">
                    <span>IGST</span>
                    <span>{formatINR(selectedInvoice.igst_amount_in_paise / 100)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t border-line pt-2 font-semibold text-ink">
                  <span>Total</span>
                  <span>{formatINR(selectedInvoice.total_in_paise / 100)}</span>
                </div>
              </div>

              {/* Payment section */}
              <div className="mb-4 border-t border-line pt-4">
                <p className="text-xs font-semibold text-ink-500">Payment</p>
                <div className="mt-2 flex items-center justify-between">
                  <div>
                    <p className="text-xs text-ink-500">Paid</p>
                    <p className="font-semibold text-ink">
                      {formatINR(selectedInvoice.paid_amount_in_paise / 100)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-ink-500">Pending</p>
                    <p className="font-semibold text-ink">
                      {formatINR((selectedInvoice.total_in_paise - selectedInvoice.paid_amount_in_paise) / 100)}
                    </p>
                  </div>
                </div>
                <div className="mt-2">
                  <span
                    className={cn(
                      'inline-block rounded-full px-2 py-0.5 text-xs font-medium capitalize',
                      statusColors[selectedInvoice.payment_status] || 'bg-surface-muted text-ink-500',
                    )}
                  >
                    {selectedInvoice.payment_status}
                  </span>
                </div>
              </div>

              {/* Action buttons */}
              <div className="space-y-2">
                <Button size="sm" className="w-full">
                  Send on WhatsApp
                </Button>
                <Button size="sm" className="w-full">
                  Send by email
                </Button>
                <Button size="sm" className="w-full">
                  Record payment
                </Button>
              </div>

              {/* Footer */}
              <p className="mt-4 text-xs text-ink-500">
                GST-compliant invoice. Mark as paid to move deal to Won.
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
