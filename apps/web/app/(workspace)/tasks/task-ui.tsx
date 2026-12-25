'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Avatar, Button } from '@/components/ui';
import { AskAdmin } from '@/components/crm/AskAdmin';
import { cn } from '@/components/ui/cn';
import { useOnce } from '@/lib/use-once';
import {
  activePeople,
  api,
  ApiError,
  fromIstInput,
  personById,
  PRIORITY_LABEL,
  type Person,
  type Project,
  type TaskDetail,
  type TaskPriority,
} from '@/lib/tasks';

/** Screen states from the PRD: no access, limit reached, error, first use, no results. */
export function StateBox({
  title,
  children,
  tone = 'default',
  action,
}: {
  title: string;
  children?: ReactNode;
  tone?: 'default' | 'danger';
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex flex-col items-center gap-2 rounded-lg border px-6 py-10 text-center',
        tone === 'danger' ? 'border-danger-line bg-danger-faint' : 'border-line bg-surface',
      )}
    >
      <p className={cn('text-md font-semibold', tone === 'danger' && 'text-danger-strong')}>{title}</p>
      {children && <div className="max-w-md text-base text-ink-500">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Turns an API failure into the right PRD state (no access, limit reached or error). */
export function ErrorState({ error, onRetry, what }: { error: unknown; onRetry: () => void; what: string }) {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 403) {
    return (
      <StateBox title="You don't have access">
        Ask <AskAdmin /> if you need to see {what}.
      </StateBox>
    );
  }
  if (status === 402 || status === 429) {
    return (
      <StateBox title="Limit reached">
        Your plan&apos;s limit has been reached. An admin can upgrade the plan in Settings → Billing.
      </StateBox>
    );
  }
  if (status === 404) {
    return <StateBox title="Not found">This may have been deleted, or you may not have access to it.</StateBox>;
  }
  return (
    <StateBox
      tone="danger"
      title={`We couldn't load the ${what}`}
      action={<Button onClick={onRetry}>Try again</Button>}
    >
      {error instanceof Error ? error.message : 'Something went wrong.'}
    </StateBox>
  );
}

export function PersonAvatar({ person, size = 'sm' }: { person?: Person; size?: 'sm' | 'md' }) {
  return (
    <Avatar
      size={size}
      initials={person?.initials ?? '?'}
      tone={person ? 'info' : 'neutral'}
      label={person?.name ?? 'Unknown person'}
    />
  );
}

