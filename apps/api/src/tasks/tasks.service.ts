import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { PeopleService } from './people.service.js';
import { NotificationsService } from '../collab/notifications.service.js';

export const TASK_STATUSES = ['new', 'in_progress', 'waiting', 'review', 'done'] as const;
export const TASK_PRIORITIES = ['low', 'normal', 'high'] as const;
export const TASK_VIEWS = ['responsible', 'assisting', 'created', 'following', 'all'] as const;
export const TASK_FILTERS = ['overdue', 'due_today', 'open', 'done'] as const;
const RELATED_TABLES = {
  lead: 'leads',
  deal: 'deals',
  contact: 'contacts',
  company: 'companies',
  invoice: 'invoices',
} as const;

type TaskStatus = (typeof TASK_STATUSES)[number];
type View = (typeof TASK_VIEWS)[number];
type Filter = (typeof TASK_FILTERS)[number];
type Ctx = { tenantId: string; userId: string };

export interface CreateTaskInput {
  title: string;
  description?: string | null;
  responsible_id?: string;
  helper_ids?: string[];
  watcher_ids?: string[];
  deadline?: string | null;
  priority?: string;
  status?: string;
  project_id?: string | null;
  stage_id?: string | null;
  parent_task_id?: string | null;
  /** The chat message this task was made from (TSK-06). */
  source_message_id?: string | null;
  tags?: string[];
  related_type?: string | null;
  related_id?: string | null;
  checklist?: string[];
}

export interface UpdateTaskInput {
  title?: string;
  description?: string | null;
  status?: string;
  priority?: string;
  responsible_id?: string;
  deadline?: string | null;
  tags?: string[];
  project_id?: string | null;
  related_type?: string | null;
  related_id?: string | null;
}

// Shared by the list and its counts so the numbers on each tab always match the list (TSK-02).
const IS_OPEN = `t.status <> 'done'`;
const IS_OVERDUE = `(t.status <> 'done' AND t.deadline IS NOT NULL AND t.deadline < now())`;
const IS_DUE_TODAY = `(t.status <> 'done' AND t.deadline IS NOT NULL
  AND (t.deadline AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date)`;
const viewClause = (view: View, me: string): string => {
  switch (view) {
    case 'responsible':
      return `t.responsible_id = ${me}`;
    case 'assisting':
      return `EXISTS (SELECT 1 FROM task_participants p WHERE p.task_id = t.id AND p.user_id = ${me} AND p.role = 'helper')`;
    case 'created':
      return `t.created_by = ${me}`;
    case 'following':
      return `EXISTS (SELECT 1 FROM task_participants p WHERE p.task_id = t.id AND p.user_id = ${me} AND p.role = 'watcher')`;
    case 'all':
      return 'TRUE';
  }
};
const filterClause = (filter?: Filter): string => {
  switch (filter) {
    case 'overdue':
      return IS_OVERDUE;
    case 'due_today':
      return IS_DUE_TODAY;
    case 'open':
      return IS_OPEN;
    case 'done':
      return `t.status = 'done'`;
    default:
      // No filter shows open tasks, the same set the tab counts.
      return IS_OPEN;
  }
};

// Columns returned for a task row in lists and on the board.
const TASK_CARD_COLUMNS = `
  t.id, t.number, t.title, t.status, t.priority, t.deadline, t.completed_at, t.tags,
  t.responsible_id, t.created_by, t.project_id, t.stage_id, t.parent_task_id,
  t.related_type, t.related_id, t.board_position, t.created_at, t.updated_at,
  ${IS_OVERDUE} AS is_overdue,
  pr.name AS project_name,
  (SELECT count(*) FROM task_checklist_items c WHERE c.task_id = t.id)::int AS checklist_total,
  (SELECT count(*) FROM task_checklist_items c WHERE c.task_id = t.id AND c.is_done)::int AS checklist_done,
  (SELECT count(*) FROM task_comments c WHERE c.task_id = t.id)::int AS comment_count,
  (SELECT count(*) FROM tasks s WHERE s.parent_task_id = t.id)::int AS subtask_count,
  (SELECT h.created_at FROM task_history h WHERE h.task_id = t.id ORDER BY h.created_at DESC LIMIT 1)
    AS last_activity_at`;

