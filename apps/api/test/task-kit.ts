import { Pool } from 'pg';
import { ChatService } from '../src/collab/chat.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { PostgresFileStorage } from '../src/documents/storage.js';
import { OutboxReportMailer } from '../src/reports/mailer.js';
import { DepartmentsService } from '../src/tasks/departments.service.js';
import { FlowsService } from '../src/tasks/flows.service.js';
import { PeopleService } from '../src/tasks/people.service.js';
import { PlannerService } from '../src/tasks/planner.service.js';
import { PlanningService } from '../src/tasks/planning.service.js';
import { ProjectChatsService } from '../src/tasks/project-chats.service.js';
import { ProjectContentService } from '../src/tasks/project-content.service.js';
import { ProjectGuestsService } from '../src/tasks/project-guests.service.js';
import { ProjectsService } from '../src/tasks/projects.service.js';
import { TaskChatService } from '../src/tasks/task-chat.service.js';
import { TaskIoService } from '../src/tasks/task-io.service.js';
import { TaskReportsService } from '../src/tasks/task-reports.service.js';
import { TaskRolesService } from '../src/tasks/task-roles.service.js';
import { TaskRulesService } from '../src/tasks/task-rules.service.js';
import { TaskTemplatesService } from '../src/tasks/task-templates.service.js';
import { TaskTimerService } from '../src/tasks/task-timer.service.js';
import { TaskWorkService } from '../src/tasks/task-work.service.js';
import { TasksService } from '../src/tasks/tasks.service.js';

const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

const NAMES = ['boss', 'carol', 'dev', 'hina', 'omar'] as const;
type Name = (typeof NAMES)[number];

/** A company of five for the tasks specs: boss owns it, the others are members; and bob, who owns another company. */
export async function taskKit(tag: string) {
  process.env.DATABASE_URL = appUrl;
  const admin = new Pool({ connectionString: adminUrl, max: 2 });
  const stamp = `${tag}${Date.now()}`;
  const [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ($1), ($2) RETURNING id`, [`${tag} A`, `${tag} B`])).rows.map((r) => r.id as string);
  const id = {} as Record<Name | 'bob', string>;
  for (const n of [...NAMES, 'bob'] as const) {
    id[n] = (await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', $2) RETURNING id`, [`${n}.${stamp}@example.com`, `${n[0].toUpperCase()}${n.slice(1)} Test`])).rows[0].id;
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, $3)`, [id[n], n === 'bob' ? other : tenant, n === 'boss' || n === 'bob' ? 'owner' : 'member']);
  }
  const db = new DatabaseService();
  await db.onModuleInit();
  const notifications = new NotificationsService(db);
  const people = new PeopleService(db);
  const tasks = new TasksService(db, people, notifications);
  const rules = new TaskRulesService(db, tasks, people);
  return {
    rules, people, guests: new ProjectGuestsService(db, new OutboxReportMailer(db)), admin, db, tenant, other, id, tasks,
    projects: new ProjectsService(db, people, tasks, notifications),
    rooms: new ProjectChatsService(db, people, notifications, new PostgresFileStorage(db)),
    content: new ProjectContentService(db, notifications, new PostgresFileStorage(db)),
    messenger: new ChatService(db, people, tasks, notifications),
    work: new TaskWorkService(db, new PostgresFileStorage(db), tasks),
    templates: new TaskTemplatesService(db, tasks, new PostgresFileStorage(db)),
    timer: new TaskTimerService(db, tasks, notifications, new OutboxReportMailer(db), rules),
    chat: new TaskChatService(db),
    planner: new PlannerService(db, tasks),
    planning: new PlanningService(db, tasks),
    reports: new TaskReportsService(db),
    flows: new FlowsService(db, people, tasks),
    departments: new DepartmentsService(db, people),
    io: new TaskIoService(db, tasks, new CustomFieldsService(db)),
    fields: new CustomFieldsService(db),
    roles: new TaskRolesService(db),
    as: (n: Name) => ({ tenantId: tenant, userId: id[n] }),
    bob: { tenantId: other, userId: id.bob },
    /** What a person was told, newest first. */
    told: async (n: Name) => (await admin.query(`SELECT type, title, link FROM notifications WHERE user_id = $1 ORDER BY created_at DESC`, [id[n]])).rows as { type: string; title: string; link: string }[],
    /** Gives these people a task role with these rights. Roles only add: what everyone has is taken away with `employee`. */
    async role(rights: Record<string, boolean>, ...names: Name[]) {
      const r = (await admin.query(`INSERT INTO task_roles (tenant_id, name, rights) VALUES ($1, $2, $3) RETURNING id`, [tenant, `Role ${Math.random()}`, JSON.stringify(rights)])).rows[0].id as string;
      for (const n of names) await admin.query(`INSERT INTO task_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, r, id[n]]);
      return () => admin.query(`DELETE FROM task_roles WHERE id = $1`, [r]);
    },
    /** A CRM role, for the one right that stayed there: changing departments. */
    async crmRole(rights: Record<string, boolean>, ...names: Name[]) {
      const r = (await admin.query(`INSERT INTO crm_roles (tenant_id, name, rights) VALUES ($1, $2, $3) RETURNING id`, [tenant, `Role ${Math.random()}`, JSON.stringify(rights)])).rows[0].id as string;
      for (const n of names) await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, r, id[n]]);
      return () => admin.query(`DELETE FROM crm_roles WHERE id = $1`, [r]);
    },
    /** Changes what every employee may do, and gives back how to undo it. */
    async employee(rights: Record<string, boolean>) {
      const was = (await admin.query(`SELECT rights FROM task_roles WHERE tenant_id = $1 AND system_key = 'employee'`, [tenant])).rows[0].rights;
      const put = (r: object) => admin.query(`UPDATE task_roles SET rights = $2 WHERE tenant_id = $1 AND system_key = 'employee'`, [tenant, JSON.stringify(r)]);
      await put({ ...was, ...rights });
      return () => put(was);
    },
    async end() {
      await admin.query(`DELETE FROM tenants WHERE id IN ($1, $2)`, [tenant, other]);
      await admin.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [Object.values(id)]);
      await admin.end();
      await db.onModuleDestroy();
    },
  };
}
export type TaskKit = Awaited<ReturnType<typeof taskKit>>;
export const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
