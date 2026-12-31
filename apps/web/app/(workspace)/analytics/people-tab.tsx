'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { downloadText, toCsv } from '@/lib/csv';
import { formatDay, rupees } from '@/lib/deals';
import type { PersonRow } from '@/lib/reports';
import { personById, type Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { Loading, PeriodFilter, usePeriod } from './report-filters';

/** Leads, deals and activities per responsible person (CRM-43). */
export function PeopleTab({ people }: { people: Person[] }) {
  const p = usePeriod('month');
  const [ownerId, setOwnerId] = useState('');
  const [data, setData] = useState<{ period: { from: string; to: string }; rows: PersonRow[] } | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      setData(null);
      const q = new URLSearchParams({ from: p.range.from, to: p.range.to });
      if (ownerId) q.set('owner_id', ownerId);
      setData(await api(`/reports/people?${q}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [p.range.from, p.range.to, ownerId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const name = (id: string | null) => (id ? personById(people, id)?.name ?? 'Former member' : 'Not assigned');
  const exportCsv = () => {
    if (!data) return;
    // Built here in the browser, so the activity log is told (ADM-10).
    void api('/activity-log/browser-export', { method: 'POST', body: { what: 'reports per person' } }).catch(() => {});
    downloadText(
      `reports-per-person-${data.period.from}-to-${data.period.to}.csv`,
      toCsv(
        ['Person', 'New leads', 'Converted', 'Lost leads', 'New deals', 'Won deals', 'Won value (₹)', 'Lost deals', 'Activities created', 'Activities done', 'Overdue now'],
        data.rows.map((r) => [name(r.owner_id), r.leads_new, r.leads_converted, r.leads_lost, r.deals_new, r.deals_won, r.deals_won_value_in_paise / 100, r.deals_lost, r.activities_created, r.activities_completed, r.activities_overdue])
      )
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-2">
        <PeriodFilter state={p} />
        <select aria-label="Person" className={cn(fieldBase, 'w-44')} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
          <option value="">Whole team</option>
          {people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <Button onClick={exportCsv} disabled={!data || data.rows.length === 0}>Export</Button>
      </div>
      <p className="text-sm text-ink-500">
        {formatDay(p.range.from)} to {formatDay(p.range.to)}. Deals count by the date they were won or lost. Overdue activities are open ones past their deadline right now.
      </p>
      {error ? (
        <ErrorState error={error} what="reports" onRetry={() => void load()} />
      ) : !data ? (
        <Loading what="report" />
      ) : data.rows.length === 0 ? (
        <StateBox title="Nothing to report for this period" action={<Link href="/leads" className="text-primary underline">Add leads</Link>}>
          Numbers appear as people add leads and deals, and log activities. Try a longer period.
        </StateBox>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[960px] text-sm">
            <thead className="bg-surface-subtle text-ink-500">
              <tr>
                <th rowSpan={2} scope="col" className="p-2 text-left font-medium">Person</th>
                <th colSpan={3} scope="colgroup" className="border-l border-line p-1 text-center font-medium">Leads</th>
                <th colSpan={4} scope="colgroup" className="border-l border-line p-1 text-center font-medium">Deals</th>
                <th colSpan={3} scope="colgroup" className="border-l border-line p-1 text-center font-medium">Activities</th>
              </tr>
              <tr>
                {['New', 'Converted', 'Lost', 'New', 'Won', 'Won value', 'Lost', 'Created', 'Done', 'Overdue now'].map((h, i) => (
                  <th key={`${h}${i}`} scope="col" className={cn('p-2 text-right font-medium', [0, 3, 7].includes(i) && 'border-l border-line')}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {data.rows.map((r) => (
                <tr key={r.owner_id ?? 'none'}>
                  <th scope="row" className="p-2 text-left font-medium">{name(r.owner_id)}</th>
                  <td className="border-l border-line p-2 text-right">{r.leads_new}</td>
                  <td className="p-2 text-right">{r.leads_converted}</td>
                  <td className="p-2 text-right">{r.leads_lost}</td>
                  <td className="border-l border-line p-2 text-right">{r.deals_new}</td>
                  <td className="p-2 text-right">{r.deals_won}</td>
                  <td className="p-2 text-right">{rupees(r.deals_won_value_in_paise)}</td>
                  <td className="p-2 text-right">{r.deals_lost}</td>
                  <td className="border-l border-line p-2 text-right">{r.activities_created}</td>
                  <td className="p-2 text-right">{r.activities_completed}</td>
                  <td className={cn('p-2 text-right', r.activities_overdue > 0 && 'font-semibold text-danger-text')}>{r.activities_overdue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
