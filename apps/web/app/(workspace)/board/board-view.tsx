'use client';

import { useState } from 'react';
import { Zap } from 'lucide-react';
import { RowMenu } from '@/components/crm/RowMenu';
import { NewTaskDialog } from '@/components/tasks/NewTaskDialog';
import { NoProjects } from '@/components/tasks/NoProjects';
import { mayCreate, ProjectHead } from '@/components/tasks/ProjectHead';
import { ruleText, StageRulesDialog, type StageRule } from '@/components/tasks/StageRules';
import { useProjectScreen } from '@/components/tasks/use-project';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { refreshTimer } from '@/lib/task-timer';
import { api, STATUS_LABEL, type ProjectDetail, type Stage, type TaskCard, type TaskStatus } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '../tasks/task-ui';
import { TaskCardView } from '../tasks/tasks-view';

type Column = Stage & { tasks: TaskCard[]; rules: StageRule[] };
interface Board { project: ProjectDetail; columns: Column[] }
const STATUS_DOT: Record<TaskStatus, string> = { new: 'bg-ink-400', in_progress: 'bg-warning', waiting: 'bg-info', review: 'bg-ai', done: 'bg-success' };

/** Project board (TSK-03, TSK-04, TSK-21): columns map to statuses; cards are dragged between them and into order. */
export function BoardView() {
  const { people, me } = useTaskBasics();
  const s = useProjectScreen<Board>('/board', (id) => `/projects/${id}/board`);
  const [over, setOver] = useState<string | null>(null);
  const [newIn, setNewIn] = useState<string | null>(null);
  const [column, setColumn] = useState<Column | 'new' | null>(null);
  const [rules, setRules] = useState(false);

  if (s.error) return <div className="mx-auto max-w-design"><ErrorState error={s.error} what="board" onRetry={s.retry} /></div>;
  if (s.projects?.length === 0 && !s.id) return <NoProjects title="Kanban board" path="/board" people={people} me={me}>Projects group tasks on a board with their own columns and members. Make one private to keep it to its members.</NoProjects>;
  const board = s.data;
  if (!board || board.project.id !== s.id) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading board…</div>;

  const { project, columns } = board;
  const url = `/projects/${project.id}`;
  const admin = project.can.settings;
  const still = !!project.archived_at;
  /** Puts a card before another one, or at the end of a column. Shown at once, then as the server has it. */
  const move = (taskId: string, to: string, before?: string) => {
    if (still || taskId === before) return;
    const from = columns.find((c) => c.tasks.some((t) => t.id === taskId));
    const target = columns.find((c) => c.id === to);
    if (!from || !target || (from.id === to && !before && target.tasks.at(-1)?.id === taskId)) return;
    const task = from.tasks.find((t) => t.id === taskId)!;
    const rest = target.tasks.filter((t) => t.id !== taskId);
    const i = before ? rest.findIndex((t) => t.id === before) : rest.length;
    const at = (n: number) => rest[n]?.board_position;
    const prev = at(i - 1);
    const next = at(i);
    const position = prev !== undefined && next !== undefined ? (prev + next) / 2 : prev !== undefined ? prev + 1 : next !== undefined ? next - 1 : 0;
    const moved = [...rest.slice(0, i), { ...task, board_position: position }, ...rest.slice(i)];
    s.setData({ project, columns: columns.map((c) => (c.id === to ? { ...c, tasks: moved } : c.id === from.id ? { ...c, tasks: c.tasks.filter((t) => t.id !== taskId) } : c)) });
    void s.act(() => api(`/tasks/${taskId}/move`, { method: 'POST', body: { stage_id: to, position } })).then(() => refreshTimer());
  };
  const swap = (i: number, j: number) => s.act(async () => {
    await api(`${url}/stages/${columns[i].id}`, { method: 'PUT', body: { position: j } });
    await api(`${url}/stages/${columns[j].id}`, { method: 'PUT', body: { position: i } });
  });
  const remove = async (c: Column) => {
    const same = columns.find((x) => x.id !== c.id && x.status === c.status) ?? columns.find((x) => x.id !== c.id);
    if (await confirmAction(`Delete the “${c.name}” column? Its cards move to “${same?.name}”.`)) void s.act(() => api(`${url}/stages/${c.id}`, { method: 'DELETE' }));
  };

  return (
    <div className="flex flex-col gap-4">
      <ProjectHead project={project} tab="board" people={people} projects={s.projects ?? []}>
        {admin && !still && <Button leadingIcon={<Zap size={14} />} onClick={() => setRules(true)}>Stage automation</Button>}
        {mayCreate(project) && <Button variant="primary" onClick={() => setNewIn(columns[0]?.id)}>New task</Button>}
      </ProjectHead>
      {s.notice && !rules && !column && <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">{s.notice}</p>}

      <div className="flex gap-3 overflow-x-auto pb-2">
        {columns.map((col, i) => (
          <section
            key={col.id} aria-label={`${col.name} column`}
            onDragOver={(e) => { if (!still) { e.preventDefault(); setOver(col.id); } }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => { e.preventDefault(); setOver(null); move(e.dataTransfer.getData('text/plain'), col.id); }}
            className={cn('flex w-72 shrink-0 flex-col gap-2 self-start rounded-lg bg-surface-subtle p-2 xl:w-auto xl:min-w-56 xl:flex-1', over === col.id && 'ring')}
          >
            <div className="flex items-center justify-between gap-2 px-1">
              <h2 className="flex min-w-0 items-center gap-2 text-md font-semibold">
                <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', STATUS_DOT[col.status])} />
                <span className="break-words">{col.name}</span><span className="sr-only">({STATUS_LABEL[col.status]})</span>
                {col.rules.length > 0 && <span title={col.rules.map((r) => ruleText(r, people)).join('\n')} aria-label={`${col.rules.length} rules`}><Zap size={12} aria-hidden className="text-warning" /></span>}
              </h2>
              <span className="flex items-center gap-1 text-sm text-ink-500">
                {col.tasks.length}
                {admin && !still && (
                  <RowMenu
                    name={`${col.name} column`}
                    actions={[
                      { label: 'Edit column', onSelect: () => setColumn(col) },
                      ...(i > 0 ? [{ label: 'Move left', onSelect: () => void swap(i, i - 1) }] : []),
                      ...(i < columns.length - 1 ? [{ label: 'Move right', onSelect: () => void swap(i, i + 1) }] : []),
                      ...(columns.length > 1 ? [{ label: 'Delete column', danger: true, onSelect: () => void remove(col) }] : []),
                    ]}
                  />
                )}
              </span>
            </div>
            {col.tasks.map((t) => (
              <div key={t.id} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOver(null); move(e.dataTransfer.getData('text/plain'), col.id, t.id); }}>
                <TaskCardView task={t} people={people} now={s.now} still={still} moveOptions={columns.map((c) => ({ id: c.id, name: c.name, current: c.id === col.id, onSelect: () => move(t.id, c.id) }))} />
              </div>
            ))}
            {col.tasks.length === 0 && <p className="px-1 py-2 text-sm text-ink-500">No tasks here.</p>}
            {mayCreate(project) && <Button size="sm" onClick={() => setNewIn(col.id)}>+ Add task</Button>}
          </section>
        ))}
        {admin && !still && <div className="shrink-0"><Button onClick={() => setColumn('new')}>+ Add column</Button></div>}
      </div>

      {column && <ColumnDialog column={column === 'new' ? null : column} notice={s.notice} onClose={() => setColumn(null)} onSave={(body) => s.act(() => api(column === 'new' ? `${url}/stages` : `${url}/stages/${column.id}`, { method: column === 'new' ? 'POST' : 'PUT', body }))} />}
      {rules && <StageRulesDialog projectId={project.id} columns={columns} people={people} notice={s.notice} act={s.act} onClose={() => setRules(false)} />}
      <NewTaskDialog open={!!newIn} onClose={() => setNewIn(null)} onCreated={() => void s.load()} people={people} me={me} projects={s.projects ?? []} defaults={newIn ? { project_id: project.id, stage_id: newIn } : undefined} />
    </div>
  );
}

