// The new-task form and the template form keep the same fields (TSK-01, TSK-07, TSK-13): one draft, two ways to send it.
import { apiUpload } from './documents';
import { api, fromIstInput, toIstInput, type RemindWho, type TaskDetail, type TaskPriority } from './tasks';

export const MAX_TASK_FILES = 100;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

interface Kept { text: string; is_important?: boolean; helper_ids?: string[]; watcher_ids?: string[]; assignee_id?: string | null; items?: Kept[] }
interface KeptList { name: string; numbered?: boolean; helper_ids?: string[]; watcher_ids?: string[]; items: Kept[] }
/** One checklist item in the form. Level 0 is the list itself, 1 is under the nearest 0 above, and so on. */
export interface DraftRow { key: number; text: string; level: number; is_important: boolean; helper_ids: string[]; watcher_ids: string[]; files: File[] }
export interface DraftList { key: number; name: string; numbered: boolean; helper_ids: string[]; watcher_ids: string[]; rows: DraftRow[] }
export interface DraftReminder { key: number; recipient: RemindWho; channel: 'app' | 'email'; before_minutes: number | null; remind_at: string }
export interface DraftSubtask { key: number; title: string; responsible_id: string }

export interface TaskDraft {
  title: string;
  description: string;
  responsible_id: string;
  /** More assignees: each gets a task of their own. */
  more_ids: string[];
  /** On whose behalf; empty is the person who makes it. */
  created_by: string;
  helper_ids: string[];
  watcher_ids: string[];
  /** datetime-local text in IST. */
  deadline: string;
  /** Templates: working out the deadline from the day the task is made. */
  deadline_days: string;
  priority: TaskPriority;
  project_id: string;
  tags: string;
  lists: DraftList[];
  subtasks: DraftSubtask[];
  reminders: DraftReminder[];
  related: { type: string; id: string; name: string } | null;
  custom: Record<string, unknown>;
  flow_id: string;
  needs_approval: boolean;
  require_result: boolean;
  allow_deadline_change: boolean;
  deadline_reason_required: boolean;
  deadline_max_changes: string;
  deadline_max_date: string;
  skip_weekends: boolean;
  auto_complete: boolean;
  track_time: boolean;
  estimate_hours: string;
  estimate_minutes: string;
  plan_start: string;
  plan_end: string;
  is_milestone: boolean;
  story_points: string;
}
let serial = 0;
export const nextKey = () => ++serial;

export const emptyDraft = (over: Partial<TaskDraft> = {}): TaskDraft => ({
  title: '', description: '', responsible_id: '', more_ids: [], created_by: '', helper_ids: [], watcher_ids: [], deadline: '', deadline_days: '', priority: 'normal', project_id: '', tags: '', lists: [], subtasks: [], reminders: [], related: null, custom: {}, flow_id: '',
  needs_approval: false, require_result: false, allow_deadline_change: true, deadline_reason_required: false, deadline_max_changes: '', deadline_max_date: '', skip_weekends: false, auto_complete: false, track_time: false,
  estimate_hours: '', estimate_minutes: '', plan_start: '', plan_end: '', is_milestone: false, story_points: '', ...over,
});

export const newRow = (level = 0): DraftRow => ({ key: nextKey(), text: '', level, is_important: false, helper_ids: [], watcher_ids: [], files: [] });
/** "1", "1.1", "1.2", "2"… for rows in order. */
export function numbersOf(rows: { level: number }[]): string[] {
  const at: number[] = [];
  return rows.map((r) => { at.length = Math.min(at.length, r.level + 1); while (at.length <= r.level) at.push(0); at[r.level]++; return at.join('.'); });
}
const rowsOf = (items: Kept[], level = 0): DraftRow[] =>
  items.flatMap((i) => [{ ...newRow(level), text: i.text, is_important: !!i.is_important, helper_ids: i.helper_ids ?? (i.assignee_id ? [i.assignee_id] : []), watcher_ids: i.watcher_ids ?? [] }, ...rowsOf(i.items ?? [], level + 1)]);
const filled = (l: DraftList) => l.rows.filter((r) => r.text.trim());

export function readList(l: DraftList) {
  const top: Kept[] = [];
  const path: Kept[] = [];
  for (const r of filled(l)) {
    const item: Kept = { text: r.text.trim(), is_important: r.is_important, helper_ids: r.helper_ids, watcher_ids: r.watcher_ids, items: [] };
    path.length = Math.min(path.length, r.level);
    (path.length ? path[path.length - 1].items! : top).push(item);
    path.push(item);
  }
  return { name: l.name.trim() || 'Checklist', numbered: l.numbered, helper_ids: l.helper_ids, watcher_ids: l.watcher_ids, items: top };
}

