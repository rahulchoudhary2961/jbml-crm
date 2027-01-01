'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Button, confirmAction, fieldClass, Labeled, Modal } from '@/components/ui';
import { draftOfTemplate, emptyDraft, finishTask, taskBody, type TaskDraft } from '@/lib/task-form';
import { api, toIstInput, type Flow, type Person, type Project, type Repeat, type TaskDetail, type TaskTemplate, type TemplateFile } from '@/lib/tasks';
import { useAccess } from '@/lib/access';
import { useGuest } from '@/lib/session';
import { useOnce } from '@/lib/use-once';
import { newRepeat, RepeatFields } from './RepeatFields';
import { TaskFields, Tick } from './TaskFields';

export interface TaskDefaults {
  project_id?: string;
  stage_id?: string;
  parent_task_id?: string;
  sprint_id?: string;
  title?: string;
  responsible_id?: string;
  deadline?: string;
  /** Link the task to a CRM record (TSK-01). */
  related_type?: string;
  related_id?: string;
  related_name?: string;
  flow_id?: string;
  /** Opens filled in from this template. */
  template_id?: string;
  /** Everything at once, for a copy of a task. */
  draft?: TaskDraft;
}
interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (task: TaskDetail) => void;
  people: Person[];
  me: string;
  projects: Project[];
  defaults?: TaskDefaults;
}

/** The full "New task" form (TSK-01) in a dialog. */
export function NewTaskDialog({ open, ...props }: Props) {
  // Mounted only while it is open, so each time starts with an empty form.
  return open ? <Dialog {...props} /> : null;
}