function ColumnDialog({ column, notice, onClose, onSave }: { column: Column | null; notice: string; onClose: () => void; onSave: (b: { name: string; status: TaskStatus }) => Promise<boolean> }) {
  const [name, setName] = useState(column?.name ?? '');
  const [status, setStatus] = useState<TaskStatus>(column?.status ?? 'in_progress');
  const [failed, setFailed] = useState(false);
  const [busy, once] = useOnce();
  return (
    <Modal title={column ? 'Edit column' : 'New column'} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { const ok = await onSave({ name, status }); setFailed(!ok); if (ok) onClose(); }); }}>
        <Labeled label="Column name"><input required maxLength={200} className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} /></Labeled>
        <Labeled label="Cards here are">
          <select className={fieldClass} value={status} onChange={(e) => setStatus(e.target.value as TaskStatus)}>
            {(Object.keys(STATUS_LABEL) as TaskStatus[]).map((x) => <option key={x} value={x}>{STATUS_LABEL[x]}</option>)}
          </select>
        </Labeled>
        {column && column.tasks.length > 0 && status !== column.status && <p className="text-sm text-ink-500">The {column.tasks.length} card{column.tasks.length === 1 ? '' : 's'} here take the new status.</p>}
        {failed && notice && <p role="alert" className="text-sm text-danger-text">{notice}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>{column ? 'Save' : 'Add column'}</Button></div>
      </form>
    </Modal>
  );
}
