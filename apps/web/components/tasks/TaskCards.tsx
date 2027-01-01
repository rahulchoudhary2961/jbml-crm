'use client';

import Link from 'next/link';
import { useRef, useState, type ReactNode } from 'react';
import { Paperclip, Star, X } from 'lucide-react';
import { RowMenu } from '@/components/crm/RowMenu';
import { Button, confirmAction, fieldBase, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { fileSize } from '@/lib/activities';
import { apiFile, saveBlob } from '@/lib/documents';
import { MAX_TASK_FILES, numbersOf, sendTaskFile, sortTaskFiles } from '@/lib/task-form';
import {
  api, formatDate, formatDateTime, fromIstInput, hoursText, LINK_LABEL, personById, REMIND_LABEL, STATUS_LABEL, toIstInput,
  type ChecklistItem, type LinkedTask, type LinkKind, type Person, type RemindWho, type TaskCard, type TaskDetail, type TaskFile,
} from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { PeoplePicker } from './PeoplePicker';
import { FormatBar, plainLine, RichLine } from './RichLine';
import { areaClass, REMIND_BEFORE } from './TaskFields';
import { TaskPicker } from './TaskPicker';
import { Clock } from './TimerPill';

/** Runs a change; the answer is the task as it is now. Resolves false when it was refused, and the page says why. */
export type Run = (fn: () => Promise<unknown>) => Promise<boolean>;
interface CardProps { task: TaskDetail; people: Person[]; me: string; run: Run; busy: boolean }
export const panelClass = 'min-w-0 rounded-lg border border-line bg-surface p-4';
const CROSS = 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-500 hover:bg-surface-muted hover:text-ink disabled:opacity-50';
const nameOf = (people: Person[], id: string | null | undefined) => personById(people, id)?.name ?? 'Someone';

export function CardHead({ id, title, children }: { id: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h2 id={id} className="text-md font-semibold">{title}</h2>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </div>
  );
}
function Bar({ value, tone = 'bg-success' }: { value: number; tone?: string }) {
  return <div className="mb-2 h-1 overflow-hidden rounded-full bg-surface-track" aria-hidden="true"><div className={cn('h-full', tone)} style={{ width: `${Math.min(100, value)}%` }} /></div>;
}
const canWork = (t: TaskDetail) => t.rights.work || t.rights.edit;

// ---- checklists (TSK-15) ------------------------------------------------------------------------------------------------------------

export function ChecklistCards({ task, people, me, run, busy }: CardProps) {
  const add = () => void run(() => api(`/tasks/${task.id}/checklists`, { method: 'POST', body: {} }));
  if (!task.checklists.length) {
    return (
      <section className={panelClass} aria-labelledby="check-h">
        <CardHead id="check-h" title="Checklist">{task.rights.checklist_add && <Button size="sm" disabled={busy} onClick={add}>+ Checklist</Button>}</CardHead>
        <p className="text-base text-ink-500">No checklist yet. Use one for the small steps that need no owner or deadline of their own.</p>
      </section>
    );
  }
  return (
    <>
      {task.checklists.map((l, i) => <OneList key={l.id} task={task} people={people} me={me} run={run} busy={busy} list={l} index={i} />)}
      {task.rights.checklist_add && <Button size="sm" className="self-start" disabled={busy} onClick={add}>+ Another checklist</Button>}
    </>
  );
}

function OneList({ task, people, me, run, busy, list, index }: CardProps & { list: TaskDetail['checklists'][number]; index: number }) {
  const [text, setText] = useState('');
  const [under, setUnder] = useState<string | null>(null);
  const [hide, setHide] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const { checklist_edit: mayEdit, checklist_add: mayAdd } = task.rights;
  const done = list.items.filter((i) => i.is_done).length;
  const [mine, setMine] = useState(false);
  const [team, setTeam] = useState(false);
  // Every item in order with how deep it is; one that is hidden takes what is under it along.
  const walk = (parent: string | null, level: number): { item: ChecklistItem; level: number; siblings: ChecklistItem[] }[] => {
    const here = list.items.filter((i) => i.parent_item_id === parent);
    return here.flatMap((item) => [{ item, level, siblings: here }, ...walk(item.id, level + 1)]);
  };
  const rows = walk(null, 0);
  const numbers = numbersOf(rows);
  const [dragged, setDragged] = useState<string | null>(null);
  const dropOn = (to: ChecklistItem, siblings: ChecklistItem[]) => {
    const from = list.items.find((i) => i.id === dragged);
    setDragged(null);
    if (!from || from.id === to.id) return;
    void run(() => api(`/tasks/${task.id}/checklist/${from.id}`, { method: 'PUT', body: { parent_item_id: to.parent_item_id, position: siblings.filter((i) => i.id !== from.id).indexOf(to) + (siblings.indexOf(from) >= 0 && siblings.indexOf(from) < siblings.indexOf(to) ? 1 : 0) } }));
  };
  const url = `/tasks/${task.id}/checklists/${list.id}`;
  const add = async () => {
    if (text.trim() && (await run(() => api(`/tasks/${task.id}/checklist`, { method: 'POST', body: { text, checklist_id: list.id, parent_item_id: under ?? undefined } })))) setText('');
  };
  return (
    <section className={panelClass} aria-labelledby={`check-${list.id}`}>
      <CardHead id={`check-${list.id}`} title={`${list.name} · ${done} of ${list.items.length}`}>
        {done > 0 && <Button size="sm" variant="ghost" aria-pressed={hide} onClick={() => setHide(!hide)}>{hide ? 'Show completed' : 'Hide completed'}</Button>}
        {list.items.some((i) => i.helper_ids.includes(me)) && <Button size="sm" variant="ghost" aria-pressed={mine} onClick={() => setMine(!mine)}>{mine ? 'Show all' : 'Only mine'}</Button>}
        {(mayEdit || mayAdd) && (
          <RowMenu
            name={list.name}
            actions={[
              ...(mayEdit ? [
                { label: 'Rename', onSelect: () => setNaming(list.name) },
                { label: list.numbered ? 'Take the numbers away' : 'Number the items', onSelect: () => void run(() => api(url, { method: 'PUT', body: { numbered: !list.numbered } })) },
                { label: 'Participants and observers', onSelect: () => setTeam(true) },
              ] : []),
              ...(mayAdd ? [{ label: 'Copy, all open', onSelect: () => void run(() => api(`/tasks/${task.id}/checklists`, { method: 'POST', body: { copy_of: list.id } })) }] : []),
              ...(mayEdit && index > 0 ? [{ label: 'Move up', onSelect: () => void run(() => api(url, { method: 'PUT', body: { position: index - 1 } })) }] : []),
              ...(mayEdit && index < task.checklists.length - 1 ? [{ label: 'Move down', onSelect: () => void run(() => api(url, { method: 'PUT', body: { position: index + 1 } })) }] : []),
              ...(mayEdit ? [{ label: 'Delete', danger: true, onSelect: async () => { if (await confirmAction(`Delete the checklist “${list.name}” with its items?`)) void run(() => api(url, { method: 'DELETE' })); } }] : []),
            ]}
          />
        )}
      </CardHead>
      {naming !== null && (
        <form className="mb-2 flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (naming.trim() && (await run(() => api(url, { method: 'PUT', body: { name: naming } })))) setNaming(null); }}>
          <input autoFocus aria-label="Name of the checklist" className={fieldClass} maxLength={200} value={naming} onChange={(e) => setNaming(e.target.value)} />
          <Button type="submit">Save</Button>
          <Button onClick={() => setNaming(null)}>Cancel</Button>
        </form>
      )}
      <PeopleLine row={list} people={people} />
      {team && <ItemPeople title={`People of “${list.name}”`} row={list} people={people} onClose={() => setTeam(false)} onSave={(body) => run(() => api(url, { method: 'PUT', body }))} />}
      {list.items.length > 0 && <Bar value={(done / list.items.length) * 100} />}
      <ul className="divide-y divide-line">
        {rows.map(({ item, level, siblings }, i) => ((hide && item.is_done) || (mine && !item.helper_ids.includes(me)) ? null : (
          <Item
            key={item.id} item={item} siblings={siblings} level={level} number={list.numbered ? numbers[i] : ''} task={task} people={people} me={me} run={run} busy={busy} tick={canWork(task)} may={mayEdit || (mayAdd && item.created_by === me)}
            onSub={mayAdd ? () => setUnder(item.id) : undefined} onDrag={mayEdit ? setDragged : undefined} onDropHere={dragged ? () => dropOn(item, siblings) : undefined}
          />
        )))}
      </ul>
      {mayAdd && (
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          {under && (
            <span className="inline-flex w-full items-center gap-1 text-sm text-ink-500">
              Under “{plainLine(list.items.find((i) => i.id === under)?.text ?? '')}”
              <button type="button" aria-label="Add to the list itself instead" className={CROSS} onClick={() => setUnder(null)}><X size={14} aria-hidden /></button>
            </span>
          )}
          <input aria-label={`New item in ${list.name}`} placeholder="Add an item" maxLength={1000} className={cn(fieldBase, 'min-w-0 flex-1')} value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" disabled={busy || !text.trim()}>Add</Button>
        </form>
      )}
    </section>
  );
}

type HasPeople = { helper_ids: string[]; watcher_ids: string[] };
function PeopleLine({ row, people }: { row: HasPeople; people: Person[] }) {
  if (!row.helper_ids.length && !row.watcher_ids.length) return null;
  return <p className="text-sm text-ink-500">{[row.helper_ids.length && row.helper_ids.map((u) => nameOf(people, u)).join(', '), row.watcher_ids.length && `observed by ${row.watcher_ids.map((u) => nameOf(people, u)).join(', ')}`].filter(Boolean).join(' · ')}</p>;
}
function ItemPeople({ title, row, people, onClose, onSave }: { title: string; row: HasPeople; people: Person[]; onClose: () => void; onSave: (b: HasPeople) => Promise<boolean> }) {
  const [helper_ids, setHelpers] = useState(row.helper_ids);
  const [watcher_ids, setWatchers] = useState(row.watcher_ids);
  return (
    <Modal title={title} onClose={onClose}>
      <PeoplePicker label="Participants" people={people} value={helper_ids} onChange={setHelpers} />
      <PeoplePicker label="Observers" people={people} value={watcher_ids} onChange={setWatchers} />
      <p className="text-sm text-ink-500">They join the task in the same role.</p>
      <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => { void onSave({ helper_ids, watcher_ids }); onClose(); }}>Save</Button></div>
    </Modal>
  );
}

