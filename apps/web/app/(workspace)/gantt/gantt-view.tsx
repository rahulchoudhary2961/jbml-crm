'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { criticalPath, GanttChart, type GanttLink, type GanttTask, type Zoom } from '@/components/tasks/GanttChart';
import { NewTaskDialog } from '@/components/tasks/NewTaskDialog';
import { linkButton, mayCreate, ProjectHead } from '@/components/tasks/ProjectHead';
import { CardHead, panelClass } from '@/components/tasks/TaskCards';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, formatDay, personById, type Person, type ProjectDetail } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';

interface Load { user_id: string; planned_hours: number; capacity_hours: number; tasks: number }
interface Gantt { tasks: GanttTask[]; links: GanttLink[]; cut: boolean; work_days: number[]; days_off: string[]; workload: { week_start: string; people: Load[] } }
const ZOOMS: [Zoom, string][] = [['days', 'Days'], ['weeks', 'Weeks'], ['months', 'Months']];

/** The Gantt chart of a project, or of the person's own open tasks, with the team's workload (TSK-09). */
export function GanttView() {
  const router = useRouter();
  const id = useSearchParams().get('project');
  const [data, setData] = useState<{ for: string | null; gantt: Gantt; project: ProjectDetail | null } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [zoom, setZoom] = useState<Zoom>('weeks');
  const [showCritical, setShowCritical] = useState(false);
  const [creating, setCreating] = useState(false);
  const { people, me, projects } = useTaskBasics();
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const [gantt, project] = await Promise.all([api<Gantt>(`/tasks/gantt${id ? `?project_id=${id}` : ''}`), id ? api<ProjectDetail>(`/projects/${id}`) : null]);
      if (mine !== asked.current) return;
      setData({ for: id, gantt, project });
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(err);
    }
  }, [id]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const gantt = data?.gantt;
  const working = useMemo(() => {
    const week = new Set(gantt?.work_days ?? [1, 2, 3, 4, 5]);
    const off = new Set(gantt?.days_off ?? []);
    return (d: string) => week.has(new Date(`${d}T00:00:00Z`).getUTCDay() || 7) && !off.has(d);
  }, [gantt]);
  const critical = useMemo(() => (gantt && showCritical ? criticalPath(gantt.tasks, gantt.links, working) : null), [gantt, showCritical, working]);

  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="timeline" onRetry={() => void load()} /></div>;
  if (!data || !gantt || data.for !== id) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading timeline…</div>;

  const { project } = data;
  const act = async (fn: () => Promise<unknown>, otherwise: string) => {
    try {
      await fn();
      setNotice('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : otherwise);
    }
    await load();
  };
  const onDates = (t: GanttTask, plan_start: string, plan_end: string) => {
    // Shown at once; what depends on the task moves when the server answers.
    setData({ ...data, gantt: { ...gantt, tasks: gantt.tasks.map((x) => (x.id === t.id ? { ...x, plan_start, plan_end } : x)) } });
    void act(() => api(`/tasks/${t.id}`, { method: 'PUT', body: { plan_start, plan_end } }), 'Could not change the dates');
  };
  const name = (tid: string) => gantt.tasks.find((t) => t.id === tid)?.title ?? 'the task';
  const planned = gantt.tasks.flatMap((t) => [t.plan_start, t.plan_end]).filter((d): d is string => !!d).sort();
  const note = planned.length ? `${formatDay(planned[0])} – ${formatDay(planned.at(-1))}` : 'No planned dates yet';
  const controls = (
    <>
      <div className="inline-flex overflow-hidden rounded-md border border-line text-sm" role="group" aria-label="Scale">
        {ZOOMS.map(([z, label]) => <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)} className={cn('h-9 px-3 font-medium', zoom === z ? 'bg-ink text-white' : 'bg-surface hover:bg-surface-subtle')}>{label}</button>)}
      </div>
      <label className={linkButton}><input type="checkbox" className="h-4 w-4" checked={showCritical} onChange={(e) => setShowCritical(e.target.checked)} /> Critical path</label>
      {(!project || mayCreate(project)) && <Button variant="primary" onClick={() => setCreating(true)}>New task</Button>}
    </>
  );

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      {project ? <ProjectHead project={project} tab="gantt" people={people} projects={projects} title={`${project.name} · timeline`} note={note}>{controls}</ProjectHead> : (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold">My timeline</h1>
            <p className="text-base text-ink-500">Your open tasks · {note}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {projects.length > 0 && (
              <select aria-label="Open the timeline of a project" className={cn(fieldBase, 'max-w-56')} value="" onChange={(e) => router.push(`/gantt?project=${e.target.value}`)}>
                <option value="">Choose a project…</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
            {controls}
          </div>
        </div>
      )}
      {notice && <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">{notice}</p>}
      {gantt.cut && <p className="text-base text-ink-500">Only the first 500 tasks are shown. <Link href={project ? `/projects/${project.id}?tab=list` : '/tasks'} className="text-primary hover:underline">See them all in the list</Link></p>}
      {gantt.tasks.length === 0 ? (
        <StateBox title="Nothing on the timeline yet" action={(!project || mayCreate(project)) && <Button variant="primary" onClick={() => setCreating(true)}>New task</Button>}>{project ? 'Tasks of this project show here. Give them a planned start and end, then drag them into place.' : 'Your open tasks show here with their planned dates.'}</StateBox>
      ) : (
        <>
          <GanttChart
            tasks={gantt.tasks} links={gantt.links} people={people} zoom={zoom} critical={critical} working={working} onDates={onDates}
            onLink={(from, to) => void act(() => api(`/tasks/${to.id}/links`, { method: 'POST', body: { task_id: from.id, kind: 'finish_start' } }), 'Could not link the tasks')}
            onUnlink={async (l) => { if (await confirmAction(`Remove the link between “${name(l.predecessor_id)}” and “${name(l.successor_id)}”?`)) void act(() => api(`/tasks/${l.successor_id}/links/${l.predecessor_id}`, { method: 'DELETE' }), 'Could not remove the link'); }}
          />
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-700" aria-label="Legend">
            <Key mark="h-2 w-5 rounded-full bg-ink-600">Group of tasks</Key>
            <Key mark="h-2 w-5 rounded-full bg-gradient-to-r from-chart-1 from-50% to-chart-blue-lighter to-50%">Task, dark part = done</Key>
            <Key mark="h-3 w-3 bg-ink">Milestone</Key>
            <Key mark="h-3 w-0.5 bg-danger">Today</Key>
            {showCritical && <Key mark="h-3 w-5 rounded border-2 border-ink">Critical path{critical?.size ? '' : ': plan some tasks first'}</Key>}
          </ul>
          <p className="text-sm text-ink-500">Drag a bar to move it or its ends to change the length. Drag the dot after a bar onto another task to make that task wait.</p>
        </>
      )}
      <Workload data={gantt.workload} people={people} />
      <NewTaskDialog open={creating} onClose={() => setCreating(false)} onCreated={() => void load()} people={people} me={me} projects={projects} defaults={project ? { project_id: project.id } : undefined} />
    </div>
  );
}

function Key({ mark, children }: { mark: string; children: React.ReactNode }) {
  return <li className="inline-flex items-center gap-2"><span aria-hidden="true" className={cn('inline-block', mark)} />{children}</li>;
}

function Workload({ data, people }: { data: Gantt['workload']; people: Person[] }) {
  if (!data.people.length) return null;
  const capacity = data.people[0].capacity_hours;
  const top = Math.max(capacity, ...data.people.map((p) => p.planned_hours), 1) * 1.05;
  return (
    <section className={panelClass} aria-labelledby="load-h">
      <CardHead id="load-h" title="Team workload · this week" />
      <p className="mb-3 text-sm text-ink-500">Planned hours in all tasks against a {capacity}-hour week, from {formatDay(data.week_start)}</p>
      <ul className="flex flex-col gap-2">
        {data.people.map((p) => {
          const over = Math.round((p.planned_hours - p.capacity_hours) * 10) / 10;
          return (
            <li key={p.user_id} className="grid grid-cols-4 items-center gap-3 text-base" title={`${p.tasks} task${p.tasks === 1 ? '' : 's'}`}>
              <Link href={`/tasks?view=all&responsible=${p.user_id}`} className="truncate hover:underline">{personById(people, p.user_id)?.name ?? 'Someone'}</Link>
              <span className="relative col-span-2 h-4" aria-hidden="true">
                <span className="absolute inset-y-0.5 left-0 rounded-r bg-chart-1" style={{ width: `${(p.planned_hours / top) * 100}%` }} />
                <span className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: `${(capacity / top) * 100}%` }} />
              </span>
              <span className={cn(over > 0 ? 'font-semibold text-danger-text' : 'text-ink-700')}>{p.planned_hours} h{over > 0 && ` · over by ${over} h`}</span>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-sm text-ink-500">Black line = {capacity} hours. A task without planned time counts 8 hours a day.</p>
    </section>
  );
}