function Dialog({ onClose, onCreated, people, me, projects, defaults }: Omit<Props, 'open'>) {
  const sub = !!defaults?.parent_task_id;
  const guestStart = useGuest() && projects.length === 1 ? projects[0].id : '';
  const [start] = useState(() => defaults?.draft ?? emptyDraft({
    title: defaults?.title ?? '', responsible_id: defaults?.responsible_id ?? '', project_id: defaults?.project_id ?? guestStart, deadline: defaults?.deadline ?? '', flow_id: defaults?.flow_id ?? '',
    related: defaults?.related_type && defaults.related_id ? { type: defaults.related_type, id: defaults.related_id, name: defaults.related_name ?? 'this record' } : null,
  }));
  const [draft, setDraft] = useState(start);
  const [files, setFiles] = useState<File[]>([]);
  const [flows, setFlows] = useState<Flow[]>([]);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [template, setTemplate] = useState<TaskTemplate | null>(null);
  const [kept, setKept] = useState<TemplateFile[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [repeat, setRepeat] = useState<Repeat | null>(null);
  const [mayRepeat, setMayRepeat] = useState(false);
  const [workday, setWorkday] = useState<string>();
  const [usual, setUsual] = useState('');
  const [presets, setPresets] = useState<Record<string, string> | undefined>();
  // A copy or a flow's task opens in full, so nothing it holds is hidden.
  const [short, setShort] = useState(!defaults?.draft && !defaults?.flow_id && !defaults?.related_id && !defaults?.template_id);
  const access = useAccess();
  const guest = useGuest();
  const [error, setError] = useState('');
  const [left, setLeft] = useState<{ task: TaskDetail; problems: string[] } | null>(null);
  const [busy, once] = useOnce();

  useEffect(() => {
    // Each is an extra: the form works without it.
    api<{ deadline: string | null; presets: Record<string, string>; workday_start: string }>('/tasks/defaults').then((d) => {
      setWorkday(d.workday_start);
      setPresets(Object.fromEntries(Object.entries(d.presets).map(([k, v]) => [k, toIstInput(v)])));
      if (!defaults?.draft && !defaults?.deadline && !defaults?.template_id) {
        const v = toIstInput(d.deadline);
        setUsual(v);
        setDraft((cur) => (cur.deadline || cur.flow_id ? cur : { ...cur, deadline: v }));
      }
    }).catch(() => {});
    // Flows and templates are the company's own; a guest has none.
    if (sub || guest) return;
    api<{ flows: Flow[] }>('/task-flows').then((d) => setFlows(d.flows.filter((f) => f.active))).catch(() => {});
    api<{ templates: TaskTemplate[]; can_create: boolean }>('/task-templates').then((d) => {
      setMayRepeat(d.can_create);
      if (defaults?.draft) return;
      setTemplates(d.templates);
      const t = d.templates.find((x) => x.id === defaults?.template_id);
      if (t) pick(t.id, d.templates);
      else if (defaults?.template_id) setError('That template is not there any more, or not open to you.');
    }).catch((e) => { if (defaults?.template_id) setError(e instanceof Error ? e.message : 'The template could not be loaded'); });
    // `pick` only sets state from its arguments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaults, sub, guest]);

  function pick(id: string, from = templates) {
    const t = from.find((x) => x.id === id) ?? null;
    setTemplate(t);
    setKept([]);
    setSkipped([]);
    if (t?.file_count) api<{ files: TemplateFile[] }>(`/task-templates/${t.id}`).then((x) => setKept(x.files)).catch(() => setError('The files of the template could not be listed. They still come with the task.'));
    if (!t) return setDraft({ ...start, deadline: start.deadline || usual });
    setShort(false);
    const d = draftOfTemplate(t.title, t.data);
    // What the place this form was opened from says stays: its project and its record.
    setDraft({ ...d, created_by: '', responsible_id: d.responsible_id || start.responsible_id, project_id: start.project_id || d.project_id, related: start.related ?? d.related });
  }
  const change = (d: TaskDraft) => {
    // The usual deadline makes way for the flow's own, and comes back without the flow.
    if (d.flow_id !== draft.flow_id) d = { ...d, deadline: d.flow_id ? (d.deadline === usual ? '' : d.deadline) : d.deadline || usual };
    setDraft(d);
  };

  const submit = async () => {
    setError('');
    if (!draft.title.trim()) return setError('Give the task a title.');
    const body: Record<string, unknown> = {
      ...taskBody({ ...draft, responsible_id: draft.responsible_id || me }),
      stage_id: draft.project_id && draft.project_id === defaults?.project_id && !draft.flow_id ? defaults?.stage_id : undefined,
      sprint_id: draft.project_id && draft.project_id === defaults?.project_id ? defaults?.sprint_id : undefined,
      parent_task_id: defaults?.parent_task_id,
    };
    // An empty deadline leaves the template's own days to count.
    if (template && !draft.deadline && template.data.deadline_days !== undefined) delete body.deadline;
    if (draft.flow_id && !draft.deadline) delete body.deadline;
    if (template) {
      Object.assign(body, { reminders: [], skip_files: skipped });
      const n = templates.filter((t) => t.parent_id === template.id).length;
      if (n) body.with_subtasks = await confirmAction(`Create the subtasks too? This template has ${n} subtask template${n === 1 ? '' : 's'}.`, { confirmLabel: 'Create with subtasks', cancelLabel: 'Only this task' });
    }
    try {
      const task = await api<TaskDetail>(template ? `/task-templates/${template.id}/tasks` : '/tasks', { method: 'POST', body });
      const problems = await finishTask(task, files, draft.reminders, draft.lists);
      if (repeat) await api('/task-templates', { method: 'POST', body: { from_task_id: task.id, repeat } }).catch((e) => problems.push(`Recurring task: ${e instanceof Error ? e.message : 'it could not be set up'}`));
      onCreated(task);
      if (problems.length) setLeft({ task, problems });
      else onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the task');
    }
  };

  if (left) {
    return (
      <Modal title="The task was created" onClose={onClose}>
        <p role="alert" className="text-base text-danger-text">Something with it did not go in:</p>
        <ul className="list-disc pl-5 text-base text-ink-700">{left.problems.map((p) => <li key={p}>{p}</li>)}</ul>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Close</Button>
          <Link href={`/tasks/${left.task.id}`} className="inline-flex h-9 items-center rounded-md bg-ink px-3 text-base font-medium text-white">Open the task</Link>
        </div>
      </Modal>
    );
  }
  const days = template?.data.deadline_days as number | undefined;
  const subs = (template?.data.subtasks as unknown[] | undefined)?.length ?? 0;
  return (
    <Modal title={sub ? 'New subtask' : 'New task'} onClose={onClose} wide>
      <form className="flex flex-col gap-3" onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }} onSubmit={(e) => { e.preventDefault(); void once(submit); }}>
        {!sub && templates.length > 0 && (
          <Labeled label="Start from a template">
            <select className={fieldClass} value={template?.id ?? ''} onChange={(e) => pick(e.target.value)}>
              <option value="">No template</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          </Labeled>
        )}
        {subs > 0 && <p className="text-sm text-ink-500">The template adds {subs} subtask{subs === 1 ? '' : 's'}.</p>}
        <TaskFields
          key={template?.id ?? 'none'}
          draft={{ ...draft, responsible_id: draft.responsible_id || me }} onChange={change} mode="task" people={people} me={me} projects={projects} flows={flows} subtask={sub} files={files} onFiles={setFiles}
          presets={presets} short={short} admin={!!access && access.role !== 'member' && !guest}
          templateDeadline={days !== undefined ? `Left empty, it is ${days} working day${days === 1 ? '' : 's'} from now, as in the template.` : undefined}
        />
        {kept.filter((f) => !skipped.includes(f.id)).map((f) => (
          <span key={f.id} className="flex items-center gap-2 text-base">
            <span className="min-w-0 truncate">{f.name}</span><span className="text-sm text-ink-500">from the template</span>
            <button type="button" aria-label={`Leave out ${f.name}`} className="inline-flex h-7 w-7 items-center justify-center rounded text-ink-500 hover:bg-surface-muted" onClick={() => setSkipped([...skipped, f.id])}><X size={14} aria-hidden /></button>
          </span>
        ))}
        {!short && !sub && mayRepeat && !draft.flow_id && (
          <>
            <Tick checked={!!repeat} onChange={(on) => setRepeat(on ? newRepeat(workday) : null)} hint="This task is the first of the series. The next ones come by themselves from a template.">Recurring task</Tick>
            {repeat && <RepeatFields value={repeat} onChange={setRepeat} />}
          </>
        )}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="sticky -bottom-4 -mb-4 flex justify-end gap-2 border-t border-line bg-surface py-3">
          {short && <Button variant="ghost" className="mr-auto" onClick={() => setShort(false)}>Detailed form</Button>}
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} title="Ctrl + Enter">{draft.more_ids.length ? `Create ${draft.more_ids.length + 1} tasks` : 'Create task'}</Button>
        </div>
      </form>
    </Modal>
  );
}
