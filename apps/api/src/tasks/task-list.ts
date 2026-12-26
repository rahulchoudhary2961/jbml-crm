import { BadRequestException } from '@nestjs/common';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import type { Ctx, Q } from './task-access.js';
import { UUID } from './task-access.js';
import { oneOf, RELATED_NAME, RELATED_TABLES, TASK_PRIORITIES, TASK_STATUSES } from './task-fields.js';

export const TASK_VIEWS = ['responsible', 'assisting', 'created', 'following', 'all'] as const;
export const TASK_FILTERS = ['overdue', 'due_today', 'open', 'done', 'unread', 'review', 'favourite', 'focus', 'any'] as const;
export const DUE_PRESETS = ['today', 'tomorrow', 'this_week', 'next_week', 'this_month', 'none'] as const;
export const TASK_SORTS = { deadline: 't.deadline', created: 't.created_at', updated: 't.updated_at', title: 'lower(t.title)', number: 't.number', priority: `array_position(ARRAY['low','normal','high'], t.priority)`, status: `array_position(ARRAY['new','in_progress','waiting','review','done'], t.status)`, completed: 't.completed_at' } as const;
type View = (typeof TASK_VIEWS)[number];
type Filter = (typeof TASK_FILTERS)[number];

/** What the address of the list can ask for. Lists of ids and words are comma separated. */
export type ListQuery = {
  view?: string; filter?: string; project_id?: string; search?: string; skip?: number | string; take?: number | string; sort?: string; dir?: string;
  status?: string; priority?: string; responsible?: string; creator?: string; helper?: string; watcher?: string; tag?: string; due?: string; due_from?: string; due_to?: string;
  created_from?: string; created_to?: string; done_from?: string; done_to?: string; related_type?: string; related_id?: string; flow_id?: string; template_id?: string; sprint_id?: string; timer?: string; [k: string]: unknown;
};

// Shared by the list and its counts so the numbers on each tab always match the list (TSK-02).
const IS_OPEN = `t.status <> 'done'`;
export const IS_OVERDUE = `(t.status <> 'done' AND t.deadline IS NOT NULL AND t.deadline < now())`;
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const DUE_DAY = `(t.deadline AT TIME ZONE 'Asia/Kolkata')::date`;
const IS_DUE_TODAY = `(t.status <> 'done' AND t.deadline IS NOT NULL AND ${DUE_DAY} = ${TODAY})`;
const part = (me: string, role?: string) => `EXISTS (SELECT 1 FROM task_participants p WHERE p.task_id = t.id AND p.user_id = ${me}${role ? ` AND p.role = '${role}'` : ''})`;
/** Comments by others since the person last opened the task. A task they take no part in counts nothing. */
const UNREAD = (me: string) => `(SELECT count(*) FROM task_comments c WHERE c.task_id = t.id AND c.author_id <> ${me} AND c.created_at > COALESCE(us.last_read_at, t.created_at)
  AND (us.last_read_at IS NOT NULL OR t.responsible_id = ${me} OR t.created_by = ${me} OR ${part(me)}))`;
// "Waiting for my review": what this person set, finished by someone else and not yet accepted.
const REVIEW = (me: string) => `(t.status = 'review' AND t.created_by = ${me})`;

const viewClause = (view: View, me: string): string =>
  ({ responsible: `t.responsible_id = ${me}`, assisting: part(me, 'helper'), created: `t.created_by = ${me}`, following: part(me, 'watcher'), all: 'TRUE' })[view];
const filterClause = (filter: Filter | undefined, me: string): string => {
  switch (filter) {
    case 'overdue': return IS_OVERDUE;
    case 'due_today': return IS_DUE_TODAY;
    case 'done': return `t.status = 'done'`;
    case 'unread': return `${UNREAD(me)} > 0`;
    case 'review': return REVIEW(me);
    case 'favourite': return `COALESCE(us.favourite, false)`;
    // What needs doing now: overdue, due today, or high priority and started.
    case 'focus': return `(${IS_OVERDUE} OR ${IS_DUE_TODAY} OR (${IS_OPEN} AND t.priority = 'high'))`;
    case 'any': return 'TRUE';
    // No filter shows open tasks, the same set the tab counts.
    default: return IS_OPEN;
  }
};

