import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { buildUpdate } from '../common/db-helpers.js';
import { PeopleService } from './people.service.js';
import { TASK_STATUSES } from './tasks.service.js';

type Ctx = { tenantId: string; userId: string };

// Columns every new project starts with; teams can rename them and add more (TSK-04).
const DEFAULT_STAGES = [
  { name: 'To do', status: 'new' },
  { name: 'In progress', status: 'in_progress' },
  { name: 'Review', status: 'review' },
  { name: 'Done', status: 'done' },
] as const;

const IS_OVERDUE = `(t.status <> 'done' AND t.deadline IS NOT NULL AND t.deadline < now())`;

function cleanName(value: unknown, what = 'name'): string {
  if (typeof value !== 'string' || !value.trim()) throw new BadRequestException(`${what} is required`);
  if (value.trim().length > 200) throw new BadRequestException(`${what} is too long`);
  return value.trim();
}

function cleanStatus(value: unknown): string {
  if (typeof value !== 'string' || !(TASK_STATUSES as readonly string[]).includes(value)) {
    throw new BadRequestException(`status must be one of: ${TASK_STATUSES.join(', ')}`);
  }
  return value;
}

@Injectable()
export class ProjectsService {
  constructor(
    private db: DatabaseService,
    private people: PeopleService
  ) {}

  async listProjects(ctx: Ctx) {
    const result = await this.db.query(
      `SELECT p.id, p.name, p.description, p.is_private, p.due_date, p.created_by, p.created_at,
              (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.parent_task_id IS NULL)::int AS task_count,
              (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.parent_task_id IS NULL
                 AND t.status <> 'done')::int AS open_count,
              COALESCE((SELECT array_agg(m.user_id) FROM project_members m WHERE m.project_id = p.id), '{}')
                AS member_ids
       FROM projects p
       ORDER BY p.created_at DESC`,
      [],
      ctx
    );
    return result.rows;
  }