function assertOneOf<T extends readonly string[]>(value: unknown, allowed: T, field: string): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new BadRequestException(`${field} must be one of: ${allowed.join(', ')}`);
  }
  return value as T[number];
}

function cleanTitle(title: unknown): string {
  if (typeof title !== 'string' || !title.trim()) throw new BadRequestException('title is required');
  if (title.trim().length > 500) throw new BadRequestException('title is too long (500 characters at most)');
  return title.trim();
}

function cleanDeadline(value: unknown): string | null {
  if (value === null || value === '' || value === undefined) return null;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new BadRequestException('deadline must be an ISO date-time, e.g. 2026-12-04T18:00:00+05:30');
  }
  return new Date(value).toISOString();
}

function cleanTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((t) => typeof t !== 'string')) {
    throw new BadRequestException('tags must be a list of words');
  }
  return [...new Set(value.map((t: string) => t.trim()).filter(Boolean))].slice(0, 20);
}

function cleanIds(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new BadRequestException(`${field} must be a list of user ids`);
  }
  return [...new Set(value as string[])];
}

const historyValue = (v: unknown): string | null =>
  v === null || v === undefined
    ? null
    : v instanceof Date
      ? v.toISOString()
      : Array.isArray(v)
        ? v.join(', ')
        : typeof v === 'object' ? JSON.stringify(v) : String(v as string | number | boolean);

@Injectable()
export class TasksService {
  constructor(
    private db: DatabaseService,
    private people: PeopleService,
    private notifications: NotificationsService
  ) {}

  private async addHistory(
    client: PoolClient,
    ctx: Ctx,
    taskId: string,
    field: string,
    oldValue: unknown,
    newValue: unknown
  ) {
    await client.query(
      `INSERT INTO task_history (tenant_id, task_id, actor_id, field, old_value, new_value)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [ctx.tenantId, taskId, ctx.userId, field, historyValue(oldValue), historyValue(newValue)]
    );
  }

  private async getTaskRow(client: PoolClient, taskId: string, lock = false) {
    const result = await client.query(
      `SELECT * FROM tasks WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
      [taskId]
    );
    if (result.rows.length === 0) throw new NotFoundException('Task not found');
    return result.rows[0];
  }

  /** Checks that a linked CRM record exists in this company (RLS hides other companies' rows). */
  private async assertRelated(client: PoolClient, type: unknown, id: unknown) {
    if (type == null && id == null) return;
    const t = assertOneOf(type, Object.keys(RELATED_TABLES) as (keyof typeof RELATED_TABLES)[], 'related_type');
    if (typeof id !== 'string') throw new BadRequestException('related_id is required with related_type');
    const result = await client.query(`SELECT 1 FROM ${RELATED_TABLES[t]} WHERE id = $1`, [id]);
    if (result.rows.length === 0) throw new BadRequestException(`That ${t} does not exist`);
  }

  /** The stage a task should sit in: the given one, or the project's first stage for its status. */
  private async resolveStage(
    client: PoolClient,
    projectId: string | null,
    stageId: string | null | undefined,
    status: TaskStatus
  ): Promise<{ stageId: string | null; status: TaskStatus }> {
    if (!projectId) {
      if (stageId) throw new BadRequestException('stage_id needs a project_id');
      return { stageId: null, status };
    }
    if (stageId) {
      const stage = await client.query(
        `SELECT id, status FROM project_stages WHERE id = $1 AND project_id = $2`,
        [stageId, projectId]
      );
      if (stage.rows.length === 0) throw new BadRequestException('That column is not in this project');
      return { stageId, status: stage.rows[0].status };
    }
    const stage = await client.query(
      `SELECT id, status FROM project_stages WHERE project_id = $1
       ORDER BY (status = $2) DESC, position LIMIT 1`,
      [projectId, status]
    );
    const row = stage.rows[0];
    // If no column has this status, keep the status and drop the task in the first column.
    return { stageId: row?.id ?? null, status: row && row.status === status ? row.status : status };
  }

  private async assertProjectVisible(client: PoolClient, projectId: string) {
    const result = await client.query(`SELECT 1 FROM projects WHERE id = $1`, [projectId]);
    if (result.rows.length === 0) throw new BadRequestException('That project does not exist');
  }

