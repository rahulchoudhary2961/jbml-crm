'use client';

import { useState, useEffect } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  Cell,
  PieChart,
  Pie,
} from 'recharts';
import { Button, KpiTile } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatCompactINR, formatINR } from '@/lib/format';

interface DashboardData {
  leads: { total: number; conversion_rate_percent: number; by_status: Record<string, number> };
  deals: { total: number; total_value_in_rupees: string; by_stage: Array<{ stage: string; count: number; value_in_rupees: string }> };
  contacts: { total_contacts: number; total_companies: number };
  revenue: { realized_revenue_in_rupees: string; pending_revenue_in_rupees: string; total_invoiced_in_rupees: string; invoice_count: number };
  funnel: Record<string, number>;
}

const COLORS = ['#4F46E5', '#7C3AED', '#EC4899', '#F59E0B', '#10B981'];

export function AnalyticsView() {
  const [tab, setTab] = useState<'overview' | 'sales' | 'team' | 'marketing' | 'bi'>(
    'overview',
  );
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchDashboard = async () => {
      try {
        const tenantId = localStorage.getItem('tenantId') || '';
        const res = await fetch('/api/dashboard', {
          headers: { 'X-Tenant-ID': tenantId },
        });
        const data = await res.json();
        setDashboard(data);
      } catch (error) {
        console.error('Failed to fetch dashboard:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchDashboard();
  }, []);

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Analytics</h1>
          <p className="text-base text-ink-500">
            Sales, team and marketing reports · build your own in BI dashboards
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm">Export</Button>
          <Button variant="primary">New dashboard</Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-6 border-b border-line">
        {(['overview', 'sales', 'team', 'marketing', 'bi'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              'border-b-2 py-2 text-base font-medium capitalize',
              tab === t ? 'border-primary text-ink' : 'border-transparent text-ink-500',
            )}
          >
            {t === 'bi' ? 'BI dashboards' : t}
          </button>
        ))}
      </div>

      {/* Filters */}
      {tab === 'overview' && (
        <div className="flex gap-2">
          <select className="h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring">
            <option>This quarter</option>
          </select>
          <select className="h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring">
            <option>Pipeline: All</option>
          </select>
          <select className="h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring">
            <option>Team: All</option>
          </select>
        </div>
      )}

      {/* Content */}
      {tab === 'overview' && (
        <div className="flex flex-col gap-4">
          {loading || !dashboard ? (
            <p className="p-4 text-ink-500">Loading dashboard...</p>
          ) : (
            <>
              {/* KPI Cards */}
              <div className="grid grid-cols-5 gap-3">
                <KpiTile
                  label="Total Revenue"
                  value={formatCompactINR(parseFloat(dashboard.revenue.total_invoiced_in_rupees))}
                  delta={`${dashboard.revenue.invoice_count} invoices`}
                />
                <KpiTile
                  label="Conversion Rate"
                  value={`${dashboard.leads.conversion_rate_percent}%`}
                  delta={`${dashboard.leads.total} leads`}
                  sentiment={dashboard.leads.conversion_rate_percent > 20 ? 'positive' : 'neutral'}
                />
                <KpiTile
                  label="Open Deals"
                  value={formatCompactINR(parseFloat(dashboard.deals.total_value_in_rupees))}
                  delta={`${dashboard.deals.total} deals`}
                />
                <KpiTile
                  label="Total Contacts"
                  value={dashboard.contacts.total_contacts}
                  delta={`${dashboard.contacts.total_companies} companies`}
                  sentiment="neutral"
                />
                <KpiTile
                  label="Pending Revenue"
                  value={formatCompactINR(parseFloat(dashboard.revenue.pending_revenue_in_rupees))}
                  delta={`vs ₹${dashboard.revenue.realized_revenue_in_rupees} realized`}
                  sentiment="neutral"
                />
              </div>

              {/* Funnel and stages charts */}
              <div className="grid grid-cols-2 gap-4">
                {/* Sales funnel */}
                <div className="rounded-lg border border-line bg-surface-subtle p-4">
                  <h2 className="mb-4 text-base font-semibold">Sales Funnel</h2>
                  <div className="space-y-3">
                    {Object.entries(dashboard.funnel).map(([stage, count], idx) => {
                      const max = Math.max(...Object.values(dashboard.funnel));
                      const percentage = (count / max) * 100;
                      return (
                        <div key={stage}>
                          <div className="mb-1 flex justify-between text-xs">
                            <span className="capitalize font-medium text-ink">{stage}</span>
                            <span className="text-ink-500">{count}</span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-surface">
                            <div
                              className="h-full"
                              style={{
                                width: `${percentage}%`,
                                backgroundColor: COLORS[idx % COLORS.length],
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Deal stages breakdown */}
                <div className="rounded-lg border border-line bg-surface-subtle p-4">
                  <h2 className="mb-4 text-base font-semibold">Pipeline by Stage</h2>
                  <div className="space-y-2 text-sm">
                    {dashboard.deals.by_stage.map((stage, idx) => (
                      <div key={stage.stage} className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div
                            className="h-3 w-3 rounded"
                            style={{ backgroundColor: COLORS[idx % COLORS.length] }}
                          />
                          <span className="text-ink">{stage.stage}</span>
                        </div>
                        <div className="text-right">
                          <p className="font-medium text-ink">{stage.count}</p>
                          <p className="text-xs text-ink-500">₹{stage.value_in_rupees}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Status breakdown */}
              <div className="rounded-lg border border-line bg-surface-subtle p-4">
                <h2 className="mb-4 text-base font-semibold">Lead Status Distribution</h2>
                <div className="space-y-2">
                  {Object.entries(dashboard.leads.by_status).map(([status, count], idx) => {
                    const total = dashboard.leads.total;
                    const percentage = (count / total) * 100;
                    return (
                      <div key={status}>
                        <div className="mb-1 flex justify-between text-xs">
                          <span className="capitalize font-medium text-ink">{status}</span>
                          <span className="text-ink-500">{count} ({percentage.toFixed(0)}%)</span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-surface">
                          <div
                            className="h-full"
                            style={{
                              width: `${percentage}%`,
                              backgroundColor: COLORS[idx % COLORS.length],
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
          </div>
      )}

      {/* Placeholder tabs */}
      {(tab === 'sales' || tab === 'team' || tab === 'marketing' || tab === 'bi') && (
        <div className="rounded-lg border border-line bg-surface px-6 py-12 text-center">
          <p className="text-md font-semibold capitalize">
            {tab === 'bi' ? 'BI dashboards' : tab} view coming soon
          </p>
          <p className="mt-2 text-base text-ink-500">
            The overview dashboard shows real-time pipeline data.
          </p>
        </div>
      )}
    </div>
  );
}
