import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { withCompanyWide } from '../common/access.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { DatabaseService } from '../database/database.service.js';
import { PeopleService } from './people.service.js';
import { STAGE_ACTIONS } from './stage-rules.js';
import { requireProject, UUID, type Ctx } from './task-access.js';
import { cleanDay, cleanId, cleanIds, cleanInt, cleanTags, cleanText, oneOf, TASK_STATUSES } from './task-fields.js';
import { CARD_COLUMNS, CARD_JOINS } from './task-list.js';
import { TasksService } from './tasks.service.js';

// Columns every new project starts with; teams can rename them and add more (TSK-04).
const DEFAULT_STAGES = [
  { name: 'To do', status: 'new' },
  { name: 'In progress', status: 'in_progress' },
  { name: 'Review', status: 'review' },
  { name: 'Done', status: 'done' },
] as const;

/** What a project lets its people do, and who may when nobody has chosen (TSK-18). project_can() holds the same defaults. */
export const PROJECT_ACTIONS = {
  view_own: 'all', view: 'all', move: 'all', create: 'all', edit: 'moderators', delete: 'moderators', invite: 'moderators', write: 'all',
  post_view: 'all', post_premod: 'all', post_create: 'all', post_hide: 'moderators', post_moderate: 'moderators',
  comment_view: 'all', comment_premod: 'all', comment_create: 'all', comment_moderate: 'moderators',
  calendar_view: 'all', calendar_add: 'all', calendar_edit: 'moderators', files_view: 'all', files_add: 'all', files_delete: 'moderators',
} as const;
/** What the main chat can tell about. All of it is on until someone switches it off. */
export const PROJECT_NEWS = ['members', 'task_created', 'task_done', 'meetings', 'posts'] as const;
const TOOLS = ['chat', 'tasks', 'files', 'calendar', 'feed'] as const;
const WHO = ['all', 'moderators', 'owner'] as const;
const ASKED = [...Object.keys(PROJECT_ACTIONS), 'settings', 'permissions'];
type Loaded = { can: Record<string, boolean>; members: { user_id: string; role: string }[]; stages: { id: string; name: string; status: string; position: number }[] };
export type ProjectBody = {
  name?: unknown; description?: unknown; goal?: unknown; is_private?: unknown; start_date?: unknown; due_date?: unknown; tags?: unknown; permissions?: unknown; member_ids?: unknown; moderator_ids?: unknown; archived?: unknown;
  owner_id?: unknown; department_ids?: unknown; project_ids?: unknown; default_tool?: unknown; history_for_new?: unknown; notify?: unknown; auto_delete_hours?: unknown;
};

function cleanName(value: unknown, what = 'name'): string {
  if (typeof value !== 'string' || !value.trim()) throw new BadRequestException(`${what} is required`);
  if (value.trim().length > 200) throw new BadRequestException(`${what} is too long`);
  return value.trim();
}
const bool = (v: unknown, field: string) => {
  if (typeof v !== 'boolean') throw new BadRequestException(`${field} must be true or false`);
  return v;
};

/** Projects (TSK-03, TSK-04, TSK-18). Row-level security keeps a private project from everyone outside it; project_can() answers the rest. */
@Injectable()
export class ProjectsService {
  constructor(
    private db: DatabaseService,
    private people: PeopleService,
    private tasks: TasksService,
    private notifications: NotificationsService
  ) {}

