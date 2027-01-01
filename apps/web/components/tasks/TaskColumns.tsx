'use client';

import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { StageColorSelect, StageDot } from '@/components/crm/StageColor';
import { Button, confirmAction, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, STATUS_LABEL, type BoardColumn, type Person, type TaskCard, type TaskStatus } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { TaskCardView } from './TaskCard';

export type BoardBy = 'deadline' | 'planner' | 'status';
const TASK = 'text/plain';
const STAGE = 'text/x-stage';
const ICON = 'inline-flex h-6 w-6 items-center justify-center rounded text-ink-500 hover:bg-surface-muted hover:text-ink';

/** Whether a card can be dropped on a column or made in it. Nothing becomes overdue, or is made completed, by hand. */
const takes = (by: BoardBy, c: BoardColumn) => by !== 'deadline' || c.id === 'done' || c.deadline !== undefined;
const makes = (by: BoardBy, c: BoardColumn) => (by === 'planner' ? true : by === 'status' ? c.id !== 'done' && c.id !== 'review' : c.deadline !== undefined);

/** The Deadline, Planner and Status views (TSK-02): tasks in columns, each with its own count, a quick task and "Show more". */
export function TaskColumns({ by, columns, people, now, canCreate, onMove, onMore, onAdd, onStages, onError }: {
  by: BoardBy;
  columns: BoardColumn[];
  people: Person[];
  now: number;
  canCreate: boolean;
  onMove: (t: TaskCard, from: BoardColumn, to: BoardColumn) => void;
  onMore: (c: BoardColumn) => Promise<void>;
  onAdd: (title: string, c: BoardColumn) => Promise<void>;
  /** The Planner's stages changed: the board is asked again. */
  onStages: () => void;
  onError: (e: unknown, otherwise: string) => void;
}) {
  const [over, setOver] = useState('');
  const [stage, setStage] = useState<{ column?: BoardColumn; after?: string } | null>(null);
  const nameOf = (c: BoardColumn) => c.name ?? STATUS_LABEL[c.id as TaskStatus];
  const drop = (e: React.DragEvent, to: BoardColumn, at: number) => {
    e.preventDefault();
    setOver('');
    const stageId = e.dataTransfer.getData(STAGE);
    if (stageId) {
      if (stageId !== to.id) void api(`/task-board/stages/${stageId}`, { method: 'PUT', body: { position: at } }).then(onStages).catch((x) => onError(x, 'Could not move the stage'));
      return;
    }
    const id = e.dataTransfer.getData(TASK);
    const from = columns.find((c) => c.tasks.some((t) => t.id === id));
    if (from && from !== to && takes(by, to)) onMove(from.tasks.find((t) => t.id === id)!, from, to);
  };
  return (
    <>
      <div className="flex gap-3 overflow-x-auto pb-2">
        {columns.map((c, at) => (
          <section
            key={c.id} aria-label={nameOf(c)}
            onDragOver={(e) => { if (takes(by, c)) { e.preventDefault(); setOver(c.id); } }} onDragLeave={() => setOver('')} onDrop={(e) => drop(e, c, at)}
            className={cn('group/column flex min-w-56 flex-1 flex-col gap-2 self-start rounded-lg bg-surface-subtle p-2', over === c.id && 'ring')}
          >
            <div className={cn('flex items-center gap-1 px-1', by === 'planner' && 'cursor-grab')} draggable={by === 'planner'} onDragStart={by === 'planner' ? (e) => e.dataTransfer.setData(STAGE, c.id) : undefined}>
              <h2 className="flex min-w-0 flex-1 items-center gap-2 text-md font-semibold">
                {by === 'planner' && <StageDot color={c.color} />}
                <span className="min-w-0 break-words">{nameOf(c)}</span>
                <span className="text-sm font-normal text-ink-500">{c.count}</span>
              </h2>
              {by === 'planner' && (
                <>
                  <button type="button" className={ICON} aria-label={`Change the stage ${nameOf(c)}`} title="Change the stage" onClick={() => setStage({ column: c })}><Pencil size={14} aria-hidden /></button>
                  <button type="button" className={ICON} aria-label={`Add a stage after ${nameOf(c)}`} title="Add a stage after this one" onClick={() => setStage({ after: c.id })}><Plus size={14} aria-hidden /></button>
                </>
              )}
            </div>
            {canCreate && makes(by, c) && <QuickTask label={nameOf(c)} onAdd={(title) => onAdd(title, c)} />}
            {c.tasks.map((t) => (
              <TaskCardView key={t.id} task={t} people={people} now={now} moveOptions={columns.filter((x) => takes(by, x) || x === c).map((x) => ({ id: x.id, name: nameOf(x), current: x === c, onSelect: () => { if (x !== c) onMove(t, c, x); } }))} />
            ))}
            {!c.tasks.length && <p className="px-1 py-2 text-sm text-ink-500">No tasks</p>}
            {c.count > c.tasks.length && <More column={c} onMore={onMore} />}
          </section>
        ))}
      </div>
      {by === 'planner' && <p className="text-sm text-ink-500">Your Planner is yours alone: moving a task here changes no deadline and tells nobody.</p>}
      {stage && <StageDialog column={stage.column} after={stage.after} at={columns.findIndex((c) => c.id === stage.column?.id)} count={columns.length} onClose={() => setStage(null)} onSaved={() => { setStage(null); onStages(); }} />}
    </>
  );
}

