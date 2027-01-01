// Tasks and projects client: types, API calls and display helpers (TSK-01 to TSK-21).

export type TaskStatus = 'new' | 'in_progress' | 'waiting' | 'review' | 'done';
export type TaskPriority = 'low' | 'normal' | 'high';
export type TaskView = 'involved' | 'responsible' | 'assisting' | 'created' | 'following' | 'all';
export type TaskFilter = 'overdue' | 'almost' | 'due_today' | 'deferred' | 'open' | 'done' | 'unread' | 'review' | 'favourite' | 'focus' | 'any';

export interface Person {
  id: string;
  email: string;
  role: string;
  name: string;
  initials: string;
  status?: 'active' | 'deactivated';
  /** Set for someone who can only be chosen inside these projects: a guest, and everyone as a guest sees them (COL-10). */
  project_ids?: string[];
}

/** People who can be given work (deactivated people stay in lists only for their names). Guests are left out unless the list went through `peopleIn`. */
export const activePeople = (people: Person[]) => people.filter((p) => p.status !== 'deactivated' && !p.project_ids);
/** The same people as they count inside one project: its guests can be chosen there, those of other projects cannot. */
export const peopleIn = (people: Person[], projectId: string | null | undefined): Person[] =>
  projectId ? people.map((p) => (p.project_ids?.includes(projectId) ? { ...p, project_ids: undefined } : p)) : people;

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
  updated_at?: string;
  parent_task_id?: string | null;
  parent_name?: string | null;
  related_type?: string | null;
  related_id?: string | null;
  related_name?: string | null;
  needs_approval?: boolean;
  track_time?: boolean;
  time_estimate_minutes?: number | null;
  /** Seconds recorded by everyone, without timers that are running now. */
  time_spent?: number;
  my_timer_since?: string | null;
  timer_user_ids?: string[];
  /** New messages and changes for the person; `loud_count` leaves out a muted task. */
  unread_count?: number;
  loud_count?: number;
  favourite?: boolean;
  muted?: boolean;
  file_count?: number;
  is_milestone?: boolean;
  plan_start?: string | null;
  plan_end?: string | null;
  story_points?: number | null;
  sprint_id?: string | null;
  in_scrum?: boolean;
  board_position?: number;
  flow_id?: string | null;
  flow_waiting?: boolean;
  repeats?: boolean;
  custom?: Record<string, unknown>;
}

/** What the signed-in person may do with a task (TSK-14). The server checks again. */
export interface TaskRights {
  admin: boolean;
  creator: boolean;
  responsible: boolean;
  helper: boolean;
  head: boolean;
  edit: boolean;
  approve: boolean;
  delete: boolean;
  work: boolean;
  /** Give the task to someone else, and whether they then stay as a participant. */
  pass: boolean;
  delegate: boolean;
  /** Change who takes part. */
  people: boolean;
  checklist_edit: boolean;
  checklist_add: boolean;
  /** Not asked for a required status summary. */
  no_summary: boolean;
}
export interface ChecklistItem {
  id: string;
  checklist_id: string;
  parent_item_id: string | null;
  text: string;
  is_done: boolean;
  is_important: boolean;
  helper_ids: string[];
  watcher_ids: string[];
  position: number;
  created_by?: string;
}
export interface TaskFile {
  id: string;
  name: string;
  type: string;
  size: number;
  added_by: string;
  added_at: string;
  checklist_item_id?: string | null;
  comment_id?: string | null;
}
/** A message in a task's chat, and a change shown between the messages (TSK-05). */
export interface TaskChatMessage {
  id: string; author_id: string; body: string; mentions: string[]; created_at: string; edited_at: string | null; deleted: boolean; pinned: boolean; favourite: boolean; is_summary: boolean;
  parent: { id: string; author_id: string; body: string; deleted: boolean } | null;
  files: { id: string; name: string; type: string; size: number }[];
}
export interface TaskChange { id: string; actor_id: string; field: string; old_value: string | null; new_value: string | null; created_at: string }
export type TaskChatItem = ({ kind: 'message' } & TaskChatMessage) | ({ kind: 'change' } & TaskChange);
export interface TaskChatView {
  task: { id: string; number: number; title: string; status: TaskStatus; deadline: string | null; is_overdue: boolean; muted: boolean; last_read_at: string | null; may_work: boolean; project_id: string | null };
  items: TaskChatItem[]; before: string | null; pinned: TaskChatMessage[]; favourites: TaskChatMessage[];
}
export interface TaskChatRow {
  id: string; number: number; title: string; status: TaskStatus; is_overdue: boolean; muted: boolean; unread: number; loud: number; activity_at: string;
  last: { kind: 'message' | 'change'; who: string; body: string | null; field: string | null; old_value: string | null; new_value: string | null; created_at: string } | null;
}
export type LinkKind = 'finish_start' | 'start_start' | 'finish_finish' | 'start_finish';
export interface LinkedTask {
  id: string;
  number: number;
  title: string;
  status: TaskStatus;
  plan_start: string | null;
  plan_end: string | null;
  kind: LinkKind;
}
export type RemindWho = 'me' | 'responsible' | 'creator' | 'helpers';

