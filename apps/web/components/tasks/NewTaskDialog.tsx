'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button, fieldClass, Labeled, Modal } from '@/components/ui';
import { draftOfTemplate, emptyDraft, finishTask, taskBody, type TaskDraft } from '@/lib/task-form';
import { api, toIstInput, type Flow, type Person, type Project, type TaskDetail, type TaskTemplate } from '@/lib/tasks';
import { useAccess } from '@/lib/access';
import { useOnce } from '@/lib/use-once';
import { TaskFields } from './TaskFields';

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
  const [start] = useState(() => defaults?.draft ?? emptyDraft({
    title: defaults?.title ?? '', responsible_id: defaults?.responsible_id ?? '', project_id: defaults?.project_id ?? '', deadline: defaults?.deadline ?? '', flow_id: defaults?.flow_id ?? '',
    related: defaults?.related_type && defaults.related_id ? { type: defaults.related_type, id: defaults.related_id, name: defaults.related_name ?? 'this record' } : null,
  }));
  const [draft, setDraft] = useState(start);
  const [files, setFiles] = useState<File[]>([]);
  const [flows, setFlows] = useState<Flow[]>([]);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [template, setTemplate] = useState<TaskTemplate | null>(null);
  const [usual, setUsual] = useState('');
  const [presets, setPresets] = useState<Record<string, string> | undefined>();
  // A copy or a flow's task opens in full, so nothing it holds is hidden.
  const [short, setShort] = useState(!defaults?.draft && !defaults?.flow_id && !defaults?.related_id);
  const access = useAccess();
  const [error, setError] = useState('');
  const [left, setLeft] = useState<{ task: TaskDetail; problems: string[] } | null>(null);
  const [busy, once] = useOnce();

  useEffect(() => {
    // Each is an extra: the form works without it.
    api<{ deadline: string | null; presets: Record<string, string> }>('/tasks/defaults').then((d) => {
      setPresets(Object.fromEntries(Object.entries(d.presets).map(([k, v]) => [k, toIstInput(v)])));
      if (!defaults?.draft && !defaults?.deadline) {
        const v = toIstInput(d.deadline);
        setUsual(v);
        setDraft((cur) => (cur.deadline || cur.flow_id ? cur : { ...cur, deadline: v }));
      }
    }).catch(() => {});
    if (sub) return;
    api<{ flows: Flow[] }>('/task-flows').then((d) => setFlows(d.flows.filter((f) => f.active))).catch(() => {});
    if (!defaults?.draft) api<{ templates: TaskTemplate[] }>('/task-templates').then((d) => setTemplates(d.templates)).catch(() => {});
  }, [defaults, sub]);

  const pick = (id: string) => {
    const t = templates.find((x) => x.id === id) ?? null;
    setTemplate(t);
    if (!t) return setDraft({ ...start, deadline: start.deadline || usual });
    setShort(false);
    const d = draftOfTemplate(t.title, t.data);
    // What the place this form was opened from says stays: its project and its record.
    setDraft({ ...d, responsible_id: d.responsible_id || start.responsible_id, project_id: start.project_id || d.project_id, related: start.related ?? d.related });
  };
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
    try {
      const task = await api<TaskDetail>(template ? `/task-templates/${template.id}/tasks` : '/tasks', { method: 'POST', body });
      const problems = await finishTask(task, files, draft.reminders, draft.lists);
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
          presets={presets} short={short} admin={!!access && access.role !== 'member'}
          templateDeadline={days !== undefined ? `Left empty, it is ${days} working day${days === 1 ? '' : 's'} from now, as in the template.` : undefined}
        />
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
