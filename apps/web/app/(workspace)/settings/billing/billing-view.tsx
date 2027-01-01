'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button, KpiTile, StatusChip } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { useMe } from '@/lib/session';
import { ErrorState } from '../../tasks/task-ui';

// PRD "Plans, pricing and limits" (prices before 18% GST).
const PLANS = [
  { id: 'free', name: 'Free', price: 0, users: 5, admins: 1, storage: '5 GB', pipelines: '1' },
  { id: 'start', name: 'Start', price: 2490, users: 10, admins: 2, storage: '50 GB', pipelines: '2' },
  { id: 'standard', name: 'Standard', price: 6990, users: 50, admins: 3, storage: '100 GB', pipelines: '10' },
  { id: 'professional', name: 'Professional', price: 13990, users: 100, admins: 5, storage: '1 TB', pipelines: 'Unlimited' },
  { id: 'enterprise', name: 'Enterprise', price: null, users: 250, admins: null, storage: 'Unlimited', pipelines: 'Unlimited' },
] as const;
const inr = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n);

/** Billing and plan (ADM-15): the real plan and usage. Paying online needs a payment gateway. */
export function BillingView() {
  const me = useMe();
  const [pipelines, setPipelines] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<unknown[]>('/deals/pipelines').then((p) => setPipelines(p.length)).catch(setError);
  }, []);

  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="billing" onRetry={() => location.reload()} /></div>;
  if (!me?.seats) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading…</div>;

  const plan = PLANS.find((p) => p.id === me.company.plan) ?? PLANS[0];
  const s = me.seats;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-6">
      <div>
        <h1 className="text-3xl font-semibold">Billing &amp; plan</h1>
        <p className="text-base text-ink-500">Your plan, what it includes and what you use.</p>
      </div>

      <section className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-line bg-surface p-6">
        <div>
          <h2 className="mb-1 text-xl font-semibold">{plan.name} plan</h2>
          <p className="text-base text-ink-500">
            {plan.price === null ? 'Custom price' : plan.price === 0 ? 'Free' : `${inr(plan.price)} / month + 18% GST`} · {s.seat_limit} users · {plan.storage} storage
          </p>
        </div>
        <StatusChip tone="success">Active</StatusChip>
      </section>

      <div>
        <h2 className="mb-3 text-lg font-semibold">Usage</h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <KpiTile label="Users" value={String(s.used)} delta={`of ${s.seat_limit}${s.pending ? ` · ${s.pending} invited` : ''}`} sentiment={s.free === 0 ? 'negative' : 'neutral'} />
          <KpiTile label="Admins" value={String(s.admins)} delta={`of ${s.admin_limit}`} />
          <KpiTile label="Sales pipelines" value={pipelines === null ? '…' : String(pipelines)} delta={`of ${plan.pipelines}`} />
        </div>
        {s.free === 0 && (
          <p className="mt-2 rounded-lg border border-warning-line bg-warning-faint p-3 text-base text-warning-strong">
            All seats are in use. Upgrade the plan to invite more people, or <Link href="/settings/team" className="underline">deactivate someone</Link>.
          </p>
        )}
      </div>

      <div>
        <h2 className="mb-3 text-lg font-semibold">Plans</h2>
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="bg-surface-subtle text-ink-500">
              <tr>
                <th className="p-3 text-left">Plan</th>
                <th className="p-3 text-right">Price / month</th>
                <th className="p-3 text-right">With 18% GST</th>
                <th className="p-3 text-right">Users</th>
                <th className="p-3 text-right">Admins</th>
                <th className="p-3 text-right">Storage</th>
                <th className="p-3 text-right">Pipelines</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {PLANS.map((p) => (
                <tr key={p.id} className={cn(p.id === plan.id && 'bg-surface-subtle')}>
                  <td className="p-3 font-medium">{p.name}</td>
                  <td className="p-3 text-right">{p.price === null ? 'Custom' : inr(p.price)}</td>
                  <td className="p-3 text-right">{p.price === null ? '—' : inr(Math.round(p.price * 1.18))}</td>
                  <td className="p-3 text-right">{p.users}{p.id === 'enterprise' ? '+' : ''}</td>
                  <td className="p-3 text-right">{p.admins ?? 'Unlimited'}</td>
                  <td className="p-3 text-right">{p.storage}</td>
                  <td className="p-3 text-right">{p.pipelines}</td>
                  <td className="p-3 text-right">
                    {p.id === plan.id ? (
                      <span className="text-ink-500">Current</span>
                    ) : (
                      <Button size="sm" disabled title="Paying online needs the payment gateway (Razorpay), which isn't connected yet.">
                        Choose
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-sm text-ink-500">
          Changing plans online comes once the payment gateway (Razorpay) is connected. Bills will appear here as GST invoices.
        </p>
      </div>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Bills</h2>
        <p className="rounded-lg border border-line bg-surface p-4 text-base text-ink-500">
          {plan.price === 0 ? "You're on the Free plan, so there are no bills." : 'No bills yet.'}
        </p>
      </section>
    </div>
  );
}