export interface TaskDetail extends TaskCard {
  description: string | null;
  parent_task_id: string | null;
  parent_title: string | null;
  parent_number: number | null;
  source_message_id: string | null;
  source_chat_id: string | null;
  related_type: string | null;
  related_id: string | null;
  helper_ids: string[];
  watcher_ids: string[];
  rights: TaskRights;
  checklist: ChecklistItem[];
  checklists: { id: string; name: string; numbered: boolean; helper_ids: string[]; watcher_ids: string[]; items: ChecklistItem[] }[];
  files: TaskFile[];
  item_files: TaskFile[];
  /** The same task given to other people at the same time. */
  same_tasks: { id: string; number: number; title: string; status: TaskStatus; responsible_id: string; deadline: string | null }[];
  /** Only in the answer to making several at once. */
  created_ids?: string[];
  results: { id: string; author_id: string; body: string; comment_id: string | null; created_at: string; updated_at: string | null; files: TaskFile[] }[];
  time_entries: { id: string; user_id: string; source: 'timer' | 'manual'; started_at: string; ended_at: string | null; seconds: number; comment: string | null }[];
  reminders: { id: string; recipient: RemindWho; channel: 'app' | 'email'; remind_at: string | null; before_minutes: number | null; sent_at: string | null }[];
  waits_for: LinkedTask[];
  blocks: LinkedTask[];
  stage_name: string | null;
  sprint_name: string | null;
  flow_name: string | null;
  flow_distribution: 'queue' | 'manual' | 'self' | null;
  template_id: string | null;
  template_title: string | null;
  template_repeat: Repeat | null;
  template_paused: boolean | null;
  template_next_at: string | null;
  template_can_edit: boolean;
  allow_deadline_change: boolean;
  deadline_reason_required: boolean;
  deadline_max_changes: number | null;
  deadline_max_date: string | null;
  deadline_changes: number;
  skip_weekends: boolean;
  require_result: boolean;
  auto_complete: boolean;
  started_at: string | null;
  completed_by: string | null;
  subtasks: { id: string; number: number; title: string; status: TaskStatus; responsible_id: string; deadline: string | null; is_overdue: boolean }[];
  comments: { id: string; author_id: string; body: string; mentions: string[]; created_at: string }[];
  history: { id: string; actor_id: string; field: string; old_value: string | null; new_value: string | null; created_at: string }[];
}

/** A column of the task board: by deadline, by status, or a stage of the person's own Planner (TSK-02). */
export interface BoardColumn {
  id: string;
  name: string | null;
  color?: string | null;
  count: number;
  tasks: TaskCard[];
  /** What a task dropped here gets; absent when none can be dropped. */
  deadline?: string | null;
}

