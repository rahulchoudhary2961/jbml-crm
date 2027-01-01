import type { Condition, FieldDef } from './automation';
import { formatDateTime, personById, STATUS_LABEL, type Person, type TaskStatus } from './tasks';

/** Automation of tasks (TSK-21): rules and triggers on the stages of a project, of one's own Planner, and on the statuses of one's tasks. */
export interface RuleConfig { people?: string[]; person?: string; message?: string | null; title?: string | null; description?: string | null; days?: number | null; status?: string; stage_id?: string; priority?: string; amount?: number; unit?: string; field?: string }
export type RuleScope = 'planner' | 'project' | 'status';
export interface RuleTiming { kind: 'now' | 'delay' | 'date' | 'exact'; amount?: number; unit?: 'minutes' | 'hours' | 'days'; field?: string; direction?: 'before' | 'after'; at?: string | null; exact?: string; work_hours?: boolean }
export interface TaskRule {
  id: string; kind: 'rule' | 'trigger'; type: string; config: RuleConfig; conditions: Condition[][]; timing: RuleTiming; after_previous: boolean; allow_back: boolean; place: string;
}
export interface RulePlace { id: string; name: string; color?: string | null; rules: TaskRule[] }
export interface RuleBoard { can_edit: boolean; places: RulePlace[]; fields: FieldDef[]; operators: Record<string, string>; watched: Record<string, string>; max: number }
export interface RuleRun { id: string; rule_id: string; task_id: string; task_number: number; task_title: string; state: 'waiting' | 'due' | 'done' | 'skipped' | 'failed' | 'cancelled'; note: string | null; run_at: string | null; at: string; kind: 'rule' | 'trigger'; type: string; config: RuleConfig }

/** The groups of the documents: "For employee" and "Triggers" (21051536). */
export const RULE_KINDS: { group: string; items: [string, string, string][] }[] = [
  { group: 'Messages', items: [['notify', 'Notify someone', 'A notification in the app'], ['comment', 'Write in the task chat', 'A message everyone on the task sees'], ['chat', 'Create a group chat', 'With the people you choose'], ['post', 'Post in the project feed', 'For tasks in a project']] },
  { group: 'Tasks', items: [['task', 'Create a task', 'In the same project'], ['subtask', 'Create a subtask', 'Under this task'], ['status', 'Change the status', ''], ['move', 'Move to another stage', ''], ['deadline', 'Set the deadline', 'Some working days from then'], ['priority', 'Change the priority', '']] },
  { group: 'People', items: [['assign', 'Change the assignee', ''], ['helpers', 'Add participants', ''], ['observers', 'Add observers', '']] },
];
export const TRIGGER_KINDS: [string, string, string][] = [
  ['status', 'The status changes', 'To the one you choose'], ['deadline_soon', 'The deadline is near', 'Some time before it'], ['overdue', 'The task is overdue', 'When the deadline passes'], ['field', 'A field changes', 'For example the assignee or the priority'],
];
export const PART_LABEL: Record<string, string> = { responsible: 'the assignee', creator: 'the creator', helpers: 'the participants', watchers: 'the observers' };
export const STATE_LABEL: Record<RuleRun['state'], string> = { waiting: 'Waits for the rule before it', due: 'Waits for its time', done: 'Done', skipped: 'Passed over', failed: 'Failed', cancelled: 'Dropped' };

const days = (n: number) => (n === 0 ? 'today' : `${n} working day${n === 1 ? '' : 's'} later`);
export function ruleText(r: Pick<TaskRule, 'kind' | 'type' | 'config'>, people: Person[], places: { id: string; name: string }[] = [], watched: Record<string, string> = {}): string {
  const c = r.config;
  const one = (p: string) => PART_LABEL[p] ?? personById(people, p)?.name ?? 'someone who has left';
  const who = (Array.isArray(c.people) ? c.people : c.person ? [c.person] : []).map(one).join(', ');
  const quoted = (s: unknown) => (s ? `: “${String(s).slice(0, 80)}”` : '');
  if (r.kind === 'trigger') {
    if (r.type === 'status') return `When the status becomes ${STATUS_LABEL[c.status as TaskStatus]}`;
    if (r.type === 'deadline_soon') return `${c.amount} ${c.amount === 1 ? String(c.unit).replace(/s$/, '') : c.unit} before the deadline`;
    return r.type === 'overdue' ? 'When the task is overdue' : `When this changes: ${(watched[c.field ?? ''] ?? c.field ?? '').toLowerCase()}`;
  }
  switch (r.type) {
    case 'notify': return `Notify ${who}${quoted(c.message)}`;
    case 'comment': return `Write in the task chat${quoted(c.message)}`;
    case 'post': return `Post in the project feed${quoted(c.message)}`;
    case 'chat': return `Create a group chat with ${who}`;
    case 'task': case 'subtask': return `Create the ${r.type} “${c.title}” for ${who}${typeof c.days === 'number' ? `, due ${days(c.days)}` : ''}`;
    case 'assign': return `Give the task to ${who}`;
    case 'helpers': return `Add ${who} as participant${c.people?.length === 1 ? '' : 's'}`;
    case 'observers': return `Add ${who} as observer${c.people?.length === 1 ? '' : 's'}`;
    case 'status': return `Change the status to ${STATUS_LABEL[c.status as TaskStatus]}`;
    case 'priority': return `Change the priority to ${c.priority}`;
    case 'deadline': return `Set the deadline to ${days(c.days ?? 0)}`;
    case 'move': return `Move to “${places.find((p) => p.id === c.stage_id)?.name ?? 'a stage that is gone'}”`;
  }
  return r.type;
}

export function timingText(t: RuleTiming, fields: FieldDef[]): string {
  const n = (a: number, u: string) => `${a} ${a === 1 ? u.replace(/s$/, '') : u}`;
  const base = t.kind === 'now' ? 'At once' : t.kind === 'delay' ? `After ${n(t.amount ?? 0, t.unit ?? 'minutes')}` : t.kind === 'exact' ? `On ${formatDateTime(`${t.exact}:00+05:30`)}`
    : `${t.amount ? `${n(t.amount, t.unit ?? 'days')} ${t.direction} ` : 'At '}the ${(fields.find((f) => f.key === t.field)?.label ?? 'date').toLowerCase()}${t.at ? `, at ${t.at}` : ''}`;
  return base + (t.work_hours ? ', in working hours' : '');
}
