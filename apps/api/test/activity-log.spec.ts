import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { firstValueFrom, of } from 'rxjs';
import { DatabaseService } from '../src/database/database.service.js';
import { ActivityLogService } from '../src/activity-log/activity-log.service.js';
import { ActivityLogInterceptor } from '../src/activity-log/activity-log.interceptor.js';
import { entryFor } from '../src/activity-log/rules.js';
import { AuthService } from '../src/auth/auth.service.js';
import { requestWho } from '../src/common/request-context.js';

/** The activity log (ADM-10), on the real database. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('which requests are logged', () => {
  const req = (method: string, route: string, body: unknown = {}) => entryFor({ method, route, params: { id: 'x', kind: 'leads' }, query: {}, body });

  it('logs exports, settings changes and record opens, and leaves ordinary work alone', () => {
    expect(req('GET', '/exports/:kind')).toMatchObject({ category: 'export', action: 'Exported leads' });
    expect(req('GET', '/products/export')).toMatchObject({ category: 'export' });
    expect(req('PUT', '/crm-settings')).toMatchObject({ category: 'admin', action: 'Changed CRM settings' });
    expect(req('DELETE', '/departments/:id')).toMatchObject({ category: 'admin' });
    expect(req('GET', '/leads/:id')).toMatchObject({ category: 'view', recordType: 'lead' });
    expect(req('GET', '/leads')).toBeNull();
    expect(req('POST', '/leads')).toBeNull();
    expect(req('POST', '/deals/:id/notes')).toBeNull();
    expect(req('GET', '/departments')).toBeNull();
  });

  it('keeps a name from the request and never a password', () => {
    expect(req('POST', '/departments', { name: 'Sales', password: 'secret' })).toMatchObject({ detail: 'Sales' });
    expect(req('PUT', '/team/members/:userId', { password: 'secret' })).toMatchObject({ detail: null });
  });
});

describe('Activity log', () => {
  let admin: Pool;
  let db: DatabaseService;
  let activity: ActivityLogService;
  let tenant: string, other: string, owner: string, member: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId = owner, t = tenant) => ({ tenantId: t, userId });
  const list = (f = {}) => as(owner, () => activity.list(ctx(), f));

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Log A'), ('Log B') RETURNING id`)).rows.map((r) => r.id);
    [owner, member] = (await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Olga'), ($2, 'x', 'Manu') RETURNING id`, [`logo${stamp}@example.com`, `logm${stamp}@example.com`])).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member'), ($1, $4, 'owner')`, [owner, member, tenant, other]);
    db = new DatabaseService();
    await db.onModuleInit();
    activity = new ActivityLogService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [owner, member]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('writes through the interceptor after a successful request, with the name and address', async () => {
    const interceptor = new ActivityLogInterceptor(activity);
    const request = { tenantId: tenant, userId: owner, method: 'GET', route: { path: '/exports/:kind' }, params: { kind: 'leads' }, query: { format: 'csv' }, ip: '10.0.0.7', headers: {} };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as any;
    const answer = await as(owner, () => firstValueFrom(interceptor.intercept(context, { handle: () => of('file') })));
    expect(answer).toBe('file');
    expect((await list()).entries[0]).toMatchObject({ category: 'export', action: 'Exported leads', detail: '(csv)', user_name: 'Olga', ip: '10.0.0.7' });
  });

  it('logs a record put in the bin, whoever did it and however', async () => {
    const lead = (await admin.query(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'Binned lead', $2) RETURNING id`, [tenant, owner])).rows[0].id;
    await admin.query(`UPDATE leads SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [lead, member]);
    expect((await list({ category: 'delete' })).entries[0]).toMatchObject({ action: 'Deleted a lead', detail: 'Binned lead', user_name: 'Manu', record_id: lead });
  });

  it('logs sign-ins and wrong passwords of a known address in each of their companies', async () => {
    const auth = new AuthService(db);
    await expect(auth.signIn(`logo${stamp}@example.com`, 'wrong-password-1', '10.0.0.9')).rejects.toThrow();
    await expect(auth.signIn(`nobody${stamp}@example.com`, 'wrong-password-1')).rejects.toThrow();
    const rows = (await admin.query(`SELECT tenant_id, action, ip FROM activity_log WHERE user_id = $1 AND category = 'signin'`, [owner])).rows;
    expect(rows.map((r) => r.tenant_id).sort()).toEqual([tenant, other].sort());
    expect(rows[0]).toMatchObject({ action: 'Sign-in failed: wrong password', ip: '10.0.0.9' });
  });

  it('logs record views only when switched on, counting repeats within the grouping time once', async () => {
    const lead = (await admin.query(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'Seen lead', $2) RETURNING id`, [tenant, owner])).rows[0].id;
    const view = () => as(owner, () => activity.add(ctx(), { category: 'view', action: 'Viewed a lead', recordType: 'lead', recordId: lead }));
    await view();
    expect((await list({ category: 'view' })).entries).toHaveLength(0);
    await as(owner, () => activity.saveSettings(ctx(), { log_record_views: true, view_group_minutes: 30 }));
    await view();
    await view();
    const seen = (await list({ category: 'view' })).entries;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ detail: 'Seen lead', record_id: lead });
  });

  it('cannot be edited or removed by the app', async () => {
    await expect(db.query(`UPDATE activity_log SET action = 'nothing happened'`, [], ctx())).rejects.toThrow(/permission denied/);
    await expect(db.query(`DELETE FROM activity_log`, [], ctx())).rejects.toThrow(/permission denied/);
    await expect(db.query(`TRUNCATE activity_log`, [], ctx())).rejects.toThrow(/permission denied/);
  });

  it('shows only the owner and admins their own company, and filters and exports', async () => {
    await expect(as(member, () => activity.list(ctx(member), {}))).rejects.toThrow('Only the owner or an admin');
    await expect(as(member, () => activity.export(ctx(member), {}))).rejects.toThrow('Only the owner or an admin');
    const theirs = await as(owner, () => activity.list(ctx(owner, other), {}), other);
    expect(theirs.entries.every((e: any) => e.category === 'signin')).toBe(true);
    expect((await list({ person: member })).entries.every((e: any) => e.user_name === 'Manu')).toBe(true);
    expect((await list({ to: '2000-01-01' })).entries).toEqual([]);
    expect((await list()).people.map((p: any) => p.name)).toEqual(['Manu', 'Olga']);
    const file = await as(owner, () => activity.export(ctx(), { category: 'delete' }));
    expect(file.csv).toContain('Binned lead');
    expect(file.csv).not.toContain('Exported leads');
  });

  it('logs a file the browser built', async () => {
    await as(member, () => activity.browserExport(ctx(member), 'the sales dashboard'));
    expect((await list({ category: 'export' })).entries[0]).toMatchObject({ action: 'Exported the sales dashboard', user_name: 'Manu' });
    await expect(as(member, () => activity.browserExport(ctx(member), ''))).rejects.toThrow('Say what was exported');
  });
});
