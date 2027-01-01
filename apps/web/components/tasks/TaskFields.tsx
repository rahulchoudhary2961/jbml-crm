'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, Flame, Paperclip, X } from 'lucide-react';
import { CustomFieldInputs } from '@/components/crm/CustomFieldInputs';
import { Button, fieldBase, fieldClass, Labeled } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { fileSize } from '@/lib/activities';
import { daysBetween, endAfter, MAX_TASK_FILES, nextKey, sortTaskFiles, type TaskDraft } from '@/lib/task-form';
import { useGuest } from '@/lib/session';
import { activePeople, peopleIn, personById, PRIORITY_LABEL, REMIND_LABEL, type Flow, type Person, type Project, type RemindWho, type TaskPriority } from '@/lib/tasks';
import { ChecklistForm } from './ChecklistForm';
import { PeoplePicker } from './PeoplePicker';
import { RecordLink } from './RecordLink';

export const areaClass = 'w-full rounded-md border border-line bg-surface px-3 py-2 text-base focus-visible:outline-none focus-visible:ring disabled:bg-surface-subtle';
const BEFORE = [[15, '15 minutes before'], [60, '1 hour before'], [180, '3 hours before'], [1440, '1 day before'], [2880, '2 days before'], [10080, '1 week before']] as const;
const PRESETS = [['today', 'Today'], ['tomorrow', 'Tomorrow'], ['this_week', 'Late this week'], ['in_a_week', 'In a week'], ['this_month', 'Late this month']] as const;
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
  draft: d, onChange, mode, people: everyone, me, projects, flows, subtask, files, onFiles, templateDeadline, presets, short, admin, forNew,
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
  /** The quick choices for a deadline, as datetime-local text. */
  presets?: Record<string, string>;
  /** Only the essentials (25441190): the rest waits behind "Detailed form". */
  short?: boolean;
  /** May set a task for one person on behalf of another. */
  admin?: boolean;
  /** A template for new employees: each of them is the assignee. */
  forNew?: boolean;
}) {
  const set = (p: Partial<TaskDraft>) => onChange({ ...d, ...p });
  const [fileNotes, setFileNotes] = useState<string[]>([]);
  // Guests can only be chosen for a task of their project, and a guest's own tasks are always in one.
  const people = peopleIn(everyone, d.project_id);
  const guest = useGuest();
  const chosen = activePeople(people);
  // A guest in several projects has nobody to choose from until the project is chosen, but can always be the one who does it.
  const self = personById(everyone, me);
  const active = self && !chosen.some((p) => p.id === me) ? [self, ...chosen] : chosen;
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
        {!flow && !forNew && (
          <Labeled label="Responsible">
            <select className={fieldClass} disabled={mode === 'task' && !!d.created_by && d.created_by !== me && !admin} value={d.responsible_id} onChange={(e) => set({ responsible_id: e.target.value })}>
              {mode === 'template' && <option value="">Whoever uses the template</option>}
              {d.responsible_id && !active.some((p) => p.id === d.responsible_id) && <option value={d.responsible_id}>{personById(everyone, d.responsible_id)?.role === 'guest' ? `${personById(everyone, d.responsible_id)!.name} (not in this project)` : 'Someone who has left'}</option>}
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
            {presets && (
              <span role="group" aria-label="Quick deadlines" className="flex flex-wrap gap-1">
                {PRESETS.map(([k, label]) => <button key={k} type="button" aria-pressed={d.deadline === presets[k]} className={cn('rounded-full border px-2 py-1 text-sm', d.deadline === presets[k] ? 'border-primary bg-surface-subtle' : 'border-line hover:bg-surface-subtle')} onClick={() => set({ deadline: presets[k] })}>{label}</button>)}
              </span>
            )}
            {!d.deadline && templateDeadline && <span className="text-sm text-ink-500">{templateDeadline}</span>}
          </div>
        )}
        {short ? (
          <label className="inline-flex items-center gap-2 self-center text-base"><input type="checkbox" className="h-4 w-4" checked={d.priority === 'high'} onChange={(e) => set({ priority: e.target.checked ? 'high' : 'normal' })} /><Flame size={14} aria-hidden className={d.priority === 'high' ? 'text-danger' : 'text-ink-400'} /> Important</label>
        ) : <Labeled label="Priority">
          <select className={fieldClass} value={d.priority} onChange={(e) => set({ priority: e.target.value as TaskPriority })}>
            {(Object.keys(PRIORITY_LABEL) as TaskPriority[]).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
          </select>
        </Labeled>}
        {!subtask && !flow && (
          <Labeled label="Project">
            <select className={fieldClass} required={guest} value={d.project_id} onChange={(e) => set({ project_id: e.target.value })}>
              <option value="">{guest ? 'Choose a project' : 'No project'}</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Labeled>
        )}
      </div>

      <ChecklistForm lists={d.lists} onChange={(lists) => set({ lists })} people={people} withFiles={mode === 'task'} />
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

      {!short && <>
      {!flow && (
        <Part title="Several assignees, another creator" set={[d.more_ids.length && `${d.more_ids.length + 1} assignees`, d.created_by && d.created_by !== me && 'another creator'].filter(Boolean).join(', ')}>
          {!subtask && !forNew && <PeoplePicker label="More assignees: each gets a task of their own, linked with the others" people={people} value={d.more_ids} onChange={(more_ids) => set({ more_ids, ...(admin ? {} : { created_by: '' }) })} exclude={[d.responsible_id]} />}
          <Labeled label="Creator">
            <select className={fieldClass} value={d.created_by || me} onChange={(e) => set(e.target.value === me || admin ? { created_by: e.target.value === me ? '' : e.target.value } : { created_by: e.target.value, responsible_id: me, more_ids: [] })}>
              {active.map((p) => <option key={p.id} value={p.id}>{p.id === me ? `${p.name} (me)` : p.name}</option>)}
            </select>
          </Labeled>
          {mode === 'template' ? <p className="text-sm text-ink-500">The creator counts for tasks that make themselves. Whoever creates a task from the template by hand is its creator.</p> : !admin && <p className="text-sm text-ink-500">With another creator the task is yours to do: only an admin sets a task for someone on another person’s behalf.</p>}
        </Part>
      )}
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
              <Labeled label="Or how many days it takes"><input type="number" min={1} max={3650} className={fieldClass} disabled={!d.plan_start} title={d.plan_start ? undefined : 'Choose the start first'} value={daysBetween(d.plan_start, d.plan_end)} onChange={(e) => set({ plan_end: endAfter(d.plan_start, Number(e.target.value)) })} /></Labeled>
            </>
          )}
          <Labeled label="Story points (Scrum)">
            <input type="number" min={0} max={1000} className={fieldClass} value={d.story_points} onChange={(e) => set({ story_points: e.target.value })} />
          </Labeled>
        </div>
        <Tick checked={d.is_milestone} onChange={(is_milestone) => set({ is_milestone })}>A milestone on the Gantt chart</Tick>
      </Part>
      <Reminders draft={d} set={set} template={mode === 'template'} />
      <Part title={guest ? 'Tags' : 'Tags and linked record'} set={[d.tags && 'tags', d.related && 'linked record'].filter(Boolean).join(', ')}>
        <Labeled label="Tags (comma separated)">
          <input className={fieldClass} value={d.tags} onChange={(e) => set({ tags: e.target.value })} placeholder="Design, Store" />
        </Labeled>
        {!guest && <div className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">Lead, deal, contact or company</span>
          <RecordLink value={d.related} onChange={(related) => set({ related })} />
        </div>}
      </Part>
      </>}
    </>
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

