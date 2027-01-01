import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { withCompanyWide } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { PeopleService } from './people.service.js';
import { openTask, requireProject, isAdmin, taskRight, UUID, type Ctx } from './task-access.js';
import { cleanId, cleanIds, cleanInt, cleanText, oneOf } from './task-fields.js';
import { TasksService } from './tasks.service.js';

/** Flows (TSK-20): a queue of similar tasks that a team works through. Everyone sends tasks; its owner and roles with the right set it up. */
@Injectable()
export class FlowsService {
  constructor(private db: DatabaseService, private people: PeopleService, private tasks: TasksService) {}

  private async read(client: PoolClient, ctx: Ctx, id?: string) {
    // Efficiency: the share of the flow's tasks of the last 30 days that did not go over their deadline. Counted for the whole company, or
    // people with narrower rights would read different numbers off the same flow.
    const r = await withCompanyWide(client, () => client.query(
      `SELECT f.id, f.name, f.description, f.project_id, p.name AS project_name, p.is_private, f.owner_id, f.distribution, f.planned_days, f.min_efficiency, f.active, f.created_by,
              ARRAY(SELECT m.user_id FROM task_flow_members m WHERE m.flow_id = f.id ORDER BY m.position, m.user_id) AS member_ids, n.*
         FROM task_flows f LEFT JOIN projects p ON p.id = f.project_id
         CROSS JOIN LATERAL (
           SELECT count(*) FILTER (WHERE t.flow_waiting AND t.status <> 'done')::int AS waiting, count(*) FILTER (WHERE NOT t.flow_waiting AND t.status <> 'done')::int AS in_work,
                  count(*) FILTER (WHERE t.status = 'done')::int AS done, count(*) FILTER (WHERE x.recent)::int AS recent,
                  round(100.0 * count(*) FILTER (WHERE x.recent AND NOT x.late) / NULLIF(count(*) FILTER (WHERE x.recent), 0))::int AS efficiency,
                  round(avg(extract(epoch FROM t.completed_at - t.created_at)) FILTER (WHERE t.status = 'done' AND x.recent) / 3600)::int AS avg_hours
             FROM tasks t CROSS JOIN LATERAL (SELECT t.status <> 'done' OR t.completed_at > now() - interval '30 days' AS recent,
                  EXISTS (SELECT 1 FROM task_overdues o WHERE o.task_id = t.id) OR COALESCE(t.status <> 'done' AND t.deadline < now(), false) AS late) x WHERE t.flow_id = f.id) n
        WHERE $1::uuid IS NULL OR f.id = $1 ORDER BY f.active DESC, lower(f.name)`, [id ?? null]));
    const manage = await isAdmin(client);
    const visible = new Set((await client.query(`SELECT id FROM projects`)).rows.map((p) => p.id as string));
    return {
      flows: r.rows.map(({ is_private: _p, ...f }) => ({
        ...f, project_name: visible.has(f.project_id) ? f.project_name : null, can_edit: manage || f.owner_id === ctx.userId, is_member: f.member_ids.includes(ctx.userId),
        below_limit: f.efficiency !== null && f.efficiency < f.min_efficiency,
      })),
      can_create: await taskRight(client, 'task_flows'),
    };
  }

  async list(ctx: Ctx) {
    return this.db.transaction((client) => this.read(client, ctx), ctx);
  }

