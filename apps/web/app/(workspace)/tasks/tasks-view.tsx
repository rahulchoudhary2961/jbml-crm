'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RowMenu } from '@/components/crm/RowMenu';
import { ApprovalsWaiting } from '@/components/crm/ApprovalsWaiting';
import { ExportMenu } from '@/components/crm/ExportMenu';
import { SavedViewsBar, shownColumns, type SavedView } from '@/components/crm/SavedViews';
import { NewTaskDialog, type TaskDefaults } from '@/components/tasks/NewTaskDialog';
import { QuickAdd } from '@/components/tasks/QuickAdd';
import { CalendarView } from '@/components/tasks/TaskBoards';
import { TaskBulkBar } from '@/components/tasks/TaskBulkBar';
import { TaskColumns, type BoardBy } from '@/components/tasks/TaskColumns';
import { panelCount, TaskFilterPanel, type TaskQuery } from '@/components/tasks/TaskFilterPanel';
import { TaskImport } from '@/components/tasks/TaskImport';
import { TASK_COLUMNS, TaskTable, USUAL_COLUMNS, type RowActions } from '@/components/tasks/TaskTable';
import { TemplatePicker } from '@/components/tasks/TemplatePicker';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, Tabs } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { hasRight, useAccess } from '@/lib/access';
import { downloadExport, type ExportFormat } from '@/lib/csv';
import { recordNamesFor, useCustomFields } from '@/lib/custom-fields';
import { formatNumber } from '@/lib/format';
import { draftOfTask } from '@/lib/task-form';
import { refreshTimer } from '@/lib/task-timer';
import { useGuest } from '@/lib/session';
import { api, hoursText, shiftDay, todayIst, type BoardColumn, type TaskCard, type TaskCounts, type TaskDetail, type TaskFilter, type TaskStatus, type TaskView } from '@/lib/tasks';
import { ErrorState, StateBox } from './task-ui';

export { TaskCardView } from '@/components/tasks/TaskCard';

/** Saved views call the deadline columns "activities", as the CRM lists do. */
type Layout = 'list' | 'board' | 'activities' | 'planner' | 'calendar';
const LAYOUTS: [Layout, string][] = [['list', 'List'], ['activities', 'Deadline'], ['planner', 'Planner'], ['board', 'Status'], ['calendar', 'Calendar']];
const COLUMNS_OF: Partial<Record<Layout, BoardBy>> = { activities: 'deadline', planner: 'planner', board: 'status' };
const VIEW_LABEL: Record<TaskView, string> = { involved: 'All roles', responsible: "I'm responsible", assisting: "I'm assisting", created: 'I created', following: "I'm following", all: 'All team tasks' };
const CHIPS: { id: TaskFilter; label: string; chip: string }[] = [
  { id: 'overdue', label: 'Overdue', chip: 'border-danger-line bg-danger-faint text-danger-text' },
  { id: 'almost', label: 'Almost overdue', chip: 'border-warning-line bg-surface text-warning-strong' },
  { id: 'due_today', label: 'Due today', chip: 'border-warning-line bg-warning-faint text-warning-strong' },
  { id: 'unread', label: 'New messages', chip: 'border-line bg-surface text-ink' },
  { id: 'review', label: 'Waiting for my review', chip: 'border-line bg-surface text-ink' },
  { id: 'deferred', label: 'Deferred', chip: 'border-line bg-surface text-ink' },
  { id: 'favourite', label: 'Favourites', chip: 'border-line bg-surface text-ink' },
  { id: 'done', label: 'Done', chip: 'border-line bg-surface text-ink' },
];
const PAGE = 100;

