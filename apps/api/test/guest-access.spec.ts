import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PeopleController } from '../src/tasks/tasks.controller.js';
import { taskKit, type TaskKit } from './task-kit.js';

/** Tables a guest may read or write something in. Each keeps to the guest's own projects by its policies; a new table is closed (see migration 239). */
const OPEN = ['tasks', 'task_participants', 'task_checklists', 'task_checklist_items', 'task_comments', 'task_comment_favourites', 'task_dependencies', 'task_files', 'task_history', 'task_overdues', 'task_reminders', 'task_results', 'task_time_entries',
  'task_user_state', 'task_planner_places', 'task_planner_stages', 'project_files', 'project_posts', 'project_post_comments', 'project_meeting_people', 'chats', 'chat_members', 'messages', 'notifications', 'stored_files', 'project_members'];
const READ = ['projects', 'project_stages', 'sprints', 'project_meetings', 'custom_fields', 'crm_work_schedule', 'crm_days_off', 'task_settings', 'users', 'memberships'];

/** Every route a guest may call. A route that is opened to guests without being named here fails the test. */
const ROUTES = `
GET /me|PUT /me|GET /people|GET /custom-fields|GET /task-settings
GET /tasks|POST /tasks|GET /tasks/defaults|GET /tasks/timer|GET /tasks/gantt|POST /tasks/read-all|GET /tasks/:id|PUT /tasks/:id|DELETE /tasks/:id|POST /tasks/:id/move|PUT /tasks/:id/participants|PUT /tasks/:id/marks
POST /tasks/:id/comments|GET /tasks/:id/chat|PUT /tasks/:id/comments/:messageId|DELETE /tasks/:id/comments/:messageId
POST /tasks/:id/checklists|PUT /tasks/:id/checklists/:listId|DELETE /tasks/:id/checklists/:listId|POST /tasks/:id/checklist|PUT /tasks/:id/checklist/:itemId|DELETE /tasks/:id/checklist/:itemId
POST /tasks/:id/timer|DELETE /tasks/:id/timer|POST /tasks/:id/time|PUT /tasks/:id/time/:entryId|DELETE /tasks/:id/time/:entryId
POST /tasks/:id/results|PUT /tasks/:id/results/:resultId|DELETE /tasks/:id/results/:resultId|POST /tasks/:id/files|GET /tasks/:id/files/:fileId|DELETE /tasks/:id/files/:fileId
POST /tasks/:id/reminders|DELETE /tasks/:id/reminders/:reminderId|POST /tasks/:id/links|DELETE /tasks/:id/links/:otherId
GET /task-chats|GET /task-chats/counter|GET /task-board|GET /task-board/stages|POST /task-board/stages|PUT /task-board/stages/:id|DELETE /task-board/stages/:id|PUT /task-board/tasks/:id
GET /projects|GET /projects/:id|GET /projects/:id/chats|GET /projects/:id/picture|GET /projects/:id/board|POST /projects/:id/chat|DELETE /projects/:id/members/:userId|GET /projects/:id/scrum|POST /projects/:id/scrum/place
GET /projects/:id/posts|POST /projects/:id/posts|PATCH /projects/:id/posts/:postId|DELETE /projects/:id/posts/:postId|POST /projects/:id/posts/:postId/comments|PATCH /projects/:id/posts/:postId/comments/:commentId|DELETE /projects/:id/posts/:postId/comments/:commentId
GET /projects/:id/meetings|GET /projects/:id/meetings/:meetingId|PUT /projects/:id/meetings/:meetingId/answer|GET /projects/:id/files|POST /projects/:id/files|GET /projects/:id/files/:fileId|DELETE /projects/:id/files/:fileId
GET /chats|GET /chats/:id/messages|POST /chats/:id/messages|POST /chats/:id/read|PUT /chats/:id/mute|POST /chats/:id/leave|PUT /messages/:id|POST /messages/:id/task|GET /notifications|POST /notifications/read`.trim().split(/[|\n]/);

