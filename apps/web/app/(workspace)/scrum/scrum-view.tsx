'use client';

import Link from 'next/link';
import { useState } from 'react';
import { GripVertical } from 'lucide-react';
import { RowMenu } from '@/components/crm/RowMenu';
import { Burndown, type BurnDay } from '@/components/tasks/Burndown';
import { NewTaskDialog } from '@/components/tasks/NewTaskDialog';
import { NoProjects } from '@/components/tasks/NoProjects';
import { mayCreate, ProjectHead } from '@/components/tasks/ProjectHead';
import { CardHead, panelClass } from '@/components/tasks/TaskCards';
import { areaClass } from '@/components/tasks/TaskFields';
import { TaskPicker } from '@/components/tasks/TaskPicker';
import { useProjectScreen } from '@/components/tasks/use-project';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { plural } from '@/lib/format';
import { api, formatDay, personById, todayIst, type Person, type ProjectDetail, type TaskCard } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../tasks/task-ui';

interface Totals { committed: number; done: number; stories: number; stories_done: number; days: BurnDay[] }
interface Sprint { id: string; name: string; goal: string | null; status: 'planned' | 'active' | 'completed'; start_date: string | null; end_date: string | null; completed_at: string | null; summary: Totals | null }
interface Scrum { sprints: Sprint[]; backlog: TaskCard[]; items: TaskCard[]; burndown: (Totals & { left: number }) | null; velocity: number | null; can_manage: boolean; can_create: boolean }
interface Screen extends Scrum { project: ProjectDetail }
/** The API answers with the sprints only; the project's head needs the project too. */
const points = (list: TaskCard[]) => list.reduce((n, t) => n + (t.story_points ?? 0), 0);
const left = (end: string) => Math.round((Date.parse(end) - Date.parse(todayIst())) / 86_400_000);

/** Backlog, sprints, burndown and velocity of a project (TSK-10). */
export function ScrumView() {
  const { people, me } = useTaskBasics();
  const s = useProjectScreen<Scrum>('/scrum', (id) => `/projects/${id}/scrum`);
  const p = useProjectScreen<ProjectDetail>('/scrum', (id) => `/projects/${id}`);
  const error = s.error ?? p.error;
  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="sprints" onRetry={() => { s.retry(); p.retry(); }} /></div>;
  if (s.projects?.length === 0 && !s.id) return <NoProjects title="Scrum" path="/scrum" people={people} me={me}>Scrum plans the work of a project in sprints of a week or two. Create the project first.</NoProjects>;
  if (!s.data || !p.data || p.data.id !== s.id) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading sprints…</div>;
  return <Sprints key={p.data.id} data={{ ...s.data, project: p.data }} screen={s} people={people} me={me} />;
}

