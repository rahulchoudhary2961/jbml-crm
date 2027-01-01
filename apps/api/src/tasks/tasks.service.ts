import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { withCompanyWide } from '../common/access.js';
import { showDeleted } from '../common/recycle.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { DatabaseService } from '../database/database.service.js';
import { shiftDependents } from './dependencies.js';
import { takeFromFlow } from './flow-queue.js';
import { PeopleService } from './people.service.js';
import { runOnClose } from './recurrence-runs.js';
import { taskChanged } from './task-rules.js';
import { insiders, isAdmin, isGuest, openTask, projectCan, taskFor, taskRights, UUID, type Ctx, type TaskRights } from './task-access.js';
import { checklistPeople, cleanChecklists, cleanFields, cleanId, cleanIds, cleanInt, cleanText, FIELD_KEYS, historyValue, MAX_CHECKLISTS, MAX_ITEMS, oneOf, RELATED_TABLES, TASK_STATUSES, nestItems, type ChecklistInput, type ChecklistItemInput, type TaskStatus } from './task-fields.js';
import { CARD_COLUMNS, CARD_FROM, IS_OVERDUE, listTasks, type ListQuery } from './task-list.js';
import { nextTaskNumber } from './task-number.js';
import { nextWorkingDay } from './working-days.js';

export { TASK_PRIORITIES, TASK_STATUSES } from './task-fields.js';
export { TASK_FILTERS, TASK_VIEWS } from './task-list.js';

export interface CreateTaskInput {
  title: string;
  description?: string | null;
  responsible_id?: string;
  /** Several assignees: one task for each, linked with the others. */
  responsible_ids?: string[];
  /** On whose behalf. Only an admin may then give it to someone other than themselves. */
  created_by?: string;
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
  /** One checklist, as a list of texts; `checklists` has names, sub-items and marks. */
  checklist?: string[];
  checklists?: unknown[];
  custom?: Record<string, unknown>;
  flow_id?: string | null;
  sprint_id?: string | null;
  [field: string]: unknown;
}
export type UpdateTaskInput = Partial<CreateTaskInput> & { created_by?: string; deadline_reason?: string };
/** system: the work of a rule, a workflow or the timer, which is not asked for rights, approval, a summary or required fields. */
export type TaskOpts = { system?: boolean; enforceCustom?: boolean; templateId?: string; /** The run of the rule that makes this task: written down before the new task can set rules off itself. */ ruleRun?: string };

const CREATE_KEYS = new Set([...FIELD_KEYS, 'responsible_id', 'created_by', 'helper_ids', 'watcher_ids', 'status', 'project_id', 'stage_id', 'parent_task_id', 'source_message_id', 'related_type', 'related_id', 'checklist', 'checklists', 'custom', 'flow_id', 'sprint_id']);
const UPDATE_KEYS = new Set([...FIELD_KEYS, 'status', 'responsible_id', 'project_id', 'parent_task_id', 'related_type', 'related_id', 'custom', 'created_by', 'sprint_id', 'deadline_reason']);
/** One task each, so a slip of the hand does not fill the list. */
const MAX_ASSIGNEES = 50;
const NAMES: Record<string, string> = { created_by: 'the creator', project_id: 'the project', related_id: 'the linked record', parent_task_id: 'the parent task' };

/** How a change is told to those it is for. A change of people, deadline or status, and a new summary, are told where they happen; what is not here is only shown in the chat. */
const CHANGE_TEXT: Record<string, string> = {
  title: 'renamed a task', description: 'changed the description', priority: 'changed the priority', tags: 'changed the tags', project_id: 'moved a task to another project', related_id: 'changed the linked record', parent_task_id: 'changed the parent task',
  checklist_list_added: 'added a checklist', checklist_list_removed: 'removed a checklist', checklist_added: 'added a checklist item', checklist_removed: 'removed a checklist item', checklist_text: 'changed a checklist item', checklist_done: 'ticked a checklist item',
  checklist_undone: 'unticked a checklist item', checklist_complete: 'finished a checklist', file_added: 'added a file', file_removed: 'removed a file', result_changed: 'changed a status summary', plan_start: 'changed the planned dates', plan_end: 'changed the planned dates', custom: 'changed a field',
};

/** Tasks (TSK-01 to TSK-06, TSK-13 to TSK-15). Every change of status, from any screen, goes through changeStatus. */
@Injectable()
export class TasksService {
  private custom: CustomFieldsService;

  constructor(
    private db: DatabaseService,
    private people: PeopleService,
    private notifications: NotificationsService
  ) {
    this.custom = new CustomFieldsService(db);
  }

  // ---- shared pieces ------------------------------------------------------------------------------------------------------------

  async addHistory(client: PoolClient, ctx: Ctx, taskId: string, field: string, oldValue: unknown, newValue: unknown) {
    await client.query(`INSERT INTO task_history (tenant_id, task_id, actor_id, field, old_value, new_value) VALUES ($1, $2, $3, $4, $5, $6)`, [
      ctx.tenantId, taskId, ctx.userId, field, historyValue(oldValue), historyValue(newValue),
    ]);
    if (CHANGE_TEXT[field]) await this.announce(client, ctx, taskId, field, CHANGE_TEXT[field]);
  }

  /** Tells everyone a change is for, by their part in the task (25844487). `told` are those who already heard it in words of their own. */
  async announce(client: PoolClient, _ctx: Ctx, taskId: string, field: string, text: string, told: (string | null | undefined)[] = []) {
    await client.query(
      `SELECT task_announce($1, $2, COALESCE((SELECT COALESCE(full_name, email) FROM project_people() WHERE id = NULLIF(current_setting('app.user_id', true), '')::uuid), 'The app') || ' ' || $3 || ': ' || title, $4::uuid[]) FROM tasks WHERE id = $1`,
      [taskId, field, text, told.filter((u) => !!u)]
    );
  }

  notify(client: PoolClient, ctx: Ctx, users: string[], n: { type: string; title: string; link: string }) {
    return this.notifications.notify(ctx, users, n, client);
  }

  /** Tells people about a task, except those who muted it. */
  async tell(client: PoolClient, ctx: Ctx, taskId: string, users: (string | null | undefined)[], type: string, title: string) {
    const ids = [...new Set(users.filter((u): u is string => !!u))];
    if (!ids.length) return;
    const inside = new Set(await withCompanyWide(client, () => insiders(client, taskId, ids)));
    const muted = new Set((await client.query(`SELECT user_id FROM task_muted_by($1, $2::uuid[], $3)`, [taskId, ids, type === 'task_comment'])).rows.map((r) => r.user_id as string));
    await this.notifications.notify(ctx, ids.filter((u) => inside.has(u) && !muted.has(u)), { type, title, link: `/tasks/${taskId}` }, client);
  }

  /** Checks that a linked CRM record exists in this company (RLS hides other companies' rows). */
  /** What a task that makes itself may do is asked when it is set up: nobody is there to be asked later. */
  async assertPlan(client: PoolClient, projectId: string | null, people: string[]) {
    await this.people.assertMembers(client, people, projectId);
    if (projectId) await this.assertProject(client, projectId);
    await this.people.assertMayAssign(client, projectId, people);
  }

  private async assertRelated(client: PoolClient, type: unknown, id: unknown) {
    if (type == null && id == null) return;
    const t = oneOf(type, Object.keys(RELATED_TABLES) as (keyof typeof RELATED_TABLES)[], 'related_type');
    if (typeof id !== 'string' || !UUID.test(id)) throw new BadRequestException('related_id is required with related_type');
    if (!(await client.query(`SELECT 1 FROM ${RELATED_TABLES[t]} WHERE id = $1`, [id])).rows.length) throw new BadRequestException(`That ${t} does not exist`);
  }