/** Columns of a task row in lists and on boards. `me` is the SQL of the person's id. */
export const CARD_COLUMNS = (me: string) => `
  t.id, t.number, t.title, t.status, t.priority, t.deadline, t.completed_at, t.tags, t.responsible_id, t.created_by, t.project_id, t.stage_id, t.parent_task_id,
  t.related_type, t.related_id, ${RELATED_NAME} AS related_name, t.board_position, t.created_at, t.updated_at, t.needs_approval, t.track_time, t.time_estimate_minutes,
  t.is_milestone, t.plan_start, t.plan_end, t.story_points, t.sprint_id, t.in_scrum, t.flow_id, t.flow_waiting, t.custom, t.template_id IS NOT NULL AND EXISTS (SELECT 1 FROM task_templates tr WHERE tr.id = t.template_id AND tr.repeat IS NOT NULL) AS repeats,
  ${IS_OVERDUE} AS is_overdue, pr.name AS project_name, pt0.title AS parent_name,
  (SELECT count(*) FROM task_checklist_items c WHERE c.task_id = t.id)::int AS checklist_total,
  (SELECT count(*) FROM task_checklist_items c WHERE c.task_id = t.id AND c.is_done)::int AS checklist_done,
  (SELECT count(*) FROM task_comments c WHERE c.task_id = t.id)::int AS comment_count,
  ${UNREAD(me)}::int AS unread_count, COALESCE(us.favourite, false) AS favourite, COALESCE(us.muted, false) AS muted,
  (SELECT count(*) FROM task_files f WHERE f.task_id = t.id)::int AS file_count,
  (SELECT count(*) FROM tasks s WHERE s.parent_task_id = t.id)::int AS subtask_count,
  (SELECT COALESCE(sum(e.seconds), 0) FROM task_time_entries e WHERE e.task_id = t.id)::int AS time_spent,
  (SELECT min(e.started_at) FROM task_time_entries e WHERE e.task_id = t.id AND e.ended_at IS NULL AND e.user_id = ${me}) AS my_timer_since,
  ARRAY(SELECT e.user_id FROM task_time_entries e WHERE e.task_id = t.id AND e.ended_at IS NULL) AS timer_user_ids,
  (SELECT h.created_at FROM task_history h WHERE h.task_id = t.id ORDER BY h.created_at DESC LIMIT 1) AS last_activity_at`;
/** Joins the columns above need. The person's id is $2 here, or the parameter given. */
export const CARD_JOINS = (me: string) => `LEFT JOIN projects pr ON pr.id = t.project_id LEFT JOIN tasks pt0 ON pt0.id = t.parent_task_id LEFT JOIN task_user_state us ON us.task_id = t.id AND us.user_id = ${me}`;
export const CARD_FROM = `FROM tasks t ${CARD_JOINS('$2::uuid')}`;

