'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, StatusChip, confirmAction } from '@/components/ui';
import { RecurringDialog } from '@/components/crm/RecurringDialog';
import { api } from '@/lib/api';
import { can, useAccess } from '@/lib/access';
import { useCurrencies } from '@/lib/currencies';
import { formatDay } from '@/lib/deals';
import { carriesText, everyText, type RecurringDeal } from '@/lib/recurring';
import { personById, type Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../../tasks/task-ui';

/** All recurring deals (CRM-37): when each makes its next deal, and pause, change or stop. */
export function RecurringView() {
  const access = useAccess();
  const currencies = useCurrencies();
  const [rows, setRows] = useState<RecurringDeal[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<RecurringDeal | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      setRows((await api<{ templates: RecurringDeal[] }>('/recurring-deals')).templates);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    api<{ people: Person[] }>('/people').then((d) => setPeople(d.people)).catch(() => {});
  }, [load]);

  const act = async (path: string, method: string, ok: string) => {
    try {
      await api(path, { method });
      setNotice(ok);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not save');
    }
    await load();
  };

  const canChange = can(access, 'deal', 'edit');
  const owner = (id: string | null) => (id ? personById(people, id)?.name ?? 'Someone' : 'Nobody');

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <nav className="text-sm text-ink-500"><Link href="/deals" className="text-primary hover:underline">Deals</Link> / Recurring</nav>
      <div>
        <h1 className="text-3xl font-semibold">Recurring deals</h1>
        <p className="text-base text-ink-500">Each one makes a new deal on its dates (India time). To add one, open a deal and choose “Make recurring”.</p>
      </div>
      {notice && <p role="status" className="rounded-lg border border-line bg-surface-subtle p-3 text-base">{notice}</p>}

      {error ? (
        <ErrorState error={error} what="recurring deals" onRetry={() => void load()} />
      ) : !rows || !access ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading recurring deals…</div>
      ) : !can(access, 'deal', 'read') ? (
        <StateBox title="You don't have access">Your role does not let you see deals. Ask an admin to change it.</StateBox>
      ) : rows.length === 0 ? (
        <StateBox title="No recurring deals yet" action={<Link href="/deals" className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-subtle">Go to deals</Link>}>
          Open a deal you sell again and again, and choose “Make recurring”. A new copy appears on each date.
        </StateBox>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full text-left text-base">
            <thead className="border-b border-line bg-surface-subtle text-sm text-ink-500">
              <tr>
                <th className="px-3 py-2 font-medium">Deal</th>
                <th className="px-3 py-2 font-medium">Repeats</th>
                <th className="px-3 py-2 font-medium">Next deal</th>
                <th className="px-3 py-2 font-medium">Last deal</th>
                <th className="px-3 py-2 font-medium">Made</th>
                <th className="px-3 py-2 font-medium">Owner</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} className="border-b border-line last:border-0">
                  <td className="px-3 py-2">
                    {t.source_deal_id ? <Link href={`/deals/${t.source_deal_id}`} className="font-medium text-ink hover:underline">{t.name}</Link> : <span className="font-medium">{t.name}</span>}
                    <p className="text-sm text-ink-500">{carriesText(currencies, t)} · {t.pipeline_name}</p>
                    {t.last_error && <p role="alert" className="text-sm text-danger-text">{t.last_error}</p>}
                  </td>
                  <td className="px-3 py-2">
                    {everyText(t.every, t.unit)}
                    <p className="text-sm text-ink-500">
                      from {formatDay(t.start_date)}{t.end_kind === 'after' ? `, ${t.max_runs} deals` : t.end_kind === 'on' ? `, until ${formatDay(t.end_date)}` : ''}
                    </p>
                  </td>
                  <td className="px-3 py-2">{t.next_run ? formatDay(t.next_run) : '—'}</td>
                  <td className="px-3 py-2">{formatDay(t.last_run)}</td>
                  <td className="px-3 py-2">{t.runs_done}</td>
                  <td className="px-3 py-2">{owner(t.owner_id)}</td>
                  <td className="px-3 py-2">
                    <StatusChip tone={t.status === 'active' ? 'success' : 'neutral'}>{t.status === 'active' ? 'On' : t.status === 'paused' ? 'Paused' : 'Finished'}</StatusChip>
                  </td>
                  <td className="px-3 py-2">
                    {canChange && (
                      <div className="flex flex-wrap justify-end gap-1">
                        <Button size="sm" onClick={() => setEditing(t)}>Edit</Button>
                        {t.status === 'paused' ? (
                          <Button size="sm" onClick={() => void act(`/recurring-deals/${t.id}/resume`, 'POST', 'Schedule resumed.')}>Resume</Button>
                        ) : t.status === 'active' ? (
                          <Button size="sm" onClick={() => void act(`/recurring-deals/${t.id}/pause`, 'POST', 'Schedule paused.')}>Pause</Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={async () => {
                            if (await confirmAction(`Delete the recurring deal “${t.name}”? Deals already made stay.`)) void act(`/recurring-deals/${t.id}`, 'DELETE', 'Recurring deal deleted.');
                          }}
                        >
                          Delete
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <RecurringDialog template={editing} people={people} onClose={() => setEditing(null)} onSaved={(said) => { setNotice(said ?? 'Schedule saved.'); void load(); }} />}
    </div>
  );
}
