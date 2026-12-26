'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { parseRupees, rupees } from '@/lib/deals';
import { PLAN_BY, PLAN_PERIOD, periodName, planPeriods, planStart, type PlanBy, type PlanLine, type PlanPeriod } from '@/lib/reports';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { Loading } from './report-filters';

interface Plan {
  period: PlanPeriod;
  by: PlanBy;
  start: string;
  can_set: boolean;
  /** Every line, not only their own. */
  can_view: boolean;
  rows: PlanLine[];
}
type Draft = Record<string, { amount: string; deals: string }>;

const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const keyOf = (r: PlanLine) => r.id ?? 'company';
const asRupees = (paise: number) => (paise ? String(paise / 100) : '');

/** Sales plan: targets for a month, quarter, half-year or year, per person, per pipeline or for the company, against what was won (CRM-43). */
export function PlanTab() {
  const [period, setPeriod] = useState<PlanPeriod>('month');
  const [start, setStart] = useState(() => planStart('month', istToday()));
  const [by, setBy] = useState<PlanBy>('person');
  const [data, setData] = useState<Plan | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(null);
      const d = await api<Plan>(`/reports/plan?period=${period}&start=${start}&by=${by}`);
      setData(d);
      setDraft(Object.fromEntries(d.rows.map((r) => [keyOf(r), { amount: asRupees(r.target_in_paise), deals: r.target_deals === null ? '' : String(r.target_deals) }])));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [period, start, by]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const when = periodName(period, start);
  const canSet = data?.can_set ?? false;

  const save = async () => {
    if (!data) return;
    setNote(null);
    const targets = [];
    for (const r of data.rows) {
      const d = draft[keyOf(r)] ?? { amount: '', deals: '' };
      const amount = d.amount.trim() === '' ? 0 : parseRupees(d.amount);
      const deals = d.deals.trim() === '' ? null : Number(d.deals);
      if (amount === null || (deals !== null && (!Number.isInteger(deals) || deals < 0))) {
        setNote({ tone: 'bad', text: `Check ${r.name}: use a rupee amount and a whole number of deals.` });
        return;
      }
      targets.push({ id: r.id, amount_in_paise: amount, deals });
    }
    setSaving(true);
    try {
      await api(`/reports/plan`, { method: 'PUT', body: { period, start, by, targets } });
      setNote({ tone: 'ok', text: 'Targets saved.' });
      await load();
    } catch (err) {
      setNote({ tone: 'bad', text: err instanceof Error ? err.message : 'Could not save the targets.' });
    } finally {
      setSaving(false);
    }
  };

  const totals = data?.rows.reduce((a, r) => ({ target: a.target + r.target_in_paise, actual: a.actual + r.actual_in_paise, deals: a.deals + r.actual_deals }), { target: 0, actual: 0, deals: 0 });
  const noneSet = data && data.rows.every((r) => r.target_in_paise === 0 && r.target_deals === null && r.actual_deals === 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Target for</span>
            <select className={cn(fieldBase, 'w-36')} value={period} onChange={(e) => { const p = e.target.value as PlanPeriod; setPeriod(p); setStart(planStart(p, start)); }}>
              {Object.entries(PLAN_PERIOD).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">{PLAN_PERIOD[period]}</span>
            {period === 'month' ? (
              <input type="month" className={cn(fieldBase, 'w-44')} value={start.slice(0, 7)} onChange={(e) => e.target.value && setStart(`${e.target.value}-01`)} />
            ) : (
              <select className={cn(fieldBase, 'w-60')} value={start} onChange={(e) => setStart(e.target.value)}>
                {planPeriods(period, start, istToday()).map((d) => <option key={d} value={d}>{periodName(period, d)}</option>)}
              </select>
            )}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Show by</span>
            <select className={cn(fieldBase, 'w-44')} value={by} onChange={(e) => setBy(e.target.value as PlanBy)}>
              {Object.entries(PLAN_BY).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
        </div>
        {canSet && <Button variant="primary" loading={saving} onClick={() => void save()}>Save targets</Button>}
      </div>
      <p className="text-sm text-ink-500">
        {when} (IST). Won is the value of deals marked won in that time.{period === 'month' || period === 'quarter' ? '' : ' The year runs from April to March.'}
        {canSet ? ' Leave a target empty to clear it. Each period has its own targets.' : data?.can_view ? ' You can see the whole plan. Ask someone with the sales plan right to set targets.' : ' You can see your own plan. Ask someone with the sales plan right to set targets.'}
      </p>
      {note && <p role={note.tone === 'bad' ? 'alert' : 'status'} className={cn('text-sm', note.tone === 'bad' ? 'text-danger-text' : 'text-success-delta')}>{note.text}</p>}

      {error ? (
        <ErrorState error={error} what="sales plan" onRetry={() => void load()} />
      ) : !data ? (
        <Loading what="sales plan" />
      ) : data.rows.length === 0 ? (
        !data.can_view && by !== 'person' ? (
          <StateBox title="You can see only your own plan" action={<Button onClick={() => setBy('person')}>Show my plan</Button>}>An administrator can let your role see the sales plan of pipelines and the whole company.</StateBox>
        ) : by === 'pipeline' ? (
          <StateBox title="No pipelines to plan for">There is no pipeline your role lets you see.</StateBox>
        ) : (
          <StateBox title="No people to plan for">Invite people to your company, then set a target for each.</StateBox>
        )
      ) : (
        <>
          {noneSet && (
            <StateBox title={canSet ? `No targets for this ${PLAN_PERIOD[period].toLowerCase()} yet` : data.can_view ? 'No targets or wins in this time' : 'No target or wins for you in this time'}>
              {canSet ? 'Enter a target and save. Won amounts fill in as deals are won.' : 'Targets show here when they are set.'}
            </StateBox>
          )}
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-surface-subtle text-ink-500">
                <tr>
                  <th scope="col" className="p-2 text-left font-medium">{PLAN_BY[by]}</th>
                  <th scope="col" className="p-2 text-right font-medium">Target (₹)</th>
                  <th scope="col" className="p-2 text-right font-medium">Won</th>
                  <th scope="col" className="w-56 p-2 text-left font-medium">Progress</th>
                  <th scope="col" className="p-2 text-right font-medium">Deals target</th>
                  <th scope="col" className="p-2 text-right font-medium">Deals won</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {data.rows.map((r) => {
                  const d = draft[keyOf(r)] ?? { amount: '', deals: '' };
                  const share = r.target_in_paise > 0 ? Math.round((r.actual_in_paise / r.target_in_paise) * 100) : null;
                  return (
                    <tr key={keyOf(r)}>
                      <th scope="row" className="p-2 text-left font-medium">{r.name}</th>
                      <td className="p-2 text-right">
                        {canSet ? (
                          <input aria-label={`Target for ${r.name}`} inputMode="decimal" className={cn(fieldBase, 'w-32 text-right')} value={d.amount} placeholder="0" onChange={(e) => setDraft({ ...draft, [keyOf(r)]: { ...d, amount: e.target.value } })} />
                        ) : (
                          rupees(r.target_in_paise)
                        )}
                      </td>
                      <td className="p-2 text-right">{rupees(r.actual_in_paise)}</td>
                      <td className="p-2">
                        <div className="flex items-center gap-2">
                          <span className="block h-3 flex-1 rounded-full bg-surface-track" aria-hidden="true">
                            <span className={cn('block h-3 rounded-full', share !== null && share >= 100 ? 'bg-success' : 'bg-primary')} style={{ width: `${Math.min(100, share ?? 0)}%` }} />
                          </span>
                          <span className="w-12 text-right font-semibold">{share === null ? '–' : `${share}%`}</span>
                        </div>
                      </td>
                      <td className="p-2 text-right">
                        {canSet ? (
                          <input aria-label={`Deals target for ${r.name}`} inputMode="numeric" className={cn(fieldBase, 'w-20 text-right')} value={d.deals} placeholder="–" onChange={(e) => setDraft({ ...draft, [keyOf(r)]: { ...d, deals: e.target.value } })} />
                        ) : (
                          (r.target_deals ?? '–')
                        )}
                      </td>
                      <td className="p-2 text-right">{r.actual_deals}</td>
                    </tr>
                  );
                })}
              </tbody>
              {data.rows.length > 1 && totals && (
                <tfoot className="border-t border-line bg-surface-subtle font-semibold">
                  <tr>
                    <th scope="row" className="p-2 text-left">Total</th>
                    <td className="p-2 text-right">{rupees(totals.target)}</td>
                    <td className="p-2 text-right">{rupees(totals.actual)}</td>
                    <td className="p-2 text-right">{totals.target > 0 ? `${Math.round((totals.actual / totals.target) * 100)}%` : '–'}</td>
                    <td />
                    <td className="p-2 text-right">{totals.deals}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </>
      )}
    </div>
  );
}
