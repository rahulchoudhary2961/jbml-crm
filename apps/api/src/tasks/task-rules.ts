import type { PoolClient } from 'pg';
import { companyTime } from '../automation/company-time.js';
import { cleanConditions, meets, type Conditions } from '../automation/conditions.js';
import { dueAt, istLabel, type Timing } from '../automation/timing.js';
import { withCompanyWide } from '../common/access.js';
import { openTask, projectCan, type Ctx } from './task-access.js';
import { TASK_STATUSES, type TaskStatus } from './task-fields.js';
import { plannerStages } from './task-list.js';
import type { TasksService } from './tasks.service.js';
import { inWorkingDays } from './working-days.js';

export type Scope = 'project' | 'planner' | 'status';
export type Rule = {
  id: string; scope: Scope; kind: 'rule' | 'trigger'; project_id: string | null; user_id: string | null; stage_id: string | null; planner_stage_id: string | null; status: TaskStatus | null;
  type: string; config: Record<string, any>; conditions: Conditions; timing: Timing; after_previous: boolean; allow_back: boolean; position: number; created_by: string | null; created_at: Date;
};
/** What happened to a task: made, put into another status or column, fields changed, people who came to it, or moved in someone's own Planner. */
export type TaskChange = { created?: boolean; status?: boolean; stage?: boolean; fields?: string[]; joined?: (string | null | undefined)[]; planner?: string };

/** The parts of a task, as people to choose from: "the assignee" rather than a name. */
export const PARTS = ['responsible', 'creator', 'helpers', 'watchers'] as const;
const MAX_DEPTH = 5;
/** So that two rules that undo each other after a while cannot go on for ever. */
const MAX_A_DAY = 20;
const STATUS_WORDS: Record<TaskStatus, string> = { new: 'New', in_progress: 'In progress', waiting: 'Deferred', review: 'In review', done: 'Completed' };
class Skip extends Error {}

/** What is under way in one transaction: how deep, and which rule already ran for which task. Rules can set each other off, but never in a circle. */
const running = new WeakMap<PoolClient, { depth: number; seen: Set<string> }>();

/** The work of someone's own rule is done as that person: what they may not do by hand, their rule may not do either. */
export async function asPerson<T>(client: PoolClient, userId: string, fn: () => Promise<T>, system = false): Promise<T> {
  const was = (await client.query(`SELECT current_setting('app.user_id', true) AS u, current_setting('app.system', true) AS s, current_setting('app.for_person', true) AS p`)).rows[0];
  const set = (u: string, s: string, p: string) => client.query(`SELECT set_config('app.user_id', $1, true), set_config('app.system', $2, true), set_config('app.for_person', $3, true)`, [u, s, p]);
  await set(userId, system ? 'on' : '', '');
  // After an error the savepoint is rolled back, and the settings with it.
  const result = await fn();
  await set(was.u ?? '', was.s ?? '', was.p ?? '');
  return result;
}

const placeOf = (r: Rule) => (r.scope === 'project' ? r.stage_id : r.scope === 'planner' ? r.planner_stage_id : r.status);

/** The task as conditions and timings read it. */
async function recordOf(client: PoolClient, task: Record<string, any>): Promise<Record<string, unknown>> {
  const p = (await client.query(`SELECT COALESCE(array_agg(user_id) FILTER (WHERE role = 'helper'), '{}') AS helper_ids, COALESCE(array_agg(user_id) FILTER (WHERE role = 'watcher'), '{}') AS watcher_ids FROM task_participants WHERE task_id = $1`, [task.id])).rows[0];
  return { ...task, ...p, overdue: task.status !== 'done' && !!task.deadline && new Date(task.deadline) < new Date() };
}

/** Everyone who takes part in the task. */
const involved = async (client: PoolClient, task: Record<string, any>): Promise<string[]> =>
  [...new Set([task.responsible_id, task.created_by, ...(await client.query(`SELECT user_id FROM task_participants WHERE task_id = $1`, [task.id])).rows.map((r) => r.user_id)])];