/** Tick several colleagues (participants or observers). */
export function PeoplePicker({
  label,
  people,
  value,
  onChange,
  exclude = [],
}: {
  label: string;
  people: Person[];
  value: string[];
  onChange: (ids: string[]) => void;
  exclude?: string[];
}) {
  const options = activePeople(people).filter((p) => !exclude.includes(p.id));
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm font-medium text-ink-700">{label}</legend>
      {options.length === 0 ? (
        <p className="text-sm text-ink-500">No one else in the company yet. Invite colleagues to add them.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.map((p) => {
            const on = value.includes(p.id);
            return (
              <label
                key={p.id}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-2 rounded-full border px-2 py-1 text-sm',
                  on ? 'border-primary bg-surface-subtle' : 'border-line bg-surface',
                )}
              >
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={on}
                  onChange={() => onChange(on ? value.filter((id) => id !== p.id) : [...value, p.id])}
                />
                {p.name}
              </label>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

const fieldClass =
  'h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

/** Full "New task" form (TSK-01) in a dialog. */
export function NewTaskDialog({
  open,
  onClose,
  onCreated,
  people,
  me,
  projects,
  defaults,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (task: TaskDetail) => void;
  people: Person[];
  me: string;
  projects: Project[];
  defaults?: {
    project_id?: string;
    stage_id?: string;
    parent_task_id?: string;
    title?: string;
    responsible_id?: string;
    /** Link the task to a CRM record (TSK-01). */
    related_type?: string;
    related_id?: string;
  };
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [responsible, setResponsible] = useState(me);
  const [helpers, setHelpers] = useState<string[]>([]);
  const [watchers, setWatchers] = useState<string[]>([]);
  const [deadline, setDeadline] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [projectId, setProjectId] = useState('');
  const [tags, setTags] = useState('');
  const [checklist, setChecklist] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
    } else if (!open && d.open) {
      d.close();
    }
    // Leaving the page only hides it (Next.js keeps it mounted): an open modal dialog would block the next page.
    return () => d.close();
  }, [open]);

  // Reset the form each time it opens.
  const [openedFor, setOpenedFor] = useState<unknown>(null);
  if (open && openedFor !== defaults) {
    setOpenedFor(defaults);
    setTitle(defaults?.title ?? '');
    setDescription('');
    setResponsible(defaults?.responsible_id ?? me);
    setHelpers([]);
    setWatchers([]);
    setDeadline('');
    setPriority('normal');
    setProjectId(defaults?.project_id ?? '');
    setTags('');
    setChecklist('');
    setError('');
  }

  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Give the task a title.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const task = await api<TaskDetail>('/tasks', {
        method: 'POST',
        body: {
          title,
          description: description || null,
          responsible_id: responsible,
          helper_ids: helpers,
          watcher_ids: watchers,
          deadline: fromIstInput(deadline),
          priority,
          project_id: projectId || null,
          stage_id: projectId && projectId === defaults?.project_id ? defaults?.stage_id : undefined,
          parent_task_id: defaults?.parent_task_id,
          related_type: defaults?.related_type,
          related_id: defaults?.related_id,
          tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
          checklist: checklist.split('\n').map((c) => c.trim()).filter(Boolean),
        },
      });
      onCreated(task);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the task');
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onClose={() => {
        if (!dialogRef.current?.open) onClose();
      }}
      aria-labelledby="new-task-title"
      className="m-auto w-full max-w-xl rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-ink/40"
    >
      <form onSubmit={(e) => { e.preventDefault(); void once(async () => submit(e)); }} className="flex max-h-[85vh] flex-col">
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 id="new-task-title" className="text-lg font-semibold">
            {defaults?.parent_task_id ? 'New subtask' : 'New task'}
          </h2>
          <Button type="button" size="sm" onClick={onClose}>
            Cancel
          </Button>
        </div>
        <div className="flex flex-col gap-4 overflow-y-auto px-5 py-4">
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Title</span>
            <input autoFocus className={fieldClass} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} required />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Description</span>
            <textarea
              className="min-h-20 w-full rounded-md border border-line bg-surface px-3 py-2 text-base focus-visible:outline-none focus-visible:ring"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">Responsible</span>
              <select className={fieldClass} value={responsible} onChange={(e) => setResponsible(e.target.value)}>
                {activePeople(people).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id === me ? `${p.name} (me)` : p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">Deadline (IST)</span>
              <input type="datetime-local" className={fieldClass} value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">Priority</span>
              <select className={fieldClass} value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
                {(Object.keys(PRIORITY_LABEL) as TaskPriority[]).map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_LABEL[p]}
                  </option>
                ))}
              </select>
            </label>
            {!defaults?.parent_task_id && (
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium text-ink-700">Project</span>
                <select className={fieldClass} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                  <option value="">No project</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <PeoplePicker label="Participants (helpers)" people={people} value={helpers} onChange={setHelpers} exclude={[responsible]} />
          <PeoplePicker label="Observers" people={people} value={watchers} onChange={setWatchers} exclude={[responsible]} />
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Tags (comma separated)</span>
            <input className={fieldClass} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Design, Store" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Checklist (one item per line)</span>
            <textarea
              className="min-h-16 w-full rounded-md border border-line bg-surface px-3 py-2 text-base focus-visible:outline-none focus-visible:ring"
              value={checklist}
              onChange={(e) => setChecklist(e.target.value)}
            />
          </label>
          <p className="text-sm text-ink-500">File attachments are coming soon.</p>
          {error && (
            <p role="alert" className="text-sm text-danger-text">
              {error}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Creating…' : 'Create task'}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

export { personById };