let k: TaskKit;
let app: INestApplication;
let base = '';
const SECRET = 'HUSHHUSH';
const sha = (t: string) => createHash('sha256').update(t, 'hex').digest('hex');
let guest = { id: '', token: '' };
let open = '', shut = '', hidden = '';
const ids = {} as Record<'mine' | 'shutTask' | 'hiddenTask' | 'loose' | 'shutChat' | 'hiddenChat' | 'direct' | 'shutPost' | 'shutMeeting' | 'shutFile' | 'shutMessage', string>;
const owner = () => k.as('boss');
const asGuest = () => ({ tenantId: k.tenant, userId: guest.id });

const call = async (method: string, path: string, token: string | null, body?: unknown, type = 'application/json') => {
  const r = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}`, 'x-tenant-id': k.tenant } : {}), ...(body === undefined ? {} : { 'content-type': type }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* not every answer is JSON */ }
  return { status: r.status, text, data };
};
const session = async (userId: string) => {
  const token = randomBytes(32).toString('hex');
  await k.admin.query(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [userId, sha(token)]);
  return token;
};
/** Someone from outside takes an invitation. */
const join = async (token: string, name: string, more: object = {}) => call('POST', `/auth/guest-invites/${token}/accept`, null, { email: `${name}.${k.tenant}@outside.example`, password: 'long enough 1', fullName: `${name} Outside`, ...more });

beforeAll(async () => {
  k = await taskKit('guests');
  process.env.AUTOMATION_WORKER = 'off';
  const { AppModule } = await import('../src/app.module.js');
  const { PgExceptionFilter } = await import('../src/common/pg-exception.filter.js');
  const { HttpAdapterHost } = await import('@nestjs/core');
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication({ logger: false });
  app.useGlobalFilters(new PgExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0);
  base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;

  open = (await k.projects.createProject(owner(), { name: 'With guests', is_private: true, member_ids: [k.id.carol] })).id;
  shut = (await k.projects.createProject(owner(), { name: `${SECRET} private`, is_private: true, member_ids: [k.id.dev] })).id;
  // A public project is for employees; to a guest it is as closed as a private one.
  hidden = (await k.projects.createProject(owner(), { name: `${SECRET} public`, is_private: false })).id;
  ids.mine = (await k.tasks.createTask(owner(), { title: 'For everyone here', project_id: open })).id;
  ids.shutTask = (await k.tasks.createTask(owner(), { title: `${SECRET} task`, project_id: shut })).id;
  ids.hiddenTask = (await k.tasks.createTask(owner(), { title: `${SECRET} public task`, project_id: hidden })).id;
  ids.loose = (await k.tasks.createTask(owner(), { title: `${SECRET} loose task` })).id;
  ids.shutChat = (await k.projects.openChat(owner(), shut)).id;
  ids.hiddenChat = (await k.projects.openChat(owner(), hidden)).id;
  ids.direct = (await k.messenger.openDirect(owner(), k.id.carol)).id;
  ids.shutMessage = (await k.messenger.send(owner(), ids.shutChat, { body: `${SECRET} message` })).id;
  await k.messenger.send(owner(), ids.hiddenChat, { body: `${SECRET} message` });
  await k.messenger.send(owner(), ids.direct, { body: `${SECRET} message` });
  ids.shutPost = ((await k.content.addPost(owner(), shut, { body: `${SECRET} post` })) as any).id;
  ids.shutMeeting = ((await k.content.addMeeting(owner(), shut, { title: `${SECRET} meeting`, starts_at: new Date(Date.now() + 3600e3).toISOString(), ends_at: new Date(Date.now() + 7200e3).toISOString() })) as any).id;
  // Something of everything else the company has.
  await k.admin.query(`INSERT INTO contacts (tenant_id, first_name) VALUES ($1, $2)`, [k.tenant, `${SECRET} contact`]);
  await k.admin.query(`INSERT INTO companies (tenant_id, name) VALUES ($1, $2)`, [k.tenant, `${SECRET} company`]);
  await k.admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type) VALUES ($1, 'deal', 'cf_' || substr(md5('1'), 1, 10), $2, 'text'), ($1, 'task', 'cf_' || substr(md5('2'), 1, 10), 'Size', 'text')`, [k.tenant, `${SECRET} field`]);
  await k.departments.save(owner(), null, { name: `${SECRET} department` });

  const link = await k.guests.link(owner(), open, false);
  const r = await join(link.token, 'gita');
  expect(r.data?.message ?? 'ok').toBe('ok');
  guest = { id: r.data.id, token: r.data.token };
}, 60_000);
afterAll(async () => {
  await app?.close();
  await k.admin.query(`DELETE FROM tenants WHERE id IN ($1, $2)`, [k.tenant, k.other]);
  await k.admin.query(`DELETE FROM sessions s USING users u WHERE u.id = s.user_id AND u.email LIKE $1`, [`%.${k.tenant}@outside.example`]);
  await k.admin.query(`DELETE FROM users WHERE email LIKE $1`, [`%.${k.tenant}@outside.example`]);
  await k.end();
});

