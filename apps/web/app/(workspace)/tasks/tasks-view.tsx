'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, StatusChip, Tabs } from '@/components/ui';
import { ApprovalsWaiting } from '@/components/crm/ApprovalsWaiting';
import { cn } from '@/components/ui/cn';
import {
  api,
  describeDeadline,
  personById,
  PRIORITY_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  timeAgo,
  type Person,
  type Project,
  type TaskCard,
  type TaskCounts,
  type TaskFilter,
  type TaskStatus,
  type TaskView,
} from '@/lib/tasks';
import { ErrorState, NewTaskDialog, PersonAvatar, StateBox } from './task-ui';

type Layout = 'list' | 'board' | 'calendar';

const VIEW_LABEL: Record<TaskView, string> = {
  responsible: "I'm responsible",
  assisting: "I'm assisting",
  created: 'I created',
  following: "I'm following",
  all: 'All team tasks',
};

const BOARD_COLUMNS: TaskStatus[] = ['new', 'in_progress', 'waiting', 'review', 'done'];
const deadlineTone = { danger: 'text-danger-text font-medium', warning: 'text-warning-strong font-medium', default: 'text-ink-700', muted: 'text-ink-500' };

export function TasksView() {
  const [view, setView] = useState<TaskView>('responsible');
  const [filter, setFilter] = useState<TaskFilter | null>(null);
  const [layout, setLayout] = useState<Layout>('list');
  const [search, setSearch] = useState('');
  const [tasks, setTasks] = useState<TaskCard[]>([]);
  const [counts, setCounts] = useState<TaskCounts | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [quickTitle, setQuickTitle] = useState('');
  const [newOpen, setNewOpen] = useState(false);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ view });
      if (filter) params.set('filter', filter);
      if (search.trim()) params.set('search', search.trim());
      const data = await api<{ tasks: TaskCard[]; counts: TaskCounts }>(`/tasks?${params}`);
      setTasks(data.tasks);
      setCounts(data.counts);
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [view, filter, search]);

  useEffect(() => {
    const t = setTimeout(() => void load(), search ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  useEffect(() => {
    api<{ people: Person[]; me: string }>('/people')
      .then((d) => {
        setPeople(d.people);
        setMe(d.me);
      })
      .catch(() => {});
    api<{ projects: Project[] }>('/projects')
      .then((d) => setProjects(d.projects))
      .catch(() => {});
  }, []);

  const adding = useRef(false);
  const quickAdd = async () => {
    const title = quickTitle.trim();
    // Enter pressed twice quickly must not add the task twice.
    if (!title || adding.current) return;
    adding.current = true;
    try {
      await api('/tasks', { method: 'POST', body: { title } });
      setQuickTitle('');
      setNotice('');
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not add the task');
    } finally {
      adding.current = false;
    }
  };

  const setStatus = async (task: TaskCard, status: TaskStatus) => {
    if (task.status === status) return;
    // Show the change at once; reload to pick up server-side fields.
    setTasks((ts) => ts.map((t) => (t.id === task.id ? { ...t, status } : t)));
    try {
      await api(`/tasks/${task.id}`, { method: 'PUT', body: { status } });
      setNotice('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not update the task');
    }
    await load();
  };

  const tabs = (Object.keys(VIEW_LABEL) as TaskView[]).map((v) => ({
    id: v,
    label: VIEW_LABEL[v],
    count: counts ? counts[v] : undefined,
  }));

  const hasAnyTask = counts !== null && (counts.done > 0 || (Object.keys(VIEW_LABEL) as TaskView[]).some((v) => counts[v] > 0));
  const filtersActive = !!filter || !!search.trim();

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">My tasks</h1>
          <p className="text-base text-ink-500">
            {counts ? `${counts.open} open · ${counts.overdue} overdue · ${counts.due_today} due today` : ' '}
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/board"
            className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle"
          >
            Project boards
          </Link>
          <Button variant="primary" onClick={() => setNewOpen(true)}>
            New task
          </Button>
        </div>
      </div>

      <ApprovalsWaiting onDecided={() => void load()} />

      {counts && (
        <div className="flex flex-wrap gap-2" aria-label="Quick filters">
          {(
            [
              ['overdue', counts.overdue, 'Overdue', 'bg-danger-faint text-danger-text', 'text-danger-strong'],
              ['due_today', counts.due_today, 'Due today', 'bg-warning-faint text-warning-strong', 'text-warning-strong'],
              ['open', counts.open, 'Open', 'bg-info-faint text-info-strong', 'text-info-strong'],
              ['done', counts.done, 'Done', 'bg-surface text-ink-500', 'text-ink'],
            ] as const
          ).map(([id, n, label, chip, num]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(filter === id ? null : id)}
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-3 py-1',
                chip,
                filter === id ? 'border-ink' : 'border-transparent',
              )}
            >
              <span className={cn('text-sm font-semibold', num)}>{n}</span>
              <span className="text-sm">{label}</span>
            </button>
          ))}
        </div>
      )}

      <Tabs tabs={tabs} value={view} onChange={(id) => setView(id as TaskView)} label="Task views" idPrefix="tasks" />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex overflow-hidden rounded-md border border-line text-sm" role="group" aria-label="Layout">
          {(['list', 'board', 'calendar', 'gantt'] as const).map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => l !== 'gantt' && setLayout(l)}
              disabled={l === 'gantt'}
              aria-pressed={layout === l}
              title={l === 'gantt' ? 'Gantt comes after launch (TSK-09)' : undefined}
              className={cn(
                'h-9 px-3 font-medium capitalize',
                layout === l ? 'bg-ink text-white' : 'bg-surface text-ink',
                l === 'gantt' && 'cursor-not-allowed opacity-50',
              )}
            >
              {l}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search tasks"
          aria-label="Search tasks"
          className="h-9 w-64 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring"
        />
      </div>

      <input
        type="text"
        value={quickTitle}
        onChange={(e) => setQuickTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void quickAdd();
        }}
        placeholder="Add a task for yourself and press Enter"
        aria-label="Quick add task"
        className="w-full rounded-md border border-line bg-surface px-4 py-2 text-base placeholder:text-ink-placeholder focus-visible:outline-none focus-visible:ring"
      />
      {notice && (
        <p role="alert" className="text-sm text-danger-text">
          {notice}
        </p>
      )}

      <div role="tabpanel" aria-labelledby={`tasks-${view}`}>
        {loading ? (
          <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
            Loading tasks…
          </div>
        ) : error ? (
          <ErrorState error={error} onRetry={() => void load()} what="tasks" />
        ) : !hasAnyTask && !filtersActive && tasks.length === 0 ? (
          <StateBox
            title="No tasks yet"
            action={
              <Button variant="primary" onClick={() => setNewOpen(true)}>
                Create your first task
              </Button>
            }
          >
            Tasks you&apos;re responsible for, help with or follow show up here. Type above and press Enter to add one quickly.
          </StateBox>
        ) : tasks.length === 0 ? (
          <StateBox
            title="No tasks match"
            action={
              filtersActive ? (
                <Button
                  onClick={() => {
                    setFilter(null);
                    setSearch('');
                  }}
                >
                  Clear filters
                </Button>
              ) : undefined
            }
          >
            {filtersActive ? 'Try another filter or search.' : `Nothing under “${VIEW_LABEL[view]}”.`}
          </StateBox>
        ) : layout === 'list' ? (
          <TaskTable tasks={tasks} people={people} now={now} onToggleDone={(t) => void setStatus(t, t.status === 'done' ? 'in_progress' : 'done')} />
        ) : layout === 'board' ? (
          <StatusBoard tasks={tasks} people={people} now={now} onMove={(t, s) => void setStatus(t, s)} />
        ) : (
          <CalendarView tasks={tasks} now={now} />
        )}
      </div>

      <NewTaskDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={() => void load()}
        people={people}
        me={me}
        projects={projects}
      />
    </div>
  );
}