function Reminders({ draft: d, set, template }: { draft: TaskDraft; set: (p: Partial<TaskDraft>) => void; template?: boolean }) {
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
            {!template && <option value="at">At a date and time</option>}
          </select>
          {r.before_minutes === null && <input type="datetime-local" required aria-label={`Date and time of reminder ${i + 1} (IST)`} className={fieldBase} value={r.remind_at} onChange={(e) => patch(r.key, { remind_at: e.target.value })} />}
          <select aria-label={`How reminder ${i + 1} comes`} className={cn(fieldBase, 'px-2')} value={r.channel} onChange={(e) => patch(r.key, { channel: e.target.value as 'app' | 'email' })}>
            <option value="app">In the app</option>
            <option value="email">By email</option>
          </select>
          <button type="button" aria-label={`Remove reminder ${i + 1}`} className={REMOVE} onClick={() => set({ reminders: d.reminders.filter((x) => x.key !== r.key) })}><X size={14} aria-hidden /></button>
        </div>
      ))}
      <Button size="sm" className="self-start" onClick={() => set({ reminders: [...d.reminders, { key: nextKey(), recipient: 'responsible', channel: 'app', before_minutes: 1440, remind_at: '' }] })}>+ Reminder</Button>
    </Part>
  );
}
export { BEFORE as REMIND_BEFORE };