  async createTask(ctx: Ctx, input: CreateTaskInput) {
    const body = input ?? ({} as CreateTaskInput);
    const title = cleanTitle(body.title);
    const priority = assertOneOf(body.priority ?? 'normal', TASK_PRIORITIES, 'priority');
    const requestedStatus = assertOneOf(body.status ?? 'new', TASK_STATUSES, 'status');
    const deadline = cleanDeadline(body.deadline);
    const tags = cleanTags(body.tags);
    const helperIds = cleanIds(body.helper_ids, 'helper_ids');
    const watcherIds = cleanIds(body.watcher_ids, 'watcher_ids');
    const responsibleId = body.responsible_id || ctx.userId;
    const checklist = Array.isArray(body.checklist)
      ? body.checklist.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim())
      : [];

    return this.db.transaction(async (client) => {
      await this.people.assertMembers(client, [responsibleId, ...helperIds, ...watcherIds]);
      await this.assertRelated(client, body.related_type ?? null, body.related_id ?? null);

      let projectId = body.project_id || null;
      if (body.parent_task_id) {
        // A subtask lives in its parent's project.
        const parent = await this.getTaskRow(client, body.parent_task_id);
        projectId = projectId ?? parent.project_id;
      }
      if (projectId) await this.assertProjectVisible(client, projectId);
      await this.people.assertProjectAccess(client, projectId, [responsibleId, ...helperIds, ...watcherIds]);
      const { stageId, status } = await this.resolveStage(client, projectId, body.stage_id, requestedStatus);

      const counter = await client.query(
        `INSERT INTO task_counters (tenant_id, last_number) VALUES ($1, 1)
         ON CONFLICT (tenant_id) DO UPDATE SET last_number = task_counters.last_number + 1
         RETURNING last_number`,
        [ctx.tenantId]
      );

      const inserted = await client.query(
        `INSERT INTO tasks (tenant_id, number, project_id, stage_id, parent_task_id, title, description,
                            status, priority, responsible_id, created_by, deadline, completed_at, tags,
                            related_type, related_id, board_position, source_message_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
                 CASE WHEN $8 = 'done' THEN now() END, $13, $14, $15,
                 extract(epoch FROM clock_timestamp()), $16)
         RETURNING id`,
        [
          ctx.tenantId,
          counter.rows[0].last_number,
          projectId,
          stageId,
          body.parent_task_id || null,
          title,
          typeof body.description === 'string' ? body.description.trim() || null : null,
          status,
          priority,
          responsibleId,
          ctx.userId,
          deadline,
          tags,
          body.related_type ?? null,
          body.related_id ?? null,
          body.source_message_id ?? null,
        ]
      );
      const taskId: string = inserted.rows[0].id;

      for (const [role, ids] of [['helper', helperIds], ['watcher', watcherIds]] as const) {
        for (const userId of ids) {
          await client.query(
            `INSERT INTO task_participants (tenant_id, task_id, user_id, role) VALUES ($1, $2, $3, $4)
             ON CONFLICT DO NOTHING`,
            [ctx.tenantId, taskId, userId, role]
          );
        }
      }
      for (const [i, text] of checklist.entries()) {
        await client.query(
          `INSERT INTO task_checklist_items (tenant_id, task_id, text, position) VALUES ($1, $2, $3, $4)`,
          [ctx.tenantId, taskId, text, i]
        );
      }
      await this.addHistory(client, ctx, taskId, 'created', null, title);
      // The owner is notified at once (TSK-01); helpers and watchers too.
      await this.notifications.notify(ctx, [responsibleId], { type: 'task_assigned', title: `New task for you: ${title}`, link: `/tasks/${taskId}` }, client);
      await this.notifications.notify(ctx, [...helperIds, ...watcherIds].filter((u) => u !== responsibleId), { type: 'task_added', title: `You were added to the task: ${title}`, link: `/tasks/${taskId}` }, client);

      return this.loadTask(client, taskId);
    }, ctx);
  }

  async listTasks(
    ctx: Ctx,
    q: { view?: string; filter?: string; project_id?: string; search?: string; skip?: number; take?: number }
  ) {
    const view = assertOneOf(q.view ?? 'responsible', TASK_VIEWS, 'view');
    const filter = q.filter ? assertOneOf(q.filter, TASK_FILTERS, 'filter') : undefined;
    const take = Math.min(Math.max(q.take ?? 100, 1), 200);
    const skip = Math.max(q.skip ?? 0, 0);

    const params: unknown[] = [ctx.userId];
    const me = '$1::uuid';
    const extra: string[] = [];
    if (q.project_id) {
      params.push(q.project_id);
      extra.push(`t.project_id = $${params.length}`);
    }
    if (q.search?.trim()) {
      params.push(`%${q.search.trim()}%`);
      extra.push(`t.title ILIKE $${params.length}`);
    }
    // $1 (me) is referenced here so its type is known even when the view doesn't use it.
    // Subtasks are included: they have their own owners (only the board hides them).
    const base = [`${me} IS NOT NULL`, ...extra].join(' AND ');

    return this.db.transaction(async (client) => {
      const listParams = [...params, take, skip];
      const list = await client.query(
        `SELECT ${TASK_CARD_COLUMNS}
         FROM tasks t LEFT JOIN projects pr ON pr.id = t.project_id
         WHERE ${base} AND ${viewClause(view, me)} AND ${filterClause(filter)}
         ORDER BY (t.status = 'done'), t.deadline NULLS LAST, t.created_at DESC
         LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams
      );

      // Every count uses the same clauses as the list behind it.
      const countSql = TASK_VIEWS.map(
        (v) => `count(*) FILTER (WHERE ${viewClause(v, me)} AND ${IS_OPEN})::int AS "${v}"`
      ).join(',\n');
      const counts = await client.query(
        `SELECT ${countSql},
           count(*) FILTER (WHERE ${viewClause(view, me)} AND ${IS_OVERDUE})::int AS overdue,
           count(*) FILTER (WHERE ${viewClause(view, me)} AND ${IS_DUE_TODAY})::int AS due_today,
           count(*) FILTER (WHERE ${viewClause(view, me)} AND ${IS_OPEN})::int AS open,
           count(*) FILTER (WHERE ${viewClause(view, me)} AND t.status = 'done')::int AS done,
           count(*) FILTER (WHERE ${viewClause(view, me)} AND ${filterClause(filter)})::int AS total
         FROM tasks t WHERE ${base}`,
        params
      );

      return { tasks: list.rows, counts: counts.rows[0], view, filter: filter ?? null };
    }, ctx);
  }

  private async loadTask(client: PoolClient, taskId: string) {
    const task = await client.query(
      `SELECT ${TASK_CARD_COLUMNS}, t.description, pt.title AS parent_title, pt.number AS parent_number,
              t.source_message_id, (SELECT m.chat_id FROM messages m WHERE m.id = t.source_message_id) AS source_chat_id
       FROM tasks t
       LEFT JOIN projects pr ON pr.id = t.project_id
       LEFT JOIN tasks pt ON pt.id = t.parent_task_id
       WHERE t.id = $1`,
      [taskId]
    );
    if (task.rows.length === 0) throw new NotFoundException('Task not found');

    // One after the other: they share one connection.
    const participants = await client.query(`SELECT user_id, role FROM task_participants WHERE task_id = $1`, [taskId]);
    const checklist = await client.query(
      `SELECT id, text, is_done, assignee_id, position FROM task_checklist_items
       WHERE task_id = $1 ORDER BY position, created_at`,
      [taskId]
    );
    const subtasks = await client.query(
      `SELECT id, number, title, status, responsible_id, deadline, ${IS_OVERDUE} AS is_overdue
       FROM tasks t WHERE parent_task_id = $1 ORDER BY created_at`,
      [taskId]
    );
    const comments = await client.query(
      `SELECT id, author_id, body, mentions, created_at FROM task_comments
       WHERE task_id = $1 ORDER BY created_at`,
      [taskId]
    );
    const history = await client.query(
      `SELECT id, actor_id, field, old_value, new_value, created_at FROM task_history
       WHERE task_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [taskId]
    );

    return {
      ...task.rows[0],
      helper_ids: participants.rows.filter((p) => p.role === 'helper').map((p) => p.user_id),
      watcher_ids: participants.rows.filter((p) => p.role === 'watcher').map((p) => p.user_id),
      checklist: checklist.rows,
      subtasks: subtasks.rows,
      comments: comments.rows,
      history: history.rows,
    };
  }

  async getTask(ctx: Ctx, taskId: string) {
    return this.db.transaction((client) => this.loadTask(client, taskId), ctx);
  }

  async updateTask(ctx: Ctx, taskId: string, input: UpdateTaskInput) {
    const body = input ?? {};
    const allowed = [
      'title', 'description', 'status', 'priority', 'responsible_id', 'deadline', 'tags',
      'project_id', 'related_type', 'related_id',
    ];
    const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);

    return this.db.transaction(async (client) => {
      const current = await this.getTaskRow(client, taskId, true);
      const next: Record<string, unknown> = {};

      if (body.title !== undefined) next.title = cleanTitle(body.title);
      if (body.description !== undefined) {
        next.description = typeof body.description === 'string' ? body.description.trim() || null : null;
      }
      if (body.priority !== undefined) next.priority = assertOneOf(body.priority, TASK_PRIORITIES, 'priority');
      if (body.deadline !== undefined) next.deadline = cleanDeadline(body.deadline);
      if (body.tags !== undefined) next.tags = cleanTags(body.tags);
      if (body.responsible_id !== undefined) {
        await this.people.assertMembers(client, [body.responsible_id]);
        next.responsible_id = body.responsible_id;
      }
      if (body.related_type !== undefined || body.related_id !== undefined) {
        const type = body.related_type !== undefined ? body.related_type : current.related_type;
        const id = body.related_id !== undefined ? body.related_id : current.related_id;
        await this.assertRelated(client, type ?? null, id ?? null);
        next.related_type = type ?? null;
        next.related_id = id ?? null;
      }

      let projectId: string | null = current.project_id;
      if (body.project_id !== undefined) {
        projectId = body.project_id || null;
        if (projectId) await this.assertProjectVisible(client, projectId);
        next.project_id = projectId;
      }
      if (body.project_id !== undefined || body.responsible_id !== undefined) {
        const parts = await client.query(`SELECT user_id FROM task_participants WHERE task_id = $1`, [taskId]);
        await this.people.assertProjectAccess(client, projectId, [
          (next.responsible_id as string | undefined) ?? current.responsible_id,
          ...parts.rows.map((r) => r.user_id as string),
        ]);
      }
      let status: TaskStatus = body.status !== undefined
        ? assertOneOf(body.status, TASK_STATUSES, 'status')
        : current.status;
      if (body.status !== undefined || body.project_id !== undefined) {
        // Keep the board column in step with the status (TSK-04).
        const keepStage =
          projectId === current.project_id && current.stage_id && body.status === undefined;
        const resolved = await this.resolveStage(
          client, projectId, keepStage ? current.stage_id : null, status
        );
        next.stage_id = resolved.stageId;
        status = resolved.status;
        next.status = status;
      }

      if (next.responsible_id && next.responsible_id !== current.responsible_id) {
        await this.notifications.notify(ctx, [next.responsible_id as string], {
          type: 'task_assigned',
          title: `Task given to you: ${(next.title as string) ?? current.title}`,
          link: `/tasks/${taskId}`,
        }, client);
      }
      return this.applyChanges(client, ctx, current, next);
    }, ctx);
  }

  /** Writes changed fields and one history row per change, then returns the fresh task. */
  private async applyChanges(
    client: PoolClient,
    ctx: Ctx,
    current: Record<string, unknown>,
    next: Record<string, unknown>
  ) {
    const changed = Object.entries(next).filter(([field, value]) => {
      return historyValue(current[field]) !== historyValue(value);
    });
    if (changed.length > 0) {
      const sets = changed.map(([field], i) => `${field} = $${i + 2}`);
      const statusChange = changed.find(([f]) => f === 'status');
      if (statusChange) {
        // In SET, "status" is still the old value: keep the original completion time,
        // stamp it on first completion, clear it on reopen.
        sets.push(`completed_at = CASE WHEN $${changed.length + 2}::text <> 'done' THEN NULL
                                       WHEN status = 'done' THEN completed_at ELSE now() END`);
      }
      const values = [current.id, ...changed.map(([, v]) => v)];
      if (statusChange) values.push(statusChange[1]);
      await client.query(`UPDATE tasks SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
      for (const [field, value] of changed) {
        await this.addHistory(client, ctx, current.id as string, field, current[field], value);
      }
    }
    return this.loadTask(client, current.id as string);
  }

  /** Board drag and drop: change column (and so status) and order. Logs who moved it (TSK-04). */
  async moveTask(ctx: Ctx, taskId: string, body: { stage_id?: string; position?: number }) {
    if (!body?.stage_id) throw new BadRequestException('stage_id is required');
    return this.db.transaction(async (client) => {
      const current = await this.getTaskRow(client, taskId, true);
      if (!current.project_id) throw new BadRequestException('Only tasks in a project are on a board');
      const { stageId, status } = await this.resolveStage(client, current.project_id, body.stage_id, current.status);
      const next: Record<string, unknown> = { stage_id: stageId, status };
      if (typeof body.position === 'number' && Number.isFinite(body.position)) {
        await client.query(`UPDATE tasks SET board_position = $2 WHERE id = $1`, [taskId, body.position]);
      }
      return this.applyChanges(client, ctx, current, next);
    }, ctx);
  }

  async setParticipants(ctx: Ctx, taskId: string, body: { helper_ids?: string[]; watcher_ids?: string[] }) {
    return this.db.transaction(async (client) => {
      const task = await this.getTaskRow(client, taskId, true);
      for (const role of ['helper', 'watcher'] as const) {
        const key = role === 'helper' ? 'helper_ids' : 'watcher_ids';
        if (body?.[key] === undefined) continue;
        const ids = cleanIds(body[key], key);
        await this.people.assertMembers(client, ids);
        await this.people.assertProjectAccess(client, task.project_id, ids);
        const before = await client.query(
          `SELECT user_id FROM task_participants WHERE task_id = $1 AND role = $2 ORDER BY user_id`,
          [taskId, role]
        );
        const oldIds = before.rows.map((r) => r.user_id as string);
        if ([...oldIds].sort().join() === [...ids].sort().join()) continue;
        await client.query(`DELETE FROM task_participants WHERE task_id = $1 AND role = $2`, [taskId, role]);
        for (const userId of ids) {
          await client.query(
            `INSERT INTO task_participants (tenant_id, task_id, user_id, role) VALUES ($1, $2, $3, $4)`,
            [ctx.tenantId, taskId, userId, role]
          );
        }
        await this.addHistory(client, ctx, taskId, key, oldIds, ids);
        await this.notifications.notify(ctx, ids.filter((u) => !oldIds.includes(u)), { type: 'task_added', title: `You were added to the task: ${task.title}`, link: `/tasks/${taskId}` }, client);
      }
      return this.loadTask(client, taskId);
    }, ctx);
  }

  async deleteTask(ctx: Ctx, taskId: string) {
    const result = await this.db.query(`DELETE FROM tasks WHERE id = $1 RETURNING id`, [taskId], ctx);
    if (result.rows.length === 0) throw new NotFoundException('Task not found');
    return { deleted: true };
  }

  // ---- Checklist ----

  async addChecklistItem(ctx: Ctx, taskId: string, body: { text?: string; assignee_id?: string | null }) {
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) throw new BadRequestException('text is required');
    return this.db.transaction(async (client) => {
      await this.getTaskRow(client, taskId, true);
      await this.people.assertMembers(client, [body.assignee_id]);
      await client.query(
        `INSERT INTO task_checklist_items (tenant_id, task_id, text, assignee_id, position)
         VALUES ($1, $2, $3, $4,
                 COALESCE((SELECT max(position) + 1 FROM task_checklist_items WHERE task_id = $2), 0))`,
        [ctx.tenantId, taskId, text, body.assignee_id || null]
      );
      await this.addHistory(client, ctx, taskId, 'checklist_added', null, text);
      return this.loadTask(client, taskId);
    }, ctx);
  }

  async updateChecklistItem(
    ctx: Ctx,
    taskId: string,
    itemId: string,
    body: { text?: string; is_done?: boolean; assignee_id?: string | null }
  ) {
    return this.db.transaction(async (client) => {
      await this.getTaskRow(client, taskId, true);
      const found = await client.query(
        `SELECT id, text, is_done, assignee_id FROM task_checklist_items WHERE id = $1 AND task_id = $2`,
        [itemId, taskId]
      );
      if (found.rows.length === 0) throw new NotFoundException('Checklist item not found');
      const item = found.rows[0];

      if (body?.text !== undefined) {
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) throw new BadRequestException('text cannot be empty');
        if (text !== item.text) {
          await client.query(`UPDATE task_checklist_items SET text = $2 WHERE id = $1`, [itemId, text]);
          await this.addHistory(client, ctx, taskId, 'checklist_text', item.text, text);
        }
      }
      if (body?.is_done !== undefined) {
        if (typeof body.is_done !== 'boolean') throw new BadRequestException('is_done must be true or false');
        if (body.is_done !== item.is_done) {
          await client.query(`UPDATE task_checklist_items SET is_done = $2 WHERE id = $1`, [itemId, body.is_done]);
          await this.addHistory(
            client, ctx, taskId, body.is_done ? 'checklist_done' : 'checklist_undone', null, item.text
          );
        }
      }
      if (body?.assignee_id !== undefined && (body.assignee_id || null) !== item.assignee_id) {
        await this.people.assertMembers(client, [body.assignee_id]);
        await client.query(`UPDATE task_checklist_items SET assignee_id = $2 WHERE id = $1`, [
          itemId,
          body.assignee_id || null,
        ]);
        await this.addHistory(client, ctx, taskId, 'checklist_assignee', item.text, body.assignee_id || null);
      }
      return this.loadTask(client, taskId);
    }, ctx);
  }

  async deleteChecklistItem(ctx: Ctx, taskId: string, itemId: string) {
    return this.db.transaction(async (client) => {
      await this.getTaskRow(client, taskId, true);
      const deleted = await client.query(
        `DELETE FROM task_checklist_items WHERE id = $1 AND task_id = $2 RETURNING text`,
        [itemId, taskId]
      );
      if (deleted.rows.length === 0) throw new NotFoundException('Checklist item not found');
      await this.addHistory(client, ctx, taskId, 'checklist_removed', deleted.rows[0].text, null);
      return this.loadTask(client, taskId);
    }, ctx);
  }

  // ---- Comments and @mentions (TSK-05) ----

  async addComment(ctx: Ctx, taskId: string, body: { body?: string }) {
    const text = typeof body?.body === 'string' ? body.body.trim() : '';
    if (!text) throw new BadRequestException('Write something before posting');
    if (text.length > 10000) throw new BadRequestException('Comment is too long');

    return this.db.transaction(async (client) => {
      await this.getTaskRow(client, taskId);
      // "@neha" or "@neha.kapoor" matches a colleague by first name or email name.
      const people = await this.people.listWith(client);
      const handles = [...text.matchAll(/@([\p{L}\p{N}._-]+)/gu)].map((m) => m[1].toLowerCase());
      const mentions = people
        .filter((p) => {
          const local = p.email.split('@')[0].toLowerCase();
          const first = p.name.split(' ')[0].toLowerCase();
          return handles.some((h) => h === local || h === first);
        })
        .map((p) => p.id);

      await client.query(
        `INSERT INTO task_comments (tenant_id, task_id, author_id, body, mentions)
         VALUES ($1, $2, $3, $4, $5)`,
        [ctx.tenantId, taskId, ctx.userId, text, mentions]
      );
      await client.query(`UPDATE tasks SET updated_at = now() WHERE id = $1`, [taskId]);
      const task = (await client.query(`SELECT title, responsible_id FROM tasks WHERE id = $1`, [taskId])).rows[0];
      const me = people.find((p) => p.id === ctx.userId)?.name ?? 'Someone';
      await this.notifications.notify(ctx, mentions, { type: 'mention', title: `${me} mentioned you on “${task.title}”`, link: `/tasks/${taskId}` }, client);
      await this.notifications.notify(ctx, [task.responsible_id].filter((u) => !mentions.includes(u)), { type: 'task_comment', title: `${me} commented on “${task.title}”`, link: `/tasks/${taskId}` }, client);
      return this.loadTask(client, taskId);
    }, ctx);
  }
}
