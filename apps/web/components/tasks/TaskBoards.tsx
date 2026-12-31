'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { istMonth, monthRange, shiftMonth } from '@/components/crm/MonthCalendar';
import { Button } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, shiftDay, STATUS_LABEL, todayIst, type Person, type TaskCard, type TaskStatus } from '@/lib/tasks';
import { TaskCardView } from './TaskCard';

const STATUSES: TaskStatus[] = ['new', 'in_progress', 'waiting', 'review', 'done'];

function Column({ title, count, children, onDrop }: { title: string; count: number; children: React.ReactNode; onDrop?: (id: string) => void }) {
  const [over, setOver] = useState(false);
  return (
    <section
      aria-label={title}
      onDragOver={onDrop && ((e) => { e.preventDefault(); setOver(true); })}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop && ((e) => { e.preventDefault(); setOver(false); onDrop(e.dataTransfer.getData('text/plain')); })}
      className={cn('flex min-w-56 flex-1 flex-col gap-2 self-start rounded-lg bg-surface-subtle p-2', over && 'ring')}
    >
      <h2 className="flex items-center justify-between px-1 text-md font-semibold">{title} <span className="text-sm font-normal text-ink-500">{count}</span></h2>
      {children}
    </section>
  );
}

/** One column per status; drag a card, or use its menu, to change the status. */
export function StatusBoard({ tasks, people, now, onMove }: { tasks: TaskCard[]; people: Person[]; now: number; onMove: (t: TaskCard, s: TaskStatus) => void }) {
  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {STATUSES.map((status) => {
        const col = tasks.filter((t) => t.status === status);
        return (
          <Column key={status} title={STATUS_LABEL[status]} count={col.length} onDrop={(id) => { const t = tasks.find((x) => x.id === id); if (t) onMove(t, status); }}>
            {col.map((t) => <TaskCardView key={t.id} task={t} people={people} now={now} statuses={STATUSES} onMove={(s) => onMove(t, s)} />)}
          </Column>
        );
      })}
    </div>
  );
}

const istDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
/** Open tasks by when they are due, as in Bitrix24's Deadline view. Dropping a card on a column gives it that deadline, at 7:00 pm. */
export function DeadlineBoard({ tasks, people, now, onDeadline }: { tasks: TaskCard[]; people: Person[]; now: number; onDeadline: (t: TaskCard, iso: string | null) => void }) {
  const today = todayIst();
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const sunday = shiftDay(today, 6 - dow);
  const at = (d: string) => `${d}T19:00:00+05:30`;
  const cols: { id: string; title: string; has: (d: string | null, late: boolean) => boolean; to?: string | null }[] = [
    { id: 'late', title: 'Overdue', has: (_d, late) => late },
    { id: 'today', title: 'Due today', has: (d, late) => !late && d === today, to: at(today) },
    { id: 'tomorrow', title: 'Due tomorrow', has: (d) => d === shiftDay(today, 1), to: at(shiftDay(today, 1)) },
    { id: 'week', title: 'Later this week', has: (d) => !!d && d > shiftDay(today, 1) && d <= sunday, to: sunday > shiftDay(today, 1) ? at(sunday) : undefined },
    { id: 'next', title: 'Next week', has: (d) => !!d && d > sunday && d > shiftDay(today, 1) && d <= shiftDay(sunday, 7), to: at(shiftDay(sunday, 5)) },
    { id: 'later', title: 'After that', has: (d) => !!d && d > shiftDay(sunday, 7), to: at(shiftDay(sunday, 12)) },
    { id: 'none', title: 'No deadline', has: (d) => !d, to: null },
  ];
  const open = tasks.filter((t) => t.status !== 'done');
  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {cols.map((c) => {
        const col = open.filter((t) => c.has(t.deadline ? istDate(t.deadline) : null, t.is_overdue));
        const drop = c.to === undefined ? undefined : (t: TaskCard) => { if (!col.includes(t)) onDeadline(t, c.to!); };
        return (
          <Column key={c.id} title={c.title} count={col.length} onDrop={drop && ((id) => { const t = open.find((x) => x.id === id); if (t) drop(t); })}>
            {col.map((t) => (
              <TaskCardView key={t.id} task={t} people={people} now={now} moveOptions={cols.filter((x) => x.to !== undefined || x.id === c.id).map((x) => ({ id: x.id, name: x.title, current: x.id === c.id, onSelect: () => onDeadline(t, x.to ?? null) }))} />
            ))}
          </Column>
        );
      })}
    </div>
  );
}