function Sprints({ data, screen: s, people, me }: { data: Screen; screen: ReturnType<typeof useProjectScreen<Scrum>>; people: Person[]; me: string }) {
  const { project } = data;
  const [story, setStory] = useState<{ sprint?: string } | null>(null);
  const [edit, setEdit] = useState<Sprint | 'new' | null>(null);
  const [completing, setCompleting] = useState(false);
  const [adding, setAdding] = useState(false);
  const url = `/projects/${project.id}`;
  const active = data.sprints.find((x) => x.status === 'active');
  const planned = data.sprints.filter((x) => x.status === 'planned');
  const past = data.sprints.filter((x) => x.status === 'completed');
  const still = !!project.archived_at;
  const manage = data.can_manage && !still;
  const inSprint = (id: string) => data.items.filter((t) => t.sprint_id === id);
  const listOf = (to: string) => (to === 'backlog' ? data.backlog : inSprint(to));
  /** Puts a story into the backlog or a sprint, before another one or at the end. */
  const place = (id: string, to: string, before?: string) => {
    if (still || id === before) return;
    const rest = to === 'out' ? [] : listOf(to).map((t) => t.id).filter((x) => x !== id);
    const i = before ? rest.indexOf(before) : rest.length;
    const ids = [...rest.slice(0, i), id, ...rest.slice(i)];
    // The API takes 500 at a time; in a longer list the story goes without its place.
    void s.act(() => api(`${url}/scrum/place`, { method: 'POST', body: { task_ids: ids.length > 500 ? [id] : ids, to } }));
  };
  const row = {
    people, still, drop: place,
    points: (t: TaskCard, n: number | null) => void s.act(() => api(`/tasks/${t.id}`, { method: 'PUT', body: { story_points: n } })),
    targets: (t: TaskCard) => [
      ...(t.sprint_id ? [{ label: 'Move to the backlog', onSelect: () => place(t.id, 'backlog') }] : []),
      ...[active, ...planned].filter((x): x is Sprint => !!x && x.id !== t.sprint_id).map((x) => ({ label: `Move to ${x.name}`, onSelect: () => place(t.id, x.id) })),
      { label: 'Take out of Scrum', onSelect: () => place(t.id, 'out') },
    ],
  };
  const b = data.burndown;
  const add = mayCreate(project);
  const nothing = !data.sprints.length && !data.backlog.length;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <ProjectHead
        project={project} tab="scrum" people={people} projects={s.projects ?? []} title={active ? `${project.name} · ${active.name}` : `${project.name} · sprints`}
        note={active?.start_date && active.end_date ? `${formatDay(active.start_date)} – ${formatDay(active.end_date)} · ${left(active.end_date) < 0 ? `${plural(-left(active.end_date), 'day')} over` : left(active.end_date) === 0 ? 'last day today' : `${plural(left(active.end_date), 'day')} left`}` : 'No sprint is running'}
      >
        {manage && <Button onClick={() => setEdit('new')}>New sprint</Button>}
        {manage && active && <Button variant="primary" onClick={() => setCompleting(true)}>Complete sprint</Button>}
      </ProjectHead>
      {s.notice && !edit && !completing && <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">{s.notice}</p>}

      {nothing && (
        <StateBox title="Plan the first sprint" action={add && <div className="flex flex-wrap justify-center gap-2"><Button variant="primary" onClick={() => setStory({})}>Add a story</Button><Button onClick={() => setAdding(true)}>Use a task of the project</Button></div>}>
          Write down what the team should build as stories with points, put the first ones in a sprint, and start it.
        </StateBox>
      )}

      {active && b && (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
            <section className={cn(panelClass, 'flex flex-col gap-3 lg:col-span-2')} aria-labelledby="goal-h">
              <div className="flex items-start justify-between gap-2">
                <div><h2 id="goal-h" className="text-sm text-ink-500">Sprint goal</h2><p className="break-words text-md font-semibold">{active.goal ?? 'No goal written yet.'}</p></div>
                {manage && <Button size="sm" onClick={() => setEdit(active)}>Edit</Button>}
              </div>
              <dl className="grid grid-cols-2 gap-2">
                {[['Committed', `${b.committed} pts`], ['Done', `${b.done} pts`], ['Left', `${b.left} pts`], ['Stories', `${b.stories_done} of ${b.stories}`]].map(([k, v]) => <div key={k} className="rounded-md bg-surface-subtle p-3"><dt className="text-sm text-ink-500">{k}</dt><dd className="text-2xl font-semibold">{v}</dd></div>)}
              </dl>
              {data.velocity !== null && <p className="text-sm text-ink-500">Average velocity of the last {Math.min(3, past.length) === 1 ? 'sprint' : `${Math.min(3, past.length)} sprints`}: {data.velocity} points</p>}
            </section>
            <section className={cn(panelClass, 'lg:col-span-3')} aria-labelledby="burn-h"><CardHead id="burn-h" title="Burndown" /><p className="text-sm text-ink-500">Story points left, by day</p><Burndown days={b.days} committed={b.committed} /></section>
          </div>
          <SprintBoard project={project} items={inSprint(active.id)} people={people} still={still} act={s.act} />
        </>
      )}

      {!nothing && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <StoryList {...row} to="backlog" title={`Backlog · ${plural(data.backlog.length, 'story').replace('storys', 'stories')} · ${points(data.backlog)} pts`} stories={data.backlog} empty="The backlog is empty.">
            {add && <><Button size="sm" onClick={() => setAdding(true)}>+ From the project</Button><Button size="sm" onClick={() => setStory({})}>+ Story</Button></>}
          </StoryList>
          <div className="flex flex-col gap-4">
            {[...(active ? [active] : []), ...planned].map((x) => (
              <StoryList
                key={x.id} {...row} still={still || (x.status === 'active' && !manage)} to={x.id} stories={inSprint(x.id)} empty="Drag stories here from the backlog, or use a story's menu."
                title={`${x.name}${x.status === 'active' ? ' (running)' : ''} · ${points(inSprint(x.id))} pts`} note={[x.start_date && `${formatDay(x.start_date)} – ${formatDay(x.end_date)}`, x.goal].filter(Boolean).join(' · ')}
              >
                {add && (x.status !== 'active' || manage) && <Button size="sm" onClick={() => setStory({ sprint: x.id })}>+ Story</Button>}
                {manage && x.status === 'planned' && (
                  <>
                    <Button size="sm" variant="primary" disabled={!!active || !inSprint(x.id).length} title={active ? 'Complete the running sprint first' : undefined} onClick={() => void s.act(() => api(`${url}/sprints/${x.id}/start`, { method: 'POST' }))}>Start sprint</Button>
                    <RowMenu name={x.name} actions={[{ label: 'Edit sprint', onSelect: () => setEdit(x) }, { label: 'Delete sprint', danger: true, onSelect: async () => { if (await confirmAction(`Delete “${x.name}”? Its stories go back to the backlog.`)) void s.act(() => api(`${url}/sprints/${x.id}`, { method: 'DELETE' })); } }]} />
                  </>
                )}
              </StoryList>
            ))}
            {!active && !planned.length && <StateBox title="No sprint planned" action={manage && <Button onClick={() => setEdit('new')}>New sprint</Button>}>Plan the next one or two weeks of work.</StateBox>}
          </div>
        </div>
      )}

      {past.length > 0 && (
        <section className={panelClass} aria-labelledby="past-h">
          <CardHead id="past-h" title="Completed sprints" />
          <div className="overflow-x-auto">
            <table className="w-full text-left text-base">
              <thead><tr className="text-sm text-ink-500">{['Sprint', 'Dates', 'Committed', 'Done', 'Stories'].map((h) => <th key={h} className="whitespace-nowrap py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
              <tbody>{past.map((x) => <tr key={x.id} className="border-t border-line-subtle"><td className="py-2 pr-4 font-medium">{x.name}</td><td className="whitespace-nowrap pr-4">{formatDay(x.start_date)} – {formatDay(x.end_date)}</td><td className="pr-4">{x.summary?.committed ?? 0} pts</td><td className="pr-4">{x.summary?.done ?? 0} pts</td><td>{x.summary ? `${x.summary.stories_done} of ${x.summary.stories}` : '—'}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      )}

      <NewTaskDialog
        open={!!story} onClose={() => setStory(null)} people={people} me={me} projects={s.projects ?? []} defaults={story ? { project_id: project.id, sprint_id: story.sprint } : undefined}
        // A task made for another project in the form is no story of this one.
        onCreated={(t) => { if (t.project_id === project.id && !story?.sprint) place(t.id, 'backlog'); else void s.load(); }}
      />
      {adding && (
        <Modal title="Add a task to the backlog" onClose={() => setAdding(false)}>
          <div className="min-h-72"><TaskPicker label="Find a task of this project" projectId={project.id} exclude={[...data.backlog, ...data.items].map((t) => t.id)} onPick={(t) => { setAdding(false); place(t.id, 'backlog'); }} /></div>
        </Modal>
      )}
      {edit && <SprintDialog sprint={edit === 'new' ? null : edit} notice={s.notice} onClose={() => setEdit(null)} onSave={(body) => s.act(() => api(edit === 'new' ? `${url}/sprints` : `${url}/sprints/${edit.id}`, { method: edit === 'new' ? 'POST' : 'PUT', body }))} />}
      {completing && active && <CompleteDialog open={inSprint(active.id).filter((t) => t.status !== 'done')} planned={planned} notice={s.notice} onClose={() => setCompleting(false)} onDone={(move_to) => s.act(() => api(`${url}/sprints/${active.id}/complete`, { method: 'POST', body: { move_to } }))} />}
    </div>
  );
}

function StoryList({ to, title, note, stories, empty, people, still, drop, points: save, targets, children }: {
  to: string; title: string; note?: string; stories: TaskCard[]; empty: string; people: Person[]; still: boolean;
  drop: (id: string, to: string, before?: string) => void; points: (t: TaskCard, n: number | null) => void; targets: (t: TaskCard) => { label: string; onSelect: () => void }[]; children?: React.ReactNode;
}) {
  const [over, setOver] = useState(false);
  const take = (e: React.DragEvent, before?: string) => {
    e.preventDefault();
    e.stopPropagation();
    setOver(false);
    if (!still) drop(e.dataTransfer.getData('text/plain'), to, before);
  };
  return (
    <section className={cn(panelClass, over && 'ring')} aria-label={title} onDragOver={(e) => { if (!still) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={take}>
      <CardHead id={`stories-${to}`} title={title}>{children}</CardHead>
      {note && <p className="mb-2 break-words text-sm text-ink-500">{note}</p>}
      {!stories.length && <p className="py-4 text-center text-base text-ink-500">{empty}</p>}
      <ul className="divide-y divide-line-subtle">
        {stories.map((t) => (
          <li key={t.id} draggable={!still} onDragStart={(e) => { e.dataTransfer.setData('text/plain', t.id); e.dataTransfer.effectAllowed = 'move'; }} onDrop={(e) => take(e, t.id)} className={cn('flex items-center gap-2 py-2', !still && 'cursor-grab')}>
            {!still && <GripVertical size={14} aria-hidden className="shrink-0 text-ink-400" />}
            <span className="min-w-0 flex-1">
              {t.tags[0] && <span className="mr-2 rounded-full bg-surface-muted px-2 text-xs font-medium text-ink-700">{t.tags[0]}</span>}
              <Link href={`/tasks/${t.id}`} className={cn('break-words text-base hover:underline', t.status === 'done' && 'text-ink-500 line-through')}>{t.title}</Link>
              <span className="block text-xs text-ink-500">{personById(people, t.responsible_id)?.name}</span>
            </span>
            <input
              key={`${t.id}${t.story_points}`} type="number" min={0} max={1000} disabled={still} defaultValue={t.story_points ?? ''} placeholder="–" aria-label={`Story points of ${t.title}`} className="h-7 w-14 rounded-full border border-info-line bg-info-faint text-center text-sm font-semibold text-info-strong"
              onBlur={(e) => { const n = e.target.value === '' ? null : Number(e.target.value); if (n !== (t.story_points ?? null)) save(t, n); }} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
            {!still && <RowMenu name={t.title} actions={targets(t)} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The running sprint on the project's own board columns. */
function SprintBoard({ project, items, people, still, act }: { project: ProjectDetail; items: TaskCard[]; people: Person[]; still: boolean; act: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const [over, setOver] = useState<string | null>(null);
  const first = project.stages[0]?.id;
  const move = (id: string, stage_id: string) => {
    const t = items.find((x) => x.id === id);
    if (t && (t.stage_id ?? first) !== stage_id) void act(() => api(`/tasks/${id}/move`, { method: 'POST', body: { stage_id } }));
  };
  return (
    <div className="flex gap-3 overflow-x-auto pb-2" role="group" aria-label="Sprint board">
      {project.stages.map((c) => {
        const cards = items.filter((t) => (t.stage_id ?? first) === c.id);
        return (
          <section key={c.id} aria-label={c.name} onDragOver={(e) => { if (!still) { e.preventDefault(); setOver(c.id); } }} onDragLeave={() => setOver(null)} onDrop={(e) => { e.preventDefault(); setOver(null); if (!still) move(e.dataTransfer.getData('text/plain'), c.id); }} className={cn('flex w-56 shrink-0 flex-col gap-2 rounded-lg bg-surface-subtle p-2 xl:w-auto xl:flex-1', over === c.id && 'ring')}>
            <h2 className="flex justify-between gap-2 px-1 text-md font-semibold">{c.name}<span className="text-sm font-normal text-ink-500">{points(cards)} pts</span></h2>
            {cards.map((t) => (
              <article key={t.id} draggable={!still} onDragStart={(e) => e.dataTransfer.setData('text/plain', t.id)} className={cn('flex flex-col gap-2 rounded-lg border border-line bg-surface p-3', !still && 'cursor-grab')}>
                <Link href={`/tasks/${t.id}`} className="break-words text-base font-medium hover:underline">{t.title}</Link>
                <span className="flex justify-between gap-2 text-sm text-ink-500"><span className="truncate">{personById(people, t.responsible_id)?.name}</span><span className="whitespace-nowrap font-semibold text-info-strong">{t.story_points ?? 0} pts</span></span>
                {!still && <select aria-label={`Move ${t.title} to`} className="h-7 rounded-md border border-line bg-surface px-1 text-xs" value={c.id} onChange={(e) => move(t.id, e.target.value)}>{project.stages.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
              </article>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function SprintDialog({ sprint, notice, onClose, onSave }: { sprint: Sprint | null; notice: string; onClose: () => void; onSave: (b: Record<string, unknown>) => Promise<boolean> }) {
  const [f, setF] = useState({ name: sprint?.name ?? '', goal: sprint?.goal ?? '', start_date: sprint?.start_date ?? '', end_date: sprint?.end_date ?? '' });
  const [failed, setFailed] = useState(false);
  const [busy, once] = useOnce();
  const save = async () => {
    const ok = await onSave({ ...(f.name.trim() ? { name: f.name } : {}), goal: f.goal || null, start_date: f.start_date || null, end_date: f.end_date || null });
    setFailed(!ok);
    if (ok) onClose();
  };
  return (
    <Modal title={sprint ? 'Edit sprint' : 'New sprint'} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
        <Labeled label="Name"><input maxLength={100} placeholder="Left empty, it gets the next number" className={fieldClass} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Labeled>
        <Labeled label="Goal"><textarea maxLength={1000} placeholder="What will people be able to do after it?" className={cn(areaClass, 'min-h-16')} value={f.goal} onChange={(e) => setF({ ...f, goal: e.target.value })} /></Labeled>
        <div className="grid grid-cols-2 gap-3">
          <Labeled label="First day"><input type="date" className={fieldClass} value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Labeled>
          <Labeled label="Last day"><input type="date" min={f.start_date || undefined} className={fieldClass} value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} /></Labeled>
        </div>
        <p className="text-sm text-ink-500">Without dates, the sprint runs two weeks from the day it starts.</p>
        {failed && notice && <p role="alert" className="text-sm text-danger-text">{notice}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>{sprint ? 'Save' : 'Create sprint'}</Button></div>
      </form>
    </Modal>
  );
}

function CompleteDialog({ open, planned, notice, onClose, onDone }: { open: TaskCard[]; planned: Sprint[]; notice: string; onClose: () => void; onDone: (to: string) => Promise<boolean> }) {
  const [to, setTo] = useState('backlog');
  const [failed, setFailed] = useState(false);
  const [busy, once] = useOnce();
  return (
    <Modal title="Complete sprint" onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { const ok = await onDone(to); setFailed(!ok); if (ok) onClose(); }); }}>
        {open.length === 0 ? <p className="text-base">Every story is done.</p> : (
          <>
            <p className="text-base">{open.length === 1 ? 'One story is' : `${open.length} stories are`} not finished ({points(open)} pts).</p>
            <Labeled label="Move unfinished stories to">
              <select className={fieldClass} value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="backlog">The backlog</option>
                <option value="new">A new sprint</option>
                {planned.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            </Labeled>
          </>
        )}
        {failed && notice && <p role="alert" className="text-sm text-danger-text">{notice}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Complete sprint</Button></div>
      </form>
    </Modal>
  );
}