const whole = (v: string) => (v.trim() === '' ? null : Number(v));
export const readTags = (v: string) => v.split(',').map((t) => t.trim()).filter(Boolean);
export const estimate = (d: Pick<TaskDraft, 'estimate_hours' | 'estimate_minutes'>) => (Number(d.estimate_hours) || 0) * 60 + (Number(d.estimate_minutes) || 0) || null;

/** What both forms send. Empty choices are left out of a template, so a task made from it takes the usual ones. */
function shared(d: TaskDraft): Record<string, unknown> {
  return {
    description: d.description.trim() || null,
    responsible_id: d.responsible_id || undefined,
    helper_ids: d.helper_ids,
    watcher_ids: d.watcher_ids,
    priority: d.priority,
    project_id: d.project_id || undefined,
    tags: readTags(d.tags),
    checklists: d.lists.map(readList).filter((l) => l.items.length),
    related_type: d.related?.type,
    related_id: d.related?.id,
    custom: Object.fromEntries(Object.entries(d.custom).filter(([, v]) => v !== '' && v !== null && v !== undefined)),
    flow_id: d.flow_id || undefined,
    needs_approval: d.needs_approval,
    require_result: d.require_result,
    allow_deadline_change: d.allow_deadline_change,
    deadline_reason_required: d.allow_deadline_change && d.deadline_reason_required,
    deadline_max_changes: d.allow_deadline_change ? whole(d.deadline_max_changes) : null,
    skip_weekends: d.skip_weekends,
    auto_complete: d.auto_complete,
    track_time: d.track_time,
    time_estimate_minutes: estimate(d),
    is_milestone: d.is_milestone,
    story_points: whole(d.story_points),
  };
}

export const taskBody = (d: TaskDraft): Record<string, unknown> => ({
  ...shared(d),
  title: d.title,
  ...(d.more_ids.length && !d.flow_id ? { responsible_id: undefined, responsible_ids: [d.responsible_id, ...d.more_ids] } : {}),
  created_by: d.created_by || undefined,
  deadline: fromIstInput(d.deadline),
  deadline_max_date: d.allow_deadline_change ? fromIstInput(d.deadline_max_date) : null,
  plan_start: d.plan_start || null,
  plan_end: d.plan_end || null,
});

/** A template has no flow and no dates of its own, only days to the deadline. */
export const templateBody = (d: TaskDraft): Record<string, unknown> => {
  const data = shared(d);
  delete data.flow_id;
  const who = [d.responsible_id, ...d.more_ids].filter(Boolean);
  return {
    ...data, responsible_id: who.length === 1 ? who[0] : undefined, responsible_ids: who.length > 1 ? who : undefined, created_by: d.created_by || undefined,
    reminders: d.reminders.filter((r) => r.before_minutes !== null).map(({ recipient, channel, before_minutes }) => ({ recipient, channel, before_minutes })), deadline_days: whole(d.deadline_days), subtasks: d.subtasks.filter((s) => s.title.trim()).map((s) => ({ title: s.title.trim(), responsible_id: s.responsible_id || undefined })),
  };
};

const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v as number));
const bool = (v: unknown, other = false) => (typeof v === 'boolean' ? v : other);
const drafts = (lists: KeptList[]): DraftList[] => lists.map((l) => ({ key: nextKey(), name: l.name, numbered: !!l.numbered, helper_ids: l.helper_ids ?? [], watcher_ids: l.watcher_ids ?? [], rows: rowsOf(l.items) }));

/** The draft a template opens with. */
export function draftOfTemplate(title: string, data: Record<string, unknown>): TaskDraft {
  const mins = Number(data.time_estimate_minutes) || 0;
  const [first, ...more] = (data.responsible_ids as string[] | undefined) ?? [str(data.responsible_id)];
  return emptyDraft({
    title, description: str(data.description), responsible_id: first, more_ids: more, created_by: str(data.created_by),
    reminders: ((data.reminders as Omit<DraftReminder, 'key' | 'remind_at'>[]) ?? []).map((r) => ({ key: nextKey(), recipient: r.recipient, channel: r.channel, before_minutes: r.before_minutes, remind_at: '' })), helper_ids: (data.helper_ids as string[]) ?? [], watcher_ids: (data.watcher_ids as string[]) ?? [],
    deadline_days: str(data.deadline_days), priority: (data.priority as TaskPriority) ?? 'normal', project_id: str(data.project_id), tags: ((data.tags as string[]) ?? []).join(', '),
    lists: drafts((data.checklists as KeptList[]) ?? []),
    subtasks: ((data.subtasks as { title: string; responsible_id?: string }[]) ?? []).map((s) => ({ key: nextKey(), title: s.title, responsible_id: s.responsible_id ?? '' })),
    related: data.related_id ? { type: str(data.related_type), id: str(data.related_id), name: '' } : null, custom: (data.custom as Record<string, unknown>) ?? {},
    needs_approval: bool(data.needs_approval), require_result: bool(data.require_result), allow_deadline_change: bool(data.allow_deadline_change, true), deadline_reason_required: bool(data.deadline_reason_required),
    deadline_max_changes: str(data.deadline_max_changes), skip_weekends: bool(data.skip_weekends), auto_complete: bool(data.auto_complete), track_time: bool(data.track_time),
    estimate_hours: mins >= 60 ? String(Math.floor(mins / 60)) : '', estimate_minutes: mins % 60 ? String(mins % 60) : '', is_milestone: bool(data.is_milestone), story_points: str(data.story_points),
  });
}

