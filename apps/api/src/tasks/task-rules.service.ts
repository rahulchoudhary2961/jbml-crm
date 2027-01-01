import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { OPERATORS, cleanConditions, conditionKeys } from '../automation/conditions.js';
import { customFields } from '../automation/custom.js';
import type { FieldDef } from '../automation/catalogue.js';
import { cleanTiming } from '../automation/timing.js';
import { withCompanyWide } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { PeopleService } from './people.service.js';
import { projectCan, requireProject, requireTaskRight, taskRight, UUID, type Ctx } from './task-access.js';
import { cleanId, cleanInt, cleanText, oneOf, TASK_PRIORITIES, TASK_STATUSES } from './task-fields.js';
import { plannerStages } from './task-list.js';
import { once, PARTS, type Rule, type Scope } from './task-rules.js';
import { TasksService } from './tasks.service.js';

const SCOPES = ['planner', 'project', 'status'] as const;
const RULES = ['notify', 'comment', 'task', 'subtask', 'assign', 'helpers', 'observers', 'status', 'move', 'deadline', 'priority', 'chat', 'post'] as const;
const TRIGGERS = ['status', 'deadline_soon', 'overdue', 'field'] as const;
export const WATCHED = { title: 'Title', description: 'Description', deadline: 'Deadline', responsible_id: 'Assignee', priority: 'Priority', tags: 'Tags', project_id: 'Project', plan_start: 'Planned start', plan_end: 'Planned end' } as const;
const MAX_RULES = 30;
const WHO = (v: string) => (PARTS as readonly string[]).includes(v);

interface Body { scope?: unknown; project_id?: unknown; place?: unknown; kind?: unknown; type?: unknown; config?: Record<string, unknown>; conditions?: unknown; timing?: unknown; after_previous?: unknown; allow_back?: unknown; position?: unknown }

/** Automation of tasks (TSK-21; 21051536): what is set up, and what the timer runs. The engine itself is task-rules.ts. */
@Injectable()
export class TaskRulesService {
  private readonly log = new Logger(TaskRulesService.name);
  constructor(private db: DatabaseService, private tasks: TasksService, private people: PeopleService) {}

  private async fields(client: PoolClient, ctx: Ctx): Promise<FieldDef[]> {
    const own = (await client.query(`SELECT code, label, type, options, visible_to FROM custom_fields WHERE entity = 'task' ORDER BY position, created_at`)).rows;
    return [
      { key: 'title', label: 'Title', type: 'text' }, { key: 'description', label: 'Description', type: 'text' },
      { key: 'status', label: 'Status', type: 'select', options: [['new', 'New'], ['in_progress', 'In progress'], ['waiting', 'Deferred'], ['review', 'In review'], ['done', 'Completed']].map(([id, name]) => ({ id, name })) },
      { key: 'priority', label: 'Priority', type: 'select', options: [['low', 'Low'], ['normal', 'Normal'], ['high', 'High']].map(([id, name]) => ({ id, name })) },
      { key: 'responsible_id', label: 'Assignee', type: 'person' }, { key: 'created_by', label: 'Creator', type: 'person' }, { key: 'helper_ids', label: 'Participants', type: 'person' }, { key: 'watcher_ids', label: 'Observers', type: 'person' },
      { key: 'deadline', label: 'Deadline', type: 'datetime' }, { key: 'overdue', label: 'Overdue', type: 'bool' }, { key: 'tags', label: 'Tags', type: 'text' }, { key: 'created_at', label: 'Created', type: 'datetime' },
      { key: 'plan_start', label: 'Planned start', type: 'date' }, { key: 'plan_end', label: 'Planned end', type: 'date' }, { key: 'time_estimate_minutes', label: 'Time estimate (minutes)', type: 'number' },
      ...customFields(own, ctx.userId),
    ] as FieldDef[];
  }

  private async places(client: PoolClient, ctx: Ctx, scope: Scope, projectId: string | null): Promise<{ id: string; name: string; color?: string | null; status?: string }[]> {
    if (scope === 'status') return [['new', 'New'], ['in_progress', 'In progress'], ['waiting', 'Deferred'], ['review', 'In review'], ['done', 'Completed']].map(([id, name]) => ({ id, name, status: id }));
    if (scope === 'planner') return plannerStages(client, ctx);
    return (await client.query(`SELECT id, name, status FROM project_stages WHERE project_id = $1 ORDER BY position, created_at`, [projectId])).rows;
  }

