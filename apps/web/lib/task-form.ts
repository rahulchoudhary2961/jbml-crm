// The new-task form and the template form keep the same fields (TSK-01, TSK-07, TSK-13): one draft, two ways to send it.
import { apiUpload } from './documents';
import { api, fromIstInput, toIstInput, type RemindWho, type TaskDetail, type TaskPriority } from './tasks';

export const MAX_TASK_FILES = 20;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

interface Kept { text: string; is_important?: boolean; assignee_id?: string | null; items?: Kept[] }
export interface DraftList {
  key: number;
  name: string;
  /** One item per line. A line starting with "-" goes under the item above; "!" at the end marks it important. */
  text: string;
  /** The items the text was made from, so their assignees are not lost when the text is edited. */
  was?: Kept[];
}
export interface DraftReminder { key: number; recipient: RemindWho; before_minutes: number | null; remind_at: string }
export interface DraftSubtask { key: number; title: string; responsible_id: string }

export interface TaskDraft {
  title: string;
  description: string;
  responsible_id: string;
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
  title: '', description: '', responsible_id: '', helper_ids: [], watcher_ids: [], deadline: '', deadline_days: '', priority: 'normal', project_id: '', tags: '', lists: [], subtasks: [], reminders: [], related: null, custom: {}, flow_id: '',
  needs_approval: false, require_result: false, allow_deadline_change: true, deadline_reason_required: false, deadline_max_changes: '', deadline_max_date: '', skip_weekends: false, auto_complete: false, track_time: false,
  estimate_hours: '', estimate_minutes: '', plan_start: '', plan_end: '', is_milestone: false, story_points: '', ...over,
});

const line = (i: Kept, sub = '') => `${sub}${i.text}${i.is_important ? ' !' : ''}`;
export const listText = (items: Kept[]) => items.flatMap((i) => [line(i), ...(i.items ?? []).map((s) => line(s, '- '))]).join('\n');

export function readList(l: DraftList) {
  const all = (l.was ?? []).flatMap((i) => [i, ...(i.items ?? [])]);
  const out: (Kept & { items: Kept[] })[] = [];
  for (const raw of l.text.split('\n')) {
    let text = raw.trim();
    const sub = /^[-•]\s*/.test(text) && out.length > 0;
    text = text.replace(/^[-•]\s*/, '');
    const is_important = /\s!$/.test(text);
    if (is_important) text = text.replace(/\s!$/, '').trim();
    if (!text) continue;
    const item = { text, is_important, assignee_id: all.find((x) => x.text === text)?.assignee_id ?? null };
    if (sub) out[out.length - 1].items.push(item);
    else out.push({ ...item, items: [] });
  }
  return { name: l.name.trim() || 'Checklist', items: out };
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
  deadline: fromIstInput(d.deadline),
  deadline_max_date: d.allow_deadline_change ? fromIstInput(d.deadline_max_date) : null,
  plan_start: d.plan_start || null,
  plan_end: d.plan_end || null,
});

/** A template has no flow and no dates of its own, only days to the deadline. */
export const templateBody = (d: TaskDraft): Record<string, unknown> => {
  const data = shared(d);
  delete data.flow_id;
  return { ...data, deadline_days: whole(d.deadline_days), subtasks: d.subtasks.filter((s) => s.title.trim()).map((s) => ({ title: s.title.trim(), responsible_id: s.responsible_id || undefined })) };
};

const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v as number));
const bool = (v: unknown, other = false) => (typeof v === 'boolean' ? v : other);
const drafts = (lists: { name: string; items: Kept[] }[]): DraftList[] => lists.map((l) => ({ key: nextKey(), name: l.name, text: listText(l.items), was: l.items }));

/** The draft a template opens with. */
export function draftOfTemplate(title: string, data: Record<string, unknown>): TaskDraft {
  const mins = Number(data.time_estimate_minutes) || 0;
  return emptyDraft({
    title, description: str(data.description), responsible_id: str(data.responsible_id), helper_ids: (data.helper_ids as string[]) ?? [], watcher_ids: (data.watcher_ids as string[]) ?? [],
    deadline_days: str(data.deadline_days), priority: (data.priority as TaskPriority) ?? 'normal', project_id: str(data.project_id), tags: ((data.tags as string[]) ?? []).join(', '),
    lists: drafts((data.checklists as { name: string; items: Kept[] }[]) ?? []),
    subtasks: ((data.subtasks as { title: string; responsible_id?: string }[]) ?? []).map((s) => ({ key: nextKey(), title: s.title, responsible_id: s.responsible_id ?? '' })),
    related: data.related_id ? { type: str(data.related_type), id: str(data.related_id), name: '' } : null, custom: (data.custom as Record<string, unknown>) ?? {},
    needs_approval: bool(data.needs_approval), require_result: bool(data.require_result), allow_deadline_change: bool(data.allow_deadline_change, true), deadline_reason_required: bool(data.deadline_reason_required),
    deadline_max_changes: str(data.deadline_max_changes), skip_weekends: bool(data.skip_weekends), auto_complete: bool(data.auto_complete), track_time: bool(data.track_time),
    estimate_hours: mins >= 60 ? String(Math.floor(mins / 60)) : '', estimate_minutes: mins % 60 ? String(mins % 60) : '', is_milestone: bool(data.is_milestone), story_points: str(data.story_points),
  });
}

/** A copy of a task: everything the form holds, checklists open again. Files, comments and time stay with the first one. */
export function draftOfTask(t: TaskDetail): TaskDraft {
  const plain = (i: TaskDetail['checklist'][number]) => ({ text: i.text, is_important: i.is_important, assignee_id: i.assignee_id });
  return {
    ...draftOfTemplate(`${t.title} (copy)`, {
      ...t, checklists: t.checklists.map((l) => ({ name: l.name, items: l.items.filter((i) => !i.parent_item_id).map((i) => ({ ...plain(i), items: l.items.filter((s) => s.parent_item_id === i.id).map(plain) })) })), subtasks: [],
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
export const sendTaskFile = (taskId: string, file: File, resultId?: string) =>
  apiUpload<TaskDetail>(`/tasks/${taskId}/files?${new URLSearchParams({ name: file.name, type: file.type || 'application/octet-stream', ...(resultId ? { result_id: resultId } : {}) })}`, file, 'POST');

/** Reminders and files go after the task itself exists. Whatever does not go in is named; the task is kept. */
export async function finishTask(taskId: string, files: File[], reminders: DraftReminder[]): Promise<string[]> {
  const problems: string[] = [];
  const why = (e: unknown) => (e instanceof Error ? e.message : 'it could not be saved');
  for (const f of files) await sendTaskFile(taskId, f).catch((e) => problems.push(`${f.name}: ${why(e)}`));
  for (const r of reminders) {
    await api(`/tasks/${taskId}/reminders`, { method: 'POST', body: { recipient: r.recipient, ...(r.before_minutes !== null ? { before_minutes: r.before_minutes } : { remind_at: fromIstInput(r.remind_at) }) } }).catch((e) => problems.push(`Reminder: ${why(e)}`));
  }
  return problems;
}