export interface TaskCounts {
  involved: number;
  almost: number;
  deferred: number;
  responsible: number;
  assisting: number;
  created: number;
  following: number;
  all: number;
  overdue: number;
  due_today: number;
  open: number;
  done: number;
  unread: number;
  review: number;
  favourite: number;
  focus: number;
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
  goal?: string | null;
  tags?: string[];
  start_date?: string | null;
  archived_at?: string | null;
  my_role?: ProjectRole | null;
  owner_id?: string | null;
  overdue_count?: number;
  created_at?: string;
  /** The picture's id: it changes with the picture. */
  avatar_id?: string | null;
  /** Someone from outside is in it, or invited: it is marked in green. */
  has_guests?: boolean;
}
export type ProjectRole = 'owner' | 'moderator' | 'member';
export type ProjectWho = 'all' | 'moderators' | 'owner';
export type ProjectAction = 'view_own' | 'view' | 'create' | 'move' | 'edit' | 'delete' | 'invite' | 'write' | 'post_view' | 'post_premod' | 'post_create' | 'post_hide' | 'post_moderate' | 'comment_view' | 'comment_premod' | 'comment_create' | 'comment_moderate'
  | 'calendar_view' | 'calendar_add' | 'calendar_edit' | 'files_view' | 'files_add' | 'files_delete';
export type ProjectTool = 'chat' | 'tasks' | 'files' | 'calendar' | 'feed';
export type ProjectNews = 'members' | 'task_created' | 'task_done' | 'meetings' | 'posts';
/** One project as its own page gets it (TSK-18). */
export interface ProjectDetail extends Project {
  goal: string | null;
  tags: string[];
  permissions: Record<ProjectAction, ProjectWho>;
  can: Record<ProjectAction | 'settings' | 'permissions', boolean>;
  stages: Stage[];
  members: { user_id: string; role: ProjectRole }[];
  open_count: number;
  done_count: number;
  overdue_count: number;
  time_spent: number;
  chat_id: string | null;
  in_chat: boolean;
  default_tool: ProjectTool;
  history_for_new: boolean;
  notify: Record<ProjectNews, boolean>;
  auto_delete_hours: number | null;
  departments: { id: string; name: string }[];
}

/** A line the system wrote in a chat: ids only, named for each reader. */
export interface ChatEvent { type: 'joined' | 'left' | 'task_created' | 'task_done' | 'meeting' | 'post' | 'auto_delete' | 'guest_invited' | 'guest_joined'; method?: 'link' | 'email' | 'phone'; again?: boolean; users?: string[]; task_id?: string; meeting_id?: string; post_id?: string; hours?: number | null; by_system?: boolean }
export interface ChatLast { body: string; author_id: string; created_at: string; deleted: boolean; event: ChatEvent | null }
export interface ProjectMeeting {
  id: string; project_id: string; title: string; description: string | null; location: string | null; starts_at: string; ends_at: string; created_by: string; chat_id: string | null; in_chat: boolean; may_edit: boolean;
  people: { user_id: string; answer: 'invited' | 'yes' | 'no' }[];
}
export const AUTO_DELETE: [number, string][] = [[1, '1 hour'], [24, '1 day'], [168, '1 week'], [720, '1 month']];
export const autoDeleteText = (h: number) => AUTO_DELETE.find(([n]) => n === h)?.[1] ?? `${h} hours`;
/** What an event says after the name of whoever caused it. */
export function describeEvent(e: ChatEvent, actor: string, name: (id: string) => string): string {
  const who = (e.users ?? []).map(name).join(', ');
  const self = e.users?.length === 1 && e.users[0] === actor;
  switch (e.type) {
    case 'joined': return self ? 'joined the project' : `added ${who} to the project`;
    case 'left': return self ? 'left the project' : `removed ${who} from the project`;
    case 'task_created': return 'added a task';
    case 'task_done': return 'completed a task';
    case 'meeting': return 'added a meeting';
    case 'post': return 'published a post in the feed';
    case 'guest_invited': return e.method === 'link' ? (e.again ? 'made a new link to invite guests; the one before stopped working' : 'made a link to invite guests') : `invited a guest by ${e.method === 'phone' ? 'phone number' : 'email'}`;
    case 'guest_joined': return 'accepted the invitation and joined the project as a guest';
    case 'auto_delete': return e.hours ? `switched on auto-delete: new messages are deleted after ${autoDeleteText(e.hours)}` : 'switched off auto-delete for new messages';
  }
}