  private async rows(client: PoolClient, ctx: Ctx, scope: Scope, projectId: string | null) {
    return (await client.query(
      `SELECT id, kind, type, config, conditions, timing, after_previous, allow_back, position, COALESCE(stage_id::text, planner_stage_id::text, status) AS place FROM task_rules
        WHERE scope = $1 AND (CASE WHEN $1 = 'project' THEN project_id = $2 ELSE user_id = $3 END) ORDER BY position, created_at`, [scope, projectId, ctx.userId])).rows;
  }

  async board(ctx: Ctx, q: { scope?: string; project_id?: string }) {
    const scope = oneOf(q.scope ?? 'planner', SCOPES, 'scope');
    const projectId = scope === 'project' ? cleanId(q.project_id, 'project_id') : null;
    return this.db.transaction(async (client) => {
      if (scope === 'project') await requireProject(client, projectId ?? '', 'view', 'see this project');
      const may = await taskRight(client, 'task_automation');
      const rules = await this.rows(client, ctx, scope, projectId);
      return {
        can_edit: may && (scope !== 'project' || (await projectCan(client, projectId!, 'settings'))),
        places: (await this.places(client, ctx, scope, projectId)).map((p) => ({ ...p, rules: rules.filter((r) => r.place === p.id) })),
        fields: await this.fields(client, ctx), operators: OPERATORS, watched: WATCHED, max: MAX_RULES,
      };
    }, ctx);
  }

  /** The newest runs: what was done, what waits, and why something was passed over. */
  async runs(ctx: Ctx, q: { scope?: string; project_id?: string }) {
    const scope = oneOf(q.scope ?? 'planner', SCOPES, 'scope');
    const projectId = scope === 'project' ? cleanId(q.project_id, 'project_id') : null;
    return this.db.transaction(async (client) => {
      if (scope === 'project') await requireProject(client, projectId ?? '', 'view', 'see this project');
      return { runs: (await client.query(
        `SELECT x.id, x.rule_id, x.task_id, t.number AS task_number, t.title AS task_title, x.state, x.note, x.run_at, COALESCE(x.finished_at, x.created_at) AS at, r.kind, r.type, r.config
           FROM task_rules r JOIN task_rule_runs x ON x.rule_id = r.id JOIN tasks t ON t.id = x.task_id
          WHERE r.scope = $1 AND (CASE WHEN $1 = 'project' THEN r.project_id = $2 ELSE r.user_id = $3 END) ORDER BY x.created_at DESC LIMIT 50`, [scope, projectId, ctx.userId])).rows };
    }, ctx);
  }

  private async mayEdit(client: PoolClient, scope: Scope, projectId: string | null) {
    await requireTaskRight(client, 'task_automation', 'set up automation');
    if (scope === 'project') await requireProject(client, projectId ?? '', 'settings', 'change the automation of this project');
  }