function More({ column, onMore }: { column: BoardColumn; onMore: (c: BoardColumn) => Promise<void> }) {
  const [busy, once] = useOnce();
  return <Button size="sm" loading={busy} onClick={() => void once(() => onMore(column))}>Show more ({column.count - column.tasks.length})</Button>;
}

function QuickTask({ label, onAdd }: { label: string; onAdd: (title: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [busy, once] = useOnce();
  if (!open) return <button type="button" aria-label={`Quick task in ${label}`} className="rounded-md px-1 py-1 text-left text-sm text-ink-500 hover:bg-surface-muted hover:text-ink" onClick={() => setOpen(true)}>+ Quick task</button>;
  return (
    <form className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-2" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void once(async () => { await onAdd(title.trim()); setTitle(''); }); }}>
      <input autoFocus aria-label={`Title of a quick task in ${label}`} aria-busy={busy} placeholder="Type a title and press Enter" maxLength={500} className={fieldClass} value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)} />
      <span className="flex gap-2"><Button size="sm" type="submit" variant="primary" loading={busy} disabled={!title.trim()}>Add</Button><Button size="sm" onClick={() => setOpen(false)}>Close</Button></span>
    </form>
  );
}

function StageDialog({ column, after, at, count, onClose, onSaved }: { column?: BoardColumn; after?: string; at: number; count: number; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(column?.name ?? '');
  const [color, setColor] = useState<string | null>(column?.color ?? null);
  const [position, setPosition] = useState(at);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const run = (fn: () => Promise<unknown>) => void once(async () => { try { await fn(); onSaved(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save'); } });
  const save = () => run(() => column
    ? api(`/task-board/stages/${column.id}`, { method: 'PUT', body: { name, color, ...(position !== at ? { position } : {}) } })
    : api('/task-board/stages', { method: 'POST', body: { name, color, after } }));
  return (
    <Modal title={column ? 'Change the stage' : 'New stage'} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Labeled label="Name of the stage"><input autoFocus required maxLength={100} className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} /></Labeled>
        <div className="flex flex-col gap-1"><span className="text-sm font-medium text-ink-700">Colour</span><StageColorSelect label="Colour of the stage" value={color} onChange={setColor} /></div>
        {column && count > 1 && (
          <Labeled label="Place">
            <select className={fieldClass} value={position} onChange={(e) => setPosition(Number(e.target.value))}>{Array.from({ length: count }, (_, i) => <option key={i} value={i}>{i + 1}{i === 0 ? ' (new tasks come here)' : ''}</option>)}</select>
          </Labeled>
        )}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {column && count > 1 && <Button variant="danger" className="mr-auto" disabled={busy} onClick={() => void (async () => { if (await confirmAction(`Delete the stage “${column.name}”? Its tasks go to the first stage.`)) run(() => api(`/task-board/stages/${column.id}`, { method: 'DELETE' })); })()}>Delete</Button>}
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
