'use client';

import { useState } from 'react';
import { BulkProgress } from '@/components/crm/BulkProgress';
import { Button, confirmAction, fieldBase, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { useBulkRun } from '@/lib/bulk-run';
import { formatNumber, plural } from '@/lib/format';
import { api, fromIstInput, type Person, type Project } from '@/lib/tasks';
import { readTags } from '@/lib/task-form';

type Ask = 'person' | 'date' | 'days' | 'project' | 'tags' | null;
interface Action { id: string; label: string; doing: string; ask: Ask; done: (n: string) => string }
const ACTIONS: Action[] = [
  { id: 'complete', label: 'Complete', doing: 'Completing tasks', ask: null, done: (n) => `${n} completed.` },
  { id: 'start', label: 'Start', doing: 'Starting tasks', ask: null, done: (n) => `${n} started.` },
  { id: 'deadline', label: 'Set the deadline', doing: 'Setting the deadline', ask: 'date', done: (n) => `${n} updated.` },
  { id: 'move_deadline', label: 'Move the deadline by days', doing: 'Moving the deadlines', ask: 'days', done: (n) => `${n} updated.` },
  { id: 'responsible', label: 'Change the responsible person', doing: 'Changing the responsible person', ask: 'person', done: (n) => `${n} updated.` },
  { id: 'creator', label: 'Change the creator', doing: 'Changing the creator', ask: 'person', done: (n) => `${n} updated.` },
  { id: 'add_helper', label: 'Add a participant', doing: 'Adding a participant', ask: 'person', done: (n) => `${n} updated.` },
  { id: 'add_watcher', label: 'Add an observer', doing: 'Adding an observer', ask: 'person', done: (n) => `${n} updated.` },
  { id: 'project', label: 'Move to a project', doing: 'Moving to the project', ask: 'project', done: (n) => `${n} moved.` },
  { id: 'add_tags', label: 'Add tags', doing: 'Adding tags', ask: 'tags', done: (n) => `${n} updated.` },
  { id: 'no_approval', label: 'Stop asking for approval', doing: 'Changing the approval', ask: null, done: (n) => `${n} updated.` },
  { id: 'favourite', label: 'Add to favourites', doing: 'Adding to favourites', ask: null, done: (n) => `${n} added to favourites.` },
  { id: 'unfavourite', label: 'Remove from favourites', doing: 'Removing from favourites', ask: null, done: (n) => `${n} removed from favourites.` },
  { id: 'mute', label: 'Mute', doing: 'Muting tasks', ask: null, done: (n) => `${n} muted.` },
  { id: 'unmute', label: 'Unmute', doing: 'Unmuting tasks', ask: null, done: (n) => `${n} unmuted.` },
  { id: 'delete', label: 'Delete', doing: 'Deleting tasks', ask: null, done: (n) => `${n} moved to the recycle bin.` },
];
interface Answer { done: number; skipped: { id: string; number: number | null; title: string | null; reason: string }[]; sent_to_review: string[] }

/** Group actions on tasks (TSK-16). What could not be changed is named with the reason; the rest is done. */
export function TaskBulkBar({ selected, matching, allIds, people, projects, onClear, onEnded }: {
  selected: string[];
  /** How many tasks match the list, for "all of them". */
  matching: number;
  allIds: () => Promise<{ ids: string[]; total: number }>;
  people: Person[];
  projects: Project[];
  onClear: () => void;
  onEnded: () => void;
}) {
  const { run, busy, start, stop, resume, dismiss } = useBulkRun('tasks', onEnded);
  const [everything, setEverything] = useState(false);
  const [ask, setAsk] = useState<Action | null>(null);
  const [value, setValue] = useState('');
  const whole = everything && matching > selected.length;
  const count = whole ? matching : selected.length;

  const go = (a: Action, v?: unknown) => {
    let review = 0;
    start({
      label: a.doing, noun: 'task', ids: whole ? allIds : selected, batchSize: 50, repeatable: a.id !== 'move_deadline',
      doneText: (n) => a.done(plural(n, 'task')) + (review ? ` ${formatNumber(review)} of them now wait${review === 1 ? 's' : ''} for approval.` : ''),
      run: async (ids) => {
        const r = await api<Answer>('/tasks/bulk', { method: 'POST', body: { ids, action: a.id, value: v } });
        review += r.sent_to_review.length;
        return { done: r.done, skipped: r.skipped.map((s) => ({ id: s.id, name: s.title ? `#${s.number} ${s.title}` : 'A task', reason: s.reason })) };
      },
    });
    setAsk(null);
    setEverything(false);
    onClear();
  };
  const choose = async (id: string) => {
    const a = ACTIONS.find((x) => x.id === id);
    if (!a) return;
    if (a.ask) {
      setValue('');
      return setAsk(a);
    }
    if (a.id === 'delete' && !(await confirmAction(`Delete ${plural(count, 'task')} with their subtasks? They stay in the recycle bin for 30 days.`))) return;
    go(a);
  };
  const send = () => {
    if (!ask) return;
    if (ask.ask === 'date') go(ask, fromIstInput(value));
    else if (ask.ask === 'days') go(ask, Number(value));
    else if (ask.ask === 'tags') go(ask, readTags(value));
    else go(ask, value || null);
  };
  // A date may be left empty (no deadline), and a project too (no project).
  const ready = ask?.ask === 'date' || ask?.ask === 'project' || (ask?.ask === 'days' ? Number.isInteger(Number(value)) && Number(value) !== 0 && value !== '' : !!value.trim());

  return (
    <>
      <BulkProgress run={run} onStop={stop} onResume={resume} onDismiss={dismiss} />
      {selected.length > 0 && !busy && (
        <div role="region" aria-label="Group actions" className="sticky top-14 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-2 shadow-sm">
          <span className="text-base font-medium">{plural(count, 'task')} selected</span>
          {matching > selected.length && (
            <label className="flex items-center gap-1 text-sm">
              <input type="checkbox" checked={everything} onChange={(e) => setEverything(e.target.checked)} /> All {formatNumber(matching)} that match
            </label>
          )}
          <select aria-label="Choose what to do" className={cn(fieldBase, 'max-w-full')} value="" onChange={(e) => void choose(e.target.value)}>
            <option value="">Choose what to do…</option>
            {ACTIONS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
          <Button size="sm" onClick={onClear}>Clear selection</Button>
        </div>
      )}
      {ask && (
        <Modal title={`${ask.label}: ${plural(count, 'task')}`} onClose={() => setAsk(null)}>
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (ready) send(); }}>
            {ask.ask === 'person' && (
              <Labeled label="Person">
                <select className={fieldClass} value={value} required onChange={(e) => setValue(e.target.value)}>
                  <option value="">Choose a person</option>
                  {people.filter((p) => p.status !== 'deactivated').map((p) => <option key={p.id} value={p.id}>{p.name}{p.role === 'guest' && ' (guest)'}</option>)}
                </select>
              </Labeled>
            )}
            {ask.ask === 'date' && <Labeled label="Deadline (IST). Leave it empty for no deadline"><input type="datetime-local" className={fieldClass} value={value} onChange={(e) => setValue(e.target.value)} /></Labeled>}
            {ask.ask === 'days' && <Labeled label="Days. A minus moves it earlier, like -2"><input type="number" className={fieldClass} value={value} required onChange={(e) => setValue(e.target.value)} /></Labeled>}
            {ask.ask === 'tags' && <Labeled label="Tags (comma separated)"><input className={fieldClass} value={value} required onChange={(e) => setValue(e.target.value)} /></Labeled>}
            {ask.ask === 'project' && (
              <Labeled label="Project">
                <select className={fieldClass} value={value} onChange={(e) => setValue(e.target.value)}>
                  <option value="">No project</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Labeled>
            )}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setAsk(null)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={!ready}>{ask.label}</Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