  async save(ctx: Ctx, id: string | null, body: Record<string, unknown>) {
    return this.db.transaction(async (client) => {
      const cur = id ? (await client.query(`SELECT * FROM task_flows WHERE id = $1 FOR UPDATE`, [cleanId(id, 'Flow')])).rows[0] : null;
      if (id && !cur) throw new NotFoundException('Flow not found');
      if (id ? cur?.owner_id !== ctx.userId && !(await isAdmin(client)) : !(await taskRight(client, 'task_flows'))) throw new ForbiddenException(id ? 'You do not have permission to change this flow' : 'You do not have permission to create flows');
      const v = <T>(k: string, clean: (x: unknown) => T, otherwise: T): T => (body?.[k] !== undefined ? clean(body[k]) : cur ? cur[k] : otherwise);
      const row = {
        name: v('name', (x) => cleanText(x, 'The name', 100), null), description: v('description', (x) => cleanText(x, 'The description', 2000), null),
        project_id: v('project_id', (x) => cleanId(x, 'project_id'), null), owner_id: v('owner_id', (x) => cleanId(x, 'owner_id') ?? ctx.userId, ctx.userId),
        distribution: v('distribution', (x) => oneOf(x, ['queue', 'manual', 'self'] as const, 'distribution') as string, 'queue'),
        planned_days: v('planned_days', (x) => cleanInt(x, 'Working days per task', 1, 365) ?? 1, 1), min_efficiency: v('min_efficiency', (x) => cleanInt(x, 'The efficiency limit', 1, 100) ?? 80, 80),
        active: v('active', (x) => x === true, true),
      };
      if (!row.name) throw new BadRequestException('Give the flow a name');
      const members = body?.member_ids !== undefined || !cur ? cleanIds(body?.member_ids, 'member_ids') : null;
      if (members && !members.length) throw new BadRequestException('Add at least one person to the flow');
      if (members && members.length > 100) throw new BadRequestException('A flow can have at most 100 people');
      await this.people.assertMembers(client, [row.owner_id === cur?.owner_id ? null : row.owner_id, ...(members ?? [])]);
      if (row.project_id && row.project_id !== cur?.project_id) await requireProject(client, row.project_id, 'settings', 'use that project for a flow');
      const cols = Object.keys(row);
      try {
        id = (cur
          ? await client.query(`UPDATE task_flows SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING id`, [id, ...Object.values(row)])
          : await client.query(`INSERT INTO task_flows (${cols.join(', ')}, tenant_id, created_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 2}) RETURNING id`, [...Object.values(row), ctx.tenantId, ctx.userId])
        ).rows[0].id as string;
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new ConflictException(`There is already a flow called “${row.name}”`);
        throw err;
      }
      if (members) {
        await client.query(`DELETE FROM task_flow_members WHERE flow_id = $1`, [id]);
        await client.query(`INSERT INTO task_flow_members (tenant_id, flow_id, user_id, position) SELECT $1, $2, u, n FROM unnest($3::uuid[]) WITH ORDINALITY x(u, n)`, [ctx.tenantId, id, members]);
      }
      // The people of a flow work in its project, so they are in it.
      if (row.project_id) await client.query(
        `INSERT INTO project_members (tenant_id, project_id, user_id) SELECT $1, $2, u FROM (SELECT user_id AS u FROM task_flow_members WHERE flow_id = $3 UNION SELECT $4::uuid) x ON CONFLICT DO NOTHING`, [ctx.tenantId, row.project_id, id, row.owner_id]);
      return (await this.read(client, ctx, id)).flows[0];
    }, ctx);
  }

  async remove(ctx: Ctx, id: string) {
    return this.db.transaction(async (client) => {
      const f = UUID.test(id) ? (await client.query(`SELECT owner_id FROM task_flows WHERE id = $1 FOR UPDATE`, [id])).rows[0] : null;
      if (!f) throw new NotFoundException('Flow not found');
      if (f.owner_id !== ctx.userId && !(await isAdmin(client))) throw new ForbiddenException('You do not have permission to delete this flow');
      const n = (await withCompanyWide(client, () => client.query(`SELECT count(*)::int AS n FROM tasks WHERE flow_id = $1 AND flow_waiting AND status <> 'done'`, [id]))).rows[0].n as number;
      if (n) throw new BadRequestException(`${n} ${n === 1 ? 'task is' : 'tasks are'} still waiting in this flow. Give ${n === 1 ? 'it' : 'them'} out first, or switch the flow off.`);
      await client.query(`DELETE FROM task_flows WHERE id = $1`, [id]);
      return { deleted: true };
    }, ctx);
  }

  /** Tasks waiting to be given out, for the flow's people. */
  async waiting(ctx: Ctx, id: string) {
    const r = await this.db.query(`SELECT id, number, title, created_by, created_at, deadline, priority FROM tasks WHERE flow_id = $1 AND flow_waiting AND status <> 'done' ORDER BY created_at LIMIT 200`, [cleanId(id, 'Flow')], ctx);
    return { tasks: r.rows };
  }

  /** A member takes a waiting task, or the flow's owner gives it to one of them. Whoever is second finds it gone. */
  async give(ctx: Ctx, flowId: string, taskId: string, body: { user_id?: string }) {
    return this.db.transaction(async (client) => {
      const f = UUID.test(flowId) ? (await client.query(`SELECT * FROM task_flows WHERE id = $1`, [flowId])).rows[0] : null;
      if (!f) throw new NotFoundException('Flow not found');
      const members = (await client.query(`SELECT user_id FROM task_flow_members WHERE flow_id = $1`, [flowId])).rows.map((r) => r.user_id as string);
      const to = cleanId(body?.user_id, 'user_id') ?? ctx.userId;
      const manager = f.owner_id === ctx.userId || (await isAdmin(client));
      if (!manager && (f.distribution !== 'self' || to !== ctx.userId || !members.includes(ctx.userId))) throw new ForbiddenException(f.distribution === 'self' ? 'Only people in this flow can take its tasks' : 'The manager of the flow gives out its tasks');
      if (!members.includes(to)) throw new BadRequestException('Choose someone in the flow');
      const t = await openTask(client, taskId, true);
      if (t.flow_id !== flowId || !t.flow_waiting || t.status === 'done') throw new ConflictException('Someone has already taken this task');
      await this.tasks.updateIn(client, ctx, taskId, { responsible_id: to }, { system: true });
      await withCompanyWide(client, () => client.query(`UPDATE tasks SET flow_waiting = false WHERE id = $1`, [taskId]));
      return this.tasks.loadTask(client, taskId, ctx);
    }, ctx);
  }
}
