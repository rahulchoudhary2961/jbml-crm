// Tasks and projects client: types, API calls and display helpers (TSK-01..05).

export type TaskStatus = 'new' | 'in_progress' | 'waiting' | 'review' | 'done';
export type TaskPriority = 'low' | 'normal' | 'high';
export type TaskView = 'responsible' | 'assisting' | 'created' | 'following' | 'all';
export type TaskFilter = 'overdue' | 'due_today' | 'open' | 'done';

export interface Person {
  id: string;
  email: string;
  role: string;
  name: string;
  initials: string;
}

export interface TaskCard {
  id: string;
  number: number;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  deadline: string | null;
  completed_at: string | null;
  tags: string[];
  responsible_id: string;
  created_by?: string;
  project_id?: string | null;
  project_name?: string | null;
  stage_id?: string | null;
  is_overdue: boolean;
  checklist_total: number;
  checklist_done: number;
  comment_count: number;
  subtask_count?: number;
  last_activity_at?: string | null;
  created_at?: string;
}

export interface TaskDetail extends TaskCard {
  description: string | null;
  parent_task_id: string | null;
  parent_title: string | null;
  parent_number: number | null;
  related_type: string | null;
  related_id: string | null;
  helper_ids: string[];
  watcher_ids: string[];
  checklist: { id: string; text: string; is_done: boolean; assignee_id: string | null }[];
  subtasks: { id: string; number: number; title: string; status: TaskStatus; responsible_id: string; deadline: string | null; is_overdue: boolean }[];
  comments: { id: string; author_id: string; body: string; mentions: string[]; created_at: string }[];
  history: { id: string; actor_id: string; field: string; old_value: string | null; new_value: string | null; created_at: string }[];
}

export interface TaskCounts {
  responsible: number;
  assisting: number;
  created: number;
  following: number;
  all: number;
  overdue: number;
  due_today: number;
  open: number;
  done: number;
  total: number;
}

export interface Stage {
  id: string;
  name: string;
  status: TaskStatus;
  position: number;
}

export interface Project {
  id: string;
  name: string;
  description: string | null;
  is_private: boolean;
  due_date: string | null;
  created_by: string;
  task_count: number;
  open_count?: number;
  member_ids?: string[];
  members?: { user_id: string; role: string }[];
  stages?: Stage[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** Calls the API with the session headers. Errors carry the server's message and status. */
export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = localStorage.getItem('token');
  const tenantId = localStorage.getItem('tenantId');
  if (!token || !tenantId) {
    window.location.replace('/signin');
    throw new ApiError('Please sign in', 401);
  }
  const res = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Tenant-ID': tenantId,
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  if (res.status === 401) {
    localStorage.removeItem('token');
    localStorage.removeItem('tenantId');
    window.location.replace('/signin');
    throw new ApiError('Your session has ended. Please sign in again.', 401);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = Array.isArray(data.message) ? data.message.join(', ') : data.message;
    throw new ApiError(message || 'Something went wrong. Please try again.', res.status);
  }
  return data as T;
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  new: 'New',
  in_progress: 'In progress',
  waiting: 'Waiting',
  review: 'In review',
  done: 'Done',
};

export const STATUS_TONE: Record<TaskStatus, 'info' | 'warning' | 'neutral' | 'ai' | 'success'> = {
  new: 'info',
  in_progress: 'warning',
  waiting: 'neutral',
  review: 'ai',
  done: 'success',
};

export const PRIORITY_LABEL: Record<TaskPriority, string> = { low: 'Low', normal: 'Normal', high: 'High' };

const IST = 'Asia/Kolkata';
const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: IST }); // YYYY-MM-DD

/** "04 Dec 2026" in IST (PRD date format). */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: IST });
}