  async listProjects(ctx: Ctx, q: { archived?: string; mine?: string; search?: string } = {}) {
    const search = typeof q.search === 'string' && q.search.trim() ? `%${q.search.trim().slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const result = await this.db.query(
      `SELECT p.id, p.name, p.description, p.goal, p.tags, p.is_private, p.start_date, p.due_date, p.archived_at, p.created_by, p.created_at, p.avatar_file_id AS avatar_id,
              n.task_count, n.open_count, n.overdue_count, me.role AS my_role, (SELECT m.user_id FROM project_members m WHERE m.project_id = p.id AND m.role = 'owner') AS owner_id,
              COALESCE((SELECT array_agg(m.user_id ORDER BY m.role = 'owner' DESC) FROM project_members m WHERE m.project_id = p.id), '{}') AS member_ids
       FROM projects p LEFT JOIN project_members me ON me.project_id = p.id AND me.user_id = $1
       CROSS JOIN LATERAL (SELECT count(*)::int AS task_count, count(*) FILTER (WHERE t.status <> 'done')::int AS open_count, count(*) FILTER (WHERE t.status <> 'done' AND t.deadline < now())::int AS overdue_count
                             FROM tasks t WHERE t.project_id = p.id AND t.parent_task_id IS NULL) n
       WHERE ($2::boolean IS NULL OR (p.archived_at IS NOT NULL) = $2) AND (NOT $3::boolean OR me.user_id IS NOT NULL)
         AND ($4::text IS NULL OR p.name ILIKE $4 OR p.goal ILIKE $4 OR EXISTS (SELECT 1 FROM unnest(p.tags) x WHERE x ILIKE $4))
       ORDER BY p.created_at DESC`,
      [ctx.userId, q.archived === 'all' ? null : q.archived === '1', q.mine === '1', search], ctx
    );
    return result.rows;
  }

  /** The checked columns of what the form sent. */
  private clean(body: ProjectBody): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (body.name !== undefined) out.name = cleanName(body.name);
    if (body.description !== undefined) out.description = cleanText(body.description, 'The description', 10_000);
    if (body.goal !== undefined) out.goal = cleanText(body.goal, 'The goal', 1000);
    if (body.is_private !== undefined) out.is_private = bool(body.is_private, 'is_private');
    if (body.start_date !== undefined) out.start_date = cleanDay(body.start_date, 'start_date');
    if (body.due_date !== undefined) out.due_date = cleanDay(body.due_date, 'due_date');
    if (body.tags !== undefined) out.tags = cleanTags(body.tags);
    if (body.archived !== undefined) out.archived_at = bool(body.archived, 'archived') ? new Date() : null;
    if (body.default_tool !== undefined) out.default_tool = oneOf(body.default_tool, TOOLS, 'default_tool');
    if (body.history_for_new !== undefined) out.history_for_new = bool(body.history_for_new, 'history_for_new');
    if (body.notify !== undefined) {
      const n = Object.entries((body.notify ?? {}) as Record<string, unknown>);
      for (const [k] of n) oneOf(k, PROJECT_NEWS, 'notify');
      out.notify = JSON.stringify(Object.fromEntries(n.map(([k, v]) => [k, bool(v, k)])));
    }
    // null puts every permission back to its original value.
    if (body.permissions !== undefined) {
      const p: Record<string, string> = {};
      for (const [k, v] of Object.entries((body.permissions ?? {}) as Record<string, unknown>)) {
        if (!(k in PROJECT_ACTIONS)) throw new BadRequestException(`Unknown permission: ${k}`);
        p[k] = oneOf(v, WHO, k);
      }
      out.permissions = JSON.stringify(p);
    }
    return out;
  }

  async createProject(ctx: Ctx, body: ProjectBody) {
    const row = this.clean({ ...body, name: body?.name ?? '', archived: undefined });
    if (row.start_date && row.due_date && (row.due_date as string) < (row.start_date as string)) throw new BadRequestException('The project ends before it starts');
    const hours = cleanInt(body?.auto_delete_hours, 'The time until messages are deleted', 1, 8760);
    const owner = cleanId(body?.owner_id, 'owner_id') ?? ctx.userId;
    const moderators = cleanIds(body?.moderator_ids, 'moderator_ids').filter((u) => u !== owner);
    return this.db.transaction(async (client) => {
      const { ids, departments } = await this.chosen(client, body);
      // Whoever makes a project for a colleague stays in it as a member.
      const members = [...new Set([owner, ctx.userId, ...moderators, ...ids])];
      await this.people.assertMembers(client, members);
      // The id is made here, not with RETURNING: a new private project is only visible
      // to its members, and the member rows don't exist yet inside the INSERT.
      const id = randomUUID();
      Object.assign(row, { id, tenant_id: ctx.tenantId, created_by: ctx.userId });
      const cols = Object.keys(row);
      await client.query(`INSERT INTO projects (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
      // The person asking comes first: what follows is only open to people of the project.
      for (const u of [ctx.userId, ...members.filter((m) => m !== ctx.userId)]) await this.putMember(client, ctx, id, u, u === owner ? 'owner' : moderators.includes(u) ? 'moderator' : 'member');
      await this.follow(client, ctx, id, departments);
      if (hours) await client.query(`UPDATE chats SET auto_delete_hours = $2 WHERE project_id = $1 AND project_main`, [id, hours]);
      for (const [i, stage] of DEFAULT_STAGES.entries()) {
        await client.query(`INSERT INTO project_stages (tenant_id, project_id, name, status, position) VALUES ($1, $2, $3, $4, $5)`, [ctx.tenantId, id, stage.name, stage.status, i]);
      }
      await this.notifications.notify(ctx, members, { type: 'project_added', title: `You were added to the project: ${row.name as string}`, link: `/projects/${id}` }, client);
      return this.loadProject(client, id);
    }, ctx);
  }

  /** The people a form names one by one, as whole departments and as the people of another project. */
  private async chosen(client: PoolClient, body: { member_ids?: unknown; department_ids?: unknown; project_ids?: unknown }) {
    const departments = cleanIds(body?.department_ids, 'department_ids');
    const groups = cleanIds(body?.project_ids, 'project_ids');
    const ids = new Set(cleanIds(body?.member_ids, 'member_ids'));
    for (const d of departments) {
      if (!(await client.query(`SELECT 1 FROM departments WHERE id = $1`, [d])).rows.length) throw new BadRequestException('That department is not there any more');
      for (const r of (await client.query(`SELECT department_people($1) AS id`, [d])).rows) ids.add(r.id);
    }
    if (groups.length) for (const r of (await client.query(`SELECT m.user_id FROM project_members m JOIN tenant_members() t ON t.id = m.user_id AND t.status = 'active' WHERE m.project_id = ANY($1::uuid[])`, [groups])).rows) ids.add(r.user_id);
    return { ids: [...ids], departments };
  }
  /** Whoever joins one of these departments later joins the project too. */
  private async follow(client: PoolClient, ctx: Ctx, projectId: string, departments: string[]) {
    for (const d of departments) await client.query(`INSERT INTO project_departments (tenant_id, project_id, department_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [ctx.tenantId, projectId, d]);
  }

  private async putMember(client: PoolClient, ctx: Ctx, projectId: string, userId: string, role: string) {
    await client.query(`INSERT INTO project_members (tenant_id, project_id, user_id, role) VALUES ($1, $2, $3, $4)`, [ctx.tenantId, projectId, userId, role]);
  }

  private async loadProject(client: PoolClient, projectId: string): Promise<Record<string, any> & Loaded> {
    const project = UUID.test(projectId) ? (await client.query(
      `SELECT p.id, p.name, p.description, p.goal, p.tags, p.is_private, p.start_date, p.due_date, p.archived_at, p.permissions, p.created_by, p.created_at, p.avatar_file_id AS avatar_id, p.default_tool, p.history_for_new, p.notify, project_chat(p.id) AS chat_id, is_chat_member(project_chat(p.id)) AS in_chat,
              (SELECT c.auto_delete_hours FROM chats c WHERE c.id = project_chat(p.id)) AS auto_delete_hours,
              COALESCE((SELECT json_agg(json_build_object('id', d.id, 'name', d.name) ORDER BY d.name) FROM project_departments x JOIN departments d ON d.id = x.department_id WHERE x.project_id = p.id), '[]') AS departments
         FROM projects p WHERE p.id = $1`, [projectId]
    )).rows[0] : null;
    if (!project) throw new NotFoundException('Project not found');
    const q = async (sql: string, params: unknown[] = [projectId]) => (await client.query(sql, params)).rows;
    const can = (await q(`SELECT a, project_can($1, a) AS ok FROM unnest($2::text[]) a`, [projectId, ASKED])).map((r) => [r.a, r.ok]);
    return {
      ...project,
      permissions: { ...PROJECT_ACTIONS, ...project.permissions },
      notify: { ...Object.fromEntries(PROJECT_NEWS.map((n) => [n, true])), ...project.notify },
      can: Object.fromEntries(can) as Record<string, boolean>,
      stages: await q(`SELECT id, name, status, position FROM project_stages WHERE project_id = $1 ORDER BY position, created_at`) as { id: string; name: string; status: string; position: number }[],
      members: await q(`SELECT user_id, role FROM project_members WHERE project_id = $1 ORDER BY array_position(ARRAY['owner','moderator','member'], role)`) as { user_id: string; role: string }[],
      ...(await q(`SELECT count(*)::int AS task_count, count(*) FILTER (WHERE status <> 'done')::int AS open_count, count(*) FILTER (WHERE status = 'done')::int AS done_count,
                          count(*) FILTER (WHERE status <> 'done' AND deadline < now())::int AS overdue_count FROM tasks WHERE project_id = $1 AND parent_task_id IS NULL`))[0],
      time_spent: (await q(`SELECT COALESCE(sum(e.seconds), 0)::int AS n FROM task_time_entries e JOIN tasks t ON t.id = e.task_id WHERE t.project_id = $1`))[0].n,
    };
  }

  async getProject(ctx: Ctx, projectId: string) {
    return this.db.transaction((client) => this.loadProject(client, projectId), ctx);
  }

  async updateProject(ctx: Ctx, projectId: string, body: ProjectBody) {
    const known = ['name', 'description', 'goal', 'is_private', 'start_date', 'due_date', 'tags', 'permissions', 'archived', 'owner_id', 'default_tool', 'history_for_new', 'notify', 'auto_delete_hours'];
    const unknown = Object.keys(body ?? {}).filter((k) => !known.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    const row = this.clean(body ?? {});
    const owner = cleanId(body?.owner_id, 'owner_id');
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'settings', 'change this project');
      if (['permissions', 'archived_at', 'is_private', 'default_tool'].some((k) => k in row)) await requireProject(client, projectId, 'permissions', 'do that. Only the owner of the project can');
      const cur = (await client.query(`SELECT * FROM projects WHERE id = $1 FOR UPDATE`, [projectId])).rows[0];
      const start = row.start_date !== undefined ? row.start_date : cur.start_date;
      const end = row.due_date !== undefined ? row.due_date : cur.due_date;
      if (start && end && end < start) throw new BadRequestException('The project ends before it starts');
      const cols = Object.keys(row);
      if (cols.length) await client.query(`UPDATE projects SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [projectId, ...Object.values(row)]);
      if (body?.auto_delete_hours !== undefined) await client.query(`SELECT chat_set_auto_delete(project_chat($1), $2)`, [projectId, cleanInt(body.auto_delete_hours, 'The time until messages are deleted', 1, 8760)]);
      if (owner) await this.handOver(client, ctx, projectId, owner);
      return this.loadProject(client, projectId);
    }, ctx);
  }

  /** Another owner, who joins the project if they were not in it. The one before becomes a moderator (24633004). */
  private async handOver(client: PoolClient, ctx: Ctx, projectId: string, userId: string) {
    const was = (await client.query(`SELECT user_id FROM project_members WHERE project_id = $1 AND role = 'owner'`, [projectId])).rows[0]?.user_id;
    if (was === userId) return;
    await this.people.assertMembers(client, [userId]);
    if (!(await client.query(`SELECT project_hand_over($1, $2) AS ok`, [projectId, userId])).rows[0].ok) throw new ForbiddenException('Only the owner, a moderator or an admin can choose another owner');
    const name = (await client.query(`SELECT name FROM projects WHERE id = $1`, [projectId])).rows[0]?.name;
    await this.notifications.notify(ctx, [userId], { type: 'project_owner', title: name ? `You are now the owner of the project: ${name}` : 'You are now the owner of a project', link: `/projects/${projectId}` }, client);
  }

  /** For an admin: private projects they are not in, by name and owner, so that one whose owner has left can get another. */
  async closed(ctx: Ctx) {
    return { projects: (await this.db.query(`SELECT * FROM projects_closed()`, [], ctx)).rows };
  }
  async setOwner(ctx: Ctx, projectId: string, body: { user_id?: unknown }) {
    const userId = cleanId(body?.user_id, 'user_id');
    if (!userId || !UUID.test(projectId)) throw new BadRequestException('Choose the new owner');
    return this.db.transaction(async (client) => {
      await this.handOver(client, ctx, projectId, userId);
      return { owner_id: userId };
    }, ctx);
  }

  /** Deletes the project for good. Its tasks go with it, so it must be empty of open ones; archiving keeps everything. */
  async deleteProject(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'permissions', 'delete this project. Only its owner can');
      const n = (await withCompanyWide(client, () => client.query(`SELECT count(*)::int AS n FROM tasks WHERE project_id = $1`, [projectId]))).rows[0].n as number;
      if (n) throw new BadRequestException(`This project still has ${n} ${n === 1 ? 'task' : 'tasks'}. Move or delete them first, or archive the project.`);
      await client.query(`DELETE FROM projects WHERE id = $1`, [projectId]);
      return { deleted: true };
    }, ctx);
  }

  // ---- members --------------------------------------------------------------------------------------------------------------------

  async addMember(ctx: Ctx, projectId: string, body: { user_id?: string; user_ids?: string[]; department_ids?: unknown; project_ids?: unknown; role?: string }) {
    const named = body?.user_ids ? cleanIds(body.user_ids, 'user_ids') : [cleanId(body?.user_id, 'user_id')].filter((x): x is string => !!x);
    const role = oneOf(body?.role ?? 'member', ['member', 'moderator'] as const, 'role');
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'invite', 'add people to this project');
      if (role === 'moderator') await requireProject(client, projectId, 'permissions', 'name moderators. Only the owner can');
      const { ids, departments } = await this.chosen(client, { member_ids: named, department_ids: body?.department_ids, project_ids: body?.project_ids });
      if (!ids.length && !departments.length) throw new BadRequestException('Choose who to add');
      await this.people.assertMembers(client, ids);
      await this.follow(client, ctx, projectId, departments);
      const have = new Set((await client.query(`SELECT user_id FROM project_members WHERE project_id = $1`, [projectId])).rows.map((r) => r.user_id as string));
      const fresh = ids.filter((u) => !have.has(u));
      for (const u of fresh) await this.putMember(client, ctx, projectId, u, role);
      const p = await this.loadProject(client, projectId);
      await this.notifications.notify(ctx, fresh, { type: 'project_added', title: `You were added to the project: ${p.name}`, link: `/projects/${projectId}` }, client);
      return p;
    }, ctx);
  }

  /** Names a moderator or takes the part away, which is for the owner; a moderator or an admin may hand the project over as well. */
  async setRole(ctx: Ctx, projectId: string, userId: string, body: { role?: string }) {
    const role = oneOf(body?.role, ['owner', 'moderator', 'member'] as const, 'role');
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, role === 'owner' ? 'settings' : 'permissions', 'change parts in this project. Only its owner can');
      const rows = (await client.query(`SELECT user_id, role FROM project_members WHERE project_id = $1 FOR UPDATE`, [projectId])).rows;
      const cur = rows.find((r) => r.user_id === userId);
      if (!cur) throw new BadRequestException('Add this person to the project first');
      if (cur.role === 'owner' && role !== 'owner') throw new BadRequestException('Choose another owner instead');
      if (role === 'owner') await this.handOver(client, ctx, projectId, userId);
      else await client.query(`UPDATE project_members SET role = $3 WHERE project_id = $1 AND user_id = $2`, [projectId, userId, role]);
      return this.loadProject(client, projectId);
    }, ctx);
  }

  /** Removes someone, or lets the person leave by themselves. */
  async removeMember(ctx: Ctx, projectId: string, userId: string) {
    return this.db.transaction(async (client) => {
      const project = await this.loadProject(client, projectId);
      const m = project.members.find((x) => x.user_id === userId);
      if (!m) throw new BadRequestException('This person is not in the project');
      if (m.role === 'owner') throw new BadRequestException('Choose another owner of the project first');
      if (userId !== ctx.userId) {
        if (!project.can.settings) throw new ForbiddenException('You do not have permission to remove people from this project');
        if (m.role === 'moderator' && !project.can.permissions) throw new ForbiddenException('Only the owner can remove a moderator');
      }
      // Their tasks here stay theirs: whoever takes part in a task sees that task, and no more of a private project.
      await client.query(`DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`, [projectId, userId]);
      if (userId === ctx.userId && project.is_private) return { left: true };
      return this.loadProject(client, projectId);
    }, ctx);
  }

  /** Anyone in the company may join a public project by themselves. */
  async join(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      const p = await this.loadProject(client, projectId);
      if (p.archived_at) throw new BadRequestException('This project is archived');
      if (!p.members.some((m) => m.user_id === ctx.userId)) await this.putMember(client, ctx, projectId, ctx.userId, 'member');
      return this.loadProject(client, projectId);
    }, ctx);
  }

  /** The main chat. Every project has one; the database keeps its people the same as the project's. */
  async openChat(ctx: Ctx, projectId: string) {
    const p = await this.getProject(ctx, projectId);
    if (!p.in_chat) throw new ForbiddenException('Join the project to open its chat');
    return { id: p.chat_id as string };
  }

  /** Files of all the project's tasks that the person can see. */
  async files(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'view', 'see the files of this project');
      const r = await client.query(
        `SELECT f.id, f.task_id, t.number AS task_number, t.title AS task_title, f.name, f.content_type AS type, f.size_bytes AS size, f.created_by AS added_by, f.created_at AS added_at
           FROM task_files f JOIN tasks t ON t.id = f.task_id WHERE t.project_id = $1 ORDER BY f.created_at DESC LIMIT 500`, [projectId]);
      return { files: r.rows };
    }, ctx);
  }

  // ---- board columns ----------------------------------------------------------------------------------------------------------------

  private settings<T>(ctx: Ctx, projectId: string, fn: (client: PoolClient) => Promise<T>) {
    return this.db.transaction(async (client) => {
      await requireProject(client, projectId, 'settings', 'change the board of this project');
      await fn(client);
      return this.loadProject(client, projectId);
    }, ctx);
  }

  async addStage(ctx: Ctx, projectId: string, body: { name?: string; status?: string }) {
    const name = cleanName(body?.name, 'Column name');
    const status = oneOf(body?.status ?? 'in_progress', TASK_STATUSES, 'status');
    return this.settings(ctx, projectId, async (client) => {
      if ((await client.query(`SELECT count(*)::int AS n FROM project_stages WHERE project_id = $1`, [projectId])).rows[0].n >= 30) throw new BadRequestException('A board can have at most 30 columns');
      await client.query(
        `INSERT INTO project_stages (tenant_id, project_id, name, status, position)
         VALUES ($1, $2, $3, $4, COALESCE((SELECT max(position) + 1 FROM project_stages WHERE project_id = $2), 0))`,
        [ctx.tenantId, projectId, name, status]
      );
    });
  }

  async updateStage(ctx: Ctx, projectId: string, stageId: string, body: { name?: string; status?: string; position?: number }) {
    const unknown = Object.keys(body ?? {}).filter((k) => !['name', 'status', 'position'].includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    const set: Record<string, unknown> = {};
    if (body?.name !== undefined) set.name = cleanName(body.name, 'Column name');
    if (body?.status !== undefined) set.status = oneOf(body.status, TASK_STATUSES, 'status');
    if (body?.position !== undefined) {
      if (!Number.isInteger(body.position)) throw new BadRequestException('position must be a whole number');
      set.position = body.position;
    }
    return this.settings(ctx, projectId, async (client) => {
      const cols = Object.keys(set);
      if (!cols.length) return;
      const r = await client.query(`UPDATE project_stages SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')} WHERE id = $1 AND project_id = $2 RETURNING id`, [cleanId(stageId, 'stage'), projectId, ...Object.values(set)]);
      if (!r.rows.length) throw new NotFoundException('Column not found');
      // Cards in the column take its new status, each with a history row (TSK-05).
      if (set.status) await this.moveCards(client, ctx, stageId, stageId, set.status as string);
    });
  }

  /** Every card of a column, also those this person cannot open, moves as the system: a change of the board is not held up by one task's approval. */
  private async moveCards(client: PoolClient, ctx: Ctx, from: string, to: string, status: string) {
    await withCompanyWide(client, async () => {
      const cards = await client.query(`SELECT id FROM tasks WHERE stage_id = $1 ORDER BY number`, [from]);
      for (const c of cards.rows) await this.tasks.changeStatus(client, ctx, c.id, status as (typeof TASK_STATUSES)[number], { system: true, stageId: to });
    });
  }

  async deleteStage(ctx: Ctx, projectId: string, stageId: string) {
    return this.settings(ctx, projectId, async (client) => {
      const stages = (await client.query(`SELECT id, status FROM project_stages WHERE project_id = $1 ORDER BY position, created_at`, [projectId])).rows;
      const remaining = stages.filter((s) => s.id !== stageId);
      if (remaining.length === stages.length) throw new NotFoundException('Column not found');
      if (remaining.length === 0) throw new BadRequestException('A board needs at least one column');
      // Cards go to another column of the same status, or else to the first one that remains.
      const status = stages.find((s) => s.id === stageId)!.status;
      const target = remaining.find((s) => s.status === status) ?? remaining[0];
      await this.moveCards(client, ctx, stageId, target.id, target.status);
      await client.query(`DELETE FROM project_stages WHERE id = $1`, [stageId]);
    });
  }

  /** Board view: columns with their cards (TSK-04), and the rules on each (TSK-21). */
  async getBoard(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      const project = await this.loadProject(client, projectId);
      const me = '$1::uuid';
      const tasks = await client.query(
        `SELECT ${CARD_COLUMNS(me)} FROM tasks t ${CARD_JOINS(me)} WHERE t.project_id = $2 AND t.parent_task_id IS NULL ORDER BY t.board_position, t.created_at`, [ctx.userId, projectId]
      );
      const rules = await client.query(`SELECT id, stage_id, action, config FROM project_stage_rules WHERE project_id = $1 ORDER BY position, created_at`, [projectId]);
      const first = project.stages[0]?.id ?? null;
      return {
        project,
        columns: project.stages.map((s) => ({ ...s, tasks: tasks.rows.filter((t) => (t.stage_id ?? first) === s.id), rules: rules.rows.filter((r) => r.stage_id === s.id) })),
      };
    }, ctx);
  }

  // ---- rules on a column (TSK-21) ---------------------------------------------------------------------------------------------------

  async addRule(ctx: Ctx, projectId: string, stageId: string, body: { action?: unknown; config?: Record<string, unknown> }) {
    const action = oneOf(body?.action, STAGE_ACTIONS, 'action');
    const c = body?.config ?? {};
    const user = cleanId(c.user_id, 'The person');
    const config: Record<string, unknown> = {};
    if (action === 'assign' || action === 'observe') {
      if (!user) throw new BadRequestException('Choose a person');
      config.user_id = user;
    } else if (action === 'notify') {
      if (c.to === 'creator' || c.to === 'responsible') config.to = c.to;
      else if (user) config.user_id = user;
      else throw new BadRequestException('Choose who to notify');
      config.message = cleanText(c.message, 'The message', 200);
    } else if (action === 'subtask') {
      config.title = cleanText(c.title, 'The title', 500) ?? cleanName('', 'The title of the subtask');
      if (user) config.user_id = user;
    } else {
      config.days = cleanInt(c.days, 'Working days', 0, 365);
      if (config.days === null) throw new BadRequestException('Enter the number of working days');
    }
    return this.settings(ctx, projectId, async (client) => {
      await this.people.assertMembers(client, [user]);
      if (!(await client.query(`SELECT 1 FROM project_stages WHERE id = $1 AND project_id = $2`, [cleanId(stageId, 'stage'), projectId])).rows.length) throw new NotFoundException('Column not found');
      if ((await client.query(`SELECT count(*)::int AS n FROM project_stage_rules WHERE stage_id = $1`, [stageId])).rows[0].n >= 10) throw new BadRequestException('A column can have at most 10 rules');
      await client.query(`INSERT INTO project_stage_rules (tenant_id, project_id, stage_id, action, config, position) VALUES ($1, $2, $3, $4, $5, (SELECT COALESCE(max(position) + 1, 0) FROM project_stage_rules WHERE stage_id = $3))`, [ctx.tenantId, projectId, stageId, action, JSON.stringify(config)]);
    });
  }

  async removeRule(ctx: Ctx, projectId: string, ruleId: string) {
    return this.settings(ctx, projectId, async (client) => {
      const r = await client.query(`DELETE FROM project_stage_rules WHERE id = $1 AND project_id = $2`, [cleanId(ruleId, 'rule'), projectId]);
      if (!r.rowCount) throw new NotFoundException('Rule not found');
    });
  }
}