/** Where the task is now, in the place this rule is about. */
async function whereIs(client: PoolClient, rule: Rule, task: Record<string, any>): Promise<string | null> {
  if (rule.scope === 'status') return task.status;
  if (rule.scope === 'project') return task.project_id === rule.project_id && !task.parent_task_id ? task.stage_id : null;
  return asPerson(client, rule.user_id!, async () =>
    (await client.query(`SELECT stage_id FROM task_planner_places WHERE task_id = $1 AND user_id = $2`, [task.id, rule.user_id])).rows[0]?.stage_id ??
    (await client.query(`SELECT id FROM task_planner_stages WHERE user_id = $1 ORDER BY position, created_at, id LIMIT 1`, [rule.user_id])).rows[0]?.id ?? null);
}

/**
 * The one way in: every change of a task comes here, inside its own transaction (TSK-21). It answers the triggers, and starts the rules of
 * each place the task has just entered. What goes wrong in a rule is written down with the rule; it never undoes the person's own change.
 */
export async function taskChanged(tasks: TasksService, client: PoolClient, ctx: Ctx, taskId: string, ch: TaskChange): Promise<void> {
  const joined = (ch.joined ?? []).filter((u): u is string => !!u);
  if (!ch.created && !ch.status && !ch.stage && !ch.fields?.length && !joined.length && !ch.planner) return;
  await withCompanyWide(client, async () => {
    const any = await client.query(`SELECT 1 FROM task_rules LIMIT 1`);
    if (!any.rows.length) return;
    const task = (await client.query(`SELECT * FROM tasks WHERE id = $1`, [taskId])).rows[0];
    if (!task) return;
    if (ch.fields?.includes('project_id')) {
      await client.query(
        `UPDATE task_rule_runs x SET state = 'cancelled', note = 'The task left the project', finished_at = now() FROM task_rules r
          WHERE r.id = x.rule_id AND x.task_id = $1 AND x.state IN ('due', 'waiting') AND r.scope = 'project' AND r.project_id IS DISTINCT FROM $2`, [taskId, task.project_id]);
    }
    const people = await involved(client, task);
    const rules = (await client.query(
      `SELECT * FROM task_rules WHERE project_id = $1 OR user_id = ANY($2::uuid[]) ORDER BY scope, user_id, position, created_at`, [task.project_id, people])).rows as Rule[];
    if (!rules.length) return;
    const mine = running.get(client) ?? { depth: 0, seen: new Set<string>() };
    if (mine.depth >= MAX_DEPTH) return;
    running.set(client, mine);
    mine.depth++;
    try {
      const groups = new Map<string, Rule[]>();
      for (const r of rules) { const k = `${r.scope}:${r.user_id ?? ''}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
      for (const list of groups.values()) {
        const { scope, user_id: u } = list[0];
        const entered = scope === 'project' ? (ch.created || ch.stage) && !task.parent_task_id
          : scope === 'status' ? ch.created || ch.status || joined.includes(u!)
          : ch.planner === u || ch.created || joined.includes(u!);
        if (entered) await enter(tasks, client, ctx, list, taskId);
        for (const t of list.filter((r) => r.kind === 'trigger')) {
          const hit = t.type === 'status' ? ch.status && t.config.status === task.status : t.type === 'field' && ch.fields?.includes(t.config.field);
          if (hit) await once(tasks, client, ctx, t, taskId, null);
        }
      }
    } finally {
      if (--mine.depth === 0) running.delete(client);
    }
  });
}

/** Starts the rules of the place the task has just come into, and drops what still waited in the place it left. */
async function enter(tasks: TasksService, client: PoolClient, ctx: Ctx, list: Rule[], taskId: string) {
  const task = (await client.query(`SELECT * FROM tasks WHERE id = $1`, [taskId])).rows[0];
  const at = task && (await whereIs(client, list[0], task));
  await client.query(`UPDATE task_rule_runs SET state = 'cancelled', note = 'The task moved on', finished_at = now() WHERE task_id = $1 AND rule_id = ANY($2::uuid[]) AND state IN ('due', 'waiting')`, [taskId, list.map((r) => r.id)]);
  if (!at) return;
  let prev: string | null = null;
  for (const rule of list.filter((r) => r.kind === 'rule' && placeOf(r) === at)) {
    const after = rule.after_previous ? prev : null;
    const held: boolean = after ? (await client.query(`SELECT state IN ('due', 'waiting') AS held FROM task_rule_runs WHERE id = $1`, [after])).rows[0]?.held === true : false;
    const id = (await client.query(`INSERT INTO task_rule_runs (tenant_id, rule_id, task_id, state, after_run) VALUES ($1, $2, $3, 'waiting', $4) RETURNING id`, [ctx.tenantId, rule.id, taskId, after])).rows[0].id as string;
    prev = id;
    if (!held) await plan(tasks, client, ctx, rule, taskId, id, new Date());
    // A rule that moved the task ended this place: the rest of its rules stay behind.
    const left = (await client.query(`SELECT state = 'cancelled' AS gone FROM task_rule_runs WHERE id = $1`, [id])).rows[0]?.gone;
    const now = (await client.query(`SELECT * FROM tasks WHERE id = $1`, [taskId])).rows[0];
    if (left || !now || (await whereIs(client, rule, now)) !== at) return;
  }
}

/** Works out when a run is due: at once, or later by the timer. */
async function plan(tasks: TasksService, client: PoolClient, ctx: Ctx, rule: Rule, taskId: string, runId: string, base: Date) {
  const task = (await client.query(`SELECT * FROM tasks WHERE id = $1`, [taskId])).rows[0];
  const t = await companyTime(client);
  const due = dueAt(rule.timing, { base, record: task, schedule: t.schedule, daysOff: t.daysOff });
  if ('error' in due) return finish(tasks, client, ctx, runId, 'skipped', due.error.replace('The record', 'The task'));
  if (due.at.getTime() > Date.now() + 1000) {
    await client.query(`UPDATE task_rule_runs SET state = 'due', run_at = $2 WHERE id = $1`, [runId, due.at.toISOString()]);
    return;
  }
  await once(tasks, client, ctx, rule, taskId, runId);
}

async function finish(tasks: TasksService, client: PoolClient, ctx: Ctx, runId: string, state: 'done' | 'skipped' | 'failed', note: string | null, made: string | null = null) {
  await client.query(`UPDATE task_rule_runs SET state = $2, note = left($3, 500), made_task_id = $4, finished_at = clock_timestamp() WHERE id = $1 AND state <> 'cancelled'`, [runId, state, note, made]);
  // The rules told to wait for this one. Their own delay starts now.
  for (const w of (await client.query(`SELECT x.id, x.task_id, row_to_json(r) AS rule FROM task_rule_runs x JOIN task_rules r ON r.id = x.rule_id WHERE x.after_run = $1 AND x.state = 'waiting' ORDER BY x.created_at`, [runId])).rows) {
    await plan(tasks, client, ctx, w.rule as Rule, w.task_id, w.id, new Date());
  }
}

/** Runs one rule or trigger for one task and writes down how it went. `runId` is null for a trigger that answers to something just now. */
export async function once(tasks: TasksService, client: PoolClient, ctx: Ctx, rule: Rule, taskId: string, runId: string | null, eventKey: string | null = null): Promise<void> {
  const state = running.get(client) ?? { depth: 0, seen: new Set<string>() };
  running.set(client, state);
  const id = runId ?? (await client.query(`INSERT INTO task_rule_runs (tenant_id, rule_id, task_id, state, event_key) VALUES ($1, $2, $3, 'waiting', $4) ON CONFLICT DO NOTHING RETURNING id`, [ctx.tenantId, rule.id, taskId, eventKey])).rows[0]?.id as string | undefined;
  if (!id) return;
  const key = `${rule.id}:${taskId}`;
  state.depth++;
  try {
    if (state.seen.has(key)) return await finish(tasks, client, ctx, id, 'skipped', 'It already ran for this change');
    state.seen.add(key);
    const often = (await client.query(`SELECT count(*)::int AS n FROM task_rule_runs WHERE task_id = $1 AND rule_id = $2 AND state = 'done' AND created_at > now() - interval '1 day'`, [taskId, rule.id])).rows[0].n as number;
    if (often >= MAX_A_DAY) return await finish(tasks, client, ctx, id, 'skipped', `It already ran ${MAX_A_DAY} times for this task today`);
    let made: string | null = null;
    await client.query('SAVEPOINT task_rule');
    try {
      const task = await openTask(client, taskId);
      if (rule.user_id) {
        if (!(await involved(client, task)).includes(rule.user_id)) throw new Skip('You no longer take part in the task');
        if (!(await client.query(`SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`, [rule.user_id])).rows.length) throw new Skip('The person is no longer active');
      }
      if (!meets(rule.conditions, await recordOf(client, task), new Date())) throw new Skip('The condition was not met');
      const who: Ctx = { tenantId: ctx.tenantId, userId: rule.user_id ?? ctx.userId ?? (await actor(client, rule, task)) };
      if (rule.kind === 'trigger') await pull(tasks, client, who, rule, task);
      else made = rule.user_id ? await asPerson(client, rule.user_id, () => act(tasks, client, who, rule, taskId, id)) : await asPerson(client, who.userId, () => act(tasks, client, who, rule, taskId, id), true); // In the name of someone also when the timer runs it: a chat and a post have an author.
      await client.query('RELEASE SAVEPOINT task_rule');
    } catch (e) {
      await client.query('ROLLBACK TO SAVEPOINT task_rule');
      await client.query('RELEASE SAVEPOINT task_rule');
      return await finish(tasks, client, ctx, id, e instanceof Skip ? 'skipped' : 'failed', e instanceof Error ? e.message : 'It did not work');
    }
    await finish(tasks, client, ctx, id, 'done', null, made);
  } finally {
    if (--state.depth === 0) running.delete(client);
  }
}

/** In whose name a project's rule works when no person set it off: who made it, the owner of the project, or the creator of the task. */
async function actor(client: PoolClient, rule: Rule, task: Record<string, any>): Promise<string> {
  const ids = [rule.created_by, (await client.query(`SELECT user_id FROM project_members WHERE project_id = $1 AND role = 'owner'`, [rule.project_id])).rows[0]?.user_id, task.created_by, task.responsible_id].filter(Boolean);
  return (await client.query(`SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[]) AND status = 'active' ORDER BY array_position($1::uuid[], id) LIMIT 1`, [ids])).rows[0]?.id ?? task.created_by;
}

/** A trigger brings the task to its own place: forward only, unless it may also move it back. */
async function pull(tasks: TasksService, client: PoolClient, ctx: Ctx, rule: Rule, task: Record<string, any>) {
  const from = await whereIs(client, rule, task);
  const to = placeOf(rule)!;
  if (from === to) throw new Skip('The task is already there');
  const order: string[] = rule.scope === 'status' ? [...TASK_STATUSES] : rule.scope === 'project'
    ? (await client.query(`SELECT id FROM project_stages WHERE project_id = $1 ORDER BY position, created_at`, [rule.project_id])).rows.map((s) => s.id)
    : await asPerson(client, rule.user_id!, async () => (await plannerStages(client, ctx)).map((s) => s.id));
  if (from === null && rule.scope === 'project') throw new Skip('The task is not on the board of this project');
  if (!rule.allow_back && order.indexOf(to) < order.indexOf(from!)) throw new Skip('That would move the task back');
  await put(tasks, client, ctx, rule, task.id, to);
}

async function put(tasks: TasksService, client: PoolClient, ctx: Ctx, rule: Rule, taskId: string, to: string) {
  if (rule.scope === 'status') {
    const got = await asPerson(client, rule.user_id!, () => tasks.changeStatus(client, ctx, taskId, to as TaskStatus));
    if (got !== to) throw new Skip(`The task went to “${STATUS_WORDS[got]}” instead`);
  } else if (rule.scope === 'project') {
    const s = (await client.query(`SELECT id, status FROM project_stages WHERE id = $1 AND project_id = $2`, [to, rule.project_id])).rows[0];
    if (!s) throw new Skip('That column is gone');
    await tasks.changeStatus(client, ctx, taskId, s.status, { stageId: s.id, system: true });
  } else {
    await asPerson(client, rule.user_id!, async () => {
      if (!(await client.query(`SELECT 1 FROM task_planner_stages WHERE id = $1 AND user_id = $2`, [to, rule.user_id])).rows.length) throw new Skip('That stage is gone');
      await client.query(`INSERT INTO task_planner_places (tenant_id, user_id, task_id, stage_id) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, task_id) DO UPDATE SET stage_id = EXCLUDED.stage_id, moved_at = now()`, [ctx.tenantId, rule.user_id, taskId, to]);
    });
    await taskChanged(tasks, client, ctx, taskId, { planner: rule.user_id! });
  }
}

/** Does what the rule says. A project's rule works for the project; a person's own rule is already being run as that person. */
async function act(tasks: TasksService, client: PoolClient, ctx: Ctx, rule: Rule, taskId: string, runId: string): Promise<string | null> {
  const c = rule.config;
  const own = !!rule.user_id;
  const opts = own ? {} : { system: true };
  const task = await openTask(client, taskId);
  const { helpers, watchers, names, project } = await withCompanyWide(client, async () => {
    const parts = (await client.query(`SELECT user_id, role FROM task_participants WHERE task_id = $1 ORDER BY user_id`, [taskId])).rows as { user_id: string; role: string }[];
    return {
      helpers: parts.filter((p) => p.role === 'helper').map((p) => p.user_id), watchers: parts.filter((p) => p.role === 'watcher').map((p) => p.user_id),
      names: new Map((await client.query(`SELECT id, COALESCE(full_name, email) AS name FROM project_people() p WHERE status = 'active' AND NOT guest_outside($1, p.id, $2)`, [ctx.tenantId, task.project_id])).rows.map((r) => [r.id as string, r.name as string])),
      project: task.project_id ? (await client.query(`SELECT p.name, p.is_private, ARRAY(SELECT m.user_id FROM project_members m WHERE m.project_id = p.id) AS members FROM projects p WHERE p.id = $1`, [task.project_id])).rows[0] : null,
    };
  });
  const part = (p: unknown): string[] => (p === 'responsible' ? [task.responsible_id] : p === 'creator' ? [task.created_by] : p === 'helpers' ? helpers : p === 'watchers' ? watchers : p ? [String(p as string)] : []);
  // Someone who left the company, or who is not in a private project, is passed over.
  const people = (list: unknown): string[] => [...new Set((Array.isArray(list) ? list : [list]).flatMap(part))].filter((u) => names.has(u) && (!project?.is_private || project.members.includes(u) || part('responsible').concat(part('creator'), helpers, watchers).includes(u)));
  const needed = (list: unknown) => { const p = people(list); if (!p.length) throw new Skip('There is nobody to do this for'); return p; };
  const words: Record<string, string> = {
    title: task.title, number: `#${task.number}`, status: STATUS_WORDS[task.status as TaskStatus], assignee: names.get(task.responsible_id) ?? '', creator: names.get(task.created_by) ?? '',
    deadline: task.deadline ? istLabel(new Date(task.deadline)) : 'no deadline', project: project?.name ?? '', 
  };
  const text = (s: unknown, max: number) => String((s as string) ?? '').replace(/\{(title|number|status|assignee|creator|deadline|project)\}/g, (_m, k: string) => words[k]).trim().slice(0, max);
  const add = async (role: 'helper' | 'watcher') => {
    const now = role === 'helper' ? helpers : watchers;
    const fresh = needed(c.people).filter((u) => !now.includes(u) && u !== task.responsible_id);
    if (!fresh.length) throw new Skip('They already take part in the task');
    await tasks.setParticipantsIn(client, ctx, taskId, { [role === 'helper' ? 'helper_ids' : 'watcher_ids']: [...now, ...fresh] }, opts);
  };

  switch (rule.type) {
    case 'notify':
      await withCompanyWide(client, async () => tasks.tell(client, ctx, taskId, needed(c.people), 'task_rule', text(c.message, 300) || `“${task.title}” is now in ${await placeName(client, rule)}`));
      return null;
    case 'comment':
      await tasks.commentIn(client, ctx, taskId, { body: text(c.message, 5000) });
      return null;
    case 'assign': {
      const [person] = needed(c.person);
      if (person === task.responsible_id) throw new Skip('They already have the task');
      await tasks.updateIn(client, ctx, taskId, { responsible_id: person }, opts);
      return null;
    }
    case 'helpers': await add('helper'); return null;
    case 'observers': await add('watcher'); return null;
    case 'deadline':
      await tasks.updateIn(client, ctx, taskId, { deadline: await inWorkingDays(client, c.days) }, opts);
      return null;
    case 'priority':
      await tasks.updateIn(client, ctx, taskId, { priority: c.priority }, opts);
      return null;
    case 'status': {
      if (task.status === c.status) throw new Skip('The task already has this status');
      const got = await tasks.changeStatus(client, ctx, taskId, c.status, opts);
      if (got !== c.status) throw new Skip(`The task went to “${STATUS_WORDS[got]}” instead`);
      return null;
    }
    case 'move':
      if ((await withCompanyWide(client, () => whereIs(client, rule, task))) === c.stage_id) throw new Skip('The task is already there');
      await withCompanyWide(client, () => put(tasks, client, ctx, rule, taskId, c.stage_id));
      return null;
    case 'task': case 'subtask': {
      // A task a rule made does not make that rule run again, also not after a delay: otherwise it would never stop.
      const loop = await withCompanyWide(client, () => client.query(
        `WITH RECURSIVE up AS (SELECT x.task_id, x.rule_id, 1 AS n FROM task_rule_runs x WHERE x.made_task_id = $1 UNION ALL SELECT x.task_id, x.rule_id, up.n + 1 FROM up JOIN task_rule_runs x ON x.made_task_id = up.task_id WHERE up.n < 50)
         SELECT 1 FROM up WHERE rule_id = $2 OR n >= 50 LIMIT 1`, [taskId, rule.id]));
      if (loop.rows.length) throw new Skip('This rule made the task itself');
      const [person] = needed(c.person ?? 'responsible');
      return await tasks.createIn(client, ctx, {
        title: text(c.title, 500), description: c.description ? text(c.description, 5000) : null, responsible_id: person, project_id: task.project_id,
        ...(rule.type === 'subtask' ? { parent_task_id: taskId } : {}), ...(Number.isInteger(c.days) ? { deadline: await inWorkingDays(client, c.days) } : {}),
      }, { ...opts, enforceCustom: false, ruleRun: runId });
    }
    case 'chat': {
      const named = [...new Set([ctx.userId, ...needed(c.people)])].filter((u) => names.has(u));
      // Guests are only in chats of the project: when someone from outside it is named, the chat is an ordinary one and goes without them.
      const guests = named.every((u) => project?.members.includes(u)) ? [] : (await withCompanyWide(client, () => client.query(`SELECT id FROM project_people() WHERE role = 'guest'`))).rows.map((r) => r.id as string);
      const members = named.filter((u) => !guests.includes(u));
      const name = text(c.title, 100) || task.title.slice(0, 100);
      await withCompanyWide(client, async () => {
        // In the project when everyone is in it; otherwise an ordinary group chat.
        const inside = project && members.every((u) => project.members.includes(u));
        const chat = (await client.query(`INSERT INTO chats (tenant_id, kind, name, created_by, project_id) VALUES ($1, 'group', $2, $3, $4) RETURNING id`, [ctx.tenantId, name, ctx.userId, inside ? task.project_id : null])).rows[0].id as string;
        for (const u of members) await client.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [ctx.tenantId, chat, u]);
        await client.query(`INSERT INTO messages (tenant_id, chat_id, author_id, body, mentions) VALUES ($1, $2, $3, $4, '{}')`, [ctx.tenantId, chat, ctx.userId, `Chat about the task #${task.number} ${task.title}`]);
        await tasks.notify(client, ctx, members, { type: 'chat_added', title: `You were added to the group “${name}”`, link: inside ? `/projects/${task.project_id}?tab=chat&chat=${chat}` : `/messenger?chat=${chat}` });
      });
      return null;
    }
    case 'post': {
      if (!task.project_id) throw new Skip('The task is not in a project, so there is no feed to post in');
      if (own && !(await projectCan(client, task.project_id, 'post_create'))) throw new Error('You do not have permission to publish in the feed of this project');
      await withCompanyWide(client, () => client.query(`INSERT INTO project_posts (tenant_id, project_id, author_id, body, status) VALUES ($1, $2, $3, $4, 'published')`, [ctx.tenantId, task.project_id, ctx.userId, text(c.message, 5000)]));
      return null;
    }
  }
  throw new Error('This kind of rule is not known');
}

async function placeName(client: PoolClient, rule: Rule): Promise<string> {
  if (rule.scope === 'status') return STATUS_WORDS[rule.status!];
  if (rule.scope === 'project') return (await client.query(`SELECT name FROM project_stages WHERE id = $1`, [rule.stage_id])).rows[0]?.name ?? 'its column';
  return asPerson(client, rule.user_id!, async () => (await client.query(`SELECT name FROM task_planner_stages WHERE id = $1`, [rule.planner_stage_id])).rows[0]?.name ?? 'its stage');
}
export { cleanConditions };
