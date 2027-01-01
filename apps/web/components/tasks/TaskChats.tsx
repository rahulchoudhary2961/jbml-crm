'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, BellOff, Check, List, Pause } from 'lucide-react';
import { TaskPage } from '@/app/(workspace)/tasks/[id]/task-page';
import { ErrorState, StateBox } from '@/app/(workspace)/tasks/task-ui';
import { Button, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, describeHistory, personById, STATUS_LABEL, timeAgo, type TaskChatRow, type TaskStatus } from '@/lib/tasks';
import { TaskChat } from './TaskChat';
import { useTaskBasics } from './use-task-basics';

const POLL_MS = 10000;

/** What state a task is in, at a glance: a list while it is open, an exclamation mark when overdue, a pause when deferred, a tick when done. */
export function TaskStatusMark({ status, overdue }: { status: TaskStatus; overdue: boolean }) {
  const [Icon, tone, label] = status === 'done' ? [Check, 'bg-success', 'Completed'] as const
    : status === 'waiting' ? [Pause, 'bg-ink-500', 'Deferred'] as const
    : overdue ? [AlertCircle, 'bg-danger', 'Overdue'] as const
    : [List, 'bg-primary', STATUS_LABEL[status]] as const;
  return <span role="img" aria-label={label} title={label} className={cn('inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white', tone)}><Icon size={18} aria-hidden /></span>;
}

