import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { openTask, UUID, type Ctx } from './task-access.js';
import { cleanInt, cleanText, oneOf } from './task-fields.js';
import { taskChanged } from './task-rules.js';
import { TasksService } from './tasks.service.js';
import { boardTasks, BOARDS, plannerStages, type ListQuery } from './task-list.js';

const COLORS = ['info', 'success', 'warning', 'danger', 'ai', 'amber', 'neutral'] as const;
const MAX_STAGES = 50;

/** Tasks in columns (TSK-02), and the stages of the person's own Planner (18891600): moving a card there changes nothing for anyone else. */
@Injectable()
export class PlannerService {
  constructor(private db: DatabaseService, private tasks: TasksService) {}

  board(ctx: Ctx, q: ListQuery & { by?: string; col?: string }) {
    const { by, ...rest } = q;
    return this.db.transaction((client) => boardTasks(client, ctx, oneOf(by, BOARDS, 'by'), rest), ctx);
  }

  stages(ctx: Ctx) {
    return this.db.transaction(async (client) => ({ stages: await plannerStages(client, ctx) }), ctx);
  }

  private async stage(client: PoolClient, ctx: Ctx, id: unknown) {
    const s = typeof id === 'string' && UUID.test(id) ? (await client.query(`SELECT * FROM task_planner_stages WHERE id = $1 AND user_id = $2`, [id, ctx.userId])).rows[0] : null;
    if (!s) throw new NotFoundException('That stage is not in your Planner');
    return s;
  }

  private clean(body: { name?: unknown; color?: unknown }) {
    const name = body?.name === undefined ? undefined : cleanText(body.name, 'The name of the stage', 100);
    if (name === null) throw new BadRequestException('Give the stage a name');
    return { name, color: body?.color === undefined ? undefined : body.color === null ? null : oneOf(body.color, COLORS, 'color') };
  }

  private async order(client: PoolClient, ctx: Ctx, id: string, to: number) {
    const ids = (await plannerStages(client, ctx)).map((s) => s.id).filter((x) => x !== id);
    ids.splice(to, 0, id);
    await client.query(`UPDATE task_planner_stages s SET position = o.n FROM unnest($1::uuid[]) WITH ORDINALITY o(id, n) WHERE s.id = o.id`, [ids]);
  }

  /** A new stage, right after another one or at the end. */
  add(ctx: Ctx, body: { name?: unknown; color?: unknown; after?: unknown }) {
    const { name, color } = this.clean({ ...body, name: body?.name ?? '' });
    return this.db.transaction(async (client) => {
      const now = await plannerStages(client, ctx);
      if (now.length >= MAX_STAGES) throw new BadRequestException(`A Planner can have at most ${MAX_STAGES} stages`);
      const after = body?.after ? (await this.stage(client, ctx, body.after)).id : null;
      const id = (await client.query(`INSERT INTO task_planner_stages (tenant_id, user_id, name, color, position) VALUES ($1, $2, $3, $4, 1000) RETURNING id`, [ctx.tenantId, ctx.userId, name, color ?? null])).rows[0].id as string;
      if (after) await this.order(client, ctx, id, now.findIndex((s) => s.id === after) + 1);
      return { id, stages: await plannerStages(client, ctx) };
    }, ctx);
  }

  change(ctx: Ctx, id: string, body: { name?: unknown; color?: unknown; position?: unknown }) {
    const { name, color } = this.clean(body);
    return this.db.transaction(async (client) => {
      const s = await this.stage(client, ctx, id);
      await client.query(`UPDATE task_planner_stages SET name = $2, color = $3 WHERE id = $1`, [id, name ?? s.name, color === undefined ? s.color : color]);
      const to = body?.position === undefined ? null : cleanInt(body.position, 'position', 0, MAX_STAGES);
      if (to !== null) {
        // A task nobody moved lives in the first stage: it must stay where the person sees it, not follow whichever stage is first now.
        await this.settle(client, ctx);
        await this.order(client, ctx, id, to);
      }
      return { stages: await plannerStages(client, ctx) };
    }, ctx);
  }

  /** Writes down the place of the person's tasks that were never moved, before another stage becomes the first. */
  private async settle(client: PoolClient, ctx: Ctx) {
    const first = (await plannerStages(client, ctx))[0].id;
    await client.query(
      `INSERT INTO task_planner_places (tenant_id, user_id, task_id, stage_id, moved_at)
       SELECT $1, $2, t.id, $3, t.created_at FROM tasks t WHERE t.tenant_id = $1 AND (t.responsible_id = $2 OR t.created_by = $2 OR EXISTS (SELECT 1 FROM task_participants p WHERE p.task_id = t.id AND p.user_id = $2))
       ON CONFLICT DO NOTHING`,
      [ctx.tenantId, ctx.userId, first]
    );
  }

  /** Removes a stage; its tasks go to the first one. */
  remove(ctx: Ctx, id: string) {
    return this.db.transaction(async (client) => {
      await this.stage(client, ctx, id);
      if ((await plannerStages(client, ctx)).length < 2) throw new BadRequestException('Keep at least one stage');
      await client.query(`DELETE FROM task_planner_stages WHERE id = $1`, [id]);
      return { stages: await plannerStages(client, ctx) };
    }, ctx);
  }

  /** Puts a task on a stage of the person's own Planner. No history, no notification, no change to the task. */
  place(ctx: Ctx, taskId: string, body: { stage_id?: unknown }) {
    return this.db.transaction(async (client) => {
      await openTask(client, taskId);
      const s = await this.stage(client, ctx, body?.stage_id);
      const was = (await client.query(`SELECT stage_id FROM task_planner_places WHERE task_id = $1 AND user_id = $2`, [taskId, ctx.userId])).rows[0]?.stage_id ?? (await plannerStages(client, ctx))[0].id;
      await client.query(
        `INSERT INTO task_planner_places (tenant_id, user_id, task_id, stage_id) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, task_id) DO UPDATE SET stage_id = EXCLUDED.stage_id, moved_at = now()`,
        [ctx.tenantId, ctx.userId, taskId, s.id]
      );
      if (was !== s.id) await taskChanged(this.tasks, client, ctx, taskId, { planner: ctx.userId });
      return { id: taskId, stage_id: s.id };
    }, ctx);
  }
}