/** A copy of a task: everything the form holds, checklists open again. Files, messages and time stay with the first one. */
export function draftOfTask(t: TaskDetail): TaskDraft {
  const nest = (items: TaskDetail['checklist'], parent: string | null = null): Kept[] => items.filter((i) => i.parent_item_id === parent).map((i) => ({ text: i.text, is_important: i.is_important, helper_ids: i.helper_ids, watcher_ids: i.watcher_ids, items: nest(items, i.id) }));
  return {
    ...draftOfTemplate(`${t.title} (copy)`, {
      ...t, checklists: t.checklists.map((l) => ({ name: l.name, numbered: l.numbered, helper_ids: l.helper_ids, watcher_ids: l.watcher_ids, items: nest(l.items) })), subtasks: [], created_by: '', reminders: [], responsible_ids: undefined,
    } as unknown as Record<string, unknown>),
    deadline: toIstInput(t.deadline), deadline_max_date: toIstInput(t.deadline_max_date), plan_start: t.plan_start ?? '', plan_end: t.plan_end ?? '',
    related: t.related_type && t.related_id ? { type: t.related_type, id: t.related_id, name: t.related_name ?? '' } : null,
  };
}

/** Files that can go up, and a plain word about the ones that cannot. */
export function sortTaskFiles(files: File[], have: number): { good: File[]; problems: string[] } {
  const good: File[] = [];
  const problems: string[] = [];
  for (const f of files) {
    if (f.size > MAX_FILE_BYTES) problems.push(`${f.name} is larger than 5 MB.`);
    else if (f.size === 0) problems.push(`${f.name} is empty.`);
    else if (have + good.length >= MAX_TASK_FILES) problems.push(`${f.name}: a task can have at most ${MAX_TASK_FILES} files.`);
    else good.push(f);
  }
  return { good, problems };
}
export const sendTaskFile = (taskId: string, file: File, resultId?: string, itemId?: string, forMessage = false) =>
  apiUpload<TaskDetail>(`/tasks/${taskId}/files?${new URLSearchParams({ name: file.name, type: file.type || 'application/octet-stream', ...(resultId ? { result_id: resultId } : {}), ...(itemId ? { item_id: itemId } : {}), ...(forMessage ? { message: '1' } : {}) })}`, file, 'POST');

/** Reminders and files go after the task itself exists. Whatever does not go in is named; the task is kept. */
export async function finishTask(task: TaskDetail, files: File[], reminders: DraftReminder[], lists: DraftList[] = []): Promise<string[]> {
  const problems: string[] = [];
  for (const id of task.created_ids ?? [task.id]) problems.push(...(await finishOne(id === task.id ? task : await api<TaskDetail>(`/tasks/${id}`), files, reminders, lists)));
  return problems;
}
async function finishOne(task: TaskDetail, files: File[], reminders: DraftReminder[], lists: DraftList[]): Promise<string[]> {
  const taskId = task.id;
  const problems: string[] = [];
  const why = (e: unknown) => (e instanceof Error ? e.message : 'it could not be saved');
  for (const f of files) await sendTaskFile(taskId, f).catch((e) => problems.push(`${f.name}: ${why(e)}`));
  // Items come back in the order they were sent, list by list.
  for (const [i, l] of lists.filter((x) => filled(x).length).entries()) {
    for (const [n, row] of filled(l).entries()) for (const f of row.files) await sendTaskFile(taskId, f, undefined, task.checklists[i]?.items[n]?.id).catch((e) => problems.push(`${f.name}: ${why(e)}`));
  }
  for (const r of reminders) {
    await api(`/tasks/${taskId}/reminders`, { method: 'POST', body: { recipient: r.recipient, channel: r.channel, ...(r.before_minutes !== null ? { before_minutes: r.before_minutes } : { remind_at: fromIstInput(r.remind_at) }) } }).catch((e) => problems.push(`Reminder: ${why(e)}`));
  }
  return problems;
}

const DAY = 86_400_000;
/** Days from start to end, both counted. */
export const daysBetween = (start: string, end: string) => (start && end && end >= start ? String(Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1) : '');
export const endAfter = (start: string, days: number) => (start && days >= 1 && days <= 3650 ? new Date(Date.parse(start) + (days - 1) * DAY).toISOString().slice(0, 10) : '');
