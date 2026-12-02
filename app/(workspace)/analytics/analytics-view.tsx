'use client';

import { useState } from 'react';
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
} from 'recharts';
import { Button, KpiTile } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatCompactINR, formatINR } from '@/lib/format';
import {
  stats,
  revenueByMonth,
  salesFunnel,
  revenueBySource,
  teamPerformance,
  marketingChannels,
} from './analytics-data';

export function AnalyticsView() {
  const [tab, setTab] = useState<'overview' | 'sales' | 'team' | 'marketing' | 'bi'>(
    'overview',
  );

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
          {/* KPI Cards */}
          <div className="grid grid-cols-5 gap-3">
            <KpiTile
              label="Revenue this quarter"
              value={formatCompactINR(stats.revenueThisQuarter.value)}
              delta={`${stats.revenueThisQuarter.change}% vs last quarter`}
              trend="up"
              sentiment="positive"
            />
            <KpiTile
              label="Win rate"
              value={`${stats.winRate.value}%`}
              delta={`↑ ${stats.winRate.change} points`}
              trend="up"
              sentiment="positive"
            />
            <KpiTile
              label="Average deal"
              value={formatCompactINR(stats.averageDeal.value)}
              delta="No change"
              sentiment="neutral"
            />
            <KpiTile
              label="Sales cycle"
              value={`${stats.salesCycle.value} days`}
              delta={`↓ ${stats.salesCycle.change} days faster`}
              trend="down"
              sentiment="positive"
            />
            <KpiTile
              label="New leads"
              value={stats.newLeads.value.toLocaleString('en-IN')}
              delta={stats.newLeads.month}
              sentiment="neutral"
            />
          </div>

          {/* Charts */}
          <div className="grid grid-cols-2 gap-4">
            {/* Revenue by month */}
            <div className="rounded-lg border border-line bg-surface-subtle p-4">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold">Revenue by month</h2>
                  <p className="text-xs text-ink-500">Won deals, ₹ lakh</p>
                </div>
                <button className="text-xs text-primary hover:underline">
                  Table view
                </button>
              </div>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={revenueByMonth}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5e5e5" />
                  <XAxis dataKey="month" stroke="#666" />
                  <YAxis stroke="#666" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#fff',
                      border: '1px solid #e5e5e5',
                      borderRadius: '6px',
                    }}
                    formatter={(value) => [
                      `₹${(Number(value) / 100000).toFixed(1)} L`,
                      'Revenue',
                    ]}
                  />
                  <Bar dataKey="value" fill="#1D4ED8" radius={[4, 4, 0, 0]}>
                    {revenueByMonth.map((entry, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={entry.isCurrent ? '#93c5fd' : '#1D4ED8'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
              <p className="mt-2 text-xs text-ink-500">
                December is month to date (lighter bar).
              </p>
            </div>

            {/* Sales funnel */}
            <div className="rounded-lg border border-line bg-surface-subtle p-4">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold">Sales funnel</h2>
                  <p className="text-xs text-ink-500">
                    This quarter · deals reaching each stage
                  </p>
                </div>
                <button className="text-xs text-primary hover:underline">
                  Table view
                </button>
              </div>
              <div className="space-y-3">
                {salesFunnel.map((stage) => (
                  <div key={stage.name}>
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="font-medium text-ink">{stage.name}</span>
                      <span className="text-ink-500">{stage.count}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="relative h-6 flex-1 overflow-hidden rounded-md bg-surface">
                        <div
                          className="h-full bg-primary"
                          style={{ width: `${stage.rate}%` }}
                        />
                      </div>
                      <span className="text-xs font-medium text-ink-500 w-10 text-right">
                        {stage.rate}%
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Revenue by lead source */}
            <div className="rounded-lg border border-line bg-surface-subtle p-4">
              <div className="mb-4">
                <h2 className="text-base font-semibold">Revenue by lead source</h2>
                <p className="text-xs text-ink-500">This quarter, ₹ lakh</p>
              </div>
              <div className="space-y-2">
                {revenueBySource.map((source, i) => (
                  <div key={source.source} className="flex items-center gap-2">
                    <div className="text-xs font-medium text-ink-500 flex-1">
                      {source.source}
                    </div>
                    <div className="flex h-5 items-center rounded-sm bg-surface">
                      <div
                        className="h-full bg-primary"
                        style={{
                          width: `${(source.count / revenueBySource[0].count) * 100}px`,
                        }}
                      />
                    </div>
                    <span className="text-xs font-medium text-ink-500 w-8 text-right">
                      {source.count}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Team performance */}
            <div className="rounded-lg border border-line bg-surface-subtle p-4">
              <div className="mb-4">
                <h2 className="text-base font-semibold">Team performance</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-surface text-ink-500">
                    <tr>
                      <th className="p-2 text-left">Rep</th>
                      <th className="p-2 text-right">Won</th>
                      <th className="p-2 text-right">Revenue</th>
                      <th className="p-2 text-right">Calls</th>
                      <th className="p-2 text-right">Win rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {teamPerformance.map((member) => (
                      <tr key={member.name} className="hover:bg-surface">
                        <td className="p-2 font-medium text-ink">{member.name}</td>
                        <td className="p-2 text-right text-ink">{member.won}</td>
                        <td className="p-2 text-right font-medium text-ink">
                          {formatCompactINR(member.revenue)}
                        </td>
                        <td className="p-2 text-right text-ink">{member.calls}</td>
                        <td className="p-2 text-right font-medium text-ink">
                          {member.winRate}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Marketing return on spend */}
          <div className="rounded-lg border border-line bg-surface-subtle p-4">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold">Marketing return on spend</h2>
                <p className="text-xs text-ink-500">
                  Ad and campaign spend matched to the deals they produced
                </p>
              </div>
              <button className="text-xs text-primary hover:underline">
                Open campaigns
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-surface text-ink-500">
                  <tr>
                    <th className="p-3 text-left">Channel</th>
                    <th className="p-3 text-right">Spend</th>
                    <th className="p-3 text-right">Leads</th>
                    <th className="p-3 text-right">Cost per lead</th>
                    <th className="p-3 text-right">Deals won</th>
                    <th className="p-3 text-right">Revenue</th>
                    <th className="p-3 text-right">Return</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {marketingChannels.map((channel) => (
                    <tr key={channel.channel} className="hover:bg-surface">
                      <td className="p-3 font-medium text-ink">{channel.channel}</td>
                      <td className="p-3 text-right font-medium text-ink">
                        {formatINR(channel.spend)}
                      </td>
                      <td className="p-3 text-right text-ink">{channel.leads}</td>
                      <td className="p-3 text-right text-ink-500">
                        {formatINR(channel.costPerLead)}
                      </td>
                      <td className="p-3 text-right font-medium text-ink">
                        {channel.dealsWon}
                      </td>
                      <td className="p-3 text-right font-semibold text-ink">
                        {formatCompactINR(channel.revenue)}
                      </td>
                      <td className="p-3 text-right font-semibold text-success-strong">
                        {channel.returnMultiplier}×
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Placeholder tabs */}
      {(tab === 'sales' || tab === 'team' || tab === 'marketing' || tab === 'bi') && (
        <div className="rounded-lg border border-line bg-surface px-6 py-12 text-center">
          <p className="text-md font-semibold capitalize">{tab} view is not built yet</p>
          <p className="mt-2 text-base text-ink-500">
            For now, use the Overview tab to see all metrics.
          </p>
        </div>
      )}
    </div>
  );
}