  private async clean(client: PoolClient, ctx: Ctx, scope: Scope, projectId: string | null, body: Body) {
    const kind = oneOf(body.kind ?? 'rule', ['rule', 'trigger'] as const, 'kind');
    const c = body.config ?? {};
    const places = await this.places(client, ctx, scope, projectId);
    const place = places.find((p) => p.id === body.place);
    if (!place) throw new NotFoundException('That stage is gone');
    const config: Record<string, unknown> = {};
    const named: string[] = [];
    const list = (v: unknown, what: string) => {
      const ids = [...new Set((Array.isArray(v) ? v : v ? [v] : []).map(String))];
      if (!ids.length || ids.length > 50 || !ids.every((u) => WHO(u) || UUID.test(u))) throw new BadRequestException(what);
      named.push(...ids.filter((u) => !WHO(u)));
      return ids;
    };
    const text = (v: unknown, name: string, max: number) => { const t = cleanText(v, name, max); if (!t) throw new BadRequestException(`${name} cannot be empty`); return t; };
    const days = (v: unknown, needed: boolean) => { const d = cleanInt(v, 'Working days', 0, 365); if (d === null && needed) throw new BadRequestException('Enter the number of working days'); return d; };
    let type: string;
    if (kind === 'trigger') {
      type = oneOf(body.type, TRIGGERS, 'type');
      if (type === 'status') config.status = oneOf(c.status, TASK_STATUSES, 'status');
      else if (type === 'field') config.field = oneOf(c.field, Object.keys(WATCHED) as (keyof typeof WATCHED)[], 'field');
      else if (type === 'deadline_soon') {
        config.unit = oneOf(c.unit ?? 'hours', ['minutes', 'hours', 'days'] as const, 'unit');
        config.amount = cleanInt(c.amount, 'How long before the deadline', 1, 365);
        if (config.amount === null) throw new BadRequestException('Enter how long before the deadline');
      }
      if (type === 'status' && scope === 'status' && config.status === place.id) throw new BadRequestException('A task with that status is already here. Choose another status.');
    } else {
      type = oneOf(body.type, RULES, 'type');
      if (type === 'notify') { config.people = list(c.people, 'Choose who to notify'); config.message = cleanText(c.message, 'The message', 300); }
      else if (type === 'comment' || type === 'post') config.message = text(c.message, type === 'post' ? 'The post' : 'The message', 5000);
      else if (type === 'task' || type === 'subtask') {
        config.title = text(c.title, 'The title', 500);
        config.description = cleanText(c.description, 'The description', 5000);
        config.person = list(c.person ?? 'responsible', 'Choose who the task is for')[0];
        config.days = days(c.days ?? null, false);
      } else if (type === 'assign') config.person = list(c.person, 'Choose who gets the task')[0];
      else if (type === 'helpers' || type === 'observers') config.people = list(c.people, 'Choose who to add');
      else if (type === 'chat') { config.people = list(c.people, 'Choose who is in the chat'); config.title = cleanText(c.title, 'The name of the chat', 100); }
      else if (type === 'status') config.status = oneOf(c.status, TASK_STATUSES, 'status');
      else if (type === 'priority') config.priority = oneOf(c.priority, TASK_PRIORITIES, 'priority');
      else if (type === 'deadline') config.days = days(c.days, true);
      else {
        if (scope === 'status') throw new BadRequestException('Choose “Change the status” here');
        if (!places.some((p) => p.id === c.stage_id)) throw new BadRequestException('Choose the stage');
        config.stage_id = c.stage_id;
      }
      if ((config.status ?? config.stage_id) === place.id) throw new BadRequestException('The task is already there when this rule runs. Choose another one.');
    }
    await this.people.assertMembers(client, named, projectId);
    if (kind === 'rule' && ['assign', 'helpers', 'task', 'subtask'].includes(type)) await this.people.assertMayAssign(client, projectId, named);
    const fields = await this.fields(client, ctx);
    try {
      return {
        kind, type, config, place: place.id,
        conditions: cleanConditions(body.conditions, conditionKeys(fields)),
        timing: kind === 'trigger' ? { kind: 'now' } : cleanTiming(body.timing, fields.filter((f) => f.type === 'date' || f.type === 'datetime').map((f) => f.key)),
        after_previous: body.after_previous !== false, allow_back: body.allow_back === true,
      };
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Check the settings');
    }
  }

