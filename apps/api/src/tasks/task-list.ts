import { BadRequestException } from '@nestjs/common';
import { istParts } from '../automation/timing.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import type { Ctx, Q } from './task-access.js';
import { UUID } from './task-access.js';
import { oneOf, RELATED_NAME, RELATED_TABLES, TASK_PRIORITIES, TASK_STATUSES } from './task-fields.js';
import { deadlinePresets } from './working-days.js';

export const TASK_VIEWS = ['involved', 'responsible', 'assisting', 'created', 'following', 'all'] as const;
export const TASK_FILTERS = ['overdue', 'almost', 'due_today', 'deferred', 'open', 'done', 'unread', 'review', 'favourite', 'focus', 'any'] as const;
export const DUE_PRESETS = ['today', 'tomorrow', 'this_week', 'next_week', 'this_month', 'none'] as const;
const NAME_OF = (id: string) => `(SELECT lower(COALESCE(m.full_name, m.email)) FROM tenant_members() m WHERE m.id = ${id})`;
export const TASK_SORTS = { deadline: 't.deadline', created: 't.created_at', updated: 't.activity_at', responsible: NAME_OF('t.responsible_id'), creator: NAME_OF('t.created_by'), project: '(SELECT lower(p.name) FROM projects p WHERE p.id = t.project_id)',
  time: '(SELECT sum(e.seconds) FROM task_time_entries e WHERE e.task_id = t.id)', tags: `NULLIF(lower(array_to_string(t.tags, ',')), '')`, record: `lower(${RELATED_NAME})`, title: 'lower(t.title)', number: 't.number', priority: `array_position(ARRAY['low','normal','high'], t.priority)`, status: `array_position(ARRAY['new','in_progress','waiting','review','done'], t.status)`, completed: 't.completed_at' } as const;
type View = (typeof TASK_VIEWS)[number];
type Filter = (typeof TASK_FILTERS)[number];

/** What the address of the list can ask for. Lists of ids and words are comma separated. */
export type ListQuery = {
  view?: string; filter?: string; project_id?: string; search?: string; skip?: number | string; take?: number | string; sort?: string; dir?: string;
  status?: string; priority?: string; responsible?: string; creator?: string; helper?: string; watcher?: string; tag?: string; due?: string; due_from?: string; due_to?: string;
  created_from?: string; created_to?: string; done_from?: string; done_to?: string; related_type?: string; related_id?: string; flow_id?: string; template_id?: string; sprint_id?: string; timer?: string; favourite?: string; [k: string]: unknown;
};

// Shared by the list and its counts so the numbers on each tab always match the list (TSK-02).
/** Work to do: everything open, and what was completed but still has messages to read (25886923). */
const IS_OPEN = `(t.status <> 'done' OR un.loud > 0)`;
export const IS_OVERDUE = `(t.status <> 'done' AND t.deadline IS NOT NULL AND t.deadline < now())`;
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const DUE_DAY = `(t.deadline AT TIME ZONE 'Asia/Kolkata')::date`;
/** Deferred work and work waiting for review is not chased. */
const IS_ACTIVE = `t.status IN ('new', 'in_progress')`;
const IS_DUE_TODAY = `(t.status <> 'done' AND t.deadline IS NOT NULL AND ${DUE_DAY} = ${TODAY})`;
const part = (role?: string) => `t.id IN (SELECT task_id FROM my_parts()${role ? ` WHERE role = '${role}'` : ''})`;
/** New messages and changes since the person last opened the task, by what their part in it is told (234). */
const UNREAD_JOIN = `LEFT JOIN my_unread() un ON un.task_id = t.id`;
// "Waiting for my review": what this person set, finished by someone else and not yet accepted.
const REVIEW = (me: string) => `(t.status = 'review' AND t.created_by = ${me})`;

const viewClause = (view: View, me: string): string =>
  ({ involved: `(t.responsible_id = ${me} OR t.created_by = ${me} OR ${part()})`, responsible: `t.responsible_id = ${me}`, assisting: part('helper'), created: `t.created_by = ${me}`, following: part('watcher'), all: 'TRUE' })[view];