describe('what the database gives a guest', () => {
  const rows = (sql: string, params: unknown[] = []) => k.db.query(sql, params, asGuest());

  it('every table is closed or named as open', async () => {
    const tables = (await k.admin.query(`SELECT relname AS t, EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = relname AND p.policyname = 'guest_closed' AND p.permissive = 'RESTRICTIVE' AND p.cmd = 'ALL') AS closed,
        (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = relname AND p.policyname IN ('guest_no_insert', 'guest_no_update', 'guest_no_delete')) AS read_only
      FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND relrowsecurity`)).rows;
    expect(tables.filter((x) => !x.closed && ![...OPEN, ...READ].includes(x.t)).map((x) => x.t)).toEqual([]);
    expect(tables.filter((x) => READ.includes(x.t) && x.read_only !== 3).map((x) => x.t)).toEqual([]);
    // A table without row security would be open to everyone.
    expect((await k.admin.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relrowsecurity`)).rows.map((x) => x.relname)).toEqual(['schema_migrations']);
  });

  it('closed tables are empty to them, the same tables are not to the owner', async () => {
    const closed = (await k.admin.query(`SELECT tablename AS t FROM pg_policies WHERE schemaname = 'public' AND policyname = 'guest_closed'`)).rows.map((x) => x.t as string);
    let filled = 0;
    for (const t of closed) {
      const has = (await k.admin.query(`SELECT has_table_privilege('crm_app', $1, 'SELECT') AS ok`, [t])).rows[0].ok;
      if (!has) continue;
      expect((await rows(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, t).toBe(0);
      if ((await k.db.query(`SELECT count(*)::int AS n FROM ${t}`, [], owner())).rows[0].n) filled++;
    }
    expect(filled).toBeGreaterThan(5);
  });

  it('open tables hold only what is of their project', async () => {
    expect((await rows(`SELECT id FROM projects`)).rows.map((r) => r.id)).toEqual([open]);
    expect((await rows(`SELECT id FROM tasks`)).rows.map((r) => r.id)).toEqual([ids.mine]);
    expect((await rows(`SELECT DISTINCT project_id FROM chats`)).rows.map((r) => r.project_id)).toEqual([open]);
    expect((await rows(`SELECT DISTINCT entity FROM custom_fields`)).rows.map((r) => r.entity)).toEqual(['task']);
    for (const t of ['project_stages', 'project_members', 'project_meetings', 'project_posts', 'project_files']) expect((await rows(`SELECT 1 FROM ${t} WHERE project_id <> $1`, [open])).rows, t).toEqual([]);
    for (const t of OPEN.filter((t) => t.startsWith('task_') && !t.startsWith('task_planner'))) {
      const col = t === 'task_dependencies' ? 'successor_id' : t === 'task_comment_favourites' ? 'comment_id' : 'task_id';
      expect((await rows(`SELECT 1 FROM ${t} WHERE ${col} = ANY($1::uuid[])`, [[ids.shutTask, ids.hiddenTask, ids.loose]])).rows, t).toEqual([]);
    }
    expect((await rows(`SELECT body FROM messages WHERE body LIKE $1`, [`%${SECRET}%`])).rows).toEqual([]);
    expect((await rows(`SELECT id FROM tenant_members()`)).rows).toEqual([]);
    const people = (await rows(`SELECT id, email FROM project_people()`)).rows;
    expect(people.map((p) => p.id).sort()).toEqual([guest.id, k.id.boss, k.id.carol].sort());
    expect(people.filter((p) => p.email && p.id !== guest.id)).toEqual([]);
  });

  it('holds also when a task of a closed project names them', async () => {
    await expect(k.tasks.updateTask(owner(), ids.shutTask, { responsible_id: guest.id })).rejects.toThrow('guest of this project');
    await expect(k.admin.query(`UPDATE tasks SET responsible_id = $2 WHERE id = $1`, [ids.shutTask, guest.id])).rejects.toThrow('A guest can only have tasks in a project they are in');
    await expect(k.admin.query(`INSERT INTO task_participants (tenant_id, task_id, user_id, role) VALUES ($1, $2, $3, 'watcher')`, [k.tenant, ids.loose, guest.id])).rejects.toThrow('A guest can only take part');
    await expect(k.admin.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) VALUES ($1, $2, $3)`, [k.tenant, ids.direct, guest.id])).rejects.toThrow('Guests can only be in the chats');
    await expect(k.admin.query(`UPDATE project_members SET role = 'owner' WHERE project_id = $1 AND user_id = $2`, [open, guest.id])).rejects.toThrow('cannot own or moderate');
  });

  it('writes nothing outside their project, also past the services', async () => {
    await expect(rows(`INSERT INTO projects (tenant_id, name, created_by) VALUES ($1, 'x', $2)`, [k.tenant, guest.id])).rejects.toThrow('row-level security');
    await expect(rows(`INSERT INTO project_members (tenant_id, project_id, user_id) VALUES ($1, $2, $3)`, [k.tenant, hidden, guest.id])).rejects.toThrow('row-level security');
    await expect(rows(`INSERT INTO chats (tenant_id, kind, name, created_by) VALUES ($1, 'group', 'x', $2)`, [k.tenant, guest.id])).rejects.toThrow('row-level security');
    await expect(rows(`INSERT INTO tasks (tenant_id, number, title, project_id, responsible_id, created_by) VALUES ($1, 9999, 'x', $2, $3, $3)`, [k.tenant, hidden, guest.id])).rejects.toThrow();
    expect((await rows(`UPDATE projects SET name = 'x'`)).rowCount).toBe(0);
    expect((await rows(`UPDATE project_members SET role = 'moderator'`)).rowCount).toBe(0);
    expect((await rows(`DELETE FROM project_members WHERE user_id = $1`, [k.id.carol])).rowCount).toBe(0);
  });
});