  async add(ctx: Ctx, body: Body) {
    const scope = oneOf(body?.scope, SCOPES, 'scope');
    const projectId = scope === 'project' ? cleanId(body.project_id, 'project_id') : null;
    return this.db.transaction(async (client) => {
      await this.mayEdit(client, scope, projectId);
      const r = await this.clean(client, ctx, scope, projectId, body);
      const n = (await this.rows(client, ctx, scope, projectId)).filter((x) => x.place === r.place).length;
      if (n >= MAX_RULES) throw new BadRequestException(`A stage can have at most ${MAX_RULES} rules and triggers`);
      return (await client.query(
        `INSERT INTO task_rules (tenant_id, scope, kind, project_id, user_id, stage_id, planner_stage_id, status, type, config, conditions, timing, after_previous, allow_back, position, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
        [ctx.tenantId, scope, r.kind, projectId, scope === 'project' ? null : ctx.userId, scope === 'project' ? r.place : null, scope === 'planner' ? r.place : null, scope === 'status' ? r.place : null,
          r.type, JSON.stringify(r.config), JSON.stringify(r.conditions), JSON.stringify(r.timing), r.after_previous, r.allow_back, 1000, ctx.userId])).rows[0];
    }, ctx);
  }

  private async open(client: PoolClient, ctx: Ctx, id: string): Promise<Rule> {
    const r = UUID.test(id) ? (await client.query(`SELECT * FROM task_rules WHERE id = $1 AND (user_id IS NULL OR user_id = $2) FOR UPDATE`, [id, ctx.userId])).rows[0] : null;
    if (!r) throw new NotFoundException('Rule not found');
    await this.mayEdit(client, r.scope, r.project_id);
    return r;
  }

  /** Changes a rule, or moves it to another stage or another place in the order. */
  async change(ctx: Ctx, id: string, body: Body) {
    return this.db.transaction(async (client) => {
      const was = await this.open(client, ctx, id);
      const at = was.stage_id ?? was.planner_stage_id ?? was.status;
      const r = await this.clean(client, ctx, was.scope, was.project_id, { kind: was.kind, type: was.type, config: was.config, conditions: was.conditions, timing: was.timing, after_previous: was.after_previous, allow_back: was.allow_back, place: at, ...body });
      if (r.kind !== was.kind) throw new BadRequestException('A rule cannot become a trigger');
      await client.query(`UPDATE task_rules SET stage_id = $2, planner_stage_id = $3, status = $4, type = $5, config = $6, conditions = $7, timing = $8, after_previous = $9, allow_back = $10 WHERE id = $1`,
        [id, was.scope === 'project' ? r.place : null, was.scope === 'planner' ? r.place : null, was.scope === 'status' ? r.place : null, r.type, JSON.stringify(r.config), JSON.stringify(r.conditions), JSON.stringify(r.timing), r.after_previous, r.allow_back]);
      if (body.position !== undefined) {
        const to = cleanInt(body.position, 'position', 0, MAX_RULES) ?? 0;
        const ids = (await this.rows(client, ctx, was.scope, was.project_id)).filter((x) => x.place === r.place && x.kind === was.kind && x.id !== id).map((x) => x.id as string);
        ids.splice(to, 0, id);
        await client.query(`UPDATE task_rules t SET position = o.n FROM unnest($1::uuid[]) WITH ORDINALITY o(id, n) WHERE t.id = o.id`, [ids]);
      }
      return { id };
    }, ctx);
  }

  async remove(ctx: Ctx, id: string) {
    return this.db.transaction(async (client) => {
      await this.open(client, ctx, id);
      // What waited for this rule does not wait for ever: its own turn comes at the next tick.
      await withCompanyWide(client, () => client.query(`UPDATE task_rule_runs SET state = 'due', run_at = now() WHERE state = 'waiting' AND after_run IN (SELECT x.id FROM task_rule_runs x WHERE x.rule_id = $1 AND x.state IN ('due', 'waiting'))`, [id]));
      await client.query(`DELETE FROM task_rules WHERE id = $1`, [id]);
      return { deleted: true };
    }, ctx);
  }

  /** What the timer does for one company: rules whose time has come, and triggers on deadlines. Each in a transaction of its own. */
  async sweep(tenantId: string, now: Date) {
    const sys = { tenantId, system: true };
    const ctx = { tenantId } as Ctx;
    const run = async (fn: (client: PoolClient) => Promise<void>) => {
      try { await this.db.transaction(fn, sys); } catch (e) { this.log.warn(`Task rule in ${tenantId}: ${e instanceof Error ? e.message : e}`); }
    };
    const at = now.toISOString();
    const due = (await this.db.query(`SELECT id FROM task_rule_runs WHERE state = 'due' AND run_at <= $1 ORDER BY run_at, created_at LIMIT 200`, [at], sys)).rows;
    for (const d of due) {
      await run(async (client) => {
        const x = (await client.query(`SELECT id, rule_id, task_id FROM task_rule_runs WHERE id = $1 AND state = 'due' FOR UPDATE SKIP LOCKED`, [d.id])).rows[0];
        if (!x) return;
        const rule = (await client.query(`SELECT * FROM task_rules WHERE id = $1`, [x.rule_id])).rows[0] as Rule;
        await once(this.tasks, client, ctx, rule, x.task_id, x.id);
      });
    }
    const hits = (await this.db.query(
      `SELECT r.id AS rule_id, t.id AS task_id, r.type || ':' || t.deadline AS key FROM task_rules r
         JOIN tasks t ON t.status <> 'done' AND t.deadline IS NOT NULL
          AND (t.project_id = r.project_id OR t.responsible_id = r.user_id OR t.created_by = r.user_id OR (r.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM task_participants p WHERE p.task_id = t.id AND p.user_id = r.user_id)))
        WHERE r.kind = 'trigger'
          AND ((r.type = 'overdue' AND t.deadline <= $1 AND t.deadline > r.created_at)
            OR (r.type = 'deadline_soon' AND t.deadline > $1 AND t.deadline - make_interval(mins => (r.config ->> 'amount')::int * CASE r.config ->> 'unit' WHEN 'days' THEN 1440 WHEN 'hours' THEN 60 ELSE 1 END) <= $1))
          AND NOT EXISTS (SELECT 1 FROM task_rule_runs x WHERE x.rule_id = r.id AND x.task_id = t.id AND x.event_key = r.type || ':' || t.deadline)
        ORDER BY t.deadline LIMIT 200`, [at], sys)).rows;
    for (const h of hits) {
      await run(async (client) => {
        const rule = (await client.query(`SELECT * FROM task_rules WHERE id = $1`, [h.rule_id])).rows[0] as Rule | undefined;
        if (rule) await once(this.tasks, client, ctx, rule, h.task_id, null, h.key);
      });
    }
    await this.db.query(`DELETE FROM task_rule_runs WHERE finished_at < $1::timestamptz - interval '90 days' AND made_task_id IS NULL AND event_key IS NULL`, [at], sys);
  }
}