  private async assertProject(client: PoolClient, projectId: string, system = false) {
    const p = (await client.query(`SELECT archived_at FROM projects WHERE id = $1`, [projectId])).rows[0];
    if (!p) throw new BadRequestException('That project does not exist');
    if (p.archived_at) throw new BadRequestException('That project is archived. Restore it to add tasks.');
    if (!system && !(await projectCan(client, projectId, 'create'))) throw new ForbiddenException('You cannot add tasks to that project. Join it, or ask its owner.');
  }

  /** The column a task should sit in. With no column of its status it stays in `keep`, or goes to the first one. */
  private async stageFor(client: PoolClient, projectId: string | null, status: string, keep: string | null): Promise<string | null> {
    if (!projectId) return null;
    const r = await client.query(
      `SELECT id FROM project_stages WHERE project_id = $1 ORDER BY (COALESCE(id = $3, false) AND status = $2) DESC, (status = $2) DESC, COALESCE(id = $3, false) DESC, position, created_at LIMIT 1`,
      [projectId, status, keep]
    );
    return r.rows[0]?.id ?? null;
  }

  private async stageIn(client: PoolClient, projectId: string | null, stageId: string) {
    if (!projectId) throw new BadRequestException('stage_id needs a project_id');
    const s = UUID.test(stageId) ? (await client.query(`SELECT id, status FROM project_stages WHERE id = $1 AND project_id = $2`, [stageId, projectId])).rows[0] : null;
    if (!s) throw new BadRequestException('That column is not in this project');
    return s as { id: string; status: TaskStatus };
  }

  private async sprintIn(client: PoolClient, projectId: string | null, sprintId: string) {
    const s = projectId ? (await client.query(`SELECT status FROM sprints WHERE id = $1 AND project_id = $2`, [sprintId, projectId])).rows[0] : null;
    if (!s) throw new BadRequestException('That sprint is not in this project');
    if (s.status === 'completed') throw new BadRequestException('That sprint is already completed');
  }

