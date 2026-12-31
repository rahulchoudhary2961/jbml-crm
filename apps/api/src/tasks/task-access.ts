import { ForbiddenException, NotFoundException } from '@nestjs/common';

export type Q = { query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type Ctx = { tenantId: string; userId: string };
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a person may do with one task (task_rights() in migration 140). */
export type TaskRights = Record<'admin' | 'creator' | 'responsible' | 'helper' | 'head' | 'edit' | 'approve' | 'delete' | 'work', boolean>;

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

/** A yes-or-no task right from the person's roles; one nobody has set takes its default. */
export async function taskRight(client: Q, right: TaskSwitch): Promise<boolean> {
  return (await client.query(`SELECT task_right($1, $2) AS ok`, [right, TASK_SWITCHES[right].default])).rows[0].ok === true;
}
export async function requireTaskRight(client: Q, right: TaskSwitch, what: string) {
  if (!(await taskRight(client, right))) throw new ForbiddenException(`You do not have permission to ${what}`);
}

/** The task rights a role can switch (TSK-14), with what they are when nobody has set them. The database holds the same defaults where it needs them. */
export const TASK_SWITCHES = {
  tasks_view: { label: "See all of the company's tasks", default: true },
  tasks_edit: { label: 'Change every task they can see', default: false },
  tasks_assignee_edit: { label: 'Change all details of tasks given to them', default: false },
  tasks_delete: { label: 'Delete every task they can see', default: false },
  tasks_export: { label: 'Export tasks', default: true },
  tasks_import: { label: 'Import tasks', default: true },
  task_templates: { label: "Change other people's task templates", default: false },
  task_flows: { label: 'Create and change flows', default: false },
  departments_edit: { label: "Change departments, their heads and people (a head can change their people's tasks)", default: false },
} as const;
export type TaskSwitch = keyof typeof TASK_SWITCHES;

/** Whether the person may do something in a project: view, create, move, edit, delete, invite, settings, permissions. */
export async function projectCan(client: Q, projectId: string, action: string): Promise<boolean> {
  return (await client.query(`SELECT project_can($1, $2) AS ok`, [projectId, action])).rows[0].ok === true;
}
export async function requireProject(client: Q, projectId: string, action: string, what: string) {
  if (!UUID.test(projectId) || !(await client.query(`SELECT 1 FROM projects WHERE id = $1`, [projectId])).rows.length) throw new NotFoundException('Project not found');
  if (!(await projectCan(client, projectId, action))) throw new ForbiddenException(`You do not have permission to ${what}`);
}