describe('what the server answers a guest', () => {
  type Route = { method: string; path: string };
  const routes = (): Route[] => {
    const out: Route[] = [];
    const walk = (stack: any[]) => { for (const l of stack) { if (l.route) for (const m of Object.keys(l.route.methods)) out.push({ method: m.toUpperCase(), path: l.route.path }); else if (l.handle?.stack) walk(l.handle.stack); } };
    const x = app.getHttpAdapter().getInstance();
    walk((x.router ?? x._router).stack);
    return out.filter((r) => r.method !== '_ALL');
  };
  const fill = (path: string, id: string) => path.replace(/:(\w+)/g, () => id);
  const nobody = '00000000-0000-4000-8000-000000000000';

  it('refuses every route that is not for guests', async () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(300);
    expect(ROUTES.filter((r) => !all.some((a) => `${a.method} ${a.path}` === r))).toEqual([]);
    const wrong: string[] = [];
    let closed = 0;
    for (const r of all) {
      const name = `${r.method} ${r.path}`;
      // Signing in, joining and signing out are for everyone.
      if (ROUTES.includes(name) || r.path.startsWith('/auth/')) continue;
      const body = r.method === 'GET' || r.method === 'DELETE' ? undefined : {};
      // Open to anyone at all: signing in, public forms and documents, webhooks. Not a matter of guests.
      if ((await call(r.method, fill(r.path, nobody), null, body)).status !== 401) {
        if (!/^\/(public|webhooks?|hooks|widget|f|d)?(\/|$)/.test(r.path)) wrong.push(`${name} is open without signing in`);
        continue;
      }
      const a = await call(r.method, fill(r.path, nobody), guest.token, body);
      if (a.status !== 403 || !a.data?.message?.startsWith('Guests can only use')) wrong.push(`${name}: ${a.status} ${a.text.slice(0, 80)}`);
      closed++;
    }
    expect(wrong).toEqual([]);
    expect(closed).toBeGreaterThan(250);
  }, 120_000);

  it('gives nothing of other projects on the routes that are', async () => {
    const said: string[] = [];
    const other: Record<string, string[]> = { tasks: [ids.shutTask, ids.hiddenTask, ids.loose], 'task-board': [ids.shutTask, ids.loose], projects: [shut, hidden], chats: [ids.shutChat, ids.hiddenChat, ids.direct], messages: [ids.shutMessage] };
    const body: Record<string, unknown> = { body: 'x', title: 'x', text: 'x', status: 'done', emoji: 'x', answer: 'yes', recipient: 'me', remind_at: new Date(Date.now() + 9e5).toISOString(), minutes: 5, seconds: 60, muted: true, watcher_ids: [guest.id], favourite: true, name: 'x', other_id: ids.mine, task_id: ids.shutTask, stage_id: nobody };
    for (const name of ROUTES) {
      const [method, path] = name.split(' ');
      const targets = path.includes(':') ? (other[path.split('/')[1]] ?? [nobody]) : [''];
      for (const t of targets) {
        const inner = path.includes('/posts/') ? ids.shutPost : path.includes('/meetings/') ? ids.shutMeeting : nobody;
        let n = 0;
        const url = path.replace(/:(\w+)/g, () => (n++ ? inner : t));
        const a = await call(method, url, guest.token, method === 'GET' || method === 'DELETE' ? undefined : path.includes(':') ? body : method === 'POST' && path === '/tasks' ? { title: 'x', project_id: shut } : {}, path.endsWith('/files') ? 'text/plain' : undefined);
        if (a.text.includes(SECRET)) said.push(`${name} tells: ${a.text.slice(a.text.indexOf(SECRET) - 60, a.text.indexOf(SECRET) + 40)}`);
        if (a.status >= 500) said.push(`${name}: ${a.status} ${a.text.slice(0, 120)}`);
        if (path.includes(':') && a.status < 400) said.push(`${name} on ${t}: ${a.status} ${a.text.slice(0, 80)}`);
      }
    }
    expect(said).toEqual([]);
    for (const q of [`/tasks?project_id=${shut}`, `/tasks/gantt?project_id=${shut}`, `/task-chats?project_id=${shut}`, '/task-board?by=status', '/task-board?by=deadline', '/tasks?role=all', '/projects?archived=all', '/custom-fields?entity=deal', `/tasks?search=${SECRET}`, `/tasks?responsible=${k.id.boss}`]) {
      const a = await call('GET', q, guest.token);
      expect(a.text, q).not.toContain(SECRET);
      expect(a.status, q).toBeLessThan(500);
    }
    expect((await call('GET', '/custom-fields?manage=1', guest.token)).status).toBe(403);
  }, 60_000);

  it('the work they were invited for does work', async () => {
    const g = <T = any>(m: string, p: string, b?: unknown) => call(m, p, guest.token, b).then((r) => { expect(r.status, `${m} ${p}: ${r.text.slice(0, 200)}`).toBeLessThan(300); return r.data as T; });
    const me = await g('GET', '/me');
    expect(me).toMatchObject({ role: 'guest', seats: null });
    expect((await g('GET', '/projects')).projects.map((p: any) => p.id)).toEqual([open]);
    const p = await g('GET', `/projects/${open}`);
    expect(p).toMatchObject({ has_guests: true, departments: [], can: { view: true, create: true, invite: false, settings: false, permissions: false, calendar_add: false } });
    await g('POST', `/chats/${p.chat_id}/messages`, { body: 'Hello from outside' });
    const t = await g('POST', '/tasks', { title: 'Bring the drawings', project_id: open, responsible_id: k.id.carol, helper_ids: [guest.id] });
    await g('POST', `/tasks/${t.id}/comments`, { body: 'Here they are' });
    await g('POST', `/tasks/${ids.mine}/checklist`, { text: 'mine' }).catch(() => undefined);
    await g('PUT', `/tasks/${t.id}`, { status: 'in_progress' });
    await g('POST', `/projects/${open}/posts`, { body: 'A post' });
    const file = await fetch(`${base}/tasks/${t.id}/files?name=plan.txt`, { method: 'POST', headers: { authorization: `Bearer ${guest.token}`, 'x-tenant-id': k.tenant, 'content-type': 'application/octet-stream', 'x-file-name': 'plan.txt', 'x-file-type': 'text/plain' }, body: 'the plan' });
    expect(file.status, await file.clone().text()).toBeLessThan(300);
    const full = await g('GET', `/tasks/${t.id}`);
    const got = await call('GET', `/tasks/${t.id}/files/${full.files[0].id}`, guest.token);
    expect(got.text).toBe('the plan');
    // And what is not theirs to decide is refused in plain words.
    const no = async (m: string, url: string, b: unknown, words: RegExp) => { const a = await call(m, url, guest.token, b); expect(a.status, a.text).toBeGreaterThanOrEqual(400); expect(a.data.message).toMatch(words); };
    await no('POST', '/tasks', { title: 'Nowhere' }, /Choose the project/);
    await no('POST', '/tasks', { title: 'x', project_id: open, responsible_id: k.id.dev }, /active member|permission/);
    await no('PUT', `/tasks/${t.id}`, { project_id: null }, /Guests cannot move/);
    await no('POST', '/tasks', { title: 'x', project_id: open, related_type: 'contact', related_id: nobody }, /cannot link/);
    await no('POST', '/tasks', { title: 'x', project_id: open, flow_id: nobody }, /./);
  }, 30_000);
});