/** "04 Dec 2026, 6:00 pm" in IST. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: IST });
  return `${formatDate(iso)}, ${time}`;
}

/** Deadline for lists: "Today, 6:00 pm", "Tomorrow", "Overdue · 02 Dec 2026", "Due 15 Dec 2026". */
export function describeDeadline(task: Pick<TaskCard, 'deadline' | 'is_overdue' | 'status' | 'completed_at'>, now: number) {
  if (task.status === 'done') {
    return { text: task.completed_at ? `Done ${formatDate(task.completed_at)}` : 'Done', tone: 'muted' as const };
  }
  if (!task.deadline) return { text: 'No deadline', tone: 'muted' as const };
  const d = new Date(task.deadline);
  if (task.is_overdue) return { text: `Overdue · ${formatDate(task.deadline)}`, tone: 'danger' as const };
  const today = dayKey(new Date(now));
  const tomorrow = dayKey(new Date(now + 86400000));
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: IST });
  if (dayKey(d) === today) return { text: `Today, ${time}`, tone: 'warning' as const };
  if (dayKey(d) === tomorrow) return { text: `Tomorrow, ${time}`, tone: 'default' as const };
  return { text: `Due ${formatDate(task.deadline)}`, tone: 'default' as const };
}

/** "2 hours ago", "yesterday", or a date. */
export function timeAgo(iso: string, now: number): string {
  const mins = Math.round((now - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  if (hours < 48) return 'yesterday';
  return formatDate(iso);
}

/** <input type="datetime-local"> value in IST from an ISO time, and back. */
export function toIstInput(iso: string | null): string {
  if (!iso) return '';
  return new Date(new Date(iso).getTime() + 330 * 60000).toISOString().slice(0, 16);
}
export function fromIstInput(value: string): string | null {
  return value ? new Date(`${value}:00+05:30`).toISOString() : null;
}

export function personById(people: Person[], id: string | null | undefined): Person | undefined {
  return people.find((p) => p.id === id);
}

const HISTORY_FIELD: Record<string, string> = {
  created: 'created the task',
  title: 'renamed the task',
  description: 'changed the description',
  status: 'changed the status',
  priority: 'changed the priority',
  deadline: 'changed the deadline',
  responsible_id: 'changed who is responsible',
  helper_ids: 'changed the participants',
  watcher_ids: 'changed the observers',
  tags: 'changed the tags',
  project_id: 'moved the task to another project',
  stage_id: 'moved the card',
  related_type: 'changed the linked record',
  related_id: 'changed the linked record',
  checklist_added: 'added a checklist item',
  checklist_removed: 'removed a checklist item',
  checklist_done: 'ticked',
  checklist_undone: 'unticked',
  checklist_text: 'edited a checklist item',
  checklist_assignee: 'reassigned the checklist item',
};

/** One readable line for a history entry, e.g. "changed the status: New → In review". */
export function describeHistory(h: TaskDetail['history'][number], people: Person[]): string {
  const label = HISTORY_FIELD[h.field] ?? `changed ${h.field}`;
  const show = (v: string | null) => {
    if (v === null || v === '') return 'none';
    if (h.field === 'status') return STATUS_LABEL[v as TaskStatus] ?? v;
    if (h.field === 'priority') return PRIORITY_LABEL[v as TaskPriority] ?? v;
    if (h.field === 'deadline') return formatDateTime(v);
    if (h.field === 'responsible_id') return personById(people, v)?.name ?? 'someone';
    if (h.field === 'helper_ids' || h.field === 'watcher_ids') {
      return v.split(', ').map((id) => personById(people, id)?.name ?? 'someone').join(', ');
    }
    return v;
  };
  if (h.field === 'created') return label;
  if (h.field === 'stage_id' || h.field === 'description' || h.field === 'project_id' || h.field.startsWith('related')) return label;
  if (h.field === 'checklist_assignee') {
    return `${label} “${h.old_value ?? ''}” to ${h.new_value ? personById(people, h.new_value)?.name ?? 'someone' : 'anyone'}`;
  }
  if (h.field.startsWith('checklist_')) {
    return `${label} “${h.new_value ?? h.old_value ?? ''}”`;
  }
  return `${label}: ${show(h.old_value)} → ${show(h.new_value)}`;
}
