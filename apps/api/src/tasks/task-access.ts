import { ForbiddenException, NotFoundException } from '@nestjs/common';

export type Q = { query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type Ctx = { tenantId: string; userId: string };
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a person may do with one task (task_rights() in migration 231). */
export type TaskRights = Record<'admin' | 'creator' | 'responsible' | 'helper' | 'head' | 'edit' | 'approve' | 'delete' | 'work' | 'pass' | 'delegate' | 'people' | 'checklist_edit' | 'checklist_add' | 'no_summary', boolean>;

export async function taskRights(client: Q, taskId: string): Promise<TaskRights> {
  return (await client.query(`SELECT task_rights($1) AS r`, [taskId])).rows[0].r as TaskRights;
}

/** The task, when the person can see it. Row-level security answers that, so a task out of reach is "not found". */
export async function openTask(client: Q, taskId: string, lock = false): Promise<Record<string, any>> {
  const row = UUID.test(taskId) ? (await client.query(`SELECT * FROM tasks WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [taskId])).rows[0] : null;
  if (!row) throw new NotFoundException('Task not found');
  return row;
}

/** The task, locked, for someone with one of these rights; otherwise a plain refusal (TSK-14). */
export async function taskFor(client: Q, taskId: string, need: (keyof TaskRights)[], what: string) {
  const task = await openTask(client, taskId, true);
  const rights = await taskRights(client, taskId);
  if (!need.some((n) => rights[n])) throw new ForbiddenException(`You do not have permission to ${what}`);
  return { task, rights };
}

/** These people without guests who are not in the task's project: nothing of the task is told to them. */
export async function insiders(client: Q, taskId: string, users: (string | null | undefined)[]): Promise<string[]> {
  return (await client.query(`SELECT u FROM unnest($2::uuid[]) u, tasks t WHERE t.id = $1 AND NOT guest_outside(t.tenant_id, u, t.project_id)`, [taskId, users.filter((u) => !!u)])).rows.map((r) => r.u as string);
}

export async function isGuest(client: Q): Promise<boolean> {
  return (await client.query(`SELECT app_is_guest() AS ok`)).rows[0].ok === true;
}

export async function isAdmin(client: Q): Promise<boolean> {
  return (await client.query(`SELECT task_is_admin() AS ok`)).rows[0].ok === true;
}

/** A yes-or-no right from the person's task roles. */
export async function taskRight(client: Q, right: TaskSwitch): Promise<boolean> {
  return (await client.query(`SELECT task_right($1, false) AS ok`, [right])).rows[0].ok === true;
}
export async function requireTaskRight(client: Q, right: TaskSwitch, what: string) {
  if (!(await taskRight(client, right))) throw new ForbiddenException(`You do not have permission to ${what}`);
}

/** What a task role allows (TSK-14), in the groups the "Access permissions" page shows. */
export const TASK_RIGHT_GROUPS = [
  { section: 'Tasks', title: 'For assignees', rights: {
    assignee_edit: 'Edit task', assignee_delegate: 'Delegate task', assignee_participants: 'Add participants', assignee_change: 'Change assignee',
    assignee_checklist_edit: 'Edit checklist', assignee_checklist_add: 'Add new checklist items' } },
  { section: 'Tasks', title: 'For creators', rights: { creator_edit_done: 'Edit completed task', creator_delete: 'Delete task' } },
  { section: 'Tasks', title: 'In their own department', rights: {
    dept_assign: "Assign tasks to their department's employees", dept_assign_head: "Assign tasks to their department's head", dept_view: 'View all tasks in their department',
    dept_edit: 'Edit available tasks', dept_edit_done: 'Edit available completed tasks', dept_delete: 'Delete available tasks' } },
  { section: 'Tasks', title: 'In other departments', rights: {
    other_assign_head: "Assign tasks to other departments' heads", other_assign: "Assign tasks to other departments' employees", other_view: 'View all tasks in other departments',
    other_edit: 'Edit available tasks', other_edit_done: 'Edit available completed tasks', other_delete: 'Delete available tasks' } },
  { section: 'Tasks', title: 'General', rights: { tasks_export: 'Export accessible tasks', tasks_import: 'Import tasks' } },
  { section: 'Task templates', title: 'Task templates', rights: {
    tpl_create: 'Create task templates', tpl_dept_view: 'View all templates in their department', tpl_other_view: 'View all templates in other departments',
    tpl_dept_edit: 'Edit templates in their department', tpl_other_edit: 'Edit templates in other departments', tpl_delete: 'Delete templates they can see' } },
  { section: 'Flows', title: 'Flows', rights: { task_flows: 'Create flows' } },
  { section: 'Automation rules', title: 'Automation rules', rights: { task_automation: 'Configure automation rules' } },
  { section: 'Access permissions', title: 'Access permissions', rights: { task_access: 'Change access permissions' } },
] as const;
type Keys<T> = T extends { rights: infer R } ? keyof R : never;
export type TaskRightKey = Keys<(typeof TASK_RIGHT_GROUPS)[number]>;
export const TASK_RIGHTS = Object.assign({}, ...TASK_RIGHT_GROUPS.map((g) => g.rights)) as Record<TaskRightKey, string>;

/** The one right about people and work that stays with the CRM roles: the company's structure is not only for tasks (144). */
export const TASK_SWITCHES = {
  departments_edit: { label: "Change departments, their heads and people (a head can change their people's tasks)", default: false },
} as const;
export type TaskSwitch = keyof typeof TASK_SWITCHES | TaskRightKey;

/** Whether the person may do something in a project: view, create, move, edit, delete, invite, settings, permissions. */
export async function projectCan(client: Q, projectId: string, action: string): Promise<boolean> {
  return (await client.query(`SELECT project_can($1, $2) AS ok`, [projectId, action])).rows[0].ok === true;
}
export async function requireProject(client: Q, projectId: string, action: string, what: string) {
  if (!UUID.test(projectId) || !(await client.query(`SELECT 1 FROM projects WHERE id = $1`, [projectId])).rows.length) throw new NotFoundException('Project not found');
  if (!(await projectCan(client, projectId, action))) throw new ForbiddenException(`You do not have permission to ${what}`);
}