/** When a recurring task makes its next copy (TSK-07). Weekdays: 1 = Monday to 7 = Sunday; nth 5 = the last one of the month. */
export interface Repeat {
  kind: 'daily' | 'weekly' | 'monthly' | 'yearly' | 'on_close';
  every: number;
  weekdays: number[];
  day: number | null;
  nth: number | null;
  weekday: number | null;
  month: number | null;
  time: string;
  start: string;
  end_kind: 'never' | 'after' | 'on';
  end_date: string | null;
  max_runs: number | null;
  days_off: 'run' | 'skip' | 'next';
}
/** Who may use (`read`) or change (`full`) a template. */
export interface TemplateAccess { type: 'everyone' | 'user' | 'department' | 'project'; id: string | null; name: string | null; level: 'full' | 'read' }
export interface TemplateFile { id: string; name: string; type: string; size: number }
export interface TaskTemplate {
  id: string;
  parent_id: string | null;
  for_new_users: boolean;
  file_count: number;
  title: string;
  data: Record<string, unknown>;
  repeat: Repeat | null;
  paused: boolean;
  next_run_at: string | null;
  last_error: string | null;
  runs: number;
  can_edit: boolean;
  can_delete: boolean;
  created_by: string;
  created_at: string;
}
export interface Flow {
  id: string;
  name: string;
  description: string | null;
  project_id: string | null;
  project_name: string | null;
  owner_id: string;
  distribution: 'queue' | 'manual' | 'self';
  planned_days: number;
  min_efficiency: number;
  active: boolean;
  member_ids: string[];
  waiting: number;
  in_work: number;
  done: number;
  efficiency: number | null;
  avg_hours: number | null;
  below_limit: boolean;
  can_edit: boolean;
  is_member: boolean;
}

export const LINK_LABEL: Record<LinkKind, string> = {
  finish_start: 'Starts after the other finishes',
  start_start: 'Starts together with the other',
  finish_finish: 'Finishes together with the other',
  start_finish: 'Finishes after the other starts',
};
export const REMIND_LABEL: Record<RemindWho, string> = { me: 'Me', responsible: 'The responsible person', creator: 'The creator', helpers: 'The participants' };
export const RELATED_LABEL: Record<string, string> = { lead: 'Lead', deal: 'Deal', contact: 'Contact', company: 'Company', invoice: 'Invoice' };
const RELATED_PATH: Record<string, string> = { lead: '/leads?open=', deal: '/deals/', contact: '/contacts?open=', company: '/contacts?company=', invoice: '/invoices?open=' };
export const relatedHref = (t: { related_type?: string | null; related_id?: string | null }) => (t.related_type && t.related_id && RELATED_PATH[t.related_type] ? `${RELATED_PATH[t.related_type]}${t.related_id}` : null);
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "6h 20m", "45m", "0m". */
export function hoursText(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const h = Math.floor(m / 60);
  return h ? `${h}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`;
}
/** A calendar day (YYYY-MM-DD) as "04 Dec 2026". */
export const formatDay = (d: string | null | undefined) => (d ? formatDate(`${d}T12:00:00+05:30`) : '—');
/** Today in India as YYYY-MM-DD. */
export const todayIst = () => dayKey(new Date());
export const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const ORDINAL = ['', 'first', 'second', 'third', 'fourth', 'last'];
/** A schedule in one sentence. */
export function describeRepeat(r: Repeat): string {
  const n = r.every;
  const every = (one: string) => (n === 1 ? `Every ${one}` : `Every ${n} ${one}s`);
  const on = r.nth ? `on the ${ORDINAL[r.nth]} ${WEEKDAYS[(r.weekday ?? 1) - 1]}` : `on day ${r.day}`;
  const when =
    r.kind === 'on_close' ? 'As soon as the last one is completed'
    : r.kind === 'daily' ? every('day')
    : r.kind === 'weekly' ? `${every('week')} on ${r.weekdays.map((d) => WEEKDAYS[d - 1].slice(0, 3)).join(', ')}`
    : r.kind === 'monthly' ? `${every('month')} ${on}`
    : `${every('year')} ${on} of ${MONTHS[(r.month ?? 1) - 1]}`;
  const end = r.end_kind === 'after' ? `, ${r.max_runs} time${r.max_runs === 1 ? '' : 's'}` : r.end_kind === 'on' ? `, until ${formatDay(r.end_date)}` : '';
  return `${when}${r.kind === 'on_close' ? '' : ` at ${r.time}`}${end}`;
}

export { api, ApiError } from './api';

