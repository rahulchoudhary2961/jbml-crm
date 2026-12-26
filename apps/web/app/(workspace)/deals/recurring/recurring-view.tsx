'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Button, StatusChip, confirmAction, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { RecurringDialog } from '@/components/crm/RecurringDialog';
import { api } from '@/lib/api';
import { can, useAccess } from '@/lib/access';
import { useCurrencies } from '@/lib/currencies';
import { formatDay } from '@/lib/deals';
import { carriesText, everyText, runsOnce, timingText, type RecurringDeal } from '@/lib/recurring';
import { personById, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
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
  const [q, setQ] = useState('');
  const [pipeline, setPipeline] = useState('any');
  const [ownerId, setOwnerId] = useState('any');
  const [status, setStatus] = useState('any');
  const [busy, once] = useOnce();
  const router = useRouter();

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

  /** "Create deal": one now, whatever the next date, and straight to it. */
  const createNow = async (t: RecurringDeal) => {
    try {
      const { deal_id } = await api<{ deal_id: string }>(`/recurring-deals/${t.id}/deal`, { method: 'POST' });
      router.push(`/deals/${deal_id}`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not create the deal');
    }
  };

  const canChange = can(access, 'deal', 'edit');
  const owner = (id: string | null) => (id ? personById(people, id)?.name ?? 'Someone' : 'Nobody');
  const pipelines = [...new Map((rows ?? []).map((t) => [t.pipeline_id, t.pipeline_name])).entries()];
  const owners = [...new Set((rows ?? []).map((t) => t.owner_id))];
  const text = q.trim().toLowerCase();
  const shown = (rows ?? []).filter(
    (t) =>
      (pipeline === 'any' || t.pipeline_id === pipeline) &&
      (ownerId === 'any' || (t.owner_id ?? '') === ownerId) &&
      (status === 'any' || t.status === status) &&
      (!text || [t.name, owner(t.owner_id), t.pipeline_name, carriesText(currencies, t)].some((x) => x.toLowerCase().includes(text))),
  );
  const filtersOn = !!text || pipeline !== 'any' || ownerId !== 'any' || status !== 'any';
  const reset = () => { setQ(''); setPipeline('any'); setOwnerId('any'); setStatus('any'); };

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
        <>
        <div className="flex flex-wrap items-center gap-2">
          <input type="search" aria-label="Search recurring deals" placeholder="Search by name, owner or amount" className={cn(fieldBase, 'w-72')} value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Pipeline" className={cn(fieldBase, 'w-48')} value={pipeline} onChange={(e) => setPipeline(e.target.value)}>
            <option value="any">Pipeline: any</option>
            {pipelines.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select aria-label="Owner" className={cn(fieldBase, 'w-48')} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            <option value="any">Owner: anyone</option>
            {owners.map((id) => <option key={id ?? 'none'} value={id ?? ''}>{owner(id)}</option>)}
          </select>
          <select aria-label="Status" className={cn(fieldBase, 'w-40')} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="any">Status: any</option>
            <option value="active">On</option>
            <option value="paused">Paused</option>
            <option value="ended">Finished</option>
          </select>
          {filtersOn && <Button size="sm" onClick={reset}>Clear filters</Button>}
        </div>
        {shown.length === 0 ? (
          <StateBox title="Nothing matches" action={<Button onClick={reset}>Clear filters</Button>}>Try another search or filter.</StateBox>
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
              {shown.map((t) => (
                <tr key={t.id} className="border-b border-line last:border-0">
                  <td className="px-3 py-2">
                    {t.source_deal_id ? <Link href={`/deals/${t.source_deal_id}`} className="font-medium text-ink hover:underline">{t.name}</Link> : <span className="font-medium">{t.name}</span>}
                    <p className="text-sm text-ink-500">{carriesText(currencies, t)} · {t.pipeline_name}</p>
                    {t.last_error && <p role="alert" className="text-sm text-danger-text">{t.last_error}</p>}
                  </td>
                  <td className="px-3 py-2">
                    {runsOnce(t) ? 'Once' : everyText(t.every, t.unit)}
                    <p className="text-sm text-ink-500">
                      {runsOnce(t) ? 'on' : 'from'} {formatDay(t.start_date)}{runsOnce(t) ? '' : t.end_kind === 'after' ? `, ${t.max_runs} deals` : t.end_kind === 'on' ? `, until ${formatDay(t.end_date)}` : ''}
                    </p>
                    {timingText(t) && <p className="text-sm text-ink-500">{timingText(t)}</p>}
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
                        {can(access, 'deal', 'add') && <Button size="sm" loading={busy} onClick={() => void once(() => createNow(t))}>Create deal</Button>}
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
        </>
      )}
      {editing && <RecurringDialog template={editing} people={people} onClose={() => setEditing(null)} onSaved={(said) => { setNotice(said ?? 'Schedule saved.'); void load(); }} />}
    </div>
  );
}