  async createProject(
    ctx: Ctx,
    body: { name?: string; description?: string; is_private?: boolean; due_date?: string; member_ids?: string[] }
  ) {
    const name = cleanName(body?.name);
    const memberIds = Array.isArray(body?.member_ids) ? [...new Set([ctx.userId, ...body.member_ids])] : [ctx.userId];
    if (body?.is_private !== undefined && typeof body.is_private !== 'boolean') {
      throw new BadRequestException('is_private must be true or false');
    }

    return this.db.transaction(async (client) => {
      await this.people.assertMembers(client, memberIds);
      // The id is made here, not with RETURNING: a new private project is only visible
      // to its members, and the member rows don't exist yet inside the INSERT.
      const id = randomUUID();
      await client.query(
        `INSERT INTO projects (id, tenant_id, name, description, is_private, due_date, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          ctx.tenantId,
          name,
          typeof body.description === 'string' ? body.description.trim() || null : null,
          body.is_private ?? false,
          body.due_date || null,
          ctx.userId,
        ]
      );
      for (const userId of memberIds) {
        await client.query(
          `INSERT INTO project_members (tenant_id, project_id, user_id, role) VALUES ($1, $2, $3, $4)`,
          [ctx.tenantId, id, userId, userId === ctx.userId ? 'owner' : 'member']
        );
      }
      for (const [i, stage] of DEFAULT_STAGES.entries()) {
        await client.query(
          `INSERT INTO project_stages (tenant_id, project_id, name, status, position) VALUES ($1, $2, $3, $4, $5)`,
          [ctx.tenantId, id, stage.name, stage.status, i]
        );
      }
      return this.loadProject(client, id);
    }, ctx);
  }

  private async loadProject(client: PoolClient, projectId: string) {
    const project = await client.query(
      `SELECT id, name, description, is_private, due_date, created_by, created_at FROM projects WHERE id = $1`,
      [projectId]
    );
    if (project.rows.length === 0) throw new NotFoundException('Project not found');
    const stages = await client.query(
      `SELECT id, name, status, position FROM project_stages WHERE project_id = $1 ORDER BY position, created_at`,
      [projectId]
    );
    const members = await client.query(
      `SELECT user_id, role FROM project_members WHERE project_id = $1`,
      [projectId]
    );
    const counts = await client.query(
      `SELECT count(*)::int AS task_count FROM tasks WHERE project_id = $1 AND parent_task_id IS NULL`,
      [projectId]
    );
    return {
      ...project.rows[0],
      stages: stages.rows,
      members: members.rows,
      task_count: counts.rows[0].task_count,
    };
  }

  async getProject(ctx: Ctx, projectId: string) {
    return this.db.transaction((client) => this.loadProject(client, projectId), ctx);
  }

  async updateProject(ctx: Ctx, projectId: string, body: Record<string, unknown>) {
    const { fields, values } = buildUpdate(body, ['name', 'description', 'is_private', 'due_date']);
    if (body?.name !== undefined) values[fields.findIndex((f) => f.startsWith('name '))] = cleanName(body.name);
    return this.db.transaction(async (client) => {
      if (fields.length > 0) {
        const result = await client.query(
          `UPDATE projects SET ${fields.join(', ')}, updated_at = now() WHERE id = $1 RETURNING id`,
          [projectId, ...values]
        );
        if (result.rows.length === 0) throw new NotFoundException('Project not found');
      }
      return this.loadProject(client, projectId);
    }, ctx);
  }

  async deleteProject(ctx: Ctx, projectId: string) {
    const result = await this.db.query(`DELETE FROM projects WHERE id = $1 RETURNING id`, [projectId], ctx);
    if (result.rows.length === 0) throw new NotFoundException('Project not found');
    return { deleted: true };
  }

  async addMember(ctx: Ctx, projectId: string, body: { user_id?: string }) {
    if (!body?.user_id) throw new BadRequestException('user_id is required');
    return this.db.transaction(async (client) => {
      await this.loadProject(client, projectId);
      await this.people.assertMembers(client, [body.user_id]);
      await client.query(
        `INSERT INTO project_members (tenant_id, project_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [ctx.tenantId, projectId, body.user_id]
      );
      return this.loadProject(client, projectId);
    }, ctx);
  }

  async removeMember(ctx: Ctx, projectId: string, userId: string) {
    return this.db.transaction(async (client) => {
      const project = await this.loadProject(client, projectId);
      if (project.created_by === userId) {
        throw new BadRequestException('The project creator cannot be removed');
      }
      await client.query(`DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`, [projectId, userId]);
      return this.loadProject(client, projectId);
    }, ctx);
  }

  // ---- Board columns ----

  async addStage(ctx: Ctx, projectId: string, body: { name?: string; status?: string }) {
    const name = cleanName(body?.name, 'Column name');
    const status = cleanStatus(body?.status ?? 'in_progress');
    return this.db.transaction(async (client) => {
      await this.loadProject(client, projectId);
      await client.query(
        `INSERT INTO project_stages (tenant_id, project_id, name, status, position)
         VALUES ($1, $2, $3, $4,
                 COALESCE((SELECT max(position) + 1 FROM project_stages WHERE project_id = $2), 0))`,
        [ctx.tenantId, projectId, name, status]
      );
      return this.loadProject(client, projectId);
    }, ctx);
  }

  async updateStage(
    ctx: Ctx,
    projectId: string,
    stageId: string,
    body: { name?: string; status?: string; position?: number }
  ) {
    const { fields, values } = buildUpdate(body as Record<string, unknown>, ['name', 'status', 'position']);
    if (body?.name !== undefined) values[fields.findIndex((f) => f.startsWith('name '))] = cleanName(body.name, 'Column name');
    if (body?.status !== undefined) cleanStatus(body.status);
    if (body?.position !== undefined && !Number.isInteger(body.position)) {
      throw new BadRequestException('position must be a whole number');
    }
    return this.db.transaction(async (client) => {
      if (fields.length > 0) {
        const n = values.length + 2;
        const result = await client.query(
          `UPDATE project_stages SET ${fields.join(', ')} WHERE id = $1 AND project_id = $${n} RETURNING id, status`,
          [stageId, ...values, projectId]
        );
        if (result.rows.length === 0) throw new NotFoundException('Column not found');
        if (body.status !== undefined) {
          // Cards in the column take the column's new status.
          // Every card that changes status gets a history row (TSK-05).
          await client.query(
            `WITH changed AS (
               UPDATE tasks SET status = $2,
                      completed_at = CASE WHEN $2 <> 'done' THEN NULL WHEN status = 'done' THEN completed_at ELSE now() END,
                      updated_at = now()
               WHERE stage_id = $1 AND status <> $2
               RETURNING id, tenant_id, old.status AS old_status
             )
             INSERT INTO task_history (tenant_id, task_id, actor_id, field, old_value, new_value)
             SELECT tenant_id, id, $3, 'status', old_status, $2 FROM changed`,
            [stageId, body.status, ctx.userId]
          );
        }
      }
      return this.loadProject(client, projectId);
    }, ctx);
  }

  async deleteStage(ctx: Ctx, projectId: string, stageId: string) {
    return this.db.transaction(async (client) => {
      const project = await this.loadProject(client, projectId);
      const remaining = project.stages.filter((s: { id: string }) => s.id !== stageId);
      if (remaining.length === project.stages.length) throw new NotFoundException('Column not found');
      if (remaining.length === 0) throw new BadRequestException('A board needs at least one column');
      // Cards in the removed column move to the first remaining column.
      const target = remaining[0];
      await client.query(
        `WITH moved AS (
           UPDATE tasks SET stage_id = $2, status = $3,
                  completed_at = CASE WHEN $3 <> 'done' THEN NULL WHEN status = 'done' THEN completed_at ELSE now() END,
                  updated_at = now()
           WHERE stage_id = $1
           RETURNING id, tenant_id, old.status AS old_status, old.stage_id AS old_stage
         )
         INSERT INTO task_history (tenant_id, task_id, actor_id, field, old_value, new_value)
         SELECT tenant_id, id, $4::uuid, 'stage_id', old_stage::text, $2::text FROM moved
         UNION ALL
         SELECT tenant_id, id, $4::uuid, 'status', old_status, $3 FROM moved WHERE old_status <> $3`,
        [stageId, target.id, target.status, ctx.userId]
      );
      await client.query(`DELETE FROM project_stages WHERE id = $1`, [stageId]);
      return this.loadProject(client, projectId);
    }, ctx);
  }

  /** Board view: columns with their cards (TSK-04). */
  async getBoard(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      const project = await this.loadProject(client, projectId);
      const tasks = await client.query(
        `SELECT t.id, t.number, t.title, t.status, t.priority, t.deadline, t.completed_at, t.tags,
                t.responsible_id, t.stage_id, t.board_position, ${IS_OVERDUE} AS is_overdue,
                (SELECT count(*) FROM task_checklist_items c WHERE c.task_id = t.id)::int AS checklist_total,
                (SELECT count(*) FROM task_checklist_items c WHERE c.task_id = t.id AND c.is_done)::int AS checklist_done,
                (SELECT count(*) FROM task_comments c WHERE c.task_id = t.id)::int AS comment_count
         FROM tasks t
         WHERE t.project_id = $1 AND t.parent_task_id IS NULL
         ORDER BY t.board_position, t.created_at`,
        [projectId]
      );
      const firstStage = project.stages[0]?.id ?? null;
      const columns = project.stages.map((s: { id: string }) => ({
        ...s,
        tasks: tasks.rows.filter((t) => (t.stage_id ?? firstStage) === s.id),
      }));
      return { project, columns };
    }, ctx);
  }
}