function Item({ item, siblings, level, number, task, people, me, run, busy, tick, may, onSub, onDrag, onDropHere }: CardProps & { item: ChecklistItem; siblings: ChecklistItem[]; level: number; number: string; tick: boolean; may: boolean; onSub?: () => void; onDrag?: (id: string | null) => void; onDropHere?: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [team, setTeam] = useState(false);
  const [problem, setProblem] = useState('');
  const field = useRef<HTMLInputElement | null>(null);
  const file = useRef<HTMLInputElement | null>(null);
  const url = `/tasks/${task.id}/checklist/${item.id}`;
  const put = (body: Record<string, unknown>) => run(() => api(url, { method: 'PUT', body }));
  const at = siblings.indexOf(item);
  const files = task.item_files.filter((f) => f.checklist_item_id === item.id);
  const label = plainLine(item.text);
  const parent = item.parent_item_id ? task.checklist.find((i) => i.id === item.parent_item_id) : null;
  const attach = async (list: File[]) => {
    const sorted = sortTaskFiles(list, task.files.length + task.item_files.length);
    setProblem(sorted.problems.join(' '));
    for (const f of sorted.good) await run(() => sendTaskFile(task.id, f, undefined, item.id));
  };
  return (
    <li
      className="flex flex-wrap items-center gap-2 py-2" style={{ paddingLeft: `${Math.min(level, 8) * 24}px` }} draggable={!!onDrag && editing === null}
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', item.id); e.dataTransfer.effectAllowed = 'move'; onDrag?.(item.id); }} onDragEnd={() => onDrag?.(null)}
      onDragOver={(e) => onDropHere && e.preventDefault()} onDrop={(e) => { if (onDropHere) { e.preventDefault(); onDropHere(); } }}
    >
      <input type="checkbox" className="h-4 w-4 shrink-0" disabled={!(tick || may) || busy} checked={item.is_done} aria-label={label} onChange={() => void put({ is_done: !item.is_done })} />
      {number && <span className="text-sm text-ink-500">{number}</span>}
      {editing !== null ? (
        <form className="flex min-w-0 flex-1 flex-wrap gap-2" onSubmit={async (e) => { e.preventDefault(); if (editing.trim() && (await put({ text: editing }))) setEditing(null); }}>
          <input ref={field} autoFocus aria-label="Text of the item" className={cn(fieldBase, 'min-w-40 flex-1')} maxLength={1000} value={editing} onChange={(e) => setEditing(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setEditing(null)} />
          <FormatBar field={field} onChange={setEditing} />
          <Button type="submit">Save</Button>
        </form>
      ) : (
        <span className={cn('min-w-32 flex-1 break-words text-base', item.is_done && 'text-ink-500 line-through', item.is_important && !item.is_done && 'font-semibold')}>
          {item.is_important && <Star size={12} aria-label="Important" className="mr-1 inline fill-current text-warning" />}
          <RichLine text={item.text} />
          <PeopleLine row={item} people={people} />
        </span>
      )}
      {may && (
        <RowMenu
          name={label}
          actions={[
            { label: 'Edit the text', onSelect: () => setEditing(item.text) },
            { label: item.is_important ? 'Not important' : 'Mark as important', onSelect: () => void put({ is_important: !item.is_important }) },
            { label: 'Participants and observers', onSelect: () => setTeam(true) },
            { label: 'Attach a file', onSelect: () => file.current?.click() },
            ...(onSub ? [{ label: 'Add an item under it', onSelect: onSub }] : []),
            ...(at > 0 ? [{ label: `Put under “${plainLine(siblings[at - 1].text).slice(0, 40)}”`, onSelect: () => void put({ parent_item_id: siblings[at - 1].id }) }] : []),
            ...(parent ? [{ label: 'One level up', onSelect: () => void put({ parent_item_id: parent.parent_item_id }) }] : []),
            ...(at > 0 ? [{ label: 'Move up', onSelect: () => void put({ position: at - 1 }) }] : []),
            ...(at < siblings.length - 1 ? [{ label: 'Move down', onSelect: () => void put({ position: at + 1 }) }] : []),
            ...task.checklists.filter((l) => l.id !== item.checklist_id).map((l) => ({ label: `Move to “${l.name}”`, onSelect: () => void put({ checklist_id: l.id }) })),
            { label: 'Remove', danger: true, onSelect: () => void run(() => api(url, { method: 'DELETE' })) },
          ]}
        />
      )}
      <input ref={file} type="file" multiple hidden aria-hidden onChange={(e) => { void attach([...(e.target.files ?? [])]); e.target.value = ''; }} />
      {(files.length > 0 || problem) && <div className="w-full pl-6"><FileList taskId={task.id} files={files} people={people} me={me} admin={task.rights.admin} run={run} onError={setProblem} />{problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}</div>}
      {team && <ItemPeople title="People of this item" row={item} people={people} onClose={() => setTeam(false)} onSave={put} />}
    </li>
  );
}

// ---- files (TSK-01) ----------------------------------------------------------------------------------------------------------------

export function FileList({ taskId, files, people, me, admin, run, onError }: { taskId: string; files: TaskFile[]; people: Person[]; me: string; admin: boolean; run: Run; onError: (m: string) => void }) {
  if (!files.length) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {files.map((f) => (
        <li key={f.id} className="inline-flex max-w-full items-center gap-2 rounded-md border border-line px-3 py-2 text-base">
          <span className="rounded-sm bg-surface-muted px-1 text-2xs font-semibold uppercase text-ink-700">{(/\.([^.]{1,4})$/.exec(f.name)?.[1] ?? 'file')}</span>
          <button type="button" className="min-w-0 truncate text-left hover:underline" title={`${f.name} · ${nameOf(people, f.added_by)}, ${formatDate(f.added_at)}`} onClick={() => apiFile(`/tasks/${taskId}/files/${f.id}`).then((b) => saveBlob(b, f.name)).catch((e) => onError(e instanceof Error ? e.message : 'Could not open the file'))}>{f.name}</button>
          <span className="text-xs text-ink-500">{fileSize(f.size)}</span>
          {(admin || f.added_by === me) && (
            <button type="button" aria-label={`Remove ${f.name}`} className={CROSS} onClick={async () => { if (await confirmAction(`Remove “${f.name}”? It cannot be brought back.`)) void run(() => api(`/tasks/${taskId}/files/${f.id}`, { method: 'DELETE' })); }}><X size={14} aria-hidden /></button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function AttachButton({ task, run, resultId, onProblems, label = 'Attach files' }: { task: TaskDetail; run: Run; resultId?: string; onProblems: (p: string[]) => void; label?: string }) {
  const have = task.files.length + task.results.reduce((n, r) => n + r.files.length, 0);
  const [busy, once] = useOnce();
  const send = async (files: File[]) => {
    const { good, problems } = sortTaskFiles(files, have);
    for (const f of good) await run(() => sendTaskFile(task.id, f, resultId).catch((e) => { throw new Error(`${f.name}: ${e instanceof Error ? e.message : 'it could not be saved'}`); }));
    onProblems(problems);
  };
  return (
    <label className={cn('inline-flex h-7 cursor-pointer items-center gap-1 rounded border border-line bg-surface px-3 text-sm font-medium focus-within:ring hover:bg-surface-subtle', busy && 'opacity-50')}>
      <Paperclip size={14} aria-hidden /> {busy ? 'Sending…' : label}
      <input type="file" multiple disabled={busy} className="sr-only" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void once(() => send(f)); }} />
    </label>
  );
}

export function FilesCard({ task, people, me, run, onError }: CardProps & { onError: (m: string) => void }) {
  const [problems, setProblems] = useState<string[]>([]);
  return (
    <section className={panelClass} aria-labelledby="files-h">
      <CardHead id="files-h" title={`Files · ${task.files.length}`}><AttachButton task={task} run={run} onProblems={setProblems} /></CardHead>
      {task.files.length === 0 && <p className="text-base text-ink-500">No files. Up to {MAX_TASK_FILES} files of 5 MB each can be here.</p>}
      <FileList taskId={task.id} files={task.files} people={people} me={me} admin={task.rights.admin} run={run} onError={onError} />
      {problems.map((p) => <p key={p} role="alert" className="mt-1 text-sm text-danger-text">{p}</p>)}
    </section>
  );
}

// ---- status summaries (TSK-13) -----------------------------------------------------------------------------------------------------

export function ResultsCard({ task, people, me, run, busy, onError }: CardProps & { onError: (m: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  return (
    <section className={panelClass} aria-labelledby="res-h">
      <CardHead id="res-h" title={`Status summaries · ${task.results.length}`}>{canWork(task) && text === null && <Button size="sm" onClick={() => setText('')}>+ Summary</Button>}</CardHead>
      {task.results.length === 0 && text === null && (
        <p className="text-base text-ink-500">{task.require_result ? 'This task needs a summary of what was done before it can be completed.' : 'Write what was done, so nobody has to read every message.'}</p>
      )}
      <ul className="flex flex-col gap-3">
        {task.results.map((r) => (
          <li key={r.id} className="flex flex-col gap-2 rounded-md border border-success-line p-3">
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm text-ink-500"><span className="font-medium text-ink">{nameOf(people, r.author_id)}</span> · {formatDateTime(r.created_at)}{r.updated_at && r.updated_at !== r.created_at ? ' · edited' : ''}</p>
              {(r.author_id === me || task.rights.admin) && (
                <RowMenu name="this summary" actions={[{ label: 'Edit', onSelect: () => setEditing({ id: r.id, body: r.body }) }, { label: 'Delete', danger: true, onSelect: async () => { if (await confirmAction('Delete this summary?')) void run(() => api(`/tasks/${task.id}/results/${r.id}`, { method: 'DELETE' })); } }]} />
              )}
            </div>
            {editing?.id === r.id ? (
              <form className="flex flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`/tasks/${task.id}/results/${r.id}`, { method: 'PUT', body: { body: editing.body } }))) setEditing(null); }}>
                <textarea autoFocus aria-label="Summary" className={cn(areaClass, 'min-h-20')} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                <div className="flex gap-2"><Button size="sm" type="submit" variant="primary" disabled={busy || !editing.body.trim()}>Save</Button><Button size="sm" onClick={() => setEditing(null)}>Cancel</Button></div>
              </form>
            ) : <p className="whitespace-pre-wrap break-words text-base">{r.body}</p>}
            <FileList taskId={task.id} files={r.files} people={people} me={me} admin={task.rights.admin} run={run} onError={onError} />
            {r.author_id === me && <div><AttachButton task={task} run={run} resultId={r.id} onProblems={setProblems} /></div>}
          </li>
        ))}
      </ul>
      {problems.map((p) => <p key={p} role="alert" className="mt-1 text-sm text-danger-text">{p}</p>)}
      {text !== null && (
        <form className="mt-2 flex flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); if (text.trim() && (await run(() => api(`/tasks/${task.id}/results`, { method: 'POST', body: { body: text } })))) setText(null); }}>
          <textarea autoFocus aria-label="New summary" placeholder="What was done?" className={cn(areaClass, 'min-h-20')} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex gap-2"><Button size="sm" type="submit" variant="primary" disabled={busy || !text.trim()}>Save summary</Button><Button size="sm" onClick={() => setText(null)}>Cancel</Button></div>
        </form>
      )}
    </section>
  );
}

// ---- time (TSK-11) -----------------------------------------------------------------------------------------------------------------

type Entry = TaskDetail['time_entries'][number];
export function TimeCard({ task, people, me, run, busy }: CardProps) {
  const [form, setForm] = useState<Entry | 'new' | null>(null);
  const [all, setAll] = useState(false);
  const plan = (task.time_estimate_minutes ?? 0) * 60;
  const spent = task.time_spent ?? 0;
  const shown = all ? task.time_entries : task.time_entries.slice(0, 6);
  return (
    <section className={panelClass} aria-labelledby="time-h">
      <CardHead id="time-h" title="Time tracking"><span className="text-base text-ink-500">{hoursText(spent)}{plan ? ` of ${hoursText(plan)}` : ''}</span></CardHead>
      {plan > 0 && <Bar value={(spent / plan) * 100} tone={spent > plan ? 'bg-danger' : 'bg-info'} />}
      {plan > 0 && spent > plan && <p className="mb-2 text-sm font-medium text-danger-text">Over the plan by {hoursText(spent - plan)}</p>}
      {shown.length === 0 && <p className="text-base text-ink-500">No time recorded yet.</p>}
      <ul className="divide-y divide-line">
        {shown.map((e) => (
          <li key={e.id} className="flex items-center justify-between gap-2 py-2 text-base">
            <span className="min-w-0">
              <span className="block truncate">{nameOf(people, e.user_id)} · {formatDate(e.started_at)}{e.source === 'manual' && <span className="text-ink-500"> · by hand</span>}</span>
              {e.comment && <span className="block break-words text-sm text-ink-500">{e.comment}</span>}
            </span>
            <span className="flex items-center gap-1 whitespace-nowrap">
              {e.ended_at ? hoursText(e.seconds) : <span className="font-medium text-success-strong"><Clock since={e.started_at} /> (running)</span>}
              {e.ended_at && (e.user_id === me || task.rights.admin) && (
                <RowMenu name={`the record of ${formatDate(e.started_at)}`} actions={[{ label: 'Change', onSelect: () => setForm(e) }, { label: 'Delete', danger: true, onSelect: async () => { if (await confirmAction('Delete this time record?')) void run(() => api(`/tasks/${task.id}/time/${e.id}`, { method: 'DELETE' })); } }]} />
              )}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap gap-2">
        {task.rights.work && <Button size="sm" disabled={busy} onClick={() => setForm('new')}>Add time by hand</Button>}
        {task.time_entries.length > 6 && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${task.time_entries.length}`}</Button>}
      </div>
      {form && <TimeDialog entry={form === 'new' ? null : form} onClose={() => setForm(null)} onSave={(body) => run(() => api(`/tasks/${task.id}/time${form === 'new' ? '' : `/${form.id}`}`, { method: form === 'new' ? 'POST' : 'PUT', body }))} />}
    </section>
  );
}
function TimeDialog({ entry, onClose, onSave }: { entry: Entry | null; onClose: () => void; onSave: (b: Record<string, unknown>) => Promise<boolean> }) {
  const [start, setStart] = useState(() => toIstInput(entry?.started_at ?? new Date(Date.now() - 3_600_000).toISOString()));
  const mins = entry ? Math.max(1, Math.round(entry.seconds / 60)) : 0;
  const [h, setH] = useState(mins ? String(Math.floor(mins / 60)) : '1');
  const [m, setM] = useState(String(mins % 60));
  const [comment, setComment] = useState(entry?.comment ?? '');
  const [busy, once] = useOnce();
  const [failed, setFailed] = useState(false);
  const minutes = (Number(h) || 0) * 60 + (Number(m) || 0);
  return (
    <Modal title={entry ? 'Change the time record' : 'Add time'} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { const ok = await onSave({ started_at: fromIstInput(start), minutes, comment: comment.trim() || null }); setFailed(!ok); if (ok) onClose(); }); }}>
        <Labeled label="Started (IST)"><input type="datetime-local" required className={fieldClass} value={start} onChange={(e) => setStart(e.target.value)} /></Labeled>
        <div className="grid grid-cols-2 gap-3">
          <Labeled label="Hours"><input type="number" min={0} max={24} className={fieldClass} value={h} onChange={(e) => setH(e.target.value)} /></Labeled>
          <Labeled label="Minutes"><input type="number" min={0} max={59} className={fieldClass} value={m} onChange={(e) => setM(e.target.value)} /></Labeled>
        </div>
        <Labeled label="What was done (optional)"><input className={fieldClass} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} /></Labeled>
        {failed && <p role="alert" className="text-sm text-danger-text">It was not saved. Check the start and the length: it cannot end in the future or be longer than 24 hours.</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={minutes < 1}>Save</Button></div>
      </form>
    </Modal>
  );
}

// ---- dependencies (TSK-09) ---------------------------------------------------------------------------------------------------------

export function LinksCard({ task, run }: CardProps) {
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<LinkKind>('finish_start');
  const [direction, setDirection] = useState<'waits' | 'blocks'>('waits');
  const [failed, setFailed] = useState(false);
  const row = (t: LinkedTask) => (
    <li key={t.id} className="flex items-start justify-between gap-2 py-1 text-base">
      <span className="min-w-0">
        <Link href={`/tasks/${t.id}`} className="break-words text-primary hover:underline">{t.title}</Link>
        <span className="text-ink-500"> · {STATUS_LABEL[t.status].toLowerCase()}</span>
        {t.kind !== 'finish_start' && <span className="block text-sm text-ink-500">{LINK_LABEL[t.kind]}</span>}
      </span>
      {task.rights.edit && <button type="button" aria-label={`Remove the link with ${t.title}`} className={CROSS} onClick={() => void run(() => api(`/tasks/${task.id}/links/${t.id}`, { method: 'DELETE' }))}><X size={14} aria-hidden /></button>}
    </li>
  );
  const pick = async (t: TaskCard) => {
    const ok = await run(() => api(`/tasks/${task.id}/links`, { method: 'POST', body: { task_id: t.id, kind, direction: direction === 'blocks' ? 'blocks' : undefined } }));
    setFailed(!ok);
    if (ok) setAdding(false);
  };
  return (
    <section className={panelClass} aria-labelledby="dep-h">
      <CardHead id="dep-h" title="Dependencies">{task.rights.edit && <Button size="sm" onClick={() => { setFailed(false); setAdding(true); }}>+ Link</Button>}</CardHead>
      {!task.waits_for.length && !task.blocks.length && <p className="text-base text-ink-500">It waits for no other task and holds none up.</p>}
      {task.waits_for.length > 0 && <><h3 className="text-sm text-ink-500">Waits for</h3><ul>{task.waits_for.map(row)}</ul></>}
      {task.blocks.length > 0 && <><h3 className="mt-2 text-sm text-ink-500">Blocks</h3><ul>{task.blocks.map(row)}</ul></>}
      {adding && (
        <Modal title="Link to another task" onClose={() => setAdding(false)}>
          <Labeled label="This task">
            <select className={fieldClass} value={direction} onChange={(e) => setDirection(e.target.value as 'waits' | 'blocks')}>
              <option value="waits">waits for the other task</option>
              <option value="blocks">holds the other task up</option>
            </select>
          </Labeled>
          <Labeled label="How the later one depends on the earlier one">
            <select className={fieldClass} value={kind} onChange={(e) => setKind(e.target.value as LinkKind)}>
              {(Object.keys(LINK_LABEL) as LinkKind[]).map((k) => <option key={k} value={k}>{LINK_LABEL[k]}</option>)}
            </select>
          </Labeled>
          <div className="flex min-h-72 flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">The other task</span>
            <TaskPicker label="Find the other task" onPick={(t) => void pick(t)} exclude={[task.id, ...task.waits_for.map((t) => t.id), ...task.blocks.map((t) => t.id)]} />
            {failed && <p role="alert" className="text-sm text-danger-text">The link was not made. The reason is at the top of the task.</p>}
            <p className="text-sm text-ink-500">When the planned dates of a task move later, the tasks that depend on it move too.</p>
          </div>
        </Modal>
      )}
    </section>
  );
}

// ---- reminders (TSK-08) ------------------------------------------------------------------------------------------------------------

export function RemindersCard({ task, me, run, busy }: CardProps) {
  void me;
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState<RemindWho>('me');
  const [before, setBefore] = useState<number | null>(task.deadline ? 1440 : null);
  const [at, setAt] = useState('');
  const [channel, setChannel] = useState<'app' | 'email'>('app');
  const words = (m: number) => REMIND_BEFORE.find(([n]) => n === m)?.[1] ?? `${hoursText(m * 60)} before`;
  return (
    <section className={panelClass} aria-labelledby="rem-h">
      <CardHead id="rem-h" title="Reminders">{task.status !== 'done' && !open && <Button size="sm" onClick={() => setOpen(true)}>+ Reminder</Button>}</CardHead>
      {task.reminders.length === 0 && !open && <p className="text-base text-ink-500">None. A reminder comes as a notification in the app or as an email.</p>}
      <ul className="divide-y divide-line">
        {task.reminders.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2 py-1 text-base">
            <span className={cn(r.sent_at && 'text-ink-500')}>{r.recipient === 'me' ? 'Whoever set it' : REMIND_LABEL[r.recipient]} · {r.remind_at ? formatDateTime(r.remind_at) : `${words(r.before_minutes ?? 0)} the deadline`}{r.channel === 'email' ? ' · by email' : ''}{r.sent_at ? ' · sent' : ''}</span>
            <button type="button" aria-label="Remove the reminder" className={CROSS} disabled={busy} onClick={() => void run(() => api(`/tasks/${task.id}/reminders/${r.id}`, { method: 'DELETE' }))}><X size={14} aria-hidden /></button>
          </li>
        ))}
      </ul>
      {open && (
        <form className="mt-2 flex flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api(`/tasks/${task.id}/reminders`, { method: 'POST', body: { recipient: who, channel, ...(before === null ? { remind_at: fromIstInput(at) } : { before_minutes: before }) } }))) setOpen(false); }}>
          <select aria-label="Who to remind" className={fieldClass} value={who} onChange={(e) => setWho(e.target.value as RemindWho)}>{(Object.keys(REMIND_LABEL) as RemindWho[]).map((k) => <option key={k} value={k}>{REMIND_LABEL[k]}</option>)}</select>
          <select aria-label="When" className={fieldClass} value={before ?? 'at'} onChange={(e) => setBefore(e.target.value === 'at' ? null : Number(e.target.value))}>
            {task.deadline && REMIND_BEFORE.map(([m, t]) => <option key={m} value={m}>{t} the deadline</option>)}
            <option value="at">At a date and time</option>
          </select>
          {before === null && <input type="datetime-local" required aria-label="Date and time (IST)" className={fieldClass} value={at} onChange={(e) => setAt(e.target.value)} />}
          <select aria-label="How" className={fieldClass} value={channel} onChange={(e) => setChannel(e.target.value as 'app' | 'email')}><option value="app">Notification in the app</option><option value="email">Email</option></select>
          <div className="flex gap-2"><Button size="sm" type="submit" variant="primary" disabled={busy}>Save</Button><Button size="sm" onClick={() => setOpen(false)}>Cancel</Button></div>
        </form>
      )}
    </section>
  );
}
