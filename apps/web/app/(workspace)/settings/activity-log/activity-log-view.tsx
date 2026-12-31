'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { downloadText } from '@/lib/csv';
import { isAdmin, useMe } from '@/lib/session';
import { formatDateTime } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Entry {
  id: string;
  at: string;
  user_name: string | null;
  category: string;
  action: string;
  detail: string | null;
  ip: string | null;
}
interface Settings {
  log_record_views: boolean;
  view_group_minutes: number;
}
interface Answer {
  entries: Entry[];
  next: string | null;
  people: { id: string; name: string }[];
  settings: Settings;
}

const KINDS: [string, string][] = [['admin', 'Settings and users'], ['signin', 'Sign-ins'], ['export', 'Exports'], ['delete', 'Deletions'], ['view', 'Record views']];
const EMPTY = { category: '', person: '', from: '', to: '' };
const box = 'h-9 w-full rounded-md border border-line bg-surface px-3 text-base text-ink focus-visible:outline-none focus-visible:ring';

/** The activity log (ADM-10): what people did, newest first. Nothing here can be changed or removed. */
export function ActivityLogView() {
  const me = useMe();
  const admin = isAdmin(me);
  const [filter, setFilter] = useState(EMPTY);
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [views, setViews] = useState<Settings | null>(null);
  const [busy, once] = useOnce();
  // Answers can come back out of order when a filter is changed quickly: only the last question counts.
  const asked = useRef(0);
  const wrongDays = !!filter.from && !!filter.to && filter.from > filter.to;
  const query = useCallback((extra: Record<string, string> = {}) => new URLSearchParams(Object.entries({ ...filter, ...extra }).filter(([, v]) => v)).toString(), [filter]);

  const load = useCallback(async () => {
    const mine = ++asked.current;
    setData(null);
    setError(null);
    setProblem('');
    try {
      const r = await api<Answer>(`/activity-log?${query()}`);
      if (mine !== asked.current) return;
      setData(r);
      setViews(r.settings);
    } catch (err) {
      if (mine === asked.current) setError(err);
    }
  }, [query]);
  useEffect(() => {
    // Loading the log when the page opens or a filter changes is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (admin && !wrongDays) void load();
  }, [admin, wrongDays, load]);

  const attempt = (work: () => Promise<void>) =>
    once(async () => {
      setProblem('');
      setNotice('');
      try {
        await work();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'That did not work. Try again.');
      }
    });
  const more = () =>
    attempt(async () => {
      const r = await api<Answer>(`/activity-log?${query({ cursor: data?.next ?? '' })}`);
      setData((d) => (d ? { ...d, entries: [...d.entries, ...r.entries], next: r.next } : r));
    });
  const download = () =>
    attempt(async () => {
      const r = await api<{ filename: string; csv: string; truncated: boolean }>(`/activity-log/export?${query()}`);
      downloadText(r.filename, r.csv);
      if (r.truncated) setNotice('The file holds the newest 20,000 entries. Choose dates to download the older ones.');
    });
  const saveViews = () =>
    attempt(async () => {
      if (!views) return;
      await api('/activity-log/settings', { method: 'PUT', body: views });
      setNotice('Saved. Record views follow this from now on.');
    });

  const filtered = Object.values(filter).some(Boolean);
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFilter((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Activity log</h1>
        <p className="text-base text-ink-500">Sign-ins, settings and user changes, exports and deletions. Entries cannot be edited or removed, and are kept for as long as the company account exists.</p>
      </div>
      {me && !admin ? (
        <StateBox title="You cannot see the activity log">Only the owner and admins can. Ask one of them if you need something from it.</StateBox>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface p-4 md:grid-cols-4">
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">Kind</span>
              <select className={box} value={filter.category} onChange={set('category')}>
                <option value="">Everything</option>
                {KINDS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">Person</span>
              <select className={box} value={filter.person} onChange={set('person')}>
                <option value="">Anyone</option>
                {data?.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">From</span>
              <input type="date" className={box} value={filter.from} onChange={set('from')} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">To</span>
              <input type="date" className={box} value={filter.to} onChange={set('to')} />
            </label>
            {wrongDays && (
              <p role="alert" className="text-sm text-danger-text md:col-span-4">
                “From” is after “To”.
              </p>
            )}
          </div>
          {problem && (
            <p role="alert" className="text-sm text-danger-text">
              {problem}
            </p>
          )}
          {notice && (
            <p role="status" className="text-sm text-success-strong">
              {notice}
            </p>
          )}
          {error ? (
            <ErrorState error={error} what="activity log" onRetry={() => void load()} />
          ) : !data ? (
            <div role="status" aria-label="Loading the activity log" className="flex flex-col gap-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : data.entries.length === 0 ? (
            filtered ? (
              <StateBox title="Nothing matches" action={<Button onClick={() => setFilter(EMPTY)}>Clear filters</Button>}>Try other dates, or clear the filters.</StateBox>
            ) : (
              <StateBox title="Nothing logged yet">The next sign-in, export, deletion or settings change shows here.</StateBox>
            )
          ) : (
            <>
              <div>
                <Button disabled={busy} onClick={() => void download()}>
                  Export to CSV
                </Button>
              </div>
              <ul className="flex flex-col rounded-lg border border-line bg-surface">
                {data.entries.map((e) => (
                  <li key={e.id} className="flex flex-col gap-1 border-b border-line p-3 last:border-b-0 md:flex-row md:items-baseline md:justify-between">
                    <p className="min-w-0 break-words text-base">
                      <span className="font-medium">{e.user_name ?? 'The system'}</span> · {e.action}
                      {e.detail ? <span className="text-ink-500"> · {e.detail}</span> : null}
                    </p>
                    <p className="shrink-0 text-sm text-ink-500">
                      {formatDateTime(e.at)}
                      {e.ip ? ` · ${e.ip}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
              {data.next && (
                <div>
                  <Button disabled={busy} onClick={() => void more()}>
                    Show older entries
                  </Button>
                </div>
              )}
            </>
          )}
          {views && (
            <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby="views-title">
              <h2 id="views-title" className="text-lg font-semibold">
                Record views
              </h2>
              <label className="flex items-start gap-2 text-base">
                <input type="checkbox" className="mt-1" checked={views.log_record_views} onChange={(e) => setViews({ ...views, log_record_views: e.target.checked })} />
                Log when someone opens a lead, deal, contact or company
              </label>
              <label className="flex max-w-xs flex-col gap-1">
                <span className="text-sm font-medium text-ink-700">Count repeat views as one within (minutes)</span>
                <input type="number" min={1} max={1440} className={box} value={views.view_group_minutes} onChange={(e) => setViews({ ...views, view_group_minutes: Number(e.target.value) })} />
              </label>
              <div>
                <Button variant="primary" disabled={busy} onClick={() => void saveViews()}>
                  Save
                </Button>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