/** Every task chat of the person, the open one beside the list, and the task itself beside that (25844487). `active` and `onOpen` keep the choice in the address. */
export function TaskChats({ active, onOpen }: { active: string | null; onOpen: (id: string | null) => void }) {
  const { people, me } = useTaskBasics();
  const [chats, setChats] = useState<TaskChatRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [take, setTake] = useState(40);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [unread, setUnread] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [now, setNow] = useState(() => Date.now());
  const [details, setDetails] = useState(false);
  const [version, setVersion] = useState(0);
  const turn = useRef(0);

  useEffect(() => { const t = setTimeout(() => { setQuery(search.trim()); setTake(40); }, 300); return () => clearTimeout(t); }, [search]);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const pages = await Promise.all(Array.from({ length: take / 40 }, (_, i) => api<{ chats: TaskChatRow[]; total: number }>(`/task-chats?${new URLSearchParams({ search: query, skip: String(i * 40), ...(unread ? { unread: '1' } : {}) })}`)));
      // An answer that comes after a newer question is not shown.
      if (mine !== turn.current) return;
      const seen = new Set<string>();
      setChats(pages.flatMap((p) => p.chats).filter((c) => !seen.has(c.id) && seen.add(c.id)));
      setTotal(pages[0].total);
      setNow(Date.now());
      setError(null);
    } catch (err) {
      if (mine === turn.current) setError(err);
    }
  }, [query, take, unread]);
  useEffect(() => {
    // Loading the chats, and looking for news, is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  // News in the open chat may be a change of the task itself.
  const seen = useCallback(() => { void load(); setVersion((v) => v + 1); }, [load]);

  const name = (id: string) => (id === me ? 'You' : personById(people, id)?.name ?? 'Someone');
  const open = chats?.find((c) => c.id === active);
  const lastLine = (c: TaskChatRow) => {
    if (!c.last) return '';
    if (c.last.kind === 'change') return `${name(c.last.who)} ${describeHistory({ id: '', actor_id: c.last.who, field: c.last.field!, old_value: c.last.old_value, new_value: c.last.new_value, created_at: c.last.created_at }, people)}`;
    return `${name(c.last.who)}: ${c.last.body === null ? 'Message deleted' : c.last.body || 'File'}`;
  };
  if (error && !chats) return <ErrorState error={error} onRetry={() => void load()} what="task chats" />;
  const head = (
    <header className="flex items-center gap-3 border-b border-line px-4 py-2">
      <Button size="sm" className="md:hidden" onClick={() => onOpen(null)} aria-label="Back to the list">←</Button>
      {open && <TaskStatusMark status={open.status} overdue={open.is_overdue} />}
      <h2 className="min-w-0 flex-1 truncate text-md font-semibold"><Link href={`/tasks/${active}`} className="hover:underline">{open?.title ?? 'Task'}</Link></h2>
      <Button size="sm" aria-expanded={details} onClick={() => setDetails(!details)}><span className="sm:hidden">Details</span><span className="hidden sm:inline">{details ? 'Hide task details' : 'View task details'}</span></Button>
    </header>
  );
  return (
    <div className="relative flex h-[calc(100vh-10rem)] min-h-96 overflow-hidden rounded-lg border border-line bg-surface">
      <aside aria-label="Task chats" className={cn('flex w-full shrink-0 flex-col border-r border-line md:w-72', active && 'hidden md:flex')}>
        <div className="flex flex-col gap-2 border-b border-line p-3">
          <input type="search" aria-label="Search task chats" placeholder="Search tasks" className={fieldClass} value={search} onChange={(e) => setSearch(e.target.value)} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={unread} onChange={(e) => { setUnread(e.target.checked); setTake(40); }} />Only unread</label>
        </div>
        {error ? <p role="alert" className="border-b border-danger-line bg-danger-faint px-3 py-2 text-sm text-danger-strong">The list could not be refreshed. Trying again.</p> : null}
        {!chats ? <p role="status" className="p-3 text-base text-ink-500">Loading chats…</p> : chats.length === 0 ? (
          <p className="p-3 text-base text-ink-500">{query || unread ? 'No chats match.' : 'No task chats yet. Every task you take part in has one.'}{query || unread ? <> <button type="button" className="text-primary hover:underline" onClick={() => { setSearch(''); setUnread(false); }}>Show all</button></> : <> <Link href="/tasks" className="text-primary hover:underline">Open my tasks</Link></>}</p>
        ) : (
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {chats.map((c) => (
              <li key={c.id}>
                <button type="button" aria-current={c.id === active ? 'true' : undefined} className={cn('flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring focus-visible:ring-inset', c.id === active && 'bg-surface-active')} onClick={() => onOpen(c.id)}>
                  <TaskStatusMark status={c.status} overdue={c.is_overdue} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1"><span className="min-w-0 flex-1 truncate text-base font-medium">{c.title}</span>{c.muted && <BellOff size={12} aria-label="Muted" className="shrink-0 text-ink-500" />}<span className="shrink-0 text-xs text-ink-500">{timeAgo(c.activity_at, now)}</span></span>
                    <span className="flex items-center gap-1"><span className="min-w-0 flex-1 truncate text-sm text-ink-500">{lastLine(c)}</span>{c.unread > 0 && c.id !== active && <span aria-label={`${c.unread} new`} className={cn('shrink-0 rounded-full px-1 text-2xs font-semibold text-white', c.loud ? 'bg-danger' : 'bg-ink-500')}>{c.unread}</span>}</span>
                  </span>
                </button>
              </li>
            ))}
            {chats.length < total && <li className="p-3 text-center"><Button size="sm" onClick={() => setTake(take + 40)}>Show more</Button></li>}
          </ul>
        )}
      </aside>
      {active ? (
        <>
          <TaskChat key={active} taskId={active} people={people} me={me} version={version} onSeen={seen} onTask={() => setVersion((v) => v + 1)} head={head} className="flex-1" />
          {/* On a narrow screen the task lies over the chat; the list stays. */}
          {details && (
            <aside aria-label="Task details" className="absolute inset-0 z-10 overflow-y-auto border-l md:left-72 border-line bg-surface-subtle p-3 xl:static xl:w-96 xl:shrink-0">
              <Button size="sm" className="mb-3 xl:hidden" onClick={() => setDetails(false)}>← Back to the chat</Button>
              <TaskPage key={active} id={active} embedded version={version} onChanged={() => { setVersion((v) => v + 1); void load(); }} onGone={() => { onOpen(null); void load(); }} />
            </aside>
          )}
        </>
      ) : <div className="hidden flex-1 items-center justify-center p-6 md:flex"><StateBox title="Choose a task">Its messages and changes open here.</StateBox></div>}
    </div>
  );
}