  /** Remembers that a task went over its deadline while open, before the deadline or the status changes (TSK-19). */
  private async noteOverdue(client: PoolClient, task: Record<string, any>) {
    if (task.status === 'done' || !task.deadline || new Date(task.deadline).getTime() >= Date.now()) return;
    await client.query(`INSERT INTO task_overdues (tenant_id, task_id, user_id, deadline) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [task.tenant_id, task.id, task.responsible_id, task.deadline]);
  }

  // ---- create -------------------------------------------------------------------------------------------------------------------

  async createTask(ctx: Ctx, input: CreateTaskInput, opts: TaskOpts = {}) {
    return this.db.transaction(async (client) => {
      const ids = await this.createFor(client, input, (body) => this.createIn(client, ctx, body, opts));
      const task = await this.loadTask(client, ids[0], ctx);
      return ids.length > 1 ? { ...task, created_ids: ids } : task;
    }, ctx);
  }

  /** One task, or one for each of several assignees (25865519): every one is whole, and they show each other as linked tasks. */
  async createFor(client: PoolClient, input: CreateTaskInput, make: (body: CreateTaskInput) => Promise<string>): Promise<string[]> {
    const { responsible_ids, ...body } = input ?? ({} as CreateTaskInput);
    const many = cleanIds(responsible_ids, 'responsible_ids');
    if (many.length > MAX_ASSIGNEES) throw new BadRequestException(`Choose at most ${MAX_ASSIGNEES} assignees`);
    if (many.length < 2 || body.flow_id) return [await make(many.length && !body.flow_id ? { ...body, responsible_id: many[0] } : body)];
    const ids: string[] = [];
    for (const responsible_id of many) ids.push(await make({ ...body, responsible_id, helper_ids: (body.helper_ids ?? []).filter((u) => u !== responsible_id) }));
    await withCompanyWide(client, () => client.query(`UPDATE tasks SET group_key = $2 WHERE id = ANY($1::uuid[])`, [ids, ids[0]]));
    return ids;
  }

  /** Makes a task inside the caller's transaction and returns its id. */
  async createIn(client: PoolClient, ctx: Ctx, input: CreateTaskInput, opts: TaskOpts = {}): Promise<string> {
    const body = input ?? ({} as CreateTaskInput);
    const unknown = Object.keys(body).filter((k) => !CREATE_KEYS.has(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    const row: Record<string, unknown> = cleanFields({ ...body, title: body.title ?? '' });
    let status: TaskStatus = oneOf(body.status ?? 'new', TASK_STATUSES, 'status');
    let helpers = cleanIds(body.helper_ids, 'helper_ids');
    let watchers = cleanIds(body.watcher_ids, 'watcher_ids');
    const checklists = cleanChecklists(body.checklist, body.checklists);
    const named = checklistPeople(checklists);
    helpers = [...new Set([...helpers, ...named.helpers])];
    watchers = [...new Set([...watchers, ...named.watchers])];
    let responsible = cleanId(body.responsible_id, 'responsible_id') ?? ctx.userId;
    let projectId = cleanId(body.project_id, 'project_id');
    const parentId = cleanId(body.parent_task_id, 'parent_task_id');

    const flow = body.flow_id ? await takeFromFlow(client, cleanId(body.flow_id, 'flow_id')!) : null;
    if (flow) {
      responsible = flow.responsible_id;
      projectId = flow.project_id;
      row.deadline = row.deadline ?? flow.deadline;
      row.flow_id = flow.id;
      row.flow_waiting = flow.waiting;
    }
    const creator = opts.system ? ctx.userId : (cleanId(body.created_by, 'created_by') ?? ctx.userId);
    // Whoever names another creator takes the task on themselves; only an admin sets it for someone else on that person's behalf.
    if (creator !== ctx.userId && !(await isAdmin(client))) {
      if (flow) throw new ForbiddenException('Only an admin can send a task to a flow for someone else');
      responsible = ctx.userId;
    }
    helpers = helpers.filter((u) => u !== responsible);
    if (parentId) {
      // A subtask lives in its parent's project.
      const parent = await openTask(client, parentId);
      projectId = projectId ?? parent.project_id;
    }
    if (await isGuest(client)) {
      // What the task points at is not a matter of its own row, so the database does not see it.
      if (creator !== ctx.userId) throw new ForbiddenException('Only you can be the creator of a task you add');
      if (body.related_type || body.related_id) throw new ForbiddenException('Guests cannot link records of the company');
      if (!projectId) throw new BadRequestException('Choose the project this task belongs to');
    }
    await this.people.assertMembers(client, [responsible, creator, ...helpers, ...watchers], projectId);
    const sourceId = cleanId(body.source_message_id, 'source_message_id');
    if (sourceId) {
      // The chat a task was made in follows it: everyone in it who has no other part observes.
      const chat = await client.query(`SELECT c.user_id FROM messages m JOIN chat_members c ON c.chat_id = m.chat_id JOIN project_people() p ON p.id = c.user_id AND p.status = 'active' WHERE m.id = $1 AND NOT guest_outside(c.tenant_id, c.user_id, $2)`, [sourceId, projectId]);
      watchers = [...new Set([...watchers, ...chat.rows.map((r) => r.user_id as string).filter((u) => ![responsible, creator, ...helpers].includes(u))])];
    }
    await this.assertRelated(client, body.related_type ?? null, body.related_id ?? null);
    // One part each: who helps does not also observe.
    watchers = watchers.filter((u) => u !== responsible && !helpers.includes(u));
    if (projectId && !flow) await this.assertProject(client, projectId, opts.system);
    if (!flow && !opts.system) await this.people.assertMayAssign(client, projectId, [responsible, ...helpers]);
    if (body.sprint_id) {
      await this.sprintIn(client, projectId, cleanId(body.sprint_id, 'sprint_id')!);
      row.sprint_id = body.sprint_id;
      row.in_scrum = true;
    }
    let stageId: string | null;
    if (body.stage_id) {
      const s = await this.stageIn(client, projectId, body.stage_id);
      stageId = s.id;
      status = s.status;
    } else stageId = await this.stageFor(client, projectId, status, null);
    if (row.deadline && row.skip_weekends) row.deadline = await nextWorkingDay(client, row.deadline as string);
    if (row.plan_start && row.plan_end && (row.plan_end as string) < (row.plan_start as string)) throw new BadRequestException('The planned end is before the planned start');
    const custom = await this.custom.clean(ctx, 'task', body.custom, { q: client, enforce: !opts.system && opts.enforceCustom !== false });

    Object.assign(row, {
      tenant_id: ctx.tenantId, number: await nextTaskNumber(client, ctx.tenantId), project_id: projectId, stage_id: stageId, parent_task_id: parentId,
      status, responsible_id: responsible, created_by: creator, related_type: body.related_type ?? null, related_id: body.related_id ?? null,
      source_message_id: sourceId, custom: JSON.stringify(custom.custom), template_id: opts.templateId ?? null,
    });
    if (status === 'done') Object.assign(row, { completed_at: new Date(), completed_by: ctx.userId });
    if (status === 'in_progress') row.started_at = new Date();
    const cols = Object.keys(row);

    // Checked above; written company-wide, because the person may not see the result (a flow into a private project).
    const made = await withCompanyWide(client, async () => {
      const id = (await client.query(
        `INSERT INTO tasks (${cols.join(', ')}, board_position) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, extract(epoch FROM clock_timestamp())) RETURNING id`,
        Object.values(row)
      )).rows[0].id as string;
      await client.query(
        `INSERT INTO task_participants (tenant_id, task_id, user_id, role)
         SELECT $1, $2, p.u, p.r FROM (SELECT u, 'helper' AS r FROM unnest($3::uuid[]) u UNION ALL SELECT u, 'watcher' FROM unnest($4::uuid[]) u) p`,
        [ctx.tenantId, id, helpers, watchers]
      );
      await this.insertChecklists(client, ctx, id, checklists);
      await this.addHistory(client, ctx, id, 'created', null, row.title);
      // The owner is notified at once (TSK-01); helpers and watchers too.
      await this.tell(client, ctx, id, [responsible], 'task_assigned', flow?.waiting ? `New task in the flow “${flow.name}”: ${row.title as string}` : `New task for you: ${row.title as string}`);
      await this.tell(client, ctx, id, [...helpers, ...watchers, creator].filter((u) => u !== responsible), 'task_added', `You were added to the task: ${row.title as string}`);
      return id;
    });
    if (opts.ruleRun) await withCompanyWide(client, () => client.query(`UPDATE task_rule_runs SET made_task_id = $2 WHERE id = $1`, [opts.ruleRun, made]));
    await taskChanged(this, client, ctx, made, { created: true });
    return made;
  }

  async insertChecklists(client: PoolClient, ctx: Ctx, taskId: string, lists: ChecklistInput[]) {
    if (!lists.length) return;
    const from = (await client.query(`SELECT COALESCE(max(position) + 1, 0) AS n FROM task_checklists WHERE task_id = $1`, [taskId])).rows[0].n as number;
    for (const [i, l] of lists.entries()) {
      const listId = (await client.query(`INSERT INTO task_checklists (tenant_id, task_id, name, position, numbered, helper_ids, watcher_ids) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [ctx.tenantId, taskId, l.name, from + i, l.numbered, l.helper_ids, l.watcher_ids])).rows[0].id as string;
      let pos = 0;
      const put = async (it: ChecklistItemInput, parent: string | null): Promise<void> => {
        const id = (await client.query(
          `INSERT INTO task_checklist_items (tenant_id, task_id, checklist_id, parent_item_id, text, is_done, is_important, helper_ids, watcher_ids, position, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [ctx.tenantId, taskId, listId, parent, it.text, it.is_done, it.is_important, it.helper_ids, it.watcher_ids, pos++, ctx.userId]
        )).rows[0].id as string;
        for (const sub of it.items) await put(sub, id);
      };
      for (const it of l.items) await put(it, null);
    }
  }

  // ---- read ---------------------------------------------------------------------------------------------------------------------

  async listTasks(ctx: Ctx, q: ListQuery) {
    return this.db.transaction((client) => listTasks(client, ctx, q), ctx);
  }

  async getTask(ctx: Ctx, taskId: string) {
    return this.db.transaction((client) => this.loadTask(client, taskId, ctx), ctx);
  }

  async loadTask(client: PoolClient, taskId: string, ctx: Ctx): Promise<Record<string, any>> {
    const task = UUID.test(taskId) ? (await client.query(
      `SELECT ${CARD_COLUMNS('$2::uuid')}, t.description, pt.title AS parent_title, pt.number AS parent_number, t.source_message_id,
              (SELECT m.chat_id FROM messages m WHERE m.id = t.source_message_id) AS source_chat_id, st.name AS stage_name,
              t.allow_deadline_change, t.deadline_reason_required, t.deadline_max_changes, t.deadline_max_date, t.deadline_changes, t.skip_weekends, t.require_result, t.auto_complete,
              t.started_at, t.completed_by, t.template_id, tt.title AS template_title, tt.repeat AS template_repeat, tt.paused AS template_paused, tt.next_run_at AS template_next_at, COALESCE(task_template_level(tt.id, tt.created_by) = 'full', false) AS template_can_edit, fl.name AS flow_name, fl.distribution AS flow_distribution, sp.name AS sprint_name
       ${CARD_FROM}
       LEFT JOIN tasks pt ON pt.id = t.parent_task_id LEFT JOIN project_stages st ON st.id = t.stage_id
       LEFT JOIN task_templates tt ON tt.id = t.template_id LEFT JOIN task_flows fl ON fl.id = t.flow_id LEFT JOIN sprints sp ON sp.id = t.sprint_id
       WHERE t.id = $1`,
      [taskId, ctx.userId]
    )).rows[0] : null;
    // Out of the person's reach after their own change (passed on to someone in a private project, say).
    if (!task) return openTask(client, taskId);

    // One after the other: they share one connection.
    const all = async (sql: string) => (await client.query(sql, [taskId])).rows;
    const participants = await all(`SELECT user_id, role FROM task_participants WHERE task_id = $1`);
    const lists = await all(`SELECT id, name, position, numbered, helper_ids, watcher_ids FROM task_checklists WHERE task_id = $1 ORDER BY position, created_at`);
    const items = await all(`SELECT id, checklist_id, parent_item_id, text, is_done, is_important, helper_ids, watcher_ids, position, created_by FROM task_checklist_items WHERE task_id = $1 ORDER BY position, created_at`);
    const files = await all(`SELECT id, result_id, checklist_item_id, comment_id, name, content_type AS type, size_bytes AS size, created_by AS added_by, created_at AS added_at FROM task_files WHERE task_id = $1 ORDER BY created_at`);
    const results = await all(`SELECT id, author_id, body, comment_id, created_at, updated_at FROM task_results WHERE task_id = $1 ORDER BY created_at`);
    return {
      ...task,
      rights: await taskRights(client, taskId),
      helper_ids: participants.filter((p) => p.role === 'helper').map((p) => p.user_id),
      watcher_ids: participants.filter((p) => p.role === 'watcher').map((p) => p.user_id),
      checklist: items,
      checklists: lists.map((l) => ({ ...l, items: items.filter((i) => i.checklist_id === l.id) })),
      subtasks: await all(`SELECT id, number, title, status, responsible_id, deadline, ${IS_OVERDUE} AS is_overdue FROM tasks t WHERE parent_task_id = $1 ORDER BY created_at`),
      comments: await all(`SELECT id, author_id, body, mentions, parent_id, created_at, edited_at FROM task_comments WHERE task_id = $1 AND deleted_at IS NULL ORDER BY created_at`),
      history: await all(`SELECT id, actor_id, field, old_value, new_value, created_at FROM task_history WHERE task_id = $1 ORDER BY created_at DESC LIMIT 200`),
      files: files.filter((f) => !f.result_id && !f.checklist_item_id),
      item_files: files.filter((f) => f.checklist_item_id),
      same_tasks: await all(`SELECT t.id, t.number, t.title, t.status, t.responsible_id, t.deadline FROM tasks t WHERE t.group_key = (SELECT group_key FROM tasks WHERE id = $1) AND t.id <> $1 ORDER BY t.number`),
      results: results.map((r) => ({ ...r, files: files.filter((f) => f.result_id === r.id) })),
      time_entries: await all(`SELECT id, user_id, source, started_at, ended_at, seconds, comment FROM task_time_entries WHERE task_id = $1 ORDER BY started_at DESC LIMIT 200`),
      reminders: await all(`SELECT id, recipient, channel, remind_at, before_minutes, sent_at FROM task_reminders WHERE task_id = $1 ORDER BY created_at`),
      waits_for: await all(`SELECT t.id, t.number, t.title, t.status, t.plan_start, t.plan_end, d.kind FROM task_dependencies d JOIN tasks t ON t.id = d.predecessor_id WHERE d.successor_id = $1 ORDER BY t.number`),
      blocks: await all(`SELECT t.id, t.number, t.title, t.status, t.plan_start, t.plan_end, d.kind FROM task_dependencies d JOIN tasks t ON t.id = d.successor_id WHERE d.predecessor_id = $1 ORDER BY t.number`),
    };
  }

  // ---- change -------------------------------------------------------------------------------------------------------------------

  async updateTask(ctx: Ctx, taskId: string, input: UpdateTaskInput, opts: TaskOpts = {}) {
    return this.db.transaction(async (client) => {
      await this.updateIn(client, ctx, taskId, input, opts);
      return this.after(client, ctx, taskId);
    }, ctx);
  }

  /** The task after a change, or a short answer when the change put it out of the person's reach. */
  private async after(client: PoolClient, ctx: Ctx, taskId: string) {
    const seen = (await client.query(`SELECT 1 FROM tasks WHERE id = $1`, [taskId])).rows.length > 0;
    return seen ? this.loadTask(client, taskId, ctx) : { id: taskId, out_of_reach: true };
  }

  async updateIn(client: PoolClient, ctx: Ctx, taskId: string, input: UpdateTaskInput, opts: TaskOpts = {}) {
    const body = input ?? {};
    const unknown = Object.keys(body).filter((k) => !UPDATE_KEYS.has(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    const current = await openTask(client, taskId, true);
    const rights = await taskRights(client, taskId);
    const may = opts.system || rights.edit;
    const next: Record<string, unknown> = cleanFields(body);
    if (body.title !== undefined && !next.title) throw new BadRequestException('title is required');
    if (body.responsible_id !== undefined) next.responsible_id = cleanId(body.responsible_id, 'responsible_id');
    for (const k of ['project_id', 'parent_task_id', 'sprint_id'] as const) if (body[k] !== undefined) next[k] = cleanId(body[k], k);
    if (body.related_type !== undefined || body.related_id !== undefined) {
      next.related_type = body.related_type !== undefined ? body.related_type : current.related_type;
      next.related_id = body.related_id !== undefined ? body.related_id : current.related_id;
      await this.assertRelated(client, next.related_type ?? null, next.related_id ?? null);
    }
    if (body.created_by !== undefined) next.created_by = cleanId(body.created_by, 'created_by');
    for (const k of Object.keys(next)) if (historyValue(next[k]) === historyValue(current[k])) delete next[k];

    // Rights: the assignee works on the task and may pass it on; every other field takes the right to change it.
    if (!may) {
      for (const k of Object.keys(next)) {
        if (k === 'tags' && rights.work) continue;
        if (k === 'responsible_id' && rights.pass) continue;
        if (k === 'deadline' && rights.responsible) {
          this.checkDeadlineRules(current, next.deadline as string | null, body.deadline_reason);
          continue;
        }
        throw new ForbiddenException(`You do not have permission to change ${NAMES[k] ?? (k === 'deadline' ? 'the deadline' : 'this task')}. Ask its creator.`);
      }
      if (body.custom !== undefined && !rights.work) throw new ForbiddenException('You do not have permission to change this task. Ask its creator.');
    }
    if (next.created_by !== undefined && !(opts.system || rights.admin || rights.creator)) throw new ForbiddenException('Only the creator or an admin can name another creator');
    if (next.responsible_id === null || next.created_by === null) throw new BadRequestException('A task needs a responsible person and a creator');

    const reason = cleanText(body.deadline_reason, 'The reason', 500);
    const byAssignee = next.deadline !== undefined && !may;
    if (byAssignee) next.deadline_changes = current.deadline_changes + 1;
    const placed = (next.project_id !== undefined ? next.project_id : current.project_id) as string | null;
    if (['project_id', 'related_type', 'related_id', 'created_by'].some((k) => next[k] !== undefined) && (await isGuest(client))) throw new ForbiddenException('Guests cannot move a task out of its project, link records or name another creator');
    await this.people.assertMembers(client, [next.responsible_id as string, next.created_by as string], placed);
    const deadline = next.deadline !== undefined ? next.deadline : current.deadline;
    if (deadline && (next.skip_weekends ?? current.skip_weekends) && (next.deadline !== undefined || next.skip_weekends)) {
      const moved = await nextWorkingDay(client, deadline instanceof Date ? deadline.toISOString() : (deadline as string));
      if (moved !== historyValue(deadline)) next.deadline = moved;
    }
    const start = historyValue(next.plan_start !== undefined ? next.plan_start : current.plan_start);
    const end = historyValue(next.plan_end !== undefined ? next.plan_end : current.plan_end);
    if (start && end && end < start) throw new BadRequestException('The planned end is before the planned start');
    if (next.parent_task_id) await this.assertParent(client, taskId, next.parent_task_id as string);

    const projectId = (next.project_id !== undefined ? next.project_id : current.project_id) as string | null;
    if (next.project_id !== undefined) {
      if (projectId) await this.assertProject(client, projectId, opts.system);
      next.stage_id = await this.stageFor(client, projectId, current.status, null);
      if (current.sprint_id && next.sprint_id === undefined) next.sprint_id = null;
      next.in_scrum = false;
    }
    if (next.sprint_id) {
      await this.sprintIn(client, projectId, next.sprint_id as string);
      next.in_scrum = true;
    }
    if (next.responsible_id && !opts.system) await this.people.assertMayAssign(client, projectId, [next.responsible_id as string]);
    let customChanged: string[] = [];
    if (body.custom !== undefined) {
      const c = await this.custom.clean(ctx, 'task', body.custom, { existing: current.custom, q: client, enforce: !opts.system });
      customChanged = c.changed;
      if (customChanged.length) next.custom = c.custom;
    }

    await withCompanyWide(client, async () => {
      if (next.deadline !== undefined) await this.noteOverdue(client, current);
      await this.write(client, ctx, current, next, customChanged, reason);
      if (next.responsible_id) {
        next.flow_waiting = false;
        await client.query(`UPDATE tasks SET flow_waiting = false WHERE id = $1 AND flow_waiting`, [taskId]);
        await client.query(`DELETE FROM task_participants WHERE task_id = $1 AND user_id = $2 AND role = 'helper'`, [taskId, next.responsible_id]);
        // Whoever delegates their own task stays with it as a participant.
        if (!may && rights.delegate) await client.query(`INSERT INTO task_participants (tenant_id, task_id, user_id, role) VALUES ($1, $2, $3, 'helper') ON CONFLICT DO NOTHING`, [ctx.tenantId, taskId, ctx.userId]);
      }
      const title = (next.title as string) ?? current.title;
      const responsible = (next.responsible_id as string) ?? current.responsible_id;
      if (next.responsible_id) await this.tell(client, ctx, taskId, [responsible], 'task_assigned', `Task given to you: ${title}`);
      if (next.responsible_id) await this.announce(client, ctx, taskId, 'responsible_id', 'changed the responsible person', [responsible]);
      if (next.deadline !== undefined) await this.tell(client, ctx, taskId, [next.responsible_id ? null : responsible, byAssignee ? current.created_by : null], 'task_deadline', `The deadline of “${title}” has changed${reason ? `: ${reason}` : ''}`);
      if (next.deadline !== undefined) await this.announce(client, ctx, taskId, 'deadline', 'changed the deadline', [responsible, byAssignee ? current.created_by : null]);
      if (next.plan_start !== undefined || next.plan_end !== undefined) await shiftDependents(this, client, ctx, current);
    });
    await taskChanged(this, client, ctx, taskId, { fields: Object.keys(next), stage: next.stage_id !== undefined && next.stage_id !== current.stage_id, joined: [next.responsible_id as string] });
    if (body.status !== undefined) {
      const to = oneOf(body.status, TASK_STATUSES, 'status');
      // Rights as they were before this change: whoever passes a finished task on in one go may still finish it.
      await this.changeStatus(client, ctx, taskId, to, { ...opts, rights });
    }
  }

  /** What the creator allows the assignee to do with the deadline (TSK-13). */
  private checkDeadlineRules(task: Record<string, any>, deadline: string | null, reason: unknown) {
    if (!task.allow_deadline_change) throw new ForbiddenException('The creator does not let the deadline of this task be changed');
    if (task.deadline_max_changes !== null && task.deadline_changes >= task.deadline_max_changes) {
      throw new ForbiddenException(`The deadline has already been changed ${task.deadline_max_changes} ${task.deadline_max_changes === 1 ? 'time' : 'times'}, the most this task allows. Ask its creator.`);
    }
    if (task.deadline_max_date && (!deadline || new Date(deadline) > new Date(task.deadline_max_date))) throw new BadRequestException('That is later than the latest deadline this task allows');
    if (task.deadline_reason_required && !(typeof reason === 'string' && reason.trim())) throw new BadRequestException('Give a reason for the new deadline');
  }

  private async assertParent(client: PoolClient, taskId: string, parentId: string) {
    await openTask(client, parentId);
    const loop = await client.query(
      `WITH RECURSIVE up AS (SELECT id, parent_task_id, 1 AS n FROM tasks WHERE id = $1 UNION ALL SELECT t.id, t.parent_task_id, up.n + 1 FROM up JOIN tasks t ON t.id = up.parent_task_id WHERE up.n < 100)
       SELECT 1 FROM up WHERE id = $2 LIMIT 1`,
      [parentId, taskId]
    );
    if (loop.rows.length) throw new BadRequestException('A task cannot be under itself or under one of its own subtasks');
  }

  /** Writes changed fields and one history row for each. The caller has checked them and works company-wide. */
  async write(client: PoolClient, ctx: Ctx, current: Record<string, any>, next: Record<string, unknown>, customLabels: string[] = [], reason: string | null = null) {
    const changed = Object.entries(next).filter(([f, v]) => historyValue(current[f]) !== historyValue(v));
    if (!changed.length) return;
    await client.query(`UPDATE tasks SET ${changed.map(([f], i) => `${f} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [
      current.id, ...changed.map(([f, v]) => (f === 'custom' ? JSON.stringify(v) : v)),
    ]);
    for (const [f, v] of changed) {
      if (['deadline_changes', 'in_scrum', 'flow_waiting', 'completed_by', 'completed_at', 'started_at'].includes(f)) continue;
      if (f === 'custom') await this.addHistory(client, ctx, current.id, 'custom', null, customLabels.join(', '));
      else await this.addHistory(client, ctx, current.id, f, current[f], v);
    }
    if (reason && next.deadline !== undefined) await this.addHistory(client, ctx, current.id, 'deadline_reason', null, reason);
  }

  /**
   * The one way a task's status changes (TSK-13), from the task page, the list, a board, a group action or another task. It asks for the
   * summary, sends finished work to review, keeps the board column in step, closes subtasks and parents that go together, tells people
   * and makes the next copy of a recurring task. `stageId` is the column a card was dropped on. `auto` is for a task closed because of
   * another one: what its own rules do not allow is left as it is instead of refused.
   */
  async changeStatus(client: PoolClient, ctx: Ctx, taskId: string, wanted: TaskStatus, opts: TaskOpts & { stageId?: string; auto?: boolean; rights?: TaskRights; depth?: number } = {}): Promise<TaskStatus> {
    const task = await withCompanyWide(client, () => openTask(client, taskId, true));
    const from = task.status as TaskStatus;
    const rights = opts.rights ?? (await taskRights(client, taskId));
    let to = wanted;
    if (!opts.system) {
      if (!opts.auto && !rights.work && (from !== to || (opts.stageId && opts.stageId !== task.stage_id))) throw new ForbiddenException('You do not have permission to change the status of this task');
      if (to === 'done' && from !== 'done') {
        if (task.require_result && !rights.no_summary && !(await withCompanyWide(client, () => client.query(`SELECT 1 FROM task_results WHERE task_id = $1 LIMIT 1`, [taskId]))).rows.length) {
          if (opts.auto) return from;
          throw new BadRequestException('Add a status summary first: this task asks for one before it is completed');
        }
        if (task.needs_approval) {
          if (from === 'review' && !rights.approve) {
            if (opts.auto) return from;
            throw new ForbiddenException('Only the creator, a manager or an admin can accept this task');
          }
          // The assignee's own word is not enough, unless they set the task themselves.
          if (from !== 'review' && !rights.creator && (rights.responsible || !rights.approve)) to = 'review';
        }
      }
    }
    // Dropped on a column whose status the task may not take: it goes to the column of the status it does take.
    const stageId = opts.stageId && to === wanted ? opts.stageId : await this.stageFor(client, task.project_id, to, task.stage_id);
    if (to === from && stageId === task.stage_id) return to;
    const next: Record<string, unknown> = { stage_id: stageId, status: to };
    if (to !== from) {
      if (to === 'done') Object.assign(next, { completed_at: new Date(), completed_by: ctx.userId });
      else if (from === 'done') Object.assign(next, { completed_at: null, completed_by: null });
      if (to === 'in_progress' && !task.started_at) next.started_at = new Date();
    }
    await withCompanyWide(client, async () => {
      if (to === 'done') await this.noteOverdue(client, task);
      await this.write(client, ctx, task, next);
      if (to === from) return;
      if (to === 'review') await this.tell(client, ctx, taskId, [task.created_by], 'task_review', `Check the finished task: ${task.title}`);
      else if (from === 'review' && to === 'done') await this.tell(client, ctx, taskId, [task.responsible_id], 'task_accepted', `Your work was accepted: ${task.title}`);
      else if (from === 'review') await this.tell(client, ctx, taskId, [task.responsible_id], 'task_returned', `The task was sent back to you: ${task.title}`);
      else if (to === 'done') await this.tell(client, ctx, taskId, [task.created_by, task.responsible_id], 'task_done', `Task completed: ${task.title}`);
      await this.announce(client, ctx, taskId, 'status', { new: 'put back to new', in_progress: from === 'done' ? 'reopened' : 'took up', waiting: 'deferred', review: 'finished, for review', done: 'completed' }[to],
        to === 'review' ? [task.created_by] : from === 'review' ? [task.responsible_id] : to === 'done' ? [task.created_by, task.responsible_id] : []);
    });
    if (to === 'done' && from !== 'done') await this.closed(client, ctx, task, opts);
    await taskChanged(this, client, ctx, taskId, { status: to !== from, stage: stageId !== task.stage_id });
    return to;
  }

  /** What follows a closed task: its subtasks and its parent when they go together, and the next copy of a recurring task. */
  private async closed(client: PoolClient, ctx: Ctx, task: Record<string, any>, opts: TaskOpts & { depth?: number }) {
    const depth = (opts.depth ?? 0) + 1;
    if (depth <= 50) {
      const pass = { system: opts.system, auto: true, depth };
      if (task.auto_complete) {
        const open = await withCompanyWide(client, () => client.query(`SELECT id FROM tasks WHERE parent_task_id = $1 AND status <> 'done' ORDER BY number`, [task.id]));
        for (const s of open.rows) await this.changeStatus(client, ctx, s.id, 'done', pass);
      }
      if (task.parent_task_id) {
        const parent = (await withCompanyWide(client, () =>
          client.query(
            `SELECT p.id FROM tasks p WHERE p.id = $1 AND p.auto_complete AND p.status <> 'done' AND NOT EXISTS (SELECT 1 FROM tasks s WHERE s.parent_task_id = p.id AND s.status <> 'done')`,
            [task.parent_task_id]
          )
        )).rows[0];
        if (parent) await this.changeStatus(client, ctx, parent.id, 'done', pass);
      }
    }
    if (task.template_id) await runOnClose(this, client, ctx.tenantId, { id: task.id, template_id: task.template_id });
  }

  /** Board drag and drop: change column (and so status) and order. Logs who moved it (TSK-04). */
  async moveTask(ctx: Ctx, taskId: string, body: { stage_id?: string; position?: number }) {
    if (!body?.stage_id) throw new BadRequestException('stage_id is required');
    return this.db.transaction(async (client) => {
      const { task } = await taskFor(client, taskId, ['work'], 'move this task');
      if (!task.project_id) throw new BadRequestException('Only tasks in a project are on a board');
      const stage = await this.stageIn(client, task.project_id, body.stage_id!);
      if (typeof body.position === 'number' && Number.isFinite(body.position)) {
        await client.query(`UPDATE tasks SET board_position = $2 WHERE id = $1`, [taskId, body.position]);
      }
      await this.changeStatus(client, ctx, taskId, stage.status, { stageId: stage.id });
      return this.after(client, ctx, taskId);
    }, ctx);
  }

  async setParticipants(ctx: Ctx, taskId: string, body: { helper_ids?: string[]; watcher_ids?: string[] }) {
    return this.db.transaction(async (client) => {
      await this.setParticipantsIn(client, ctx, taskId, body);
      return this.after(client, ctx, taskId);
    }, ctx);
  }

  async setParticipantsIn(client: PoolClient, ctx: Ctx, taskId: string, body: { helper_ids?: string[]; watcher_ids?: string[] }, opts: TaskOpts = {}) {
    const joined: string[] = [];
    const task = await openTask(client, taskId, true);
    const rights = await taskRights(client, taskId);
    for (const role of ['helper', 'watcher'] as const) {
      const key = role === 'helper' ? 'helper_ids' : 'watcher_ids';
      if (body?.[key] === undefined) continue;
      const ids = cleanIds(body[key], key);
      const oldIds = (await client.query(`SELECT user_id FROM task_participants WHERE task_id = $1 AND role = $2 ORDER BY user_id`, [taskId, role])).rows.map((r) => r.user_id as string);
      const added = ids.filter((u) => !oldIds.includes(u));
      const removed = oldIds.filter((u) => !ids.includes(u));
      if (!added.length && !removed.length) continue;
      // Anyone who sees a task may follow it or stop following it themselves.
      const onlyMe = role === 'watcher' && [...added, ...removed].every((u) => u === ctx.userId);
      if (!opts.system && !rights.people && !onlyMe) throw new ForbiddenException('You do not have permission to change who takes part in this task');
      await this.people.assertMembers(client, added, task.project_id);
      if (role === 'helper' && !opts.system) await this.people.assertMayAssign(client, task.project_id, added);
      joined.push(...added);
      await withCompanyWide(client, async () => {
        await client.query(`DELETE FROM task_participants WHERE task_id = $1 AND role = $2 AND user_id = ANY($3::uuid[])`, [taskId, role, removed]);
        await client.query(`INSERT INTO task_participants (tenant_id, task_id, user_id, role) SELECT $1, $2, u, $4 FROM unnest($3::uuid[]) u`, [ctx.tenantId, taskId, added, role]);
        await this.addHistory(client, ctx, taskId, key, oldIds, ids);
        await this.tell(client, ctx, taskId, added, 'task_added', `You were added to the task: ${task.title}`);
      });
    }
    await taskChanged(this, client, ctx, taskId, { joined });
  }

  /** Moves the task and its subtasks to the recycle bin (TSK-14). */
  async deleteTask(ctx: Ctx, taskId: string) {
    return this.db.transaction(async (client) => {
      await taskFor(client, taskId, ['delete'], 'delete this task');
      await this.addHistory(client, ctx, taskId, 'deleted', null, null);
      await withCompanyWide(client, async () => {
        await showDeleted(client);
        await client.query(`UPDATE tasks SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL`, [taskId, ctx.userId]);
      });
      return { deleted: true };
    }, ctx);
  }

  // ---- checklists (TSK-15) ------------------------------------------------------------------------------------------------------

  private onTask<T>(ctx: Ctx, taskId: string, need: (keyof TaskRights)[], what: string, fn: (client: PoolClient, task: Record<string, any>, rights: TaskRights) => Promise<T>) {
    return this.db.transaction(async (client) => {
      const { task, rights } = await taskFor(client, taskId, need, what);
      await fn(client, task, rights);
      return this.loadTask(client, taskId, ctx);
    }, ctx);
  }
  private checklistRow = async (client: PoolClient, taskId: string, id: unknown) => {
    const l = typeof id === 'string' && UUID.test(id) ? (await client.query(`SELECT * FROM task_checklists WHERE id = $1 AND task_id = $2`, [id, taskId])).rows[0] : null;
    if (!l) throw new BadRequestException('Checklist not found');
    return l;
  };

  async addChecklist(ctx: Ctx, taskId: string, body: { name?: string; copy_of?: string }) {
    return this.onTask(ctx, taskId, ['checklist_add'], 'add checklists to this task', async (client) => {
      const count = (await client.query(`SELECT count(*)::int AS n FROM task_checklists WHERE task_id = $1`, [taskId])).rows[0].n as number;
      if (count >= MAX_CHECKLISTS) throw new BadRequestException(`A task can have at most ${MAX_CHECKLISTS} checklists`);
      const from = body?.copy_of ? await this.checklistRow(client, taskId, body.copy_of) : null;
      const name = cleanText(body?.name, 'The checklist name', 200) ?? (from ? `${from.name as string} (copy)`.slice(0, 200) : count ? `Checklist ${count + 1}` : 'Checklist');
      let items: ChecklistItemInput[] = [];
      if (from) {
        // A copy has the same items, all open.
        const rows = (await client.query(`SELECT * FROM task_checklist_items WHERE checklist_id = $1 ORDER BY position, created_at`, [from.id])).rows;
        items = nestItems(rows);
        await this.assertItemRoom(client, taskId, rows.length);
      }
      await this.insertChecklists(client, ctx, taskId, [{ name, items, numbered: from?.numbered ?? false, helper_ids: from?.helper_ids ?? [], watcher_ids: from?.watcher_ids ?? [] }]);
      await this.addHistory(client, ctx, taskId, 'checklist_list_added', null, name);
    });
  }

  private async assertItemRoom(client: PoolClient, taskId: string, more: number) {
    const n = (await client.query(`SELECT count(*)::int AS n FROM task_checklist_items WHERE task_id = $1`, [taskId])).rows[0].n as number;
    if (n + more > MAX_ITEMS) throw new BadRequestException(`A task can have at most ${MAX_ITEMS} checklist items`);
  }

  async updateChecklist(ctx: Ctx, taskId: string, listId: string, body: { name?: string; position?: number; numbered?: boolean; helper_ids?: string[]; watcher_ids?: string[] }) {
    return this.onTask(ctx, taskId, ['checklist_edit'], 'change the checklists of this task', async (client) => {
      const l = await this.checklistRow(client, taskId, listId);
      if (body?.name !== undefined) {
        const name = cleanText(body.name, 'The checklist name', 200);
        if (!name) throw new BadRequestException('Give the checklist a name');
        await client.query(`UPDATE task_checklists SET name = $2 WHERE id = $1`, [listId, name]);
        if (name !== l.name) await this.addHistory(client, ctx, taskId, 'checklist_list_name', l.name, name);
      }
      if (body?.numbered !== undefined) {
        if (typeof body.numbered !== 'boolean') throw new BadRequestException('numbered must be true or false');
        await client.query(`UPDATE task_checklists SET numbered = $2 WHERE id = $1`, [listId, body.numbered]);
      }
      await this.setChecklistPeople(client, ctx, taskId, 'task_checklists', l, l.name, body);
      if (body?.position !== undefined) {
        const to = cleanInt(body.position, 'position', 0, 1000) ?? 0;
        const ids = (await client.query(`SELECT id FROM task_checklists WHERE task_id = $1 AND id <> $2 ORDER BY position, created_at`, [taskId, listId])).rows.map((r) => r.id as string);
        ids.splice(to, 0, listId);
        await client.query(`UPDATE task_checklists c SET position = o.n FROM unnest($2::uuid[]) WITH ORDINALITY o(id, n) WHERE c.id = o.id AND c.task_id = $1`, [taskId, ids]);
      }
    });
  }

  async deleteChecklist(ctx: Ctx, taskId: string, listId: string) {
    return this.onTask(ctx, taskId, ['checklist_edit'], 'remove checklists from this task', async (client) => {
      const l = await this.checklistRow(client, taskId, listId);
      await client.query(`DELETE FROM task_checklists WHERE id = $1`, [listId]);
      await this.addHistory(client, ctx, taskId, 'checklist_list_removed', l.name, null);
    });
  }

  async addChecklistItem(ctx: Ctx, taskId: string, body: { text?: string; assignee_id?: string | null; helper_ids?: string[]; watcher_ids?: string[]; checklist_id?: string; parent_item_id?: string | null; is_important?: boolean }) {
    const text = cleanText(body?.text, 'A checklist item', 1000);
    if (!text) throw new BadRequestException('text is required');
    return this.onTask(ctx, taskId, ['checklist_add'], 'add checklist items to this task', async (client) => {
      await this.assertItemRoom(client, taskId, 1);
      let listId = body.checklist_id ? ((await this.checklistRow(client, taskId, body.checklist_id)).id as string) : null;
      let parentId: string | null = null;
      if (body.parent_item_id) {
        const p = UUID.test(body.parent_item_id) ? (await client.query(`SELECT id, checklist_id FROM task_checklist_items WHERE id = $1 AND task_id = $2`, [body.parent_item_id, taskId])).rows[0] : null;
        if (!p) throw new BadRequestException('Checklist item not found');
        parentId = p.id;
        listId = p.checklist_id;
      }
      listId ??= (await client.query(`SELECT id FROM task_checklists WHERE task_id = $1 ORDER BY position, created_at LIMIT 1`, [taskId])).rows[0]?.id ?? null;
      listId ??= (await client.query(`INSERT INTO task_checklists (tenant_id, task_id, name) VALUES ($1, $2, 'Checklist') RETURNING id`, [ctx.tenantId, taskId])).rows[0].id as string;
      const item = (await client.query(
        `INSERT INTO task_checklist_items (tenant_id, task_id, checklist_id, parent_item_id, text, is_important, created_by, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE((SELECT max(position) + 1 FROM task_checklist_items WHERE task_id = $2), 0)) RETURNING *`,
        [ctx.tenantId, taskId, listId, parentId, text, body.is_important === true, ctx.userId]
      )).rows[0];
      await this.addHistory(client, ctx, taskId, 'checklist_added', null, text);
      await this.setChecklistPeople(client, ctx, taskId, 'task_checklist_items', item, text, body);
    });
  }

  /** Participants and observers of one item or of a whole list. They join the task in the same role, so they find it among theirs. */
  private async setChecklistPeople(client: PoolClient, ctx: Ctx, taskId: string, table: 'task_checklists' | 'task_checklist_items', row: Record<string, any>, label: string, body: { assignee_id?: string | null; helper_ids?: string[]; watcher_ids?: string[] }) {
    const given = { helper_ids: body?.helper_ids ?? (body?.assignee_id === undefined ? undefined : body.assignee_id ? [body.assignee_id] : []), watcher_ids: body?.watcher_ids };
    for (const key of ['helper_ids', 'watcher_ids'] as const) {
      if (given[key] === undefined) continue;
      const ids = cleanIds(given[key], key);
      const added = ids.filter((u) => !(row[key] as string[]).includes(u));
      if (!added.length && ids.length === row[key].length) continue;
      await this.people.assertMembers(client, added, (await openTask(client, taskId)).project_id);
      await client.query(`UPDATE ${table} SET ${key} = $2 WHERE id = $1`, [row.id, ids]);
      await this.addHistory(client, ctx, taskId, 'checklist_people', label, ids);
      for (const u of added) await this.join(client, ctx, taskId, u, key === 'helper_ids' ? 'helper' : 'watcher');
    }
  }

  private async join(client: PoolClient, ctx: Ctx, taskId: string, userId: string, role: 'helper' | 'watcher') {
    const task = await openTask(client, taskId);
    if (task.responsible_id === userId) return;
    if (role === 'helper') await this.people.assertMayAssign(client, task.project_id, [userId]);
    const added = await client.query(`INSERT INTO task_participants (tenant_id, task_id, user_id, role) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING user_id`, [ctx.tenantId, taskId, userId, role]);
    await this.tell(client, ctx, taskId, [userId], 'task_added', added.rows.length ? `You were added to the task: ${task.title}` : `You have a checklist item in: ${task.title}`);
    if (added.rows.length) await taskChanged(this, client, ctx, taskId, { joined: [userId] });
  }

  async updateChecklistItem(
    ctx: Ctx, taskId: string, itemId: string,
    body: { text?: string; is_done?: boolean; is_important?: boolean; assignee_id?: string | null; helper_ids?: string[]; watcher_ids?: string[]; checklist_id?: string; position?: number; parent_item_id?: string | null }
  ) {
    return this.onTask(ctx, taskId, ['work', 'checklist_edit'], 'change the checklists of this task', async (client, _task, rights) => {
      const item = UUID.test(itemId) ? (await client.query(`SELECT * FROM task_checklist_items WHERE id = $1 AND task_id = $2`, [itemId, taskId])).rows[0] : null;
      if (!item) throw new BadRequestException('Checklist item not found');
      // Anyone who works on the task ticks items; the rest takes the right to edit, or to have added the item oneself.
      if (Object.keys(body ?? {}).some((k) => k !== 'is_done')) this.mayEditItem(ctx, rights, item);
      const under = async () => (await client.query(
        `WITH RECURSIVE d AS (SELECT id FROM task_checklist_items WHERE parent_item_id = $1 UNION SELECT i.id FROM d JOIN task_checklist_items i ON i.parent_item_id = d.id) SELECT id FROM d`, [itemId]
      )).rows.map((r) => r.id as string);
      const set = (col: string, v: unknown, ids = [itemId]) => client.query(`UPDATE task_checklist_items SET ${col} = $2 WHERE id = ANY($1::uuid[])`, [ids, v]);
      if (body?.text !== undefined) {
        const text = cleanText(body.text, 'A checklist item', 1000);
        if (!text) throw new BadRequestException('text cannot be empty');
        if (text !== item.text) {
          await set('text', text);
          await this.addHistory(client, ctx, taskId, 'checklist_text', item.text, text);
        }
      }
      if (body?.is_important !== undefined) {
        if (typeof body.is_important !== 'boolean') throw new BadRequestException('is_important must be true or false');
        await set('is_important', body.is_important);
      }
      if (body?.is_done !== undefined) {
        if (typeof body.is_done !== 'boolean') throw new BadRequestException('is_done must be true or false');
        if (body.is_done !== item.is_done) {
          // Ticking an item ticks what is under it.
          await set('is_done', body.is_done, [itemId, ...(body.is_done ? await under() : [])]);
          await this.addHistory(client, ctx, taskId, body.is_done ? 'checklist_done' : 'checklist_undone', null, item.text);
          const list = body.is_done ? (await client.query(`SELECT l.name FROM task_checklists l WHERE l.id = $1 AND NOT EXISTS (SELECT 1 FROM task_checklist_items i WHERE i.checklist_id = l.id AND NOT i.is_done)`, [item.checklist_id])).rows[0] : null;
          if (list) await this.addHistory(client, ctx, taskId, 'checklist_complete', null, list.name);
        }
      }
      await this.setChecklistPeople(client, ctx, taskId, 'task_checklist_items', item, item.text, body);
      if (body?.checklist_id !== undefined && body.checklist_id !== item.checklist_id) {
        await this.checklistRow(client, taskId, body.checklist_id);
        await set('checklist_id', body.checklist_id, [itemId, ...(await under())]);
        await set('parent_item_id', null);
      } else if (body?.parent_item_id !== undefined) {
        const parent = cleanId(body.parent_item_id, 'parent_item_id');
        if (parent) {
          const ok = await client.query(`SELECT 1 FROM task_checklist_items WHERE id = $1 AND checklist_id = $2`, [parent, item.checklist_id]);
          if (!ok.rows.length) throw new BadRequestException('Checklist item not found');
          if (parent === itemId || (await under()).includes(parent)) throw new BadRequestException('An item cannot go under itself');
        }
        await set('parent_item_id', parent);
      }
      if (body?.position !== undefined) {
        const to = cleanInt(body.position, 'position', 0, MAX_ITEMS) ?? 0;
        const listId = body.checklist_id ?? item.checklist_id;
        const now = (await client.query(`SELECT parent_item_id FROM task_checklist_items WHERE id = $1`, [itemId])).rows[0].parent_item_id;
        const ids = (await client.query(`SELECT id FROM task_checklist_items WHERE checklist_id = $1 AND id <> $2 AND parent_item_id IS NOT DISTINCT FROM $3 ORDER BY position, created_at`, [listId, itemId, now])).rows.map((r) => r.id as string);
        ids.splice(to, 0, itemId);
        await client.query(`UPDATE task_checklist_items c SET position = o.n FROM unnest($1::uuid[]) WITH ORDINALITY o(id, n) WHERE c.id = o.id`, [ids]);
      }
    });
  }

  private mayEditItem(ctx: Ctx, rights: TaskRights, item: Record<string, any>) {
    if (!rights.checklist_edit && !(rights.checklist_add && item.created_by === ctx.userId)) throw new ForbiddenException('You can change only the checklist items you added');
  }

  async deleteChecklistItem(ctx: Ctx, taskId: string, itemId: string) {
    return this.onTask(ctx, taskId, ['checklist_edit', 'checklist_add'], 'change the checklists of this task', async (client, _task, rights) => {
      const item = UUID.test(itemId) ? (await client.query(`SELECT text, created_by FROM task_checklist_items WHERE id = $1 AND task_id = $2`, [itemId, taskId])).rows[0] : null;
      if (!item) throw new BadRequestException('Checklist item not found');
      this.mayEditItem(ctx, rights, item);
      await client.query(`DELETE FROM task_checklist_items WHERE id = $1`, [itemId]);
      await this.addHistory(client, ctx, taskId, 'checklist_removed', item.text, null);
    });
  }

  // ---- comments and @mentions (TSK-05) --------------------------------------------------------------------------------------------

  /** A message in the task's chat: text, files already added to the task, and the message it answers. */
  async addComment(ctx: Ctx, taskId: string, body: { body?: string; parent_id?: string | null; file_ids?: string[] }) {
    return this.db.transaction(async (client) => {
      await this.commentIn(client, ctx, taskId, body);
      return this.loadTask(client, taskId, ctx);
    }, ctx);
  }

  async commentIn(client: PoolClient, ctx: Ctx, taskId: string, body: { body?: string; parent_id?: string | null; file_ids?: string[] }) {
    const text = typeof body?.body === 'string' ? body.body.trim() : '';
    const fileIds = cleanIds(body?.file_ids, 'file_ids');
    const parentId = cleanId(body?.parent_id, 'parent_id');
    if (!text && !fileIds.length) throw new BadRequestException('Write something before posting');
    if (text.length > 10000) throw new BadRequestException('Comment is too long');

    const task = await openTask(client, taskId);
    // "@neha" or "@neha.kapoor" matches a colleague by first name or email name.
    const people = await this.people.listWith(client);
    const handles = [...text.matchAll(/@([\p{L}\p{N}._-]+)/gu)].map((m) => m[1].toLowerCase());
    const mentions = people
      .filter((p) => p.role !== 'guest' || p.project_ids?.includes(task.project_id))
      .filter((p) => handles.some((h) => h === p.email.split('@')[0].toLowerCase() || h === p.name.split(' ')[0].toLowerCase()))
      .map((p) => p.id);
    if (parentId && !(await client.query(`SELECT 1 FROM task_comments WHERE id = $1 AND task_id = $2`, [parentId, taskId])).rows.length) throw new BadRequestException('That message is not in this task');
    const id = (await client.query(`INSERT INTO task_comments (tenant_id, task_id, author_id, body, mentions, parent_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [ctx.tenantId, taskId, ctx.userId, text, mentions, parentId])).rows[0].id as string;
    if (fileIds.length) {
      const r = await client.query(`UPDATE task_files SET comment_id = $1 WHERE id = ANY($2::uuid[]) AND task_id = $3 AND created_by = $4 AND comment_id IS NULL AND result_id IS NULL AND checklist_item_id IS NULL`, [id, fileIds, taskId, ctx.userId]);
      if (r.rowCount !== fileIds.length) throw new BadRequestException('One of the files is not there any more. Attach it again.');
    }
    // Whoever writes wants the answers: a chat that was quiet because they only observe is quiet no more.
    await client.query(`UPDATE task_user_state SET muted = false, auto_muted = false WHERE task_id = $1 AND user_id = $2 AND auto_muted`, [taskId, ctx.userId]);
    await client.query(`UPDATE tasks SET updated_at = now() WHERE id = $1`, [taskId]);
    const me = people.find((p) => p.id === ctx.userId)?.name ?? 'Someone';
    // A mention reaches people even when they muted the task.
    await this.notifications.notify(ctx, mentions, { type: 'mention', title: `${me} mentioned you on “${task.title}”`, link: `/tasks/${taskId}` }, client);
    // Observers too: those who never wrote here have a quiet chat, and hear nothing.
    const helpers = (await client.query(`SELECT user_id FROM task_participants WHERE task_id = $1`, [taskId])).rows.map((r) => r.user_id as string);
    await this.tell(client, ctx, taskId, [task.responsible_id, task.created_by, ...helpers].filter((u) => !mentions.includes(u)), 'task_comment', `${me} wrote in “${task.title}”`);
  }
}