/** Month calendar of deadlines in India time. It asks for the month's own tasks, with the list's filters. */
export function CalendarView({ params, version, onDeadline }: { params: string; version: number; onDeadline: (t: TaskCard, iso: string) => Promise<void> }) {
  const [month, setMonth] = useState(istMonth);
  const [tasks, setTasks] = useState<TaskCard[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let gone = false;
    const p = new URLSearchParams(params);
    const { from, to } = monthRange(month);
    for (const k of ['due', 'sort', 'dir']) p.delete(k);
    p.set('due_from', from);
    p.set('due_to', to);
    p.set('take', '200');
    if (!p.get('filter')) p.set('filter', 'any');
    api<{ tasks: TaskCard[]; counts: { total: number } }>(`/tasks?${p}`)
      .then((r) => { if (!gone) { setTasks(r.tasks); setTotal(r.counts.total); setError(''); } })
      .catch((e) => !gone && setError(e instanceof Error ? e.message : 'Could not load the calendar'));
    return () => { gone = true; };
  }, [params, month, version, again]);
  const today = todayIst();
  const { from, to } = monthRange(month);
  const blanks = (new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7;
  const cells: (string | null)[] = [...Array<null>(blanks).fill(null), ...Array.from({ length: Number(to.slice(8)) }, (_, i) => shiftDay(from, i))];
  while (cells.length % 7) cells.push(null);
  const move = async (id: string, day: string) => {
    const t = tasks?.find((x) => x.id === id);
    if (!t?.deadline || istDate(t.deadline) === day) return;
    const time = new Date(t.deadline).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
    await onDeadline(t, `${day}T${time}:00+05:30`);
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{new Date(`${from}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</h2>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => setMonth(shiftMonth(month, -1))}>Previous</Button>
          <Button size="sm" onClick={() => setMonth(istMonth())}>Today</Button>
          <Button size="sm" onClick={() => setMonth(shiftMonth(month, 1))}>Next</Button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-danger-text">{error} <Button size="sm" onClick={() => setAgain((n) => n + 1)}>Try again</Button></p>}
      {!tasks && !error && <p role="status" className="text-sm text-ink-500">Loading the calendar…</p>}
      <div className="overflow-x-auto">
        <div className="grid min-w-[640px] grid-cols-7 gap-px overflow-hidden rounded-lg border border-line bg-line text-sm">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="bg-surface-subtle p-2 text-xs font-semibold text-ink-500">{d}</div>)}
          {cells.map((day, i) => {
            if (!day) return <div key={`blank-${i}`} className="min-h-24 bg-surface-subtle" />;
            const items = (tasks ?? []).filter((t) => t.deadline && istDate(t.deadline) === day);
            return (
              <div key={day} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void move(e.dataTransfer.getData('text/plain'), day); }} className={cn('flex min-h-24 flex-col gap-1 bg-surface p-1', day === today && 'ring ring-inset')}>
                <span className="text-xs text-ink-500">{Number(day.slice(8))}</span>
                <DayItems items={items} />
              </div>
            );
          })}
        </div>
      </div>
      {tasks && total === 0 && <p className="text-sm text-ink-500">No task is due this month.</p>}
      {tasks && total > tasks.length && <p className="text-sm text-ink-500">The first {tasks.length} of {total} tasks are shown. Use the filters to narrow them.</p>}
      <p className="text-sm text-ink-500">Tasks without a deadline are not in the calendar. Drag one to another day to move its deadline.</p>
    </div>
  );
}
function DayItems({ items }: { items: TaskCard[] }) {
  const [all, setAll] = useState(false);
  return (
    <>
      {(all ? items : items.slice(0, 3)).map((t) => (
        <Link key={t.id} href={`/tasks/${t.id}`} title={t.title} draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', t.id)} className={cn('truncate rounded-sm px-1 text-xs', t.status === 'done' ? 'bg-surface-muted text-ink-500 line-through' : t.is_overdue ? 'bg-danger-faint text-danger-text' : 'bg-info-faint text-info-strong')}>
          {t.title}
        </Link>
      ))}
      {items.length > 3 && <button type="button" aria-expanded={all} className="text-left text-xs text-ink-500 hover:underline" onClick={() => setAll(!all)}>{all ? 'Fewer' : `+${items.length - 3} more`}</button>}
    </>
  );
}