const filterClause = (filter: Filter | undefined, me: string): string => {
  switch (filter) {
    case 'overdue': return `(${IS_ACTIVE} AND ${IS_OVERDUE})`;
    case 'almost': return `(${IS_ACTIVE} AND ${DUE_DAY} = ${TODAY} + 1)`;
    case 'deferred': return `t.status = 'waiting'`;
    case 'due_today': return IS_DUE_TODAY;
    case 'done': return `t.status = 'done'`;
    case 'unread': return 'COALESCE(un.loud, 0) > 0';
    case 'review': return REVIEW(me);
    case 'favourite': return `COALESCE(us.favourite, false)`;
    // What needs doing now: overdue, due today, or high priority and started.
    case 'focus': return `(${IS_OVERDUE} OR ${IS_DUE_TODAY} OR (t.status <> 'done' AND t.priority = 'high'))`;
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
  (SELECT count(*) FROM task_comments c WHERE c.task_id = t.id AND c.deleted_at IS NULL)::int AS comment_count,
  COALESCE(un.n, 0) AS unread_count, COALESCE(un.loud, 0) AS loud_count, COALESCE(us.favourite, false) AS favourite, COALESCE(us.muted, false) AS muted,
  (SELECT count(*) FROM task_files f WHERE f.task_id = t.id)::int AS file_count,
  (SELECT count(*) FROM tasks s WHERE s.parent_task_id = t.id)::int AS subtask_count,
  (SELECT COALESCE(sum(e.seconds), 0) FROM task_time_entries e WHERE e.task_id = t.id)::int AS time_spent,
  (SELECT min(e.started_at) FROM task_time_entries e WHERE e.task_id = t.id AND e.ended_at IS NULL AND e.user_id = ${me}) AS my_timer_since,
  ARRAY(SELECT e.user_id FROM task_time_entries e WHERE e.task_id = t.id AND e.ended_at IS NULL) AS timer_user_ids,
  t.activity_at AS last_activity_at`;
/** Joins the columns above need. The person's id is $2 here, or the parameter given. */
export const CARD_JOINS = (me: string) => `LEFT JOIN projects pr ON pr.id = t.project_id LEFT JOIN tasks pt0 ON pt0.id = t.parent_task_id LEFT JOIN task_user_state us ON us.task_id = t.id AND us.user_id = ${me} ${UNREAD_JOIN}`;
export const CARD_FROM = `FROM tasks t ${CARD_JOINS('$2::uuid')}`;

const words = (v: unknown) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The WHERE parts of the list's own filters (TSK-16), shared by the list, its counts and the export. `add` binds a value. */
async function clauses(client: Q, ctx: Ctx, q: ListQuery, add: (v: unknown) => string): Promise<string[]> {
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
  if (q.favourite === '1') out.push('COALESCE(us.favourite, false)');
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
  return out;
}

/** The parts of the question the list, the boards and the counts share. */
async function asked(client: Q, ctx: Ctx, q: ListQuery) {
  const view = oneOf(q.view ?? 'involved', TASK_VIEWS, 'view') as View;
  const filter = q.filter ? (oneOf(q.filter, TASK_FILTERS, 'filter') as Filter) : undefined;
  const take = Math.min(Math.max(Number(q.take) || 100, 1), 200);
  const skip = Math.max(Number(q.skip) || 0, 0);
  const params: unknown[] = [ctx.userId];
  const add = (v: unknown) => `$${params.push(v)}`;
  const me = '$1::uuid';
  // $1 (me) is referenced here so its type is known even when the view doesn't use it.
  // Subtasks are included: they have their own owners (only the board hides them).
  const base = [`${me} IS NOT NULL`, ...(await clauses(client, ctx, q, add))].join(' AND ');
  // Statuses chosen in the filter say which tasks to show, done ones included.
  const shown = filterClause(!filter && q.status ? 'any' : filter, me);
  const inView = viewClause(view, me);
  /** Every count uses the same clauses as the list behind it. */
  const bound = [...params];
  const counts = async () => {
    const n = (cond: string, name: string) => `count(*) FILTER (WHERE ${cond})::int AS "${name}"`;
    return (await client.query(
      `SELECT ${TASK_VIEWS.map((v) => n(`${viewClause(v, me)} AND ${IS_OPEN}`, v)).join(', ')},
         ${(['overdue', 'almost', 'due_today', 'deferred', 'open', 'done', 'unread', 'review', 'favourite', 'focus'] as const).map((f) => n(`${inView} AND ${filterClause(f, me)}`, f)).join(', ')}, ${n(`${inView} AND ${shown}`, 'total')}
       FROM tasks t LEFT JOIN task_user_state us ON us.task_id = t.id AND us.user_id = ${me} ${UNREAD_JOIN} WHERE ${base}`,
      bound
    )).rows[0];
  };
  return { view, filter, take, skip, params, add, me, where: `${base} AND ${inView} AND ${shown}`, counts };
}

/** The order a person asked for: any column of the list, their own fields included. */
async function orderOf(client: Q, ctx: Ctx, q: ListQuery): Promise<string | null> {
  if (!q.sort) return null;
  const dir = q.dir === 'desc' ? 'DESC' : 'ASC';
  if (!/^cf_[0-9a-f]{10}$/.test(q.sort)) return `${TASK_SORTS[oneOf(q.sort, Object.keys(TASK_SORTS), 'sort') as keyof typeof TASK_SORTS]} ${dir} NULLS LAST`;
  const d = (await new CustomFieldsService(undefined as never).defs(ctx.tenantId, 'task', client)).find((x) => x.code === q.sort && (!x.visible_to?.length || x.visible_to.includes(ctx.userId)));
  if (!d) return null;
  // A number is not sorted as text.
  return d.type === 'number' || d.type === 'money' ? `(CASE WHEN t.custom ->> '${d.code}' ~ '^-?[0-9]+([.][0-9]+)?$' THEN (t.custom ->> '${d.code}')::numeric END) ${dir} NULLS LAST` : `lower(NULLIF(t.custom ->> '${d.code}', '')) ${dir} NULLS LAST`;
}

export async function listTasks(client: Q, ctx: Ctx, q: ListQuery) {
  const a = await asked(client, ctx, q);
  const { me } = a;
  const order = await orderOf(client, ctx, q);
  const counts = await a.counts();

  // The page is picked first, so the counts in each row are worked out for its rows only.
  const list = await client.query(
    `WITH page AS MATERIALIZED (
       SELECT t.id, row_number() OVER (ORDER BY ${order ?? 't.activity_at DESC'}, t.created_at DESC, t.id) AS n
       FROM tasks t LEFT JOIN task_user_state us ON us.task_id = t.id AND us.user_id = ${me} ${UNREAD_JOIN}
       WHERE ${a.where} ORDER BY n LIMIT ${a.add(a.take)} OFFSET ${a.add(a.skip)})
     SELECT ${CARD_COLUMNS(me)} FROM tasks t ${CARD_JOINS(me)} JOIN page ON page.id = t.id ORDER BY page.n`,
    a.params
  );
  return { tasks: list.rows, counts, view: a.view, filter: a.filter ?? null };
}

export const BOARDS = ['deadline', 'planner', 'status'] as const;
const PER_COLUMN = 30;
export type BoardColumn = { id: string; name: string | null; color?: string | null; /** What a task dropped here gets; absent when none can be dropped. */ deadline?: string | null };

/**
 * The tasks of the list in columns (TSK-02): by deadline, by status, or by the person's own Planner stages. Each column has its own count and
 * its first cards, so a long one hides nothing of the others; `col` with `skip` brings more of one.
 */
export async function boardTasks(client: Q, ctx: Ctx, by: (typeof BOARDS)[number], q: ListQuery & { col?: string }) {
  // By deadline and by status the finished ones have a column of their own.
  const a = await asked(client, ctx, { ...q, filter: q.filter || (by === 'planner' ? undefined : 'any') });
  const { me } = a;
  let columns: BoardColumn[];
  let key: string;
  let usual: string;
  const byDeadline = `t.deadline NULLS LAST, array_position(ARRAY['high','normal','low'], t.priority)`;
  if (by === 'planner') {
    const stages = await plannerStages(client, ctx);
    columns = stages;
    key = `COALESCE(pl.stage_id, ${a.add(stages[0].id)}::uuid)::text`;
    usual = 'COALESCE(pl.moved_at, t.created_at) DESC';
  } else if (by === 'status') {
    columns = TASK_STATUSES.map((id) => ({ id, name: null }));
    key = 't.status';
    usual = `t.completed_at DESC NULLS FIRST, ${byDeadline}`;
  } else {
    const p = await deadlinePresets(client);
    const day = (iso: string) => istParts(new Date(iso)).date;
    columns = [
      { id: 'late', name: 'Overdue' }, { id: 'today', name: 'Due today', deadline: p.today },
      // On the last working day of a week nothing is left to drop a task on but today.
      { id: 'week', name: 'Due this week', ...(day(p.this_week) > day(p.today) ? { deadline: p.this_week } : {}) },
      { id: 'next', name: 'Due next week', deadline: p.next_week }, { id: 'none', name: 'No deadline', deadline: null }, { id: 'later', name: 'Due over two weeks', deadline: p.two_weeks }, { id: 'done', name: 'Completed' },
    ];
    const sunday = `(date_trunc('week', ${TODAY})::date + 6)`;
    key = `CASE WHEN t.status = 'done' THEN 'done' WHEN t.deadline IS NULL THEN 'none' WHEN t.deadline < now() THEN 'late' WHEN ${DUE_DAY} = ${TODAY} THEN 'today' WHEN ${DUE_DAY} <= ${sunday} THEN 'week' WHEN ${DUE_DAY} <= ${sunday} + 7 THEN 'next' ELSE 'later' END`;
    usual = `t.completed_at DESC NULLS FIRST, ${byDeadline}`;
  }
  const order = (await orderOf(client, ctx, q)) ?? usual;
  const col = q.col ? oneOf(q.col, columns.map((c) => c.id), 'col') : null;
  const counts = col ? null : await a.counts();
  const rows = (await client.query(
    `WITH found AS MATERIALIZED (
       SELECT t.id, ${key} AS col, t.created_at, row_number() OVER (PARTITION BY ${key} ORDER BY ${order}, t.created_at DESC, t.id) AS n, count(*) OVER (PARTITION BY ${key})::int AS total
       FROM tasks t LEFT JOIN task_user_state us ON us.task_id = t.id AND us.user_id = ${me} ${UNREAD_JOIN} LEFT JOIN task_planner_places pl ON pl.task_id = t.id AND pl.user_id = ${me}
       WHERE ${a.where}), page AS MATERIALIZED (SELECT * FROM found WHERE n > ${a.add(a.skip)} AND n <= ${a.add(a.skip + PER_COLUMN)} AND (${a.add(col)}::text IS NULL OR col = ${a.add(col)}))
     SELECT page.col, page.total, ${CARD_COLUMNS(me)} FROM tasks t ${CARD_JOINS(me)} JOIN page ON page.id = t.id ORDER BY page.n`,
    a.params
  )).rows;
  return {
    by, counts,
    columns: columns.filter((c) => !col || c.id === col).map((c) => {
      const of = rows.filter((r) => r.col === c.id);
      return { ...c, count: (of[0]?.total ?? 0) as number, tasks: of.map(({ col: _c, total: _t, ...t }) => t) };
    }),
  };
}

/** The person's own Planner stages; the two usual ones are made the first time. Tasks they never moved are in the first. */
export async function plannerStages(client: Q, ctx: Ctx): Promise<{ id: string; name: string; color: string | null }[]> {
  const read = async () => (await client.query(`SELECT id, name, color FROM task_planner_stages WHERE user_id = $1 ORDER BY position, created_at, id`, [ctx.userId])).rows;
  let rows = await read();
  if (!rows.length) {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('planner' || $1 || $2))`, [ctx.tenantId, ctx.userId]);
    rows = await read();
    if (!rows.length) {
      await client.query(`INSERT INTO task_planner_stages (tenant_id, user_id, name, color, position) VALUES ($1, $2, 'Not planned', 'neutral', 0), ($1, $2, 'To be done this week', 'info', 1)`, [ctx.tenantId, ctx.userId]);
      rows = await read();
    }
  }
  return rows;
}
