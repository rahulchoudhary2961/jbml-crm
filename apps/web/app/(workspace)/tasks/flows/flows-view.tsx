'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { RowMenu } from '@/components/crm/RowMenu';
import { NewTaskDialog } from '@/components/tasks/NewTaskDialog';
import { PeoplePicker } from '@/components/tasks/PeoplePicker';
import { panelClass } from '@/components/tasks/TaskCards';
import { areaClass, Tick } from '@/components/tasks/TaskFields';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, fieldBase, fieldClass, Labeled, Modal, StatusChip } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { activePeople, api, formatDateTime, personById, type Flow, type Person, type Project } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../task-ui';

const HOW: Record<Flow['distribution'], string> = { queue: 'Given out in turn', manual: 'The manager gives them out', self: 'People take them themselves' };
interface Waiting { id: string; number: number; title: string; created_by: string; created_at: string; deadline: string | null }

/** Flows (TSK-20): one place to send similar tasks; the flow finds who does them. */
export function FlowsView() {
  const [data, setData] = useState<{ flows: Flow[]; can_create: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<Flow | 'new' | null>(null);
  const [send, setSend] = useState<Flow | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { people, me, projects } = useTaskBasics();
  const load = useCallback(async () => {
    try {
      setData(await api('/task-flows'));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setNotice('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Something went wrong');
    }
    await load();
  };
  const create = data?.can_create && <Button variant="primary" onClick={() => setEdit('new')}>New flow</Button>;
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-3xl font-semibold">Flows</h1><p className="text-base text-ink-500">Send a task to a team, not to a person. The flow gives it to someone and keeps the time.</p></div>
        {create}
      </div>
      {notice && <p role="alert" className="text-base text-danger-text">{notice}</p>}
      {error ? <ErrorState error={error} what="flows" onRetry={() => void load()} />
        : !data ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading flows…</div>
        : !data.flows.length ? <StateBox title="No flows yet" action={create}>{data.can_create ? 'Good for work of one kind that keeps coming, such as designs, dispatches or support requests.' : 'Someone with the right to manage flows can set one up.'}</StateBox>
        : data.flows.map((f) => (
          <section key={f.id} className={cn(panelClass, !f.active && 'bg-surface-subtle')} aria-label={f.name}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">{f.name}{!f.active && <StatusChip tone="neutral">Switched off</StatusChip>}{f.below_limit && <StatusChip tone="danger">Below {f.min_efficiency}%</StatusChip>}</h2>
                {f.description && <p className="whitespace-pre-wrap break-words text-base text-ink-700">{f.description}</p>}
                <p className="text-sm text-ink-500">
                  {HOW[f.distribution]} · {f.planned_days} working day{f.planned_days === 1 ? '' : 's'} per task · managed by {personById(people, f.owner_id)?.name ?? 'someone who has left'}
                  {f.project_name && <> · <Link href={`/projects/${f.project_id}`} className="text-primary hover:underline">{f.project_name}</Link></>}
                </p>
                <p className="text-sm text-ink-500">People: {f.member_ids.map((u) => personById(people, u)?.name ?? 'Someone').join(', ')}</p>
              </div>
              <div className="flex items-center gap-2">
                {f.active && <Button size="sm" variant="primary" onClick={() => setSend(f)}>Send a task</Button>}
                {f.can_edit && <RowMenu name={f.name} actions={[
                  { label: 'Edit', onSelect: () => setEdit(f) },
                  { label: f.active ? 'Switch off' : 'Switch on', onSelect: () => void act(() => api(`/task-flows/${f.id}`, { method: 'PUT', body: { active: !f.active } })) },
                  { label: 'Delete', danger: true, onSelect: async () => { if (await confirmAction(`Delete the flow “${f.name}”? Its tasks stay with the people who have them.`)) void act(() => api(`/task-flows/${f.id}`, { method: 'DELETE' })); } },
                ]} />}
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-5">
              {[['Waiting', f.waiting], ['In work', f.in_work], ['Done', f.done], ['Efficiency, 30 days', f.efficiency === null ? '—' : `${f.efficiency}%`], ['Average time', f.avg_hours === null ? '—' : f.avg_hours >= 48 ? `${Math.round(f.avg_hours / 24)} days` : `${f.avg_hours} h`]].map(([k, v]) => <div key={k} className="rounded-md bg-surface-subtle p-2"><dt className="text-sm text-ink-500">{k}</dt><dd className="text-xl font-semibold">{v}</dd></div>)}
            </dl>
            <div className="mt-3 flex flex-wrap gap-3 text-base">
              <Link href={`/tasks?view=all&flow_id=${f.id}`} className="text-primary hover:underline">All tasks of this flow</Link>
              {f.waiting > 0 && <button type="button" className="text-primary hover:underline" aria-expanded={open === f.id} onClick={() => setOpen(open === f.id ? null : f.id)}>{open === f.id ? 'Hide' : 'Show'} waiting tasks</button>}
            </div>
            {open === f.id && f.waiting > 0 && <WaitingList key={f.waiting} flow={f} people={people} me={me} onGive={(task, user_id) => act(() => api(`/task-flows/${f.id}/tasks/${task}/give`, { method: 'POST', body: { user_id } }))} />}
          </section>
        ))}
      {edit && <FlowDialog flow={edit === 'new' ? null : edit} people={people} me={me} projects={projects} onClose={() => setEdit(null)} onSaved={() => void load()} />}
      <NewTaskDialog open={!!send} onClose={() => setSend(null)} onCreated={() => void load()} people={people} me={me} projects={projects} defaults={send ? { flow_id: send.id } : undefined} />
    </div>
  );
}

function WaitingList({ flow, people, me, onGive }: { flow: Flow; people: Person[]; me: string; onGive: (task: string, user: string) => Promise<void> }) {
  const [tasks, setTasks] = useState<Waiting[] | null>(null);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  useEffect(() => {
    api<{ tasks: Waiting[] }>(`/task-flows/${flow.id}/waiting`).then((d) => setTasks(d.tasks)).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the tasks'));
  }, [flow.id]);
  if (error) return <p role="alert" className="mt-2 text-base text-danger-text">{error}</p>;
  if (!tasks) return <p role="status" className="mt-2 text-ink-500">Loading…</p>;
  return (
    <ul className="mt-2 divide-y divide-line border-t border-line">
      {tasks.length < flow.waiting && <li className="py-2 text-sm text-ink-500">Only the tasks you may open are listed.</li>}
      {tasks.map((t) => (
        <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-base">
          <span className="min-w-0"><Link href={`/tasks/${t.id}`} className="break-words text-primary hover:underline">#{t.number} {t.title}</Link><span className="block text-sm text-ink-500">From {personById(people, t.created_by)?.name ?? 'someone'}{t.deadline && ` · due ${formatDateTime(t.deadline)}`}</span></span>
          {flow.can_edit ? (
            <select aria-label={`Give ${t.title} to`} className={fieldBase} disabled={busy} value="" onChange={(e) => { const to = e.target.value; void once(() => onGive(t.id, to)); }}>
              <option value="">Give to…</option>
              {activePeople(people).filter((p) => flow.member_ids.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          ) : flow.is_member && flow.distribution === 'self' && <Button size="sm" disabled={busy} onClick={() => void once(() => onGive(t.id, me))}>Take it</Button>}
        </li>
      ))}
    </ul>
  );
}

function FlowDialog({ flow, people, me, projects, onClose, onSaved }: { flow: Flow | null; people: Person[]; me: string; projects: Project[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: flow?.name ?? '', description: flow?.description ?? '', project_id: flow?.project_id ?? '', owner_id: flow?.owner_id ?? me, distribution: flow?.distribution ?? ('queue' as Flow['distribution']), planned_days: String(flow?.planned_days ?? 3), min_efficiency: String(flow?.min_efficiency ?? 80), active: flow?.active ?? true, member_ids: flow?.member_ids ?? [] });
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const save = async () => {
    setError('');
    try {
      await api(flow ? `/task-flows/${flow.id}` : '/task-flows', { method: flow ? 'PUT' : 'POST', body: { ...f, description: f.description || null, project_id: f.project_id || null, planned_days: Number(f.planned_days), min_efficiency: Number(f.min_efficiency) } });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the flow');
    }
  };
  return (
    <Modal title={flow ? 'Edit flow' : 'New flow'} onClose={onClose} wide>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
        <Labeled label="Name"><input required maxLength={100} placeholder="For example: Design requests" className={fieldClass} value={f.name} onChange={(e) => set({ name: e.target.value })} /></Labeled>
        <Labeled label="What to send here"><textarea maxLength={2000} className={cn(areaClass, 'min-h-16')} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Labeled>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Labeled label="How tasks reach people"><select className={fieldClass} value={f.distribution} onChange={(e) => set({ distribution: e.target.value as Flow['distribution'] })}>{(Object.keys(HOW) as Flow['distribution'][]).map((k) => <option key={k} value={k}>{HOW[k]}</option>)}</select></Labeled>
          <Labeled label="Manager"><select className={fieldClass} value={f.owner_id} onChange={(e) => set({ owner_id: e.target.value })}>{people.filter((p) => p.role !== 'guest' && p.status !== 'deactivated' || p.id === f.owner_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Labeled>
          <Labeled label="Working days per task"><input type="number" required min={1} max={365} className={fieldClass} value={f.planned_days} onChange={(e) => set({ planned_days: e.target.value })} /></Labeled>
          <Labeled label="Warn when efficiency falls below (%)"><input type="number" required min={1} max={100} className={fieldClass} value={f.min_efficiency} onChange={(e) => set({ min_efficiency: e.target.value })} /></Labeled>
          <Labeled label="Project for its tasks"><select className={fieldClass} value={f.project_id} onChange={(e) => set({ project_id: e.target.value })}><option value="">No project</option>{f.project_id && !projects.some((p) => p.id === f.project_id) && <option value={f.project_id}>{flow?.project_name ?? 'A project you cannot open'}</option>}{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Labeled>
        </div>
        <PeoplePicker label="People who do the work" people={people} value={f.member_ids} onChange={(member_ids) => set({ member_ids })} />
        <Tick checked={f.active} onChange={(active) => set({ active })} hint="Switched off, it takes no new tasks.">The flow is on</Tick>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}
