'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, StatusChip, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import {
  api,
  describeHistory,
  formatDate,
  formatDateTime,
  fromIstInput,
  personById,
  PRIORITY_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  timeAgo,
  toIstInput,
  type Person,
  type Project,
  type TaskDetail,
  type TaskPriority,
  type TaskStatus,
} from '@/lib/tasks';
import { ErrorState, NewTaskDialog, PeoplePicker, PersonAvatar } from '../task-ui';

const field = 'h-9 w-full rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
const panel = 'rounded-lg border border-line bg-surface p-4';

/** Task page (TSK-05): description, checklist, subtasks, comments with @mentions and full history. */
export function TaskPage({ id }: { id: string }) {
  const router = useRouter();
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => Date.now());
  const [editingTitle, setEditingTitle] = useState(false);
  const [title, setTitle] = useState('');
  const [editingDesc, setEditingDesc] = useState(false);
  const [description, setDescription] = useState('');
  const [newItem, setNewItem] = useState('');
  const [comment, setComment] = useState('');
  const [subtaskOpen, setSubtaskOpen] = useState(false);
  const [editingPeople, setEditingPeople] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const load = useCallback(async () => {
    try {
      setTask(await api<TaskDetail>(`/tasks/${id}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [id]);

  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    api<{ people: Person[]; me: string }>('/people')
      .then((d) => {
        setPeople(d.people);
        setMe(d.me);
      })
      .catch(() => {});
    api<{ projects: Project[] }>('/projects')
      .then((d) => setProjects(d.projects))
      .catch(() => {});
  }, [load]);

  /** Every change goes through the API, which records it in the task history. */
  const inFlight = useRef(false);
  const run = async (fn: () => Promise<TaskDetail | unknown>) => {
    // One change at a time: a double click must not post a comment twice.
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await fn();
      if (result && typeof result === 'object' && 'id' in result) setTask(result as TaskDetail);
      setNotice('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not save the change');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const update = (body: Record<string, unknown>) => run(() => api<TaskDetail>(`/tasks/${id}`, { method: 'PUT', body }));

  if (error) {
    return (
      <div className="mx-auto max-w-design">
        <ErrorState error={error} onRetry={() => void load()} what="task" />
      </div>
    );
  }
  if (!task) {
    return (
      <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
        Loading task…
      </div>
    );
  }

  const name = (uid: string | null | undefined) => personById(people, uid)?.name ?? 'Someone';
  const done = task.status === 'done';
  const checklistDone = task.checklist.filter((c) => c.is_done).length;
  const pct = task.checklist.length ? Math.round((checklistDone / task.checklist.length) * 100) : 0;
  const creatorEntry = task.history.find((h) => h.field === 'created');

  const renderComment = (body: string, mentions: string[]) => {
    const mentioned = people.filter((p) => mentions.includes(p.id));
    return body.split(/(@[\p{L}\p{N}._-]+)/u).map((part, i) => {
      const handle = part.startsWith('@') ? part.slice(1).toLowerCase() : null;
      const hit = handle && mentioned.find((p) => p.email.split('@')[0].toLowerCase() === handle || p.name.split(' ')[0].toLowerCase() === handle);
      return hit ? (
        <span key={i} className="font-medium text-primary" title={hit.name}>
          {part}
        </span>
      ) : (
        <span key={i}>{part}</span>
      );
    });
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <nav aria-label="Breadcrumb" className="text-sm text-ink-500">
        {task.project_id ? (
          <Link href={`/board?project=${task.project_id}`} className="text-primary hover:underline">
            {task.project_name}
          </Link>
        ) : (
          <Link href="/tasks" className="text-primary hover:underline">
            My tasks
          </Link>
        )}
        {task.parent_task_id && (
          <>
            {' / '}
            <Link href={`/tasks/${task.parent_task_id}`} className="text-primary hover:underline">
              Task #{task.parent_number}
            </Link>
          </>
        )}
        {' / '}Task #{task.number}
      </nav>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          {editingTitle ? (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setEditingTitle(false);
                if (title.trim() && title !== task.title) void update({ title });
              }}
            >
              <input autoFocus aria-label="Task title" className={cn(field, 'w-96 text-xl')} value={title} onChange={(e) => setTitle(e.target.value)} />
              <Button type="submit" size="sm">
                Save
              </Button>
            </form>
          ) : (
            <h1 className="flex flex-wrap items-center gap-2 text-3xl font-semibold">
              <button
                type="button"
                className={cn('text-left hover:underline', done && 'text-ink-500 line-through')}
                onClick={() => {
                  setTitle(task.title);
                  setEditingTitle(true);
                }}
                title="Rename"
              >
                {task.title}
              </button>
              <StatusChip tone={STATUS_TONE[task.status]}>{task.is_overdue ? 'Overdue' : STATUS_LABEL[task.status]}</StatusChip>
            </h1>
          )}
          <p className="text-base text-ink-500">
            Created by {name(task.created_by)}
            {task.created_at ? ` on ${formatDate(task.created_at)}` : creatorEntry ? ` on ${formatDate(creatorEntry.created_at)}` : ''}
            {task.deadline ? ` · deadline ${formatDateTime(task.deadline)}` : ' · no deadline'}
            {task.source_chat_id && (
              <>
                {' · '}
                <Link href={`/messenger?chat=${task.source_chat_id}`} className="text-primary hover:underline">from a chat message</Link>
              </>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            onClick={async () => {
              if (await confirmAction('Delete this task and its subtasks? This cannot be undone.')) {
                void run(async () => {
                  await api(`/tasks/${id}`, { method: 'DELETE' });
                  router.push(task.project_id ? `/board?project=${task.project_id}` : '/tasks');
                });
              }
            }}
          >
            Delete
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void update({ status: done ? 'in_progress' : 'done' })}>
            {done ? 'Reopen' : 'Complete'}
          </Button>
        </div>
      </div>
      {notice && (
        <p role="alert" className="text-sm text-danger-text">
          {notice}
        </p>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          {/* Description */}
          <section className={panel} aria-labelledby="desc-h">
            <div className="mb-2 flex items-center justify-between">
              <h2 id="desc-h" className="text-md font-semibold">
                Description
              </h2>
              {!editingDesc && (
                <Button
                  size="sm"
                  onClick={() => {
                    setDescription(task.description ?? '');
                    setEditingDesc(true);
                  }}
                >
                  Edit
                </Button>
              )}
            </div>
            {editingDesc ? (
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  setEditingDesc(false);
                  if ((description || null) !== task.description) void update({ description });
                }}
              >
                <textarea
                  autoFocus
                  aria-label="Description"
                  className="min-h-24 w-full rounded-md border border-line bg-surface px-3 py-2 text-base focus-visible:outline-none focus-visible:ring"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
                <div className="flex gap-2">
                  <Button type="submit" size="sm" variant="primary">
                    Save
                  </Button>
                  <Button type="button" size="sm" onClick={() => setEditingDesc(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : task.description ? (
              <p className="whitespace-pre-wrap text-base text-ink-700">{task.description}</p>
            ) : (
              <p className="text-base text-ink-500">No description yet.</p>
            )}
          </section>

          {/* Checklist */}
          <section className={panel} aria-labelledby="check-h">
            <h2 id="check-h" className="mb-2 text-md font-semibold">
              Checklist · {checklistDone} of {task.checklist.length}
            </h2>
            {task.checklist.length > 0 && (
              <div className="mb-2 h-1 overflow-hidden rounded-full bg-surface-muted" aria-hidden="true">
                <div className="h-full bg-success" style={{ width: `${pct}%` }} />
              </div>
            )}
            <ul className="divide-y divide-line">
              {task.checklist.map((item) => (
                <li key={item.id} className="flex items-center gap-3 py-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={item.is_done}
                    aria-label={item.text}
                    onChange={() => void run(() => api(`/tasks/${id}/checklist/${item.id}`, { method: 'PUT', body: { is_done: !item.is_done } }))}
                  />
                  <span className={cn('flex-1 text-base', item.is_done && 'text-ink-500 line-through')}>{item.text}</span>
                  <select
                    aria-label={`Who does “${item.text}”`}
                    className="h-7 rounded-md border border-line bg-surface px-1 text-sm text-ink-500"
                    value={item.assignee_id ?? ''}
                    onChange={(e) => void run(() => api(`/tasks/${id}/checklist/${item.id}`, { method: 'PUT', body: { assignee_id: e.target.value || null } }))}
                  >
                    <option value="">Anyone</option>
                    {people.filter((p) => p.status !== 'deactivated' || p.id === item.assignee_id).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    aria-label={`Remove “${item.text}”`}
                    className="rounded-sm px-1 text-ink-500 hover:bg-surface-subtle"
                    onClick={() => void run(() => api(`/tasks/${id}/checklist/${item.id}`, { method: 'DELETE' }))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newItem.trim()) return;
                void run(() => api(`/tasks/${id}/checklist`, { method: 'POST', body: { text: newItem } })).then(() => setNewItem(''));
              }}
            >
              <input aria-label="New checklist item" placeholder="Add an item" className={field} value={newItem} onChange={(e) => setNewItem(e.target.value)} />
              <Button type="submit" size="sm">
                Add
              </Button>
            </form>
          </section>

          {/* Subtasks */}
          <section className={panel} aria-labelledby="sub-h">
            <div className="mb-2 flex items-center justify-between">
              <h2 id="sub-h" className="text-md font-semibold">
                Subtasks
              </h2>
              <Button size="sm" onClick={() => setSubtaskOpen(true)}>
                + Subtask
              </Button>
            </div>
            {task.subtasks.length === 0 ? (
              <p className="text-base text-ink-500">No subtasks. Break big work into smaller tasks with their own owners.</p>
            ) : (
              <ul className="divide-y divide-line">
                {task.subtasks.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-2 py-2">
                    <Link href={`/tasks/${s.id}`} className="text-base text-primary hover:underline">
                      {s.title}
                    </Link>
                    <span className="flex items-center gap-2 text-sm text-ink-500">
                      {name(s.responsible_id)}
                      <StatusChip tone={STATUS_TONE[s.status]}>{s.is_overdue ? 'Overdue' : STATUS_LABEL[s.status]}</StatusChip>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Comments */}
          <section className={panel} aria-labelledby="com-h">
            <h2 id="com-h" className="mb-2 text-md font-semibold">
              Comments · {task.comments.length}
            </h2>
            {task.comments.length === 0 && <p className="mb-2 text-base text-ink-500">No comments yet.</p>}
            <ul className="flex flex-col gap-3">
              {task.comments.map((c) => (
                <li key={c.id} className="flex gap-3">
                  <PersonAvatar person={personById(people, c.author_id)} size="md" />
                  <div>
                    <p className="text-base">
                      <span className="font-semibold">{name(c.author_id)}</span>
                      <span className="text-ink-500"> · {timeAgo(c.created_at, now)}</span>
                    </p>
                    <p className="whitespace-pre-wrap text-base text-ink-700">{renderComment(c.body, c.mentions)}</p>
                  </div>
                </li>
              ))}
            </ul>
            <form
              className="mt-3 flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!comment.trim()) return;
                void run(() => api(`/tasks/${id}/comments`, { method: 'POST', body: { body: comment } })).then(() => setComment(''));
              }}
            >
              <textarea
                aria-label="Write a comment"
                placeholder="Write a comment. Type @ and a name to mention someone."
                className="min-h-16 w-full rounded-md border border-line bg-surface px-3 py-2 text-base focus-visible:outline-none focus-visible:ring"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit();
                }}
              />
              {people.length > 1 && (
                <p className="text-xs text-ink-500">
                  Mention: {people.filter((p) => p.id !== me).map((p) => `@${p.email.split('@')[0]}`).join(', ')}
                </p>
              )}
              <div>
                <Button type="submit" size="sm" variant="primary" disabled={busy}>
                  Post comment
                </Button>
              </div>
            </form>
          </section>

          {/* History */}
          <section className={panel} aria-labelledby="hist-h">
            <div className="flex items-center justify-between">
              <h2 id="hist-h" className="text-md font-semibold">
                History · {task.history.length}
              </h2>
              <Button size="sm" onClick={() => setShowHistory((s) => !s)} aria-expanded={showHistory}>
                {showHistory ? 'Hide' : 'Show'}
              </Button>
            </div>
            {showHistory && (
              <ul className="mt-2 flex flex-col gap-1 text-sm">
                {task.history.map((h) => (
                  <li key={h.id} className="flex justify-between gap-3">
                    <span>
                      <span className="font-medium">{name(h.actor_id)}</span> {describeHistory(h, people)}
                    </span>
                    <span className="whitespace-nowrap text-ink-500">{formatDateTime(h.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Side panel */}
        <aside className="flex flex-col gap-4">
          <section className={panel} aria-label="Task details">
            <dl className="flex flex-col divide-y divide-line text-base">
              <Row label="Responsible">
                <select className={field} value={task.responsible_id} onChange={(e) => void update({ responsible_id: e.target.value })} aria-label="Responsible">
                  {people.filter((p) => p.status !== 'deactivated' || p.id === task.responsible_id).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Participants">{task.helper_ids.length ? task.helper_ids.map(name).join(', ') : '—'}</Row>
              <Row label="Observers">{task.watcher_ids.length ? task.watcher_ids.map(name).join(', ') : '—'}</Row>
              <Row label="Deadline">
                <input
                  type="datetime-local"
                  aria-label="Deadline (IST)"
                  className={field}
                  defaultValue={toIstInput(task.deadline)}
                  key={task.deadline ?? 'none'}
                  onBlur={(e) => {
                    const next = fromIstInput(e.target.value);
                    if (next !== task.deadline) void update({ deadline: next });
                  }}
                />
              </Row>
              <Row label="Status">
                <select className={field} value={task.status} onChange={(e) => void update({ status: e.target.value as TaskStatus })} aria-label="Status">
                  {(Object.keys(STATUS_LABEL) as TaskStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Priority">
                <select className={field} value={task.priority} onChange={(e) => void update({ priority: e.target.value as TaskPriority })} aria-label="Priority">
                  {(Object.keys(PRIORITY_LABEL) as TaskPriority[]).map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_LABEL[p]}
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Project">
                {task.parent_task_id ? (
                  task.project_name ?? '—'
                ) : (
                  <select className={field} value={task.project_id ?? ''} onChange={(e) => void update({ project_id: e.target.value || null })} aria-label="Project">
                    <option value="">No project</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
              </Row>
              <Row label="Tags">
                <input
                  aria-label="Tags (comma separated)"
                  className={field}
                  defaultValue={task.tags.join(', ')}
                  key={task.tags.join()}
                  onBlur={(e) => {
                    const tags = e.target.value.split(',').map((t) => t.trim()).filter(Boolean);
                    if (tags.join() !== task.tags.join()) void update({ tags });
                  }}
                />
              </Row>
            </dl>
            <div className="mt-3">
              {editingPeople ? (
                <PeopleEditor
                  people={people}
                  task={task}
                  onCancel={() => setEditingPeople(false)}
                  onSave={(helper_ids, watcher_ids) => {
                    setEditingPeople(false);
                    void run(() => api(`/tasks/${id}/participants`, { method: 'PUT', body: { helper_ids, watcher_ids } }));
                  }}
                />
              ) : (
                <Button size="sm" onClick={() => setEditingPeople(true)}>
                  Edit participants and observers
                </Button>
              )}
            </div>
          </section>
          <section className={cn(panel, 'text-sm text-ink-500')} aria-label="Coming later">
            Time tracking, dependencies and file attachments come in a later release.
          </section>
        </aside>
      </div>

      <NewTaskDialog
        open={subtaskOpen}
        onClose={() => setSubtaskOpen(false)}
        onCreated={() => void load()}
        people={people}
        me={me}
        projects={projects}
        defaults={subtaskOpen ? { parent_task_id: task.id, project_id: task.project_id ?? undefined } : undefined}
      />
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-3 items-center gap-2 py-2">
      <dt className="text-ink-500">{label}</dt>
      <dd className="col-span-2 text-ink">{children}</dd>
    </div>
  );
}

function PeopleEditor({
  people,
  task,
  onSave,
  onCancel,
}: {
  people: Person[];
  task: TaskDetail;
  onSave: (helpers: string[], watchers: string[]) => void;
  onCancel: () => void;
}) {
  const [helpers, setHelpers] = useState(task.helper_ids);
  const [watchers, setWatchers] = useState(task.watcher_ids);
  return (
    <div className="flex flex-col gap-3">
      <PeoplePicker label="Participants" people={people} value={helpers} onChange={setHelpers} exclude={[task.responsible_id]} />
      <PeoplePicker label="Observers" people={people} value={watchers} onChange={setWatchers} exclude={[task.responsible_id]} />
      <div className="flex gap-2">
        <Button size="sm" variant="primary" onClick={() => onSave(helpers, watchers)}>
          Save
        </Button>
        <Button size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