const words = (v: unknown) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The WHERE parts of the list's own filters (TSK-16), shared by the list, its counts and the export. `add` binds a value. */
async function clauses(client: Q, ctx: Ctx, q: ListQuery, add: (v: unknown) => string, me: string): Promise<string[]> {
  const out: string[] = [];
  const ids = (v: unknown, name: string) => {
    const list = words(v).map((x) => (x === 'me' ? ctx.userId : x));
    if (list.some((x) => !UUID.test(x))) throw new BadRequestException(`${name} is not a known id`);
    return list;
  };
  const people = (v: unknown, sql: (list: string) => string) => {
    const list = ids(v, 'Person');
    if (list.length) out.push(sql(`${add(list)}::uuid[]`));
  };
  if (q.project_id === 'none') out.push('t.project_id IS NULL');
  else if (q.project_id) out.push(`t.project_id = ANY(${add(ids(q.project_id, 'Project'))}::uuid[])`);
  people(q.responsible, (l) => `t.responsible_id = ANY(${l})`);
  people(q.creator, (l) => `t.created_by = ANY(${l})`);
  for (const role of ['helper', 'watcher'] as const) people(q[role], (l) => `EXISTS (SELECT 1 FROM task_participants p WHERE p.task_id = t.id AND p.role = '${role}' AND p.user_id = ANY(${l}))`);
  if (q.status) out.push(`t.status = ANY(${add(words(q.status).map((s) => oneOf(s, TASK_STATUSES, 'status')))}::text[])`);
  if (q.priority) out.push(`t.priority = ANY(${add(words(q.priority).map((s) => oneOf(s, TASK_PRIORITIES, 'priority')))}::text[])`);
  if (q.tag) out.push(`EXISTS (SELECT 1 FROM unnest(t.tags) x WHERE lower(x) = ANY(${add(words(q.tag).map((x) => x.toLowerCase()))}::text[]))`);
  if (q.related_type) out.push(`t.related_type = ${add(oneOf(q.related_type, Object.keys(RELATED_TABLES), 'related_type'))}`);
  for (const [k, col] of [['related_id', 'related_id'], ['flow_id', 'flow_id'], ['template_id', 'template_id'], ['sprint_id', 'sprint_id']] as const) if (q[k]) out.push(`t.${col} = ANY(${add(ids(q[k], k))}::uuid[])`);
  if (q.timer === '1') out.push(`EXISTS (SELECT 1 FROM task_time_entries e WHERE e.task_id = t.id AND e.ended_at IS NULL)`);
  if (q.due) {
    const week = `date_trunc('week', ${TODAY})::date`;
    out.push({
      today: `${DUE_DAY} = ${TODAY}`, tomorrow: `${DUE_DAY} = ${TODAY} + 1`, this_week: `${DUE_DAY} BETWEEN ${week} AND ${week} + 6`, next_week: `${DUE_DAY} BETWEEN ${week} + 7 AND ${week} + 13`,
      this_month: `date_trunc('month', ${DUE_DAY}) = date_trunc('month', ${TODAY})`, none: 't.deadline IS NULL',
    }[oneOf(q.due, DUE_PRESETS, 'due')]);
  }
  for (const [from, to, col] of [['due_from', 'due_to', 'deadline'], ['created_from', 'created_to', 'created_at'], ['done_from', 'done_to', 'completed_at']] as const) {
    for (const [k, op] of [[from, '>='], [to, '<=']] as const) {
      const v = q[k];
      if (!v) continue;
      if (typeof v !== 'string' || !DATE.test(v)) throw new BadRequestException(`${k} must be a date, e.g. 2026-12-04`);
      out.push(`(t.${col} AT TIME ZONE 'Asia/Kolkata')::date ${op} ${add(v)}::date`);
    }
  }
  const search = typeof q.search === 'string' ? q.search.trim().slice(0, 200) : '';
  if (search) {
    const like = `${add(`%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)}::text`;
    const number = /^#?(\d{1,9})$/.exec(search);
    // Title, description, number, project, tags, people, checklist text and the linked record's name.
    out.push(`(t.title ILIKE ${like} OR t.description ILIKE ${like} ${number ? `OR t.number = ${add(Number(number[1]))}::int` : ''}
      OR t.project_id IN (SELECT id FROM projects WHERE name ILIKE ${like}) OR EXISTS (SELECT 1 FROM unnest(t.tags) x WHERE x ILIKE ${like})
      OR EXISTS (SELECT 1 FROM tenant_members() m WHERE (m.full_name ILIKE ${like} OR m.email ILIKE ${like}) AND (m.id IN (t.responsible_id, t.created_by) OR EXISTS (SELECT 1 FROM task_participants p WHERE p.task_id = t.id AND p.user_id = m.id)))
      OR EXISTS (SELECT 1 FROM task_checklist_items c WHERE c.task_id = t.id AND c.text ILIKE ${like}) OR ${RELATED_NAME} ILIKE ${like})`);
  }
  const custom = Object.entries(q).filter(([k, v]) => /^cf_[0-9a-f]{10}$/.test(k) && typeof v === 'string' && v !== '');
  if (custom.length) {
    const defs = await new CustomFieldsService(undefined as never).defs(ctx.tenantId, 'task', client);
    for (const [code, v] of custom) {
      // A filter on a field that has since been removed, or is kept from this person, finds nothing rather than everything.
      const d = defs.find((x) => x.code === code && (!x.visible_to?.length || x.visible_to.includes(ctx.userId)));
      const val = d ? add(v) : '';
      if (!d) out.push('FALSE');
      else if (d.type === 'multilist') out.push(`t.custom -> '${code}' ? ${val}`);
      else if (d.type === 'text' || d.type === 'address' || d.type === 'url') out.push(`t.custom ->> '${code}' ILIKE '%' || ${val} || '%'`);
      else out.push(`t.custom ->> '${code}' = ${val}`);
    }
  }
  void me;
  return out;
}

export async function listTasks(client: Q, ctx: Ctx, q: ListQuery) {
  const view = oneOf(q.view ?? 'responsible', TASK_VIEWS, 'view') as View;
  const filter = q.filter ? (oneOf(q.filter, TASK_FILTERS, 'filter') as Filter) : undefined;
  const take = Math.min(Math.max(Number(q.take) || 100, 1), 200);
  const skip = Math.max(Number(q.skip) || 0, 0);
  const sort = q.sort ? TASK_SORTS[oneOf(q.sort, Object.keys(TASK_SORTS), 'sort') as keyof typeof TASK_SORTS] : null;
  const dir = q.dir === 'desc' ? 'DESC' : 'ASC';
  const params: unknown[] = [ctx.userId];
  const me = '$1::uuid';
  // $1 (me) is referenced here so its type is known even when the view doesn't use it.
  // Subtasks are included: they have their own owners (only the board hides them).
  const base = [`${me} IS NOT NULL`, ...(await clauses(client, ctx, q, (v) => `$${params.push(v)}`, me))].join(' AND ');
  // Statuses chosen in the filter say which tasks to show, done ones included.
  const effective = !filter && q.status ? 'any' : filter;
  const shown = filterClause(effective, me);
  const from = `FROM tasks t ${CARD_JOINS(me)}`;

  // The page is picked first, so the counts in each row are worked out for its rows only.
  const list = await client.query(
    `WITH page AS MATERIALIZED (
       SELECT t.id, row_number() OVER (ORDER BY ${sort ? `${sort} ${dir} NULLS LAST` : `(t.status = 'done'), t.deadline NULLS LAST`}, t.created_at DESC, t.id) AS n
       FROM tasks t LEFT JOIN task_user_state us ON us.task_id = t.id AND us.user_id = ${me}
       WHERE ${base} AND ${viewClause(view, me)} AND ${shown} ORDER BY n LIMIT $${params.length + 1} OFFSET $${params.length + 2})
     SELECT ${CARD_COLUMNS(me)} ${from} JOIN page ON page.id = t.id ORDER BY page.n`,
    [...params, take, skip]
  );
  // Every count uses the same clauses as the list behind it.
  const n = (cond: string, name: string) => `count(*) FILTER (WHERE ${cond})::int AS "${name}"`;
  const inView = viewClause(view, me);
  const counts = await client.query(
    `SELECT ${TASK_VIEWS.map((v) => n(`${viewClause(v, me)} AND ${IS_OPEN}`, v)).join(', ')},
       ${(['overdue', 'due_today', 'open', 'done', 'unread', 'review', 'favourite', 'focus'] as const).map((f) => n(`${inView} AND ${filterClause(f, me)}`, f)).join(', ')}, ${n(`${inView} AND ${shown}`, 'total')}
     FROM tasks t LEFT JOIN task_user_state us ON us.task_id = t.id AND us.user_id = ${me} WHERE ${base}`,
    params
  );
  return { tasks: list.rows, counts: counts.rows[0], view, filter: filter ?? null };
}
