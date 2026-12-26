'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { parseRupees, rupees } from '@/lib/deals';
import type { PlanRow } from '@/lib/reports';
import { monthName } from '@/lib/reports';
import { personById, type Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { Loading } from './report-filters';

interface Plan {
  from: string;
  to: string;
  can_set: boolean;
  /** Everyone's lines, not only their own. */
  can_view: boolean;
  rows: PlanRow[];
}
type Draft = Record<string, { amount: string; deals: string }>;

const istMonth = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7);
const asRupees = (paise: number) => (paise ? String(paise / 100) : '');

/** Sales plan: a target per person for a month, against what was won (CRM-43). */
export function PlanTab({ people }: { people: Person[] }) {
  const [month, setMonth] = useState(istMonth);
  const [data, setData] = useState<Plan | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(null);
      const d = await api<Plan>(`/reports/sales-plan?month=${month}`);
      setData(d);
      setDraft(Object.fromEntries(d.rows.map((r) => [r.user_id, { amount: asRupees(r.target_in_paise), deals: r.target_deals === null ? '' : String(r.target_deals) }])));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [month]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const name = (id: string) => personById(people, id)?.name ?? 'Former member';
  const canSet = data?.can_set ?? false;

  const save = async () => {
    if (!data) return;
    setNote(null);
    const targets = [];
    for (const r of data.rows) {
      const d = draft[r.user_id] ?? { amount: '', deals: '' };
      const amount = d.amount.trim() === '' ? 0 : parseRupees(d.amount);
      const deals = d.deals.trim() === '' ? null : Number(d.deals);
      if (amount === null || (deals !== null && (!Number.isInteger(deals) || deals < 0))) {
        setNote({ tone: 'bad', text: `Check ${name(r.user_id)}: use a rupee amount and a whole number of deals.` });
        return;
      }
      targets.push({ user_id: r.user_id, amount_in_paise: amount, deals });
    }
    setSaving(true);
    try {
      await api(`/reports/sales-plan`, { method: 'PUT', body: { month, targets } });
      setNote({ tone: 'ok', text: 'Targets saved.' });
      await load();
    } catch (err) {
      setNote({ tone: 'bad', text: err instanceof Error ? err.message : 'Could not save the targets.' });
    } finally {
      setSaving(false);
    }
  };

  const totals = data?.rows.reduce((a, r) => ({ target: a.target + r.target_in_paise, actual: a.actual + r.actual_in_paise, deals: a.deals + r.actual_deals }), { target: 0, actual: 0, deals: 0 });
  const noneSet = data && data.rows.every((r) => r.target_in_paise === 0 && r.actual_in_paise === 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Month</span>
            <input type="month" className={cn(fieldBase, 'w-44')} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </label>
        </div>
        {canSet && <Button variant="primary" loading={saving} onClick={() => void save()}>Save targets</Button>}
      </div>
      <p className="text-sm text-ink-500">
        {monthName(month)} (IST). Won is the value of deals marked won in the month.
        {canSet ? ' Leave a target empty to clear it.' : data?.can_view ? ' You can see everyone’s plan. Ask someone with the sales plan right to set targets.' : ' You can see your own plan. Ask someone with the sales plan right to set targets.'}
      </p>
      {note && <p role={note.tone === 'bad' ? 'alert' : 'status'} className={cn('text-sm', note.tone === 'bad' ? 'text-danger-text' : 'text-success-delta')}>{note.text}</p>}

      {error ? (
        <ErrorState error={error} what="sales plan" onRetry={() => void load()} />
      ) : !data ? (
        <Loading what="sales plan" />
      ) : data.rows.length === 0 ? (
        <StateBox title="No people to plan for">Invite people to your company, then set a target for each.</StateBox>
      ) : (
        <>
          {noneSet && (
            <StateBox title={canSet ? 'No targets for this month yet' : data.can_view ? 'No targets or wins this month' : 'No target or wins for you this month'}>
              {canSet ? 'Enter a target next to each person and save. Won amounts fill in as deals are won.' : data.can_view ? 'Targets will show here when they are set.' : 'Your target will show here when it is set.'}
            </StateBox>
          )}
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-surface-subtle text-ink-500">
                <tr>
                  <th scope="col" className="p-2 text-left font-medium">Person</th>
                  <th scope="col" className="p-2 text-right font-medium">Target (₹)</th>
                  <th scope="col" className="p-2 text-right font-medium">Won</th>
                  <th scope="col" className="w-56 p-2 text-left font-medium">Progress</th>
                  <th scope="col" className="p-2 text-right font-medium">Deals target</th>
                  <th scope="col" className="p-2 text-right font-medium">Deals won</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {data.rows.map((r) => {
                  const d = draft[r.user_id] ?? { amount: '', deals: '' };
                  const share = r.target_in_paise > 0 ? Math.round((r.actual_in_paise / r.target_in_paise) * 100) : null;
                  return (
                    <tr key={r.user_id}>
                      <th scope="row" className="p-2 text-left font-medium">{name(r.user_id)}</th>
                      <td className="p-2 text-right">
                        {canSet ? (
                          <input aria-label={`Target for ${name(r.user_id)}`} inputMode="decimal" className={cn(fieldBase, 'w-32 text-right')} value={d.amount} placeholder="0" onChange={(e) => setDraft({ ...draft, [r.user_id]: { ...d, amount: e.target.value } })} />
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
                          <input aria-label={`Deals target for ${name(r.user_id)}`} inputMode="numeric" className={cn(fieldBase, 'w-20 text-right')} value={d.deals} placeholder="–" onChange={(e) => setDraft({ ...draft, [r.user_id]: { ...d, deals: e.target.value } })} />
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
                    <th scope="row" className="p-2 text-left">Team</th>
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