function TaskTable({
  tasks,
  people,
  now,
  onToggleDone,
}: {
  tasks: TaskCard[];
  people: Person[];
  now: number;
  onToggleDone: (t: TaskCard) => void;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="bg-surface-subtle text-ink-500">
          <tr>
            <th className="w-6 p-3">
              <span className="sr-only">Done</span>
            </th>
            <th className="p-3 text-left">Task</th>
            <th className="p-3 text-left">Responsible</th>
            <th className="p-3 text-left">Deadline</th>
            <th className="p-3 text-left">Status</th>
            <th className="p-3 text-left">Priority</th>
            <th className="p-3 text-left">Latest activity</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {tasks.map((task) => {
            const dl = describeDeadline(task, now);
            const done = task.status === 'done';
            const owner = personById(people, task.responsible_id);
            return (
              <tr key={task.id} className={cn('hover:bg-surface-subtle', done && 'bg-surface-muted')}>
                <td className="p-3">
                  <input
                    type="checkbox"
                    checked={done}
                    onChange={() => onToggleDone(task)}
                    aria-label={done ? `Reopen ${task.title}` : `Complete ${task.title}`}
                    className="h-4 w-4 cursor-pointer"
                  />
                </td>
                <td className="p-3">
                  <Link href={`/tasks/${task.id}`} className={cn('font-medium text-ink hover:underline', done && 'text-ink-500 line-through')}>
                    {task.title}
                  </Link>
                  <p className="text-xs text-ink-500">
                    #{task.number}
                    {task.project_name ? ` · ${task.project_name}` : ''}
                    {task.checklist_total > 0 ? ` · ${task.checklist_done}/${task.checklist_total}` : ''}
                    {task.comment_count > 0 ? ` · ${task.comment_count} comment${task.comment_count === 1 ? '' : 's'}` : ''}
                  </p>
                </td>
                <td className="whitespace-nowrap p-3">
                  <div className="flex items-center gap-2">
                    <PersonAvatar person={owner} />
                    <span className="text-sm text-ink-700">{owner?.name ?? '—'}</span>
                  </div>
                </td>
                <td className={cn('whitespace-nowrap p-3', deadlineTone[dl.tone])}>{dl.text}</td>
                <td className="p-3">
                  <StatusChip tone={STATUS_TONE[task.status]}>{STATUS_LABEL[task.status]}</StatusChip>
                </td>
                <td className={cn('p-3 font-medium', task.priority === 'high' ? 'text-danger-text' : task.priority === 'low' ? 'text-ink-500' : 'text-ink-700')}>
                  {PRIORITY_LABEL[task.priority]}
                </td>
                <td className="whitespace-nowrap p-3 text-ink-500">
                  {task.last_activity_at ? timeAgo(task.last_activity_at, now) : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** My tasks board: one column per status; drag a card (or use its menu) to change status. */
function StatusBoard({
  tasks,
  people,
  now,
  onMove,
}: {
  tasks: TaskCard[];
  people: Person[];
  now: number;
  onMove: (t: TaskCard, s: TaskStatus) => void;
}) {
  const [over, setOver] = useState<TaskStatus | null>(null);
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-5">
      {BOARD_COLUMNS.map((status) => {
        const col = tasks.filter((t) => t.status === status);
        return (
          <section
            key={status}
            aria-label={STATUS_LABEL[status]}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(status);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const t = tasks.find((x) => x.id === e.dataTransfer.getData('text/plain'));
              if (t) onMove(t, status);
            }}
            className={cn('flex flex-col gap-2 rounded-lg bg-surface-subtle p-2', over === status && 'ring')}
          >
            <h2 className="flex items-center justify-between px-1 text-md font-semibold">
              {STATUS_LABEL[status]} <span className="text-sm font-normal text-ink-500">{col.length}</span>
            </h2>
            {col.map((t) => (
              <TaskCardView key={t.id} task={t} people={people} now={now} statuses={BOARD_COLUMNS} onMove={(s) => onMove(t, s)} />
            ))}
          </section>
        );
      })}
    </div>
  );
}

export function TaskCardView({
  task,
  people,
  now,
  statuses,
  onMove,
  moveOptions,
}: {
  task: TaskCard;
  people: Person[];
  now: number;
  statuses?: TaskStatus[];
  onMove?: (to: TaskStatus) => void;
  /** Board columns to offer instead of statuses (project boards). */
  moveOptions?: { id: string; name: string; current: boolean; onSelect: () => void }[];
}) {
  const dl = describeDeadline(task, now);
  const owner = personById(people, task.responsible_id);
  const pct = task.checklist_total ? Math.round((task.checklist_done / task.checklist_total) * 100) : 0;
  return (
    <article
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', task.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      className="group flex cursor-grab flex-col gap-2 rounded-lg border border-line bg-surface p-3"
    >
      {task.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {task.tags.map((tag) => (
            <span key={tag} className="rounded-sm bg-surface-muted px-1 text-xs font-medium text-ink-700">
              {tag}
            </span>
          ))}
        </div>
      )}
      <Link href={`/tasks/${task.id}`} className="text-md font-semibold text-ink hover:underline">
        {task.title}
      </Link>
      {task.checklist_total > 0 && (
        <div className="flex items-center gap-2">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-muted" aria-hidden="true">
            <div className="h-full bg-success" style={{ width: `${pct}%` }} />
          </div>
          <span className="text-xs text-ink-500">
            {task.checklist_done}/{task.checklist_total}
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-sm">
        <span className="flex items-center gap-2">
          <PersonAvatar person={owner} />
          <span className={cn('whitespace-nowrap', deadlineTone[dl.tone])}>{dl.text}</span>
        </span>
        <span className="whitespace-nowrap text-ink-500">
          {task.comment_count === 0 ? 'No comments' : `${task.comment_count} comment${task.comment_count === 1 ? '' : 's'}`}
        </span>
      </div>
      {(moveOptions || (statuses && onMove)) && (
        // Keyboard and touch alternative to dragging; shown when the card is hovered or focused.
        <label className="hidden items-center gap-2 text-xs text-ink-500 group-focus-within:flex group-hover:flex">
          Move to
          <select
            className="h-7 flex-1 rounded-md border border-line bg-surface px-1 text-xs"
            value={moveOptions ? moveOptions.find((o) => o.current)?.id : task.status}
            onChange={(e) => {
              if (moveOptions) moveOptions.find((o) => o.id === e.target.value)?.onSelect();
              else onMove?.(e.target.value as TaskStatus);
            }}
          >
            {moveOptions
              ? moveOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))
              : statuses!.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
          </select>
        </label>
      )}
    </article>
  );
}

/** Month calendar of deadlines in IST. */
function CalendarView({ tasks, now }: { tasks: TaskCard[]; now: number }) {
  const [offset, setOffset] = useState(0);
  const month = useMemo(() => {
    const today = new Date(now + 330 * 60000);
    return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1));
  }, [now, offset]);
  const byDay = useMemo(() => {
    const map = new Map<string, TaskCard[]>();
    for (const t of tasks) {
      if (!t.deadline) continue;
      const key = new Date(new Date(t.deadline).getTime() + 330 * 60000).toISOString().slice(0, 10);
      map.set(key, [...(map.get(key) ?? []), t]);
    }
    return map;
  }, [tasks]);
  const firstWeekday = (month.getUTCDay() + 6) % 7; // Monday first
  const days = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
  const filled = [...Array(firstWeekday).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  const cells = [...filled, ...Array((7 - (filled.length % 7)) % 7).fill(null)];
  const todayKey = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  const undated = tasks.filter((t) => !t.deadline).length;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          {month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}
        </h2>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => setOffset((o) => o - 1)}>
            Previous
          </Button>
          <Button size="sm" onClick={() => setOffset(0)}>
            Today
          </Button>
          <Button size="sm" onClick={() => setOffset((o) => o + 1)}>
            Next
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-line bg-line text-sm">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="bg-surface-subtle p-2 text-xs font-semibold text-ink-500">
            {d}
          </div>
        ))}
        {cells.map((day, i) => {
          if (day === null) return <div key={`blank-${i}`} className="min-h-24 bg-surface-subtle" />;
          const key = `${month.toISOString().slice(0, 8)}${String(day).padStart(2, '0')}`;
          const items = byDay.get(key) ?? [];
          return (
            <div key={key} className={cn('flex min-h-24 flex-col gap-1 bg-surface p-1', key === todayKey && 'ring')}>
              <span className="text-xs text-ink-500">{day}</span>
              {items.slice(0, 3).map((t) => (
                <Link
                  key={t.id}
                  href={`/tasks/${t.id}`}
                  className={cn(
                    'truncate rounded-sm px-1 text-xs',
                    t.status === 'done' ? 'bg-surface-muted text-ink-500 line-through' : t.is_overdue ? 'bg-danger-faint text-danger-text' : 'bg-info-faint text-info-strong',
                  )}
                >
                  {t.title}
                </Link>
              ))}
              {items.length > 3 && <span className="text-xs text-ink-500">+{items.length - 3} more</span>}
            </div>
          );
        })}
      </div>
      {undated > 0 && (
        <p className="text-sm text-ink-500">
          {undated === 1 ? '1 task has no deadline and is' : `${undated} tasks have no deadline and are`} not shown.
        </p>
      )}
    </div>
  );
}