describe('inviting and leaving', () => {
  const events = async (project: string) => (await k.admin.query(`SELECT author_id, event FROM messages m JOIN chats c ON c.id = m.chat_id WHERE c.project_id = $1 AND c.project_main AND m.kind = 'event' ORDER BY m.created_at`, [project])).rows.map((r) => ({ by: r.author_id, ...r.event }));

  it('the chat says who invited and how, and who came', async () => {
    const e = await events(open);
    expect(e).toContainEqual(expect.objectContaining({ by: k.id.boss, type: 'guest_invited', method: 'link' }));
    expect(e).toContainEqual(expect.objectContaining({ by: guest.id, type: 'guest_joined', users: [guest.id] }));
    expect((await k.told('boss')).some((n) => n.type === 'guest_joined' && n.title.includes('gita Outside'))).toBe(true);
  });

  it('a refreshed link stops the one before', async () => {
    const was = await k.guests.link(owner(), open, false);
    expect((await k.guests.link(owner(), open, false)).token).toBe(was.token);
    const now = await k.guests.link(owner(), open, true);
    expect(now.token).not.toBe(was.token);
    expect((await join(was.token, 'late')).data.message).toMatch(/no longer works/);
    expect((await call('GET', `/auth/guest-invites/${now.token}`, null)).data).toMatchObject({ status: 'open', project: 'With guests', method: 'link', email: null });
  });

  it('by email: for that address, once, through the mailer and not in the mail log', async () => {
    const p = (await k.projects.createProject(owner(), { name: 'By email' })).id;
    expect((await k.projects.getProject(owner(), p)).has_guests).toBe(false);
    const inv = await k.guests.invite(owner(), p, { contact: `Mail.${k.tenant}@Outside.example` });
    expect(inv).toMatchObject({ method: 'email', sent: true });
    expect((await k.projects.getProject(owner(), p)).has_guests).toBe(true);
    const mail = (await k.admin.query(`SELECT html, is_private FROM report_outbox WHERE tenant_id = $1 AND to_email = $2`, [k.tenant, inv.target])).rows;
    expect(mail).toHaveLength(1);
    expect(mail[0].html).toContain(`/join/guest?token=${inv.token}`);
    expect(JSON.stringify(await (await import('../src/reports/schedules.service.js')).SchedulesService.prototype.outbox.call({ db: k.db } as any, owner() as any))).not.toContain(inv.target);
    // Nobody in the chat is shown the address.
    expect(JSON.stringify(await events(p))).not.toContain('outside');
    // Another address typed on the page does not count.
    const r = await join(inv.token, 'someoneelse');
    expect(r.data.email).toBe(inv.target);
    expect((await join(inv.token, 'again')).data.message).toMatch(/already used/);
    await expect(k.guests.invite(owner(), p, { contact: inv.target })).rejects.toThrow('in the project already');
    await expect(k.guests.invite(owner(), p, { contact: (await k.people.list(k.tenant, k.id.boss)).find((x) => x.id === k.id.dev)!.email })).rejects.toThrow('Employees tab');
  });

  it('by phone: says that nothing was sent, and can be cancelled', async () => {
    const p = (await k.projects.createProject(owner(), { name: 'By phone' })).id;
    const inv = await k.guests.invite(owner(), p, { contact: '098765 43210' });
    expect(inv).toMatchObject({ method: 'phone', target: '+919876543210', sent: false });
    const open1 = (await k.guests.list(owner(), p)).invitations;
    expect(open1).toHaveLength(1);
    expect(JSON.stringify(open1)).not.toContain(inv.token);
    await k.guests.cancel(owner(), p, open1[0].id);
    expect((await join(inv.token, 'phone')).data.message).toMatch(/no longer works/);
    expect((await k.projects.getProject(owner(), p)).has_guests).toBe(false);
    for (const bad of ['', '12345', 'no@where', 7]) await expect(k.guests.invite(owner(), p, { contact: bad })).rejects.toThrow('Enter a');
  });

  it('only those who may invite see or make invitations', async () => {
    await expect(k.guests.link(k.as('carol'), open, false)).rejects.toThrow('permission');
    await expect(k.guests.list(k.as('carol'), open)).rejects.toThrow('permission');
    await expect(k.guests.link(k.as('dev'), open, false)).rejects.toThrow('not found');
    expect((await k.db.query(`SELECT 1 FROM project_guest_invites`, [], k.as('carol'))).rows).toEqual([]);
  });

  it('an employee who opens the link stays an employee; one who was let go stays out', async () => {
    const bcrypt = (await import('bcryptjs')).default;
    const email = (n: 'hina' | 'omar') => k.people.list(k.tenant, k.id.boss).then((l) => l.find((x) => x.id === k.id[n])!.email);
    await k.admin.query(`UPDATE users SET password_hash = $2 WHERE id = ANY($1::uuid[])`, [[k.id.hina, k.id.omar], await bcrypt.hash('long enough 1', 4)]);
    const { token } = await k.guests.link(owner(), open, false);
    expect((await join(token, 'x', { email: await email('hina') })).data.message).toMatch(/already have an account/);
    expect((await join(token, 'x', { email: await email('hina'), has_account: true, password: 'wrong one' })).status).toBe(401);
    expect((await join(token, 'x', { email: await email('hina'), has_account: true })).status).toBeLessThan(300);
    expect((await k.admin.query(`SELECT role FROM memberships WHERE user_id = $1`, [k.id.hina])).rows[0].role).toBe('member');
    const omar = await email('omar');
    await k.admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1`, [k.id.omar]);
    expect((await join(token, 'x', { email: omar, has_account: true })).data.message).toMatch(/turned off/);
    await k.admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1`, [k.id.omar]);
  });

  it('guests are not among the company: no seat, no team, no choice outside their project', async () => {
    const seats = (await k.db.query(`SELECT * FROM tenant_seats()`, [], owner())).rows[0];
    expect(seats.used).toBe(5);
    expect((await k.db.query(`SELECT 1 FROM tenant_members() WHERE id = $1`, [guest.id], owner())).rows).toEqual([]);
    expect((await k.people.list(k.tenant, k.id.boss)).find((p) => p.id === guest.id)).toMatchObject({ role: 'guest', project_ids: [open] });
    // The CRM and the settings ask without guests; the task screens ask with them; a guest always gets their own list.
    const people = new PeopleController(k.people);
    const seen = async (userId: string, guests?: string) => (await people.list({ tenantId: k.tenant, userId }, guests)).people.map((p) => p.id);
    expect(await seen(k.id.boss)).not.toContain(guest.id);
    expect(await seen(k.id.boss, '1')).toContain(guest.id);
    expect(await seen(guest.id)).toContain(guest.id);
    await expect(k.messenger.openDirect(owner(), guest.id)).rejects.toThrow('active member');
    await expect(k.projects.addMember(owner(), hidden, { user_id: guest.id })).rejects.toThrow('active member');
    // Naming a whole project brings its employees, not its guests.
    const copy = await k.projects.createProject(owner(), { name: 'Same people', project_ids: [open] });
    expect(copy.members.some((m: any) => m.user_id === guest.id)).toBe(false);
    await expect(k.db.query(`SELECT team_update_member($1, 'admin', NULL)`, [guest.id], owner())).rejects.toThrow('A guest is changed');
  });

  it('a task that leaves the project leaves the guest, and nothing more of it is told to them', async () => {
    const t = (await k.tasks.createTask(owner(), { title: 'Travels', project_id: open, watcher_ids: [guest.id] })).id;
    expect((await call('GET', `/tasks/${t}`, guest.token)).status).toBe(200);
    await k.tasks.updateTask(owner(), t, { project_id: hidden });
    expect((await call('GET', `/tasks/${t}`, guest.token)).status).toBe(404);
    await k.admin.query(`DELETE FROM notifications WHERE user_id = $1`, [guest.id]);
    await k.tasks.updateTask(owner(), t, { title: `${SECRET} renamed`, deadline: new Date(Date.now() + 9e7).toISOString() });
    await k.tasks.addComment(owner(), t, { body: '@gita look' });
    expect((await k.admin.query(`SELECT title FROM notifications WHERE user_id = $1`, [guest.id])).rows).toEqual([]);
    const held = (await k.tasks.createTask(owner(), { title: 'Held', project_id: open, responsible_id: guest.id })).id;
    await expect(k.tasks.updateTask(owner(), held, { project_id: hidden })).rejects.toThrow('A guest can only have tasks');
    await k.tasks.updateTask(owner(), held, { project_id: hidden, responsible_id: k.id.boss });
  });

  it('out of the project, out of everything; a new invitation lets them back', async () => {
    const t = (await k.tasks.createTask(owner(), { title: 'Theirs', project_id: open, responsible_id: guest.id })).id;
    const two = (await k.projects.createProject(owner(), { name: 'Second' })).id;
    const back = await k.guests.link(owner(), two, false);
    expect((await join(back.token, 'gita', { has_account: true })).status).toBeLessThan(300);
    await k.projects.removeMember(owner(), open, guest.id);
    // Still a guest of the other project, and only of that one.
    expect((await call('GET', '/projects', guest.token)).data.projects.map((p: any) => p.id)).toEqual([two]);
    expect((await call('GET', `/tasks/${t}`, guest.token)).status).toBe(404);
    expect((await call('GET', '/tasks?role=all', guest.token)).data.tasks).toEqual([]);
    expect((await k.db.query(`SELECT 1 FROM tasks UNION ALL SELECT 1 FROM messages m JOIN chats c ON c.id = m.chat_id WHERE c.project_id = $1`, [open], asGuest())).rows).toEqual([]);
    expect((await call('DELETE', `/projects/${two}/members/${guest.id}`, guest.token)).status).toBeLessThan(300);
    expect((await call('GET', '/me', guest.token)).status).toBe(401);
    expect((await k.admin.query(`SELECT status FROM memberships WHERE user_id = $1`, [guest.id])).rows[0].status).toBe('deactivated');
    const again = await join(back.token, 'gita', { has_account: true });
    expect((await call('GET', '/projects', again.data.token)).data.projects.map((p: any) => p.id)).toEqual([two]);
  });
});
