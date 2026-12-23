'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Button, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import {
  api,
  formatDate,
  personById,
  STATUS_LABEL,
  type Person,
  type Project,
  type Stage,
  type TaskCard,
  type TaskStatus,
} from '@/lib/tasks';
import { ErrorState, NewTaskDialog, PersonAvatar, StateBox } from '../tasks/task-ui';
import { TaskCardView } from '../tasks/tasks-view';
import { useOnce } from '@/lib/use-once';

type Board = { project: Project & { stages: Stage[]; members: { user_id: string; role: string }[] }; columns: (Stage & { tasks: TaskCard[] })[] };

const STATUS_DOT: Record<TaskStatus, string> = {
  new: 'bg-ink-400',
  in_progress: 'bg-warning',
  waiting: 'bg-info',
  review: 'bg-ai',
  done: 'bg-success',
};
const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

/** Project board (TSK-03, TSK-04): columns map to statuses; drag cards between them. */
export function BoardView() {
  const router = useRouter();
  const search = useSearchParams();
  const projectId = search.get('project');

  const [projects, setProjects] = useState<Project[] | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [over, setOver] = useState<string | null>(null);
  const [newTaskStage, setNewTaskStage] = useState<{ project_id: string; stage_id: string } | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectPrivate, setProjectPrivate] = useState(false);
  const [addingColumn, setAddingColumn] = useState(false);
  const [columnName, setColumnName] = useState('');
  const [columnStatus, setColumnStatus] = useState<TaskStatus>('in_progress');
  const [now] = useState(() => Date.now());

  const loadProjects = useCallback(async () => {
    try {
      const d = await api<{ projects: Project[] }>('/projects');
      setProjects(d.projects);
      if (!projectId && d.projects[0]) router.replace(`/board?project=${d.projects[0].id}`);
      if (d.projects.length === 0) setLoading(false);
    } catch (err) {
      setError(err);
      setLoading(false);
    }
  }, [projectId, router]);

  const loadBoard = useCallback(async () => {
    if (!projectId) return;
    try {
      setBoard(await api<Board>(`/projects/${projectId}/board`));
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadProjects();
    api<{ people: Person[]; me: string }>('/people')
      .then((d) => {
        setPeople(d.people);
        setMe(d.me);
      })
      .catch(() => {});
  }, [loadProjects]);

  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadBoard();
  }, [loadBoard]);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setNotice('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Something went wrong');
    }
    await loadBoard();
  };

  const moveTask = (taskId: string, stageId: string) => {
    if (!board) return;
    const from = board.columns.find((c) => c.tasks.some((t) => t.id === taskId));
    if (!from || from.id === stageId) return;
    // Optimistic move, then confirm with the server (which logs who moved it).
    const task = from.tasks.find((t) => t.id === taskId)!;
    setBoard({
      ...board,
      columns: board.columns.map((c) =>
        c.id === from.id ? { ...c, tasks: c.tasks.filter((t) => t.id !== taskId) } : c.id === stageId ? { ...c, tasks: [...c.tasks, task] } : c,
      ),
    });
    void act(() => api(`/tasks/${taskId}/move`, { method: 'POST', body: { stage_id: stageId, position: now / 1000 + Math.random() } }));
  };

  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  const createProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectName.trim()) return;
    try {
      const p = await api<Project>('/projects', { method: 'POST', body: { name: projectName, is_private: projectPrivate } });
      setProjectName('');
      setProjectPrivate(false);
      setCreatingProject(false);
      await loadProjects();
      router.replace(`/board?project=${p.id}`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not create the project');
    }
  };

  const addColumn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!board || !columnName.trim()) return;
    void act(() => api(`/projects/${board.project.id}/stages`, { method: 'POST', body: { name: columnName, status: columnStatus } })).then(() => {
      setColumnName('');
      setAddingColumn(false);
    });
  };

  const projectForm = (
    <form onSubmit={(e) => { e.preventDefault(); void once(async () => createProject(e)); }} className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1">
        <span className="text-sm font-medium text-ink-700">Project name</span>
        <input autoFocus className={cn(field, 'w-64')} value={projectName} onChange={(e) => setProjectName(e.target.value)} required />
      </label>
      <label className="flex h-9 items-center gap-2 text-sm">
        <input type="checkbox" className="h-4 w-4" checked={projectPrivate} onChange={(e) => setProjectPrivate(e.target.checked)} />
        Private (members only)
      </label>
      <Button type="submit" variant="primary">
        Create project
      </Button>
      <Button type="button" onClick={() => setCreatingProject(false)}>
        Cancel
      </Button>
    </form>
  );

  if (loading) {
    return (
      <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
        Loading board…
      </div>
    );
  }
  if (error) {
    return (
      <div className="mx-auto max-w-design">
        <ErrorState error={error} what="board" onRetry={() => void (projectId ? loadBoard() : loadProjects())} />
      </div>
    );
  }
  if (projects && projects.length === 0) {
    return (
      <div className="mx-auto flex max-w-design flex-col gap-4">
        <h1 className="text-3xl font-semibold">Kanban board</h1>
        <StateBox title="No projects yet" action={creatingProject ? projectForm : <Button variant="primary" onClick={() => setCreatingProject(true)}>Create a project</Button>}>
          Projects group tasks on a board with their own columns and members. Make one private to keep it to its members.
        </StateBox>
        {notice && <p role="alert" className="text-sm text-danger-text">{notice}</p>}
      </div>
    );
  }
  if (!board) return null;

  const { project, columns } = board;
  const members = project.members.map((m) => personById(people, m.user_id)).filter(Boolean) as Person[];
  const total = columns.reduce((n, c) => n + c.tasks.length, 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-semibold">{project.name}</h1>
            <label className="sr-only" htmlFor="switch-project">Switch project</label>
            <select
              id="switch-project"
              className={cn(field, 'h-8 text-sm')}
              value={project.id}
              onChange={(e) => router.push(`/board?project=${e.target.value}`)}
            >
              {(projects ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {project.is_private && <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-semibold text-ink-700">Private</span>}
          </div>
          <p className="text-base text-ink-500">
            Project · {total} task{total === 1 ? '' : 's'}
            {project.due_date ? ` · due ${formatDate(project.due_date)}` : ''} · {members.length} member{members.length === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex -space-x-1" aria-label="Members">
            {members.slice(0, 6).map((m) => (
              <PersonAvatar key={m.id} person={m} size="md" />
            ))}
          </div>
          <Button onClick={() => setCreatingProject(true)}>New project</Button>
          <Button variant="primary" onClick={() => setNewTaskStage({ project_id: project.id, stage_id: columns[0]?.id })}>
            New task
          </Button>
        </div>
      </div>
      {creatingProject && projectForm}
      {notice && <p role="alert" className="text-sm text-danger-text">{notice}</p>}

      <div className="flex gap-6 border-b border-line text-md">
        <Link href="/tasks" className="border-b-2 border-transparent py-2 text-ink-500">
          List
        </Link>
        <span className="border-b-2 border-ink py-2 font-medium" aria-current="page">
          Kanban
        </span>
        <span className="cursor-not-allowed py-2 text-ink-400" title="Gantt comes after launch (TSK-09)">
          Gantt
        </span>
        <span className="cursor-not-allowed py-2 text-ink-400" title="Scrum comes after launch (TSK-10)">
          Scrum
        </span>
      </div>

      <div className="flex gap-3 overflow-x-auto pb-2">
        {columns.map((col) => (
          <section
            key={col.id}
            aria-label={`${col.name} column`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(col.id);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              moveTask(e.dataTransfer.getData('text/plain'), col.id);
            }}
            className={cn('flex min-w-56 flex-1 flex-col gap-2 self-start rounded-lg bg-surface-subtle p-2', over === col.id && 'ring')}
          >
            <ColumnHeader
              stage={col}
              count={col.tasks.length}
              canDelete={columns.length > 1}
              onRename={(name) => act(() => api(`/projects/${project.id}/stages/${col.id}`, { method: 'PUT', body: { name } }))}
              onDelete={async () => {
                if (await confirmAction(`Delete the “${col.name}” column? Its cards move to “${columns.find((c) => c.id !== col.id)?.name}”.`)) {
                  void act(() => api(`/projects/${project.id}/stages/${col.id}`, { method: 'DELETE' }));
                }
              }}
            />
            {col.tasks.map((t) => (
              <TaskCardView
                key={t.id}
                task={t}
                people={people}
                now={now}
                moveOptions={columns.map((c) => ({ id: c.id, name: c.name, current: c.id === col.id, onSelect: () => moveTask(t.id, c.id) }))}
              />
            ))}
            <Button size="sm" onClick={() => setNewTaskStage({ project_id: project.id, stage_id: col.id })}>
              + Add task
            </Button>
          </section>
        ))}
        <div className="w-56 shrink-0">
          {addingColumn ? (
            <form onSubmit={(e) => { e.preventDefault(); void once(async () => addColumn(e)); }} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-2">
              <input autoFocus aria-label="Column name" placeholder="Column name" className={field} value={columnName} onChange={(e) => setColumnName(e.target.value)} required />
              <label className="flex flex-col gap-1 text-sm text-ink-700">
                Cards here are
                <select className={field} value={columnStatus} onChange={(e) => setColumnStatus(e.target.value as TaskStatus)}>
                  {(Object.keys(STATUS_LABEL) as TaskStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex gap-2">
                <Button type="submit" size="sm" variant="primary">
                  Add column
                </Button>
                <Button type="button" size="sm" onClick={() => setAddingColumn(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <Button onClick={() => setAddingColumn(true)}>+ Add column</Button>
          )}
        </div>
      </div>

      <NewTaskDialog
        open={!!newTaskStage}
        onClose={() => setNewTaskStage(null)}
        onCreated={() => void loadBoard()}
        people={people}
        me={me}
        projects={projects ?? []}
        defaults={newTaskStage ?? undefined}
      />
    </div>
  );
}

function ColumnHeader({
  stage,
  count,
  canDelete,
  onRename,
  onDelete,
}: {
  stage: Stage;
  count: number;
  canDelete: boolean;
  onRename: (name: string) => Promise<void>;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(stage.name);
  if (editing) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && name !== stage.name) void onRename(name.trim());
          setEditing(false);
        }}
        className="flex gap-1"
      >
        <input autoFocus aria-label="Column name" className={cn(field, 'h-8 flex-1 text-sm')} value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" size="sm">
          Save
        </Button>
      </form>
    );
  }
  return (
    <div className="flex items-center justify-between px-1">
      <h2 className="flex items-center gap-2 text-md font-semibold">
        <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', STATUS_DOT[stage.status])} />
        {stage.name}
        <span className="sr-only">({STATUS_LABEL[stage.status]})</span>
      </h2>
      <span className="flex items-center gap-1 text-sm text-ink-500">
        {count}
        <button type="button" className="rounded-sm px-1 hover:bg-surface-subtle" onClick={() => setEditing(true)} aria-label={`Rename ${stage.name}`}>
          ✎
        </button>
        {canDelete && (
          <button type="button" className="rounded-sm px-1 hover:bg-surface-subtle" onClick={onDelete} aria-label={`Delete ${stage.name} column`}>
            ×
          </button>
        )}
      </span>
    </div>
  );
}