export const STATUS_LABEL: Record<TaskStatus, string> = {
  new: 'New',
  in_progress: 'In progress',
  waiting: 'Deferred',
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
  checklist_people: 'changed the people of',
  checklist_list_added: 'added the checklist',
  checklist_list_removed: 'removed the checklist',
  checklist_list_name: 'renamed the checklist',
  checklist_complete: 'finished the checklist',
  created_by: 'changed the creator',
  parent_task_id: 'changed the parent task',
  sprint_id: 'changed the sprint',
  template_id: 'made it part of a recurring task',
  needs_approval: 'changed “Needs approval”',
  require_result: 'changed “Needs a summary”',
  allow_deadline_change: 'changed who may move the deadline',
  deadline_reason_required: 'changed “Reason for a new deadline”',
  deadline_max_changes: 'changed how often the deadline may move',
  deadline_max_date: 'changed the latest deadline',
  deadline_reason: 'gave the reason',
  skip_weekends: 'changed “Skip days off”',
  auto_complete: 'changed “Complete with its subtasks”',
  track_time: 'changed time tracking',
  time_estimate_minutes: 'changed the planned time',
  is_milestone: 'changed the milestone mark',
  story_points: 'changed the story points',
  plan_start: 'changed the planned start',
  plan_end: 'changed the planned end',
  depends_on: 'changed the dependencies',
  custom: 'changed',
  deleted: 'moved the task to the recycle bin',

};

const WORK_FIELD: Record<string, string> = {
  result_added: 'added a summary', result_changed: 'changed a summary', result_removed: 'removed a summary', file_added: 'added the file', file_removed: 'removed the file',
  time_added: 'recorded time', time_changed: 'changed recorded time', time_removed: 'removed recorded time',
};

/** One readable line for a history entry, e.g. "changed the status: New → In review". */
export function describeHistory(h: TaskDetail['history'][number], people: Person[]): string {
  const label = HISTORY_FIELD[h.field] ?? `changed ${h.field}`;
  const show = (v: string | null) => {
    if (v === null || v === '') return 'none';
    if (h.field === 'status') return STATUS_LABEL[v as TaskStatus] ?? v;
    if (h.field === 'priority') return PRIORITY_LABEL[v as TaskPriority] ?? v;
    if (h.field === 'deadline' || h.field === 'deadline_max_date') return formatDateTime(v);
    if (h.field === 'plan_start' || h.field === 'plan_end') return formatDay(v);
    if (h.field === 'time_estimate_minutes') return hoursText(Number(v) * 60);
    if (v === 'true' || v === 'false') return v === 'true' ? 'yes' : 'no';
    if (h.field === 'responsible_id' || h.field === 'created_by') return personById(people, v)?.name ?? 'someone';
    if (h.field === 'helper_ids' || h.field === 'watcher_ids') {
      return v.split(', ').map((id) => personById(people, id)?.name ?? 'someone').join(', ');
    }
    return v;
  };
  if (h.field === 'created' || h.field === 'deleted') return label;
  if (h.field === 'custom' || h.field === 'deadline_reason') return `${label}: ${h.new_value ?? ''}`;
  // Texts the server writes itself: a summary, a file, a time record.
  if (/^(result|file|time)_/.test(h.field) && h.field !== 'time_estimate_minutes') return `${WORK_FIELD[h.field] ?? 'changed'}${h.new_value || h.old_value ? ` “${h.new_value ?? h.old_value}”` : ''}`;
  if (h.field === 'stage_id' || h.field === 'description' || h.field === 'project_id' || h.field === 'parent_task_id' || h.field === 'template_id' || h.field.startsWith('related')) return label;
  if (h.field === 'checklist_assignee') {
    return `${label} “${h.old_value ?? ''}” to ${h.new_value ? personById(people, h.new_value)?.name ?? 'someone' : 'anyone'}`;
  }
  if (h.field === 'checklist_people') return `${label} “${h.old_value ?? ''}”: ${h.new_value ? h.new_value.split(', ').map((id) => personById(people, id)?.name ?? 'someone').join(', ') : 'nobody'}`;
  if (h.field.startsWith('checklist_')) {
    return `${label} “${h.new_value ?? h.old_value ?? ''}”`;
  }
  return `${label}: ${show(h.old_value)} → ${show(h.new_value)}`;
}
