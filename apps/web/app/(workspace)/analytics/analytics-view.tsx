'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, KpiTile, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { downloadText, toCsv } from '@/lib/csv';
import { formatDay, rupees, type Pipeline } from '@/lib/deals';
import { formatCompactINR, plural } from '@/lib/format';
import { personById, type Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';

interface Dashboard {
  range: { from: string; to: string };
  leads: { total: number; converted: number; conversion_rate_percent: number; by_status: { status: string; name?: string; n: number }[]; by_source: { source: string; n: number }[] };
  deals: {
    open: number;
    open_value_in_paise: number;
    weighted_value_in_paise: number;
    won: number;
    lost: number;
    won_value_in_paise: number;
    win_rate_percent: number | null;
    by_stage: { pipeline: string; stage: string; position: number; n: number; value: number }[];
  };
  revenue: {
    invoiced_in_paise: number;
    invoice_count: number;
    gst_in_paise: number;
    collected_in_paise: number;
    outstanding_in_paise: number;
    outstanding_count: number;
    overdue_in_paise: number;
    overdue_count: number;
    by_month: { month: string; invoiced: number; collected: number }[];
    by_rep: { owner_id: string; invoiced: number; won_value: number; won: number; open: number }[];
  };
  funnel: { leads: number; contacts: number; deals: number; invoices: number };
}

export type Period = 'month' | 'last_month' | 'quarter' | 'fy' | 'custom';
export const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

/** IST date range for a preset. Indian financial year runs April to March. */
export function presetRange(p: Period, today: string): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number);
  const iso = (yy: number, mm: number, dd: number) => `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  const lastDay = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  if (p === 'month') return { from: iso(y, m, 1), to: today };
  if (p === 'last_month') {
    const ly = m === 1 ? y - 1 : y;
    const lm = m === 1 ? 12 : m - 1;
    return { from: iso(ly, lm, 1), to: iso(ly, lm, lastDay(ly, lm)) };
  }
  if (p === 'quarter') {
    const q = Math.floor(((m + 8) % 12) / 3); // FY quarters: Apr-Jun = 0
    const startM = ((q * 3 + 3) % 12) + 1;
    return { from: iso(startM > m ? y - 1 : y, startM, 1), to: today };
  }
  return { from: iso(m >= 4 ? y : y - 1, 4, 1), to: today };
}

const STATUS_LABEL: Record<string, string> = { new: 'New', contacted: 'Contacted', qualified: 'Qualified', unqualified: 'Not a fit', converted: 'Converted' };
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });

/** Standard sales dashboard (CRM-17). */
export function AnalyticsView() {
  const [today] = useState(istToday);
  const [period, setPeriod] = useState<Period>('fy');
  const [custom, setCustom] = useState(() => presetRange('month', istToday()));
  const [pipelineId, setPipelineId] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [asTable, setAsTable] = useState(false);

  const range = period === 'custom' ? custom : presetRange(period, today);

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ from: range.from, to: range.to });
      if (pipelineId) q.set('pipeline_id', pipelineId);
      if (ownerId) q.set('owner_id', ownerId);
      setData(await api<Dashboard>(`/dashboard?${q}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [range.from, range.to, pipelineId, ownerId]);

  useEffect(() => {
    // Loading data from the API when the filters change is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  useEffect(() => {
    api<Pipeline[]>('/deals/pipelines').then(setPipelines).catch(() => {});
    api<{ people: Person[] }>('/people').then((d) => setPeople(d.people)).catch(() => {});
  }, []);

  const stages = useMemo(() => data?.deals.by_stage ?? [], [data]);
  const maxStage = Math.max(1, ...stages.map((s) => s.value));
  const maxMonth = Math.max(1, ...(data?.revenue.by_month ?? []).flatMap((m) => [m.invoiced, m.collected]));
  const maxSource = Math.max(1, ...(data?.leads.by_source ?? []).map((s) => s.n));

  const exportCsv = () => {
    if (!data) return;
    const rows: (string | number | null)[][] = [
      ['Period', `${data.range.from} to ${data.range.to}`, ''],
      ['Invoiced (₹)', data.revenue.invoiced_in_paise / 100, `${data.revenue.invoice_count} invoices`],
      ['Collected (₹)', data.revenue.collected_in_paise / 100, ''],
      ['Outstanding (₹)', data.revenue.outstanding_in_paise / 100, `${data.revenue.outstanding_count} invoices`],
      ['Open pipeline (₹)', data.deals.open_value_in_paise / 100, `${data.deals.open} deals`],
      ['Win rate (%)', data.deals.win_rate_percent ?? '', `${data.deals.won} won, ${data.deals.lost} lost`],
      ['Lead conversion (%)', data.leads.conversion_rate_percent, `${data.leads.total} leads`],
      [],
      ['Month', 'Invoiced (₹)', 'Collected (₹)'],
      ...data.revenue.by_month.map((m) => [m.month, m.invoiced / 100, m.collected / 100]),
      [],
      ['Pipeline / stage', 'Open deals', 'Value (₹)'],
      ...stages.map((s) => [`${s.pipeline} / ${s.stage}`, s.n, s.value / 100]),
      [],
      ['Rep', 'Invoiced (₹)', 'Won value (₹)'],
      ...data.revenue.by_rep.map((r) => [personById(people, r.owner_id)?.name ?? r.owner_id, r.invoiced / 100, r.won_value / 100]),
    ];
    downloadText(`sales-dashboard-${data.range.from}-to-${data.range.to}.csv`, toCsv(['Measure', 'Value', 'Note'], rows));
    // Built here in the browser, so the activity log is told (ADM-10).
    void api('/activity-log/browser-export', { method: 'POST', body: { what: 'the sales dashboard' } }).catch(() => {});
  };

  const empty = data && data.funnel.leads + data.funnel.deals + data.funnel.invoices + data.deals.open === 0 && data.revenue.outstanding_count === 0;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Analytics</h1>
          <p className="text-base text-ink-500">Sales dashboard · {formatDay(range.from)} to {formatDay(range.to)}</p>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => setAsTable((t) => !t)} aria-pressed={asTable}>{asTable ? 'Show charts' : 'Show as tables'}</Button>
          <Button onClick={exportCsv} disabled={!data}>Export</Button>
        </div>
      </div>

      {/* Filters in one row above the charts. */}
      <div className="flex flex-wrap items-end gap-2">
        <select aria-label="Period" className={cn(fieldBase, 'w-44')} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
          <option value="month">This month</option>
          <option value="last_month">Last month</option>
          <option value="quarter">This quarter</option>
          <option value="fy">This financial year</option>
          <option value="custom">Custom dates</option>
        </select>
        {period === 'custom' && (
          <>
            <input type="date" aria-label="From" className={cn(fieldBase, 'w-40')} value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <input type="date" aria-label="To" className={cn(fieldBase, 'w-40')} value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>
        )}
        <select aria-label="Pipeline" className={cn(fieldBase, 'w-44')} value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
          <option value="">All pipelines</option>
          {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select aria-label="Owner" className={cn(fieldBase, 'w-44')} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
          <option value="">Whole team</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>

      {error ? (
        <ErrorState error={error} what="dashboard" onRetry={() => void load()} />
      ) : !data ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading dashboard…</div>
      ) : empty ? (
        <StateBox title="Nothing to show for this period" action={<Link href="/leads" className="text-primary underline">Add leads</Link>}>
          The dashboard fills in as you add leads, deals and invoices. Try a longer period.
        </StateBox>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <KpiTile label="Invoiced" value={formatCompactINR(data.revenue.invoiced_in_paise / 100)} delta={plural(data.revenue.invoice_count, 'invoice')} />
            <KpiTile label="Collected" value={formatCompactINR(data.revenue.collected_in_paise / 100)} delta="payments received" />
            <KpiTile label="Outstanding" value={formatCompactINR(data.revenue.outstanding_in_paise / 100)} delta={`${data.revenue.overdue_count} overdue`} sentiment={data.revenue.overdue_count ? 'negative' : 'neutral'} />
            <KpiTile label="Open pipeline" value={formatCompactINR(data.deals.open_value_in_paise / 100)} delta={`${plural(data.deals.open, 'deal')} · ${formatCompactINR(data.deals.weighted_value_in_paise / 100)} weighted`} />
            <KpiTile label="Win rate" value={data.deals.win_rate_percent === null ? '—' : `${data.deals.win_rate_percent}%`} delta={`${data.deals.won} won · ${data.deals.lost} lost`} />
          </div>

          <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="rev-h">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 id="rev-h" className="text-md font-semibold">Revenue by month</h2>
              <p className="flex items-center gap-3 text-sm text-ink-700" aria-label="Legend">
                <span className="flex items-center gap-1"><span aria-hidden="true" className="h-3 w-3 rounded-sm bg-primary" />Invoiced</span>
                <span className="flex items-center gap-1"><span aria-hidden="true" className="h-3 w-3 rounded-sm bg-pink-800" />Collected</span>
              </p>
            </div>
            {asTable ? (
              <table className="w-full text-sm">
                <thead className="text-ink-500"><tr><th className="p-1 text-left">Month</th><th className="p-1 text-right">Invoiced</th><th className="p-1 text-right">Collected</th></tr></thead>
                <tbody>{data.revenue.by_month.map((m) => <tr key={m.month}><td className="p-1">{monthLabel(m.month)}</td><td className="p-1 text-right">{rupees(m.invoiced)}</td><td className="p-1 text-right">{rupees(m.collected)}</td></tr>)}</tbody>
              </table>
            ) : (
              <div className="flex h-48 items-end gap-3 border-b border-line" role="img" aria-label="Invoiced and collected by month. Use 'Show as tables' for the numbers.">
                {data.revenue.by_month.map((m) => (
                  <div key={m.month} className="flex h-full flex-1 flex-col justify-end" title={`${monthLabel(m.month)} · Invoiced ${rupees(m.invoiced)} · Collected ${rupees(m.collected)}`}>
                    <div className="flex flex-1 items-end justify-center gap-0.5">
                      <div className="w-1/3 max-w-6 rounded-t-sm bg-primary" style={{ height: `${(m.invoiced / maxMonth) * 100}%`, minHeight: m.invoiced ? 2 : 0 }} />
                      <div className="w-1/3 max-w-6 rounded-t-sm bg-pink-800" style={{ height: `${(m.collected / maxMonth) * 100}%`, minHeight: m.collected ? 2 : 0 }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
            {!asTable && (
              <div className="mt-1 flex gap-3 text-xs text-ink-500">
                {data.revenue.by_month.map((m) => <span key={m.month} className="flex-1 text-center">{monthLabel(m.month)}</span>)}
              </div>
            )}
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="stage-h">
              <h2 id="stage-h" className="mb-3 text-md font-semibold">Open pipeline by stage</h2>
              <ul className="flex flex-col gap-2">
                {stages.map((s) => (
                  <li key={`${s.pipeline}-${s.stage}`} className="grid grid-cols-3 items-center gap-2 text-sm" title={`${s.n} deals · ${rupees(s.value)}`}>
                    <span className="truncate text-ink-700">{pipelines.length > 1 && !pipelineId ? `${s.pipeline} · ` : ''}{s.stage}</span>
                    {asTable ? <span>{s.n} deals</span> : (
                      <span className="h-3 rounded-full bg-surface-track"><span className="block h-3 rounded-full bg-primary" style={{ width: `${(s.value / maxStage) * 100}%` }} /></span>
                    )}
                    <span className="text-right">{rupees(s.value)} <span className="text-ink-500">· {s.n}</span></span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="rep-h">
              <h2 id="rep-h" className="mb-3 text-md font-semibold">Revenue by rep</h2>
              {data.revenue.by_rep.length === 0 ? (
                <p className="text-base text-ink-500">No invoices or won deals with an owner in this period.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead className="text-ink-500"><tr><th className="p-1 text-left">Rep</th><th className="p-1 text-right">Invoiced</th><th className="p-1 text-right">Won</th><th className="p-1 text-right">Open deals</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {data.revenue.by_rep.map((r) => (
                      <tr key={r.owner_id}>
                        <td className="p-1">{personById(people, r.owner_id)?.name ?? 'Former member'}</td>
                        <td className="p-1 text-right">{rupees(r.invoiced)}</td>
                        <td className="p-1 text-right">{rupees(r.won_value)} <span className="text-ink-500">· {r.won}</span></td>
                        <td className="p-1 text-right">{r.open}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="src-h">
              <h2 id="src-h" className="mb-1 text-md font-semibold">Leads by source</h2>
              <p className="mb-3 text-sm text-ink-500">{data.leads.total} leads · {data.leads.conversion_rate_percent}% converted</p>
              <ul className="flex flex-col gap-2">
                {data.leads.by_source.map((s) => (
                  <li key={s.source} className="grid grid-cols-3 items-center gap-2 text-sm" title={`${s.source}: ${s.n}`}>
                    <span className="truncate text-ink-700">{s.source}</span>
                    {asTable ? <span /> : <span className="h-3 rounded-full bg-surface-track"><span className="block h-3 rounded-full bg-primary" style={{ width: `${(s.n / maxSource) * 100}%` }} /></span>}
                    <span className="text-right">{s.n}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-sm text-ink-500">
                By status: {data.leads.by_status.map((s) => `${s.name ?? STATUS_LABEL[s.status] ?? s.status} ${s.n}`).join(' · ') || '—'}
              </p>
            </section>

            <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="fun-h">
              <h2 id="fun-h" className="mb-3 text-md font-semibold">Funnel</h2>
              <ol className="flex flex-col gap-2">
                {(
                  [
                    ['Leads', data.funnel.leads, '/leads'],
                    ['Contacts', data.funnel.contacts, '/contacts'],
                    ['Deals', data.funnel.deals, '/deals'],
                    ['Invoices', data.funnel.invoices, '/invoices'],
                  ] as const
                ).map(([label, n, href]) => {
                  const top = Math.max(1, data.funnel.leads, data.funnel.contacts, data.funnel.deals, data.funnel.invoices);
                  return (
                    <li key={label} className="grid grid-cols-3 items-center gap-2 text-sm">
                      <Link href={href} className="text-ink-700 hover:underline">{label}</Link>
                      {asTable ? <span /> : <span className="h-3 rounded-full bg-surface-track"><span className="block h-3 rounded-full bg-primary" style={{ width: `${(n / top) * 100}%` }} /></span>}
                      <span className="text-right">{n}</span>
                    </li>
                  );
                })}
              </ol>
              <p className="mt-3 text-sm text-ink-500">GST billed in the period: {rupees(data.revenue.gst_in_paise)}</p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
