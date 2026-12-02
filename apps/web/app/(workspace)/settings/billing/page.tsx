import { Button, Card, KpiTile } from '@/components/ui';
import { CreditCard, Download, AlertCircle } from 'lucide-react';

export const metadata = { title: 'Billing & subscription · [Your Brand]' };

export default function BillingPage() {
  return (
    <div className="mx-auto flex max-w-design flex-col gap-6">
      <div>
        <h1 className="text-3xl font-semibold">Billing & subscription</h1>
        <p className="text-base text-ink-500">Manage your plan, usage, and payment method</p>
      </div>

      {/* Current plan */}
      <Card className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold mb-2">Professional plan</h2>
            <p className="text-base text-ink-500 mb-4">
              ₹13,990 <span className="text-sm">/month</span> · 100 users · 1 TB storage
            </p>
            <p className="text-sm text-ink-500">
              Renews on <span className="font-medium">15 January 2027</span>
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <Button>Change plan</Button>
            <Button size="sm" variant="ghost">View invoice</Button>
          </div>
        </div>
      </Card>

      {/* Usage KPIs */}
      <div>
        <h3 className="text-lg font-semibold mb-3">Current usage</h3>
        <div className="grid grid-cols-4 gap-3">
          <KpiTile label="Users" value="47" delta="of 100" />
          <KpiTile label="Storage" value="287 GB" delta="of 1 TB" />
          <KpiTile label="Automation rules" value="18" delta="of Unlimited" />
          <KpiTile label="Telephony" value="1,420 min" delta="of 2,000 this month" />
        </div>
      </div>

      {/* Payment method */}
      <Card className="p-6">
        <div className="flex items-start justify-between gap-4 mb-4">
          <h3 className="text-lg font-semibold">Payment method</h3>
          <Button size="sm" variant="ghost">Edit</Button>
        </div>
        <div className="flex items-center gap-3 p-3 rounded-lg bg-surface">
          <CreditCard size={20} className="text-ink-500" />
          <div>
            <p className="font-medium">Visa ending in 4242</p>
            <p className="text-sm text-ink-500">Expires 12/26</p>
          </div>
        </div>
      </Card>

      {/* Billing history */}
      <div>
        <h3 className="text-lg font-semibold mb-3">Billing history</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-surface-subtle text-ink-500">
              <tr>
                <th className="p-3 text-left">Date</th>
                <th className="p-3 text-left">Description</th>
                <th className="p-3 text-right">Amount</th>
                <th className="p-3 text-left">Status</th>
                <th className="p-3 text-center">Invoice</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {[
                { date: '15 Nov 2026', desc: 'Professional plan', amount: '₹13,990', status: 'Paid', invoice: 'INV-2026-0847' },
                { date: '15 Oct 2026', desc: 'Professional plan', amount: '₹13,990', status: 'Paid', invoice: 'INV-2026-0721' },
                { date: '15 Sep 2026', desc: 'Professional plan', amount: '₹13,990', status: 'Paid', invoice: 'INV-2026-0592' },
                { date: '15 Aug 2026', desc: 'Professional plan', amount: '₹13,990', status: 'Paid', invoice: 'INV-2026-0481' },
              ].map((row) => (
                <tr key={row.date} className="hover:bg-surface-hover">
                  <td className="p-3 font-medium">{row.date}</td>
                  <td className="p-3">{row.desc}</td>
                  <td className="p-3 text-right font-semibold">{row.amount}</td>
                  <td className="p-3">
                    <span className="inline-block rounded-full bg-success-subtle px-2 py-0.5 text-xs font-medium text-success-strong">
                      {row.status}
                    </span>
                  </td>
                  <td className="p-3 text-center">
                    <a href="#" className="text-primary hover:underline flex items-center justify-center gap-1">
                      <Download size={14} />
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add-ons */}
      <Card className="p-6 border-info-line bg-info-faint">
        <div className="flex gap-3">
          <AlertCircle size={20} className="text-info-strong shrink-0 mt-0.5" />
          <div>
            <h4 className="font-semibold text-info-strong mb-1">Need more capacity?</h4>
            <p className="text-sm text-info-strong mb-3">
              Add extra users, storage, telephony minutes, or AI credits to your plan.
            </p>
            <Button size="sm">View add-ons</Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
