'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, Paperclip, X } from 'lucide-react';
import { CustomFieldInputs } from '@/components/crm/CustomFieldInputs';
import { Button, fieldBase, fieldClass, Labeled } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { fileSize } from '@/lib/activities';
import { MAX_TASK_FILES, nextKey, sortTaskFiles, type TaskDraft } from '@/lib/task-form';
import { activePeople, PRIORITY_LABEL, REMIND_LABEL, type Flow, type Person, type Project, type RemindWho, type TaskPriority } from '@/lib/tasks';
import { PeoplePicker } from './PeoplePicker';
import { RecordLink } from './RecordLink';

export const areaClass = 'w-full rounded-md border border-line bg-surface px-3 py-2 text-base focus-visible:outline-none focus-visible:ring disabled:bg-surface-subtle';
const BEFORE = [[15, '15 minutes before'], [60, '1 hour before'], [180, '3 hours before'], [1440, '1 day before'], [2880, '2 days before'], [10080, '1 week before']] as const;
const REMOVE = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-ink-500 hover:bg-surface-muted hover:text-ink';

/** A part of the form that stays folded until it is needed; it says so when something in it is set. */
function Part({ title, set, children }: { title: string; set: string; children: ReactNode }) {
  // Open from the start when it holds something, so a copied task or a template hides nothing.
  const [open, setOpen] = useState(!!set);
  return (
    <section className="rounded-lg border border-line">
      <h3>
        <button type="button" aria-expanded={open} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-base font-medium" onClick={() => setOpen(!open)}>
          <span>
            {title}
            {set && !open && <span className="font-normal text-ink-500"> · {set}</span>}
          </span>
          {open ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
        </button>
      </h3>
      {open && <div className="flex flex-col gap-3 border-t border-line p-3">{children}</div>}
    </section>
  );
}
export function Tick({ checked, onChange, children, hint, disabled }: { checked: boolean; onChange: (on: boolean) => void; children: ReactNode; hint?: string; disabled?: boolean }) {
  return (
    <label className={cn('flex items-start gap-2 text-base', disabled && 'text-ink-500')}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {children}
        {hint && <span className="block text-sm text-ink-500">{hint}</span>}
      </span>
    </label>
  );
}

/** The fields of a new task (TSK-01) and of a template (TSK-07). A template has days to its deadline and subtasks; a task has dates, files, reminders and flows. */
export function TaskFields({
  draft: d, onChange, mode, people, me, projects, flows, subtask, files, onFiles, templateDeadline,
}: {
  draft: TaskDraft;
  onChange: (d: TaskDraft) => void;
  mode: 'task' | 'template';
  people: Person[];
  me: string;
  projects: Project[];
  flows?: Flow[];
  subtask?: boolean;
  files?: File[];
  onFiles?: (f: File[]) => void;
  /** Said under an empty deadline when the template works it out. */
  templateDeadline?: string;
}) {
  const set = (p: Partial<TaskDraft>) => onChange({ ...d, ...p });
  const [fileNotes, setFileNotes] = useState<string[]>([]);
  const active = activePeople(people);
  const flow = flows?.find((f) => f.id === d.flow_id);
  const control = [d.needs_approval && 'approval', d.require_result && 'summary', !d.allow_deadline_change && 'fixed deadline', d.skip_weekends && 'skips days off', d.auto_complete && 'closes with subtasks'].filter(Boolean).join(', ');
  const planning = [d.track_time && 'time tracking', (d.estimate_hours || d.estimate_minutes) && 'planned time', (d.plan_start || d.plan_end) && 'dates', d.is_milestone && 'milestone', d.story_points && `${d.story_points} points`].filter(Boolean).join(', ');
  return (
    <>
      <Labeled label="Title">
        <input autoFocus className={fieldClass} value={d.title} onChange={(e) => set({ title: e.target.value })} maxLength={500} required />
      </Labeled>
      <Labeled label="Description">
        <textarea className={cn(areaClass, 'min-h-20')} value={d.description} onChange={(e) => set({ description: e.target.value })} />
      </Labeled>
      {mode === 'task' && !subtask && !!flows?.length && (
        <Labeled label="Send to a flow">
          <select className={fieldClass} value={d.flow_id} onChange={(e) => set({ flow_id: e.target.value })}>
            <option value="">No flow: I choose who does it</option>
            {flows.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </Labeled>
      )}
      {flow && <p className="text-sm text-ink-500">The flow chooses the responsible person{flow.project_name ? ` and puts the task in “${flow.project_name}”` : ''}. Without a deadline of yours it is due in {flow.planned_days} working day{flow.planned_days === 1 ? '' : 's'}.</p>}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {!flow && (
          <Labeled label="Responsible">
            <select className={fieldClass} value={d.responsible_id} onChange={(e) => set({ responsible_id: e.target.value })}>
              {mode === 'template' && <option value="">Whoever uses the template</option>}
              {d.responsible_id && !active.some((p) => p.id === d.responsible_id) && <option value={d.responsible_id}>Someone who has left</option>}
              {active.map((p) => <option key={p.id} value={p.id}>{p.id === me ? `${p.name} (me)` : p.name}</option>)}
            </select>
          </Labeled>
        )}
        {mode === 'template' ? (
          <Labeled label="Deadline: working days after it is made">
            <input type="number" min={0} max={365} className={fieldClass} value={d.deadline_days} onChange={(e) => set({ deadline_days: e.target.value })} placeholder="No deadline" />
          </Labeled>
        ) : (
          <div className="flex flex-col gap-1">
            <Labeled label="Deadline (IST)">
              <input type="datetime-local" className={fieldClass} value={d.deadline} onChange={(e) => set({ deadline: e.target.value })} />
            </Labeled>
            {!d.deadline && templateDeadline && <span className="text-sm text-ink-500">{templateDeadline}</span>}
          </div>
        )}
        <Labeled label="Priority">
          <select className={fieldClass} value={d.priority} onChange={(e) => set({ priority: e.target.value as TaskPriority })}>
            {(Object.keys(PRIORITY_LABEL) as TaskPriority[]).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
          </select>
        </Labeled>
        {!subtask && !flow && (
          <Labeled label="Project">
            <select className={fieldClass} value={d.project_id} onChange={(e) => set({ project_id: e.target.value })}>
              <option value="">No project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Labeled>
        )}
      </div>

      <Checklists draft={d} set={set} />
      {mode === 'template' && <Subtasks draft={d} set={set} people={active} />}
      {files && onFiles && (
        <div
          className="flex flex-col gap-2 rounded-md border border-dashed border-line-strong p-3"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const r = sortTaskFiles([...e.dataTransfer.files], files.length);
            setFileNotes(r.problems);
            onFiles([...files, ...r.good]);
          }}
        >
          <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-base font-medium focus-within:ring">
            <Paperclip size={14} aria-hidden /> Attach files
            <input
              type="file" multiple className="sr-only"
              onChange={(e) => {
                const r = sortTaskFiles([...(e.target.files ?? [])], files.length);
                setFileNotes(r.problems);
                onFiles([...files, ...r.good]);
                e.target.value = '';
              }}
            />
          </label>
          <span className="text-sm text-ink-500">Or drop them here. Up to {MAX_TASK_FILES} files, 5 MB each.</span>
          {files.map((f, i) => (
            <span key={`${f.name}-${i}`} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 truncate">{f.name}</span>
              <span className="text-xs text-ink-500">{fileSize(f.size)}</span>
              <button type="button" aria-label={`Remove ${f.name}`} className={REMOVE} onClick={() => onFiles(files.filter((x) => x !== f))}><X size={14} aria-hidden /></button>
            </span>
          ))}
          {fileNotes.map((n) => <p key={n} role="alert" className="text-sm text-danger-text">{n}</p>)}
        </div>
      )}
      <CustomFieldInputs entity="task" values={d.custom} onChange={(custom) => set({ custom })} />

      <Part title="Participants and observers" set={[d.helper_ids.length && `${d.helper_ids.length} helping`, d.watcher_ids.length && `${d.watcher_ids.length} watching`].filter(Boolean).join(', ')}>
        <PeoplePicker label="Participants (helpers)" people={people} value={d.helper_ids} onChange={(helper_ids) => set({ helper_ids })} exclude={[d.responsible_id]} />
        <PeoplePicker label="Observers" people={people} value={d.watcher_ids} onChange={(watcher_ids) => set({ watcher_ids })} exclude={[d.responsible_id]} />
      </Part>
      <Part title="Control" set={control}>
        <Tick checked={d.needs_approval} onChange={(needs_approval) => set({ needs_approval })} hint="Completed work waits in review until you accept it or send it back.">Needs my approval</Tick>
        <Tick checked={d.require_result} onChange={(require_result) => set({ require_result })} hint="The task cannot be completed until someone writes what was done.">Needs a status summary</Tick>
        <Tick checked={d.auto_complete} onChange={(auto_complete) => set({ auto_complete })} hint="When the last subtask is done this task is done, and completing it completes them.">Complete together with its subtasks</Tick>
        <Tick checked={d.skip_weekends} onChange={(skip_weekends) => set({ skip_weekends })} hint="A deadline on a day off moves to the next working day.">Skip days off</Tick>
        <Tick checked={d.allow_deadline_change} onChange={(allow_deadline_change) => set({ allow_deadline_change })}>The responsible person may move the deadline</Tick>
        {d.allow_deadline_change && (
          <div className="ml-6 flex flex-col gap-3">
            <Tick checked={d.deadline_reason_required} onChange={(deadline_reason_required) => set({ deadline_reason_required })}>They must give a reason</Tick>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Labeled label="At most this many times">
                <input type="number" min={1} max={100} className={fieldClass} placeholder="No limit" value={d.deadline_max_changes} onChange={(e) => set({ deadline_max_changes: e.target.value })} />
              </Labeled>
              {mode === 'task' && (
                <Labeled label="Not later than (IST)">
                  <input type="datetime-local" className={fieldClass} value={d.deadline_max_date} onChange={(e) => set({ deadline_max_date: e.target.value })} />
                </Labeled>
              )}
            </div>
          </div>
        )}
      </Part>
      <Part title="Time and planning" set={planning}>
        <Tick checked={d.track_time} onChange={(track_time) => set({ track_time })}>Track time spent on this task</Tick>
        <div className="grid grid-cols-2 gap-3">
          <Labeled label="Planned hours">
            <input type="number" min={0} max={9999} className={fieldClass} value={d.estimate_hours} onChange={(e) => set({ estimate_hours: e.target.value })} />
          </Labeled>
          <Labeled label="and minutes">
            <input type="number" min={0} max={59} className={fieldClass} value={d.estimate_minutes} onChange={(e) => set({ estimate_minutes: e.target.value })} />
          </Labeled>
          {mode === 'task' && (
            <>
              <Labeled label="Planned start"><input type="date" className={fieldClass} value={d.plan_start} max={d.plan_end || undefined} onChange={(e) => set({ plan_start: e.target.value })} /></Labeled>
              <Labeled label="Planned end"><input type="date" className={fieldClass} value={d.plan_end} min={d.plan_start || undefined} onChange={(e) => set({ plan_end: e.target.value })} /></Labeled>
            </>
          )}
          <Labeled label="Story points (Scrum)">
            <input type="number" min={0} max={1000} className={fieldClass} value={d.story_points} onChange={(e) => set({ story_points: e.target.value })} />
          </Labeled>
        </div>
        <Tick checked={d.is_milestone} onChange={(is_milestone) => set({ is_milestone })}>A milestone on the Gantt chart</Tick>
      </Part>
      {mode === 'task' && <Reminders draft={d} set={set} />}
      <Part title="Tags and linked record" set={[d.tags && 'tags', d.related && 'linked record'].filter(Boolean).join(', ')}>
        <Labeled label="Tags (comma separated)">
          <input className={fieldClass} value={d.tags} onChange={(e) => set({ tags: e.target.value })} placeholder="Design, Store" />
        </Labeled>
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">Lead, deal, contact or company</span>
          <RecordLink value={d.related} onChange={(related) => set({ related })} />
        </div>
      </Part>
    </>
  );
}

function Checklists({ draft: d, set }: { draft: TaskDraft; set: (p: Partial<TaskDraft>) => void }) {
  const patch = (key: number, p: Partial<TaskDraft['lists'][number]>) => set({ lists: d.lists.map((l) => (l.key === key ? { ...l, ...p } : l)) });
  return (
    <div className="flex flex-col gap-2">
      {d.lists.map((l, i) => (
        <div key={l.key} className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <div className="flex items-center gap-2">
            <input aria-label={`Name of checklist ${i + 1}`} className={cn(fieldBase, 'min-w-0 flex-1')} value={l.name} maxLength={200} onChange={(e) => patch(l.key, { name: e.target.value })} />
            <button type="button" aria-label={`Remove the checklist ${l.name}`} className={REMOVE} onClick={() => set({ lists: d.lists.filter((x) => x.key !== l.key) })}><X size={14} aria-hidden /></button>
          </div>
          <textarea aria-label={`Items of ${l.name}, one per line`} className={cn(areaClass, 'min-h-20')} value={l.text} placeholder={'One item per line\n- a line with a dash goes under the item above\nImportant ones end with !'} onChange={(e) => patch(l.key, { text: e.target.value })} />
        </div>
      ))}
      <Button size="sm" className="self-start" onClick={() => set({ lists: [...d.lists, { key: nextKey(), name: d.lists.length ? `Checklist ${d.lists.length + 1}` : 'Checklist', text: '' }] })}>+ Checklist</Button>
    </div>
  );
}

function Subtasks({ draft: d, set, people }: { draft: TaskDraft; set: (p: Partial<TaskDraft>) => void; people: Person[] }) {
  const patch = (key: number, p: Partial<TaskDraft['subtasks'][number]>) => set({ subtasks: d.subtasks.map((s) => (s.key === key ? { ...s, ...p } : s)) });
  return (
    <div className="flex flex-col gap-2">
      {d.subtasks.length > 0 && <span className="text-sm font-medium text-ink-700">Subtasks</span>}
      {d.subtasks.map((s, i) => (
        <div key={s.key} className="flex items-center gap-2">
          <input aria-label={`Subtask ${i + 1}`} className={cn(fieldBase, 'min-w-0 flex-1')} value={s.title} maxLength={500} onChange={(e) => patch(s.key, { title: e.target.value })} />
          <select aria-label={`Who does subtask ${i + 1}`} className={cn(fieldBase, 'w-36 px-2')} value={s.responsible_id} onChange={(e) => patch(s.key, { responsible_id: e.target.value })}>
            <option value="">Who uses it</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button type="button" aria-label={`Remove subtask ${i + 1}`} className={REMOVE} onClick={() => set({ subtasks: d.subtasks.filter((x) => x.key !== s.key) })}><X size={14} aria-hidden /></button>
        </div>
      ))}
      <Button size="sm" className="self-start" onClick={() => set({ subtasks: [...d.subtasks, { key: nextKey(), title: '', responsible_id: '' }] })}>+ Subtask</Button>
    </div>
  );
}

function Reminders({ draft: d, set }: { draft: TaskDraft; set: (p: Partial<TaskDraft>) => void }) {
  const patch = (key: number, p: Partial<TaskDraft['reminders'][number]>) => set({ reminders: d.reminders.map((r) => (r.key === key ? { ...r, ...p } : r)) });
  return (
    <Part title="Reminders" set={d.reminders.length ? String(d.reminders.length) : ''}>
      {d.reminders.map((r, i) => (
        <div key={r.key} className="flex flex-wrap items-center gap-2">
          <select aria-label={`Who gets reminder ${i + 1}`} className={cn(fieldBase, 'px-2')} value={r.recipient} onChange={(e) => patch(r.key, { recipient: e.target.value as RemindWho })}>
            {(Object.keys(REMIND_LABEL) as RemindWho[]).map((k) => <option key={k} value={k}>{REMIND_LABEL[k]}</option>)}
          </select>
          <select aria-label={`When reminder ${i + 1} comes`} className={cn(fieldBase, 'px-2')} value={r.before_minutes ?? 'at'} onChange={(e) => patch(r.key, { before_minutes: e.target.value === 'at' ? null : Number(e.target.value) })}>
            {BEFORE.map(([m, t]) => <option key={m} value={m}>{t} the deadline</option>)}
            <option value="at">At a date and time</option>
          </select>
          {r.before_minutes === null && <input type="datetime-local" required aria-label={`Date and time of reminder ${i + 1} (IST)`} className={fieldBase} value={r.remind_at} onChange={(e) => patch(r.key, { remind_at: e.target.value })} />}
          <button type="button" aria-label={`Remove reminder ${i + 1}`} className={REMOVE} onClick={() => set({ reminders: d.reminders.filter((x) => x.key !== r.key) })}><X size={14} aria-hidden /></button>
        </div>
      ))}
      <Button size="sm" className="self-start" onClick={() => set({ reminders: [...d.reminders, { key: nextKey(), recipient: 'responsible', before_minutes: 1440, remind_at: '' }] })}>+ Reminder</Button>
      <p className="text-sm text-ink-500">Reminders come as a notification in the app.</p>
    </Part>
  );
}
export { BEFORE as REMIND_BEFORE };
