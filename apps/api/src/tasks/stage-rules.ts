import type { PoolClient } from 'pg';
import type { Ctx } from './task-access.js';
import { inWorkingDays } from './working-days.js';
import type { TasksService } from './tasks.service.js';

export const STAGE_ACTIONS = ['assign', 'observe', 'notify', 'subtask', 'deadline'] as const;

/**
 * Runs the rules of a board column, each once, for a card that has just entered it (TSK-21). They run inside the move, so a move that fails
 * leaves nothing behind. No rule moves a card, so rules cannot set each other off; a person who has left the company is passed over.
 */
export async function runStageRules(tasks: TasksService, client: PoolClient, ctx: Ctx, taskId: string, stageId: string) {
  const rules = (await client.query(`SELECT action, config FROM project_stage_rules WHERE stage_id = $1 ORDER BY position, created_at`, [stageId])).rows;
  if (!rules.length) return;
  const active = new Set((await client.query(`SELECT id FROM tenant_members() WHERE status = 'active'`)).rows.map((r) => r.id as string));
  for (const { action, config: c } of rules) {
    const task = (await client.query(`SELECT * FROM tasks WHERE id = $1`, [taskId])).rows[0];
    // In a private project only its members can be given anything.
    const allowed = new Set((await client.query(`SELECT m.user_id FROM project_members m WHERE m.project_id = $1`, [task.project_id])).rows.map((r) => r.user_id as string));
    const isPrivate = (await client.query(`SELECT is_private FROM projects WHERE id = $1`, [task.project_id])).rows[0]?.is_private;
    const ok = (u: unknown): u is string => typeof u === 'string' && active.has(u) && (!isPrivate || allowed.has(u));
    if (action === 'assign' && ok(c.user_id) && c.user_id !== task.responsible_id) {
      await tasks.write(client, ctx, task, { responsible_id: c.user_id });
      await client.query(`DELETE FROM task_participants WHERE task_id = $1 AND user_id = $2 AND role = 'helper'`, [taskId, c.user_id]);
      await tasks.tell(client, ctx, taskId, [c.user_id], 'task_assigned', `Task given to you: ${task.title}`);
    } else if (action === 'observe' && ok(c.user_id)) {
      const r = await client.query(`INSERT INTO task_participants (tenant_id, task_id, user_id, role) VALUES ($1, $2, $3, 'watcher') ON CONFLICT DO NOTHING RETURNING user_id`, [ctx.tenantId, taskId, c.user_id]);
      if (r.rows.length) await tasks.tell(client, ctx, taskId, [c.user_id], 'task_added', `You were added to the task: ${task.title}`);
    } else if (action === 'notify') {
      const to = c.to === 'creator' ? task.created_by : c.to === 'responsible' ? task.responsible_id : ok(c.user_id) ? c.user_id : null;
      const stage = (await client.query(`SELECT name FROM project_stages WHERE id = $1`, [stageId])).rows[0]?.name;
      await tasks.tell(client, ctx, taskId, [to], 'task_stage', c.message ? `${c.message}: ${task.title}` : `“${task.title}” is now in ${stage}`);
    } else if (action === 'subtask' && c.title) {
      await tasks.createIn(client, ctx, { title: String(c.title), parent_task_id: taskId, responsible_id: ok(c.user_id) ? c.user_id : task.responsible_id }, { system: true });
    } else if (action === 'deadline' && Number.isInteger(c.days)) {
      await tasks.write(client, ctx, task, { deadline: await inWorkingDays(client, c.days) });
    }
  }
}