/** My tasks (TSK-02, TSK-16). With `projectId` it is the List tab of that project. */
export function TasksView({ projectId, canCreate = true }: { projectId?: string; canCreate?: boolean }) {
  const router = useRouter();
  const url = useSearchParams();
  // A link can open the list on a filter; it then wins over the person's default view.
  const fromUrl = useRef(!projectId && url.size > 0);
  const [q, setQ] = useState<TaskQuery>(() => (projectId ? {} : Object.fromEntries([...url.entries()].filter(([k]) => k !== 'new'))));
  const [layout, setLayout] = useState<Layout>('list');
  const [columns, setColumns] = useState(USUAL_COLUMNS);
  const [text, setText] = useState(q.search ?? '');
  const [tasks, setTasks] = useState<TaskCard[]>([]);
  const [cols, setCols] = useState<{ by: BoardBy; columns: BoardColumn[] } | null>(null);
  const [counts, setCounts] = useState<TaskCounts | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'more'>('loading');
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean; href?: string } | null>(null);
  const [form, setForm] = useState<TaskDefaults | null>(null);
  const [importing, setImporting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [panel, setPanel] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [week, setWeek] = useState<number | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [version, setVersion] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const { people, me, projects } = useTaskBasics();
  const access = useAccess();
  const guest = useGuest();
  const fields = useCustomFields('task');
  const view = (q.view as TaskView) || (projectId ? 'all' : 'involved');
  const by = COLUMNS_OF[layout];
  const filter = q.filter as TaskFilter | undefined;

  const params = useMemo(() => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v));
    p.set('view', view);
    if (projectId) p.set('project_id', projectId);
    return p.toString();
  }, [q, view, projectId]);

  // Only the newest question may answer: a slow old one must not replace it.
  const asked = useRef(0);
  const load = useCallback(async (skip = 0) => {
    const mine = ++asked.current;
    if (skip) setState('more');
    try {
      if (by) {
        const b = await api<{ by: BoardBy; columns: BoardColumn[]; counts: TaskCounts }>(`/task-board?by=${by}&${params}`);
        if (mine !== asked.current) return;
        setCols(b);
        setCounts(b.counts);
        setNow(Date.now());
        setError(null);
        return setState('ready');
      }
      const data = await api<{ tasks: TaskCard[]; counts: TaskCounts }>(`/tasks?${params}&take=${PAGE}&skip=${skip}`);
      if (mine !== asked.current) return;
      setTasks((old) => (skip ? [...old, ...data.tasks.filter((t) => !old.some((o) => o.id === t.id))] : data.tasks));
      setCounts(data.counts);
      setNow(Date.now());
      setError(null);
    } catch (err) {
      if (mine !== asked.current) return;
      if (skip) setNotice({ text: err instanceof Error ? err.message : 'Could not load more tasks', bad: true });
      else setError(err);
    }
    if (mine === asked.current) setState('ready');
  }, [params, by]);
  const reload = useCallback(() => {
    void load();
    setVersion((n) => n + 1);
  }, [load]);

  useEffect(() => {
    // Loading data from the API when the page opens or the question changes is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  useEffect(() => {
    if (text.trim() === (q.search ?? '')) return;
    const t = setTimeout(() => setQ((cur) => ({ ...cur, search: text.trim() })), 250);
    return () => clearTimeout(t);
  }, [text, q.search]);
  useEffect(() => {
    if (projectId || !me || guest) return;
    const today = todayIst();
    const monday = shiftDay(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
    api<{ people: { user_id: string; seconds: number }[] }>(`/task-reports/time?from=${monday}&to=${today}`)
      .then((r) => setWeek(r.people.find((p) => p.user_id === me)?.seconds ?? 0))
      .catch(() => {});
  }, [me, projectId, version, guest]);
  useEffect(() => {
    if (fields?.some((f) => f.type === 'record' && columns.includes(f.code))) void recordNamesFor(fields, tasks).then(setNames);
  }, [fields, tasks, columns]);

  const change = (p: TaskQuery) => {
    setQ((cur) => ({ ...cur, ...p }));
    setSelected(new Set());
  };
  const say = (err: unknown, otherwise: string, href?: string) => setNotice({ text: err instanceof Error ? err.message : otherwise, bad: true, href });

  const save = async (t: TaskCard, body: Record<string, unknown>, shown: Partial<TaskCard>) => {
    // Show the change at once; the reload picks up what the server made of it.
    setTasks((ts) => ts.map((x) => (x.id === t.id ? { ...x, ...shown } : x)));
    try {
      const r = await api<TaskDetail>(`/tasks/${t.id}`, { method: 'PUT', body });
      setNotice(body.status === 'done' && r.status === 'review' ? { text: `“${t.title}” now waits for approval.` } : null);
    } catch (err) {
      say(err, 'Could not update the task', `/tasks/${t.id}`);
    }
    void refreshTimer();
    reload();
  };
  /** A card goes to its new column at once; the reload puts it where the server says. */
  const moveCard = (t: TaskCard, from: BoardColumn, to: BoardColumn) => {
    setCols((c) => c && { ...c, columns: c.columns.map((x) => (x.id === from.id ? { ...x, count: x.count - 1, tasks: x.tasks.filter((y) => y.id !== t.id) } : x.id === to.id ? { ...x, count: x.count + 1, tasks: [t, ...x.tasks] } : x)) });
    if (by === 'planner') return void api(`/task-board/tasks/${t.id}`, { method: 'PUT', body: { stage_id: to.id } }).catch((e) => { say(e, 'Could not move the task'); reload(); });
    if (by === 'status') return setStatus(t, to.id as TaskStatus);
    if (to.id === 'done') return setStatus(t, 'done');
    void save(t, { deadline: to.deadline, ...(t.status === 'done' ? { status: 'in_progress' } : {}) }, { deadline: to.deadline });
  };
  const moreIn = async (c: BoardColumn) => {
    try {
      const r = await api<{ columns: BoardColumn[] }>(`/task-board?by=${by}&${params}&col=${c.id}&skip=${c.tasks.length}`);
      setCols((now) => now && { ...now, columns: now.columns.map((x) => (x.id === c.id ? { ...x, tasks: [...x.tasks, ...r.columns[0].tasks.filter((t) => !x.tasks.some((o) => o.id === t.id))] } : x)) });
    } catch (e) {
      say(e, 'Could not load more tasks');
    }
  };
  const addIn = async (title: string, c: BoardColumn) => {
    try {
      const t = await api<TaskDetail>('/tasks', { method: 'POST', body: { title, project_id: projectId, ...(by === 'deadline' ? { deadline: c.deadline } : by === 'status' ? { status: c.id } : {}) } });
      if (by === 'planner' && cols?.columns[0].id !== c.id) await api(`/task-board/tasks/${t.id}`, { method: 'PUT', body: { stage_id: c.id } });
      setNotice(null);
    } catch (e) {
      say(e, 'Could not add the task');
    }
    reload();
  };
  const setStatus = (t: TaskCard, status: TaskStatus) => void (t.status !== status && save(t, { status }, { status }));
  const actions: RowActions = {
    toggleDone: (t) => setStatus(t, t.status === 'done' ? 'in_progress' : 'done'),
    mark: (t, m) => {
      setTasks((ts) => ts.map((x) => (x.id === t.id ? { ...x, ...m, ...(m.read ? { unread_count: 0 } : {}) } : x)));
      api(`/tasks/${t.id}/marks`, { method: 'PUT', body: m }).catch((e) => say(e, 'Could not save')).finally(reload);
    },
    timer: (t) => {
      api(`/tasks/${t.id}/timer`, { method: t.my_timer_since ? 'DELETE' : 'POST' })
        .then(() => setNotice(null))
        .catch((e) => say(e, 'Could not use the timer', `/tasks/${t.id}`))
        .finally(() => { void refreshTimer(); reload(); });
    },
    copy: (t) => {
      api<TaskDetail>(`/tasks/${t.id}`).then((d) => setForm({ draft: draftOfTask(d) })).catch((e) => say(e, 'Could not copy the task'));
    },
    remove: async (t) => {
      if (!(await confirmAction(`Delete “${t.title}”${t.subtask_count ? ' and its subtasks' : ''}? It stays in the recycle bin for 30 days.`))) return;
      api(`/tasks/${t.id}`, { method: 'DELETE' }).then(() => setNotice({ text: 'Moved to the recycle bin.' })).catch((e) => say(e, 'Could not delete the task')).finally(reload);
    },
    person: (id) => change({ responsible: id, view: 'all' }),
  };
  const allIds = async () => {
    const ids: string[] = [];
    let total = 0;
    for (let skip = 0; skip < 5000; skip += 200) {
      const r = await api<{ tasks: TaskCard[]; counts: TaskCounts }>(`/tasks?${params}&take=200&skip=${skip}`);
      ids.push(...r.tasks.map((t) => t.id));
      total = r.counts.total;
      if (r.tasks.length < 200) break;
    }
    return { ids, total };
  };
  const exportFile = async (format: ExportFormat) => {
    try {
      const note = await downloadExport('/tasks/export', params, format);
      setNotice(note ? { text: note } : null);
    } catch (err) {
      say(err, 'Could not make the file');
    }
  };
  const applyView = (v: SavedView | null) => {
    if (fromUrl.current) {
      fromUrl.current = false;
      if (v) return;
    }
    setQ(v?.filters ?? {});
    setText(v?.filters.search ?? '');
    setColumns(v?.columns.length ? v.columns : USUAL_COLUMNS);
    setLayout(v?.layout ?? 'list');
    setSelected(new Set());
  };

  const allColumns = [...TASK_COLUMNS.filter((c) => !projectId || c.id !== 'project'), ...(fields ?? []).map((f) => ({ id: f.code, label: f.label }))];
  const narrowed = panelCount(q);
  const filtersActive = !!filter || !!q.search || narrowed > 0;
  const hasAnyTask = !!counts && (counts.done > 0 || (Object.keys(VIEW_LABEL) as TaskView[]).some((v) => counts[v] > 0));
  const clear = () => { setQ({ view }); setText(''); };
  const visible = [...selected].filter((id) => tasks.some((t) => t.id === id));

  return (
    <div className={cn('mx-auto flex w-full max-w-design flex-col gap-4')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        {projectId ? <p className="text-base text-ink-500">{counts ? `${formatNumber(counts.open)} open · ${formatNumber(counts.overdue)} overdue · ${formatNumber(counts.due_today)} due today` : ' '}</p> : (
          <div>
            <h1 className="text-3xl font-semibold">My tasks</h1>
            <p className="text-base text-ink-500">{counts ? `${formatNumber(counts.open)} open · ${formatNumber(counts.overdue)} overdue${week === null ? ` · ${formatNumber(counts.due_today)} due today` : ` · ${hoursText(week)} logged this week`}` : ' '}</p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button aria-pressed={filter === 'focus'} variant={filter === 'focus' ? 'primary' : 'secondary'} title="Only what needs doing now: overdue, due today or high priority" onClick={() => change({ filter: filter === 'focus' ? '' : 'focus' })}>
            Focus mode{counts?.focus ? ` · ${counts.focus}` : ''}
          </Button>
          {!guest && hasRight(access, 'tasks_import') && !projectId && <Button onClick={() => setImporting(true)}>Import</Button>}
          {!guest && hasRight(access, 'tasks_export') && <ExportMenu onExport={exportFile} disabled={!counts?.total} />}
          {!projectId && !guest && <Link href="/tasks/templates" className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle">Templates</Link>}
          {!projectId && !guest && hasRight(access, 'task_automation') && <Link href={`/tasks/automation?scope=${layout === 'board' ? 'status' : 'planner'}`} className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle">Automation</Link>}
          {!projectId && !guest && hasRight(access, 'task_access') && access && <Link href="/tasks/access" className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle">Access permissions</Link>}
          {canCreate && !projectId && (
            <span className="flex items-center gap-1">
              <Button variant="primary" onClick={() => setForm({})}>New task</Button>
              {!guest && <RowMenu arrow name="creating a task" actions={[{ label: 'New task', onSelect: () => setForm({}) }, { label: 'Task using template', onSelect: () => setPicking(true) }]} />}
            </span>
          )}
        </div>
      </div>

      {!projectId && !guest && <ApprovalsWaiting onDecided={reload} />}

      {counts && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick filters">
          {CHIPS.map((c) => (
            <button key={c.id} type="button" aria-pressed={filter === c.id} onClick={() => change({ filter: filter === c.id ? '' : c.id })} className={cn('inline-flex h-9 items-center gap-2 rounded-md border px-3', c.chip, filter === c.id && 'ring')}>
              <span className="text-lg font-semibold">{formatNumber(counts[c.id as keyof TaskCounts])}</span>
              <span className="text-base">{c.label}</span>
            </button>
          ))}
          {filter === 'unread' && counts.unread > 0 && <Button onClick={() => { api('/tasks/read-all', { method: 'POST' }).catch((e) => say(e, 'Could not save')).finally(reload); }}>Mark all as read</Button>}
        </div>
      )}

      <div className="flex flex-wrap items-end justify-between gap-2">
        <Tabs tabs={(Object.keys(VIEW_LABEL) as TaskView[]).map((v) => ({ id: v, label: projectId && v === 'all' ? 'All tasks' : VIEW_LABEL[v], count: counts?.[v] }))} value={view} onChange={(v) => change({ view: v })} label="Task views" idPrefix="tasks" className="min-w-0" />
        <div className="inline-flex overflow-hidden rounded-md border border-line text-sm" role="group" aria-label="Layout">
          {LAYOUTS.map(([l, label]) => (
            <button key={l} type="button" onClick={() => { if (l === layout) return; if (COLUMNS_OF[l]) setState('loading'); setLayout(l); setSelected(new Set()); }} aria-pressed={layout === l} className={cn('h-9 px-3 font-medium', layout === l ? 'bg-ink text-white' : 'bg-surface text-ink hover:bg-surface-subtle')}>{label}</button>
          ))}
          {!projectId && <button type="button" className="h-9 bg-surface px-3 font-medium text-ink hover:bg-surface-subtle" onClick={() => router.push('/gantt')}>Gantt</button>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search title, people, project, tags…" aria-label="Search tasks" className="h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring md:w-72" />
        <Button aria-expanded={panel} onClick={() => setPanel(!panel)}>Filters{narrowed ? ` (${narrowed})` : ''}</Button>
        {filtersActive && <Button variant="ghost" onClick={clear}>Clear</Button>}
        {!projectId && !guest && <SavedViewsBar entity="tasks" current={{ filters: { ...q, view: view === 'involved' ? '' : view }, columns, layout }} columns={allColumns} defaultColumns={USUAL_COLUMNS} onApply={applyView} onColumns={setColumns} />}
      </div>
      {panel && <TaskFilterPanel query={q} onChange={(next) => { setQ(next); setSelected(new Set()); }} people={people} projects={projects} fields={fields ?? []} inProject={!!projectId} />}

      {canCreate && <QuickAdd people={people} me={me} projects={projects} projectId={projectId} onAdded={reload} onError={(m) => setNotice(m ? { text: m, bad: true } : null)} />}
      {notice && (
        <p role={notice.bad ? 'alert' : 'status'} className={cn('text-base', notice.bad ? 'text-danger-text' : 'text-ink-700')}>
          {notice.text} {notice.href && <Link href={notice.href} className="text-primary hover:underline">Open the task</Link>}
        </p>
      )}
      {!guest && <TaskBulkBar selected={visible} matching={counts?.total ?? 0} allIds={allIds} people={people} projects={projects} onClear={() => setSelected(new Set())} onEnded={() => { void refreshTimer(); reload(); }} />}

      <div role="tabpanel" aria-labelledby={`tasks-${view}`} aria-busy={state !== 'ready'} className="flex flex-col gap-3">
        {state === 'loading' ? (
          <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading tasks…</div>
        ) : error ? (
          <ErrorState error={error} onRetry={reload} what="tasks" />
        ) : layout === 'calendar' ? (
          <CalendarView params={params} version={version} onDeadline={(t, deadline) => save(t, { deadline }, { deadline })} />
        ) : (by ? !cols?.columns.some((c) => c.count) && layout !== 'planner' : tasks.length === 0) && !hasAnyTask && !filtersActive ? (
          <StateBox title="No tasks yet" action={canCreate && <Button variant="primary" onClick={() => setForm(projectId ? { project_id: projectId } : {})}>Create your first task</Button>}>
            {projectId ? 'Tasks of this project show up here.' : 'Tasks you’re responsible for, help with or follow show up here.'} Type above and press Enter to add one quickly.
          </StateBox>
        ) : by ? (
          cols?.by === by && <TaskColumns by={by} columns={cols.columns} people={people} now={now} canCreate={canCreate} onMove={moveCard} onMore={moreIn} onAdd={addIn} onStages={reload} onError={say} />
        ) : tasks.length === 0 ? (
          <StateBox title="No tasks match" action={filtersActive && <Button onClick={clear}>Clear filters</Button>}>{filtersActive ? 'Try another filter or search.' : `Nothing open under “${VIEW_LABEL[view]}”.`}</StateBox>
        ) : (
          <TaskTable tasks={tasks} people={people} now={now} columns={shownColumns(columns, allColumns)} fields={fields ?? []} names={names} selected={selected} onSelect={guest ? undefined : setSelected} sort={q.sort ?? ''} dir={q.dir ?? ''} onSort={(sort, dir) => change({ sort, dir })} actions={actions} />
        )}
        {state !== 'loading' && !error && layout === 'list' && counts && tasks.length > 0 && counts.total > tasks.length && (
          <div className="flex items-center gap-3 text-base text-ink-500">
            {formatNumber(tasks.length)} of {formatNumber(counts.total)} shown
            <Button size="sm" loading={state === 'more'} onClick={() => void load(tasks.length)}>Show more</Button>
          </div>
        )}
      </div>

      <NewTaskDialog open={!!form} onClose={() => setForm(null)} onCreated={reload} people={people} me={me} projects={projects} defaults={form ?? undefined} />
      {picking && <TemplatePicker onClose={() => setPicking(false)} onPick={(template_id) => { setPicking(false); setForm({ template_id, ...(projectId ? { project_id: projectId } : {}) }); }} />}
      {importing && <TaskImport fields={fields ?? []} onClose={() => setImporting(false)} onAdded={reload} />}
    </div>
  );
}
