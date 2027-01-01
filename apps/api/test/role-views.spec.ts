import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { AccessController } from '../src/access/access.controller.js';
import { AccessService } from '../src/access/access.service.js';
import { requestWho } from '../src/common/request-context.js';
import { DatabaseService } from '../src/database/database.service.js';
import { ExceptionsService } from '../src/exceptions/exceptions.service.js';
import { ReportsService } from '../src/reports/reports.service.js';

/** Seeing and changing as two rights, and what one person ends up with (ADM-05, migration 200). ann owns the company, raj and mia are employees. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Roles: separate view rights and effective access', () => {
  let admin: Pool, db: DatabaseService, access: AccessService, ex: ExceptionsService, reports: ReportsService, ctl: AccessController;
  let tenant: string, other: string, ann: string, raj: string, mia: string, zed: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const make = async (name: string, rights: Record<string, boolean>, people: string[]) => {
    const all = await as(ann, () => access.create(ctx(ann), { name }));
    const id = all.roles.find((r) => r.name === name)!.id;
    await as(ann, () => access.update(ctx(ann), id, { rights }));
    for (const p of people) await as(ann, () => access.setMemberRoles(ctx(ann), p, [id]));
    return id;
  };
  const rightsOf = async (id: string) => (await as(ann, () => access.list(ctx(ann)))).roles.find((r) => r.id === id)!.rights;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Views A'), ('Views B') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, mia, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['ann', 'raj', 'mia', 'zed'].map((n) => `${n}.view${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [ann, raj, mia, zed, tenant, other]);
    await admin.query(`SELECT create_default_pipeline($1)`, [tenant]);
    db = new DatabaseService();
    await db.onModuleInit();
    access = new AccessService(db);
    ctl = new AccessController(access, db);
    ex = new ExceptionsService(db);
    reports = new ReportsService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, raj, mia, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a role that had the old right keeps both halves, one without it has neither', async () => {
    const old = await make('Old editor', {}, [raj]);
    // As it was stored before the split: only the right to change.
    await admin.query(`UPDATE crm_roles SET rights = '{"exceptions": true, "sales_plan": true}' WHERE id = $1`, [old]);
    expect(await rightsOf(old)).toMatchObject({ exceptions: true, exceptions_view: true, sales_plan: true, sales_plan_view: true });
    expect((await as(raj, () => access.me(ctx(raj)))).rights).toMatchObject({ exceptions_view: true, sales_plan_view: true });
    expect((await as(raj, () => ex.list(ctx(raj), {}))).can_edit).toBe(true);
    // mia is on the default role, which never had them.
    await expect(as(mia, () => ex.list(ctx(mia), {}))).rejects.toThrow(/permission to see the exceptions/);
  });

  it('seeing the exceptions list does not let anyone change it', async () => {
    await as(ann, () => ex.add(ctx(ann), { text: '98765 00001' }));
    await make('Looks at exceptions', { exceptions_view: true }, [mia]);
    const seen = await as(mia, () => ex.list(ctx(mia), {}));
    expect(seen).toMatchObject({ total: 1, can_edit: false });
    await expect(as(mia, () => ex.add(ctx(mia), { text: '98765 00002' }))).rejects.toThrow(/permission/);
    await expect(as(mia, () => ex.setComment(ctx(mia), seen.entries[0].id, 'x'))).rejects.toThrow(/permission/);
    await expect(as(mia, () => ex.remove(ctx(mia), [seen.entries[0].id]))).rejects.toThrow(/permission/);
  });

  it('seeing the whole sales plan does not let anyone set it', async () => {
    const month = new Date().toISOString().slice(0, 7);
    expect((await as(mia, () => reports.salesPlan(ctx(mia), { month }))).rows).toHaveLength(1);
    await make('Looks at the plan', { sales_plan_view: true }, [mia]);
    const plan = await as(mia, () => reports.salesPlan(ctx(mia), { month }));
    expect(plan).toMatchObject({ can_set: false, can_view: true });
    expect(plan.rows).toHaveLength(3);
    await expect(as(mia, () => reports.saveTargets(ctx(mia), { month, targets: [{ user_id: mia, amount_in_paise: 100, deals: null }] } as any))).rejects.toThrow(/permission/);
  });

  it('a caller that does not name the view rights leaves them as they are', async () => {
    const id = await make('Kept', { exceptions_view: true }, []);
    await as(ann, () => access.update(ctx(ann), id, { rights: { history: true } }));
    expect(await rightsOf(id)).toMatchObject({ history: true, exceptions_view: true });
    expect((await rightsOf(id)).exceptions).not.toBe(true);
  });

  it('switching the general automation right and one kind in the same save keeps the answer given for that kind', async () => {
    const id = await make('Everything but', {}, []);
    const all = await as(ann, () => access.update(ctx(ann), id, { rights: { automation: true }, permissions: { lead: { automation: 'none' } } }));
    const role = all.roles.find((r) => r.id === id)!;
    expect(role.switches.lead.automation).toBe('none');
    expect(role.switches.deal.automation).toBe('all');
  });

  it('shows what one person may do with all their roles, worked out as that person', async () => {
    const a = (await as(ann, () => access.create(ctx(ann), { name: 'Reads leads' }))).roles.find((r) => r.name === 'Reads leads')!.id;
    const b = (await as(ann, () => access.create(ctx(ann), { name: 'Adds leads' }))).roles.find((r) => r.name === 'Adds leads')!.id;
    const pipeline = (await as(ann, () => access.list(ctx(ann)))).pipelines[0].id;
    await as(ann, () => access.update(ctx(ann), a, { permissions: { lead: { read: 'all', edit: 'own' } }, stage_permissions: { lead: { new: { edit: 'all' } } }, pipeline_permissions: { [pipeline]: { read: 'shared' } } }));
    await as(ann, () => access.update(ctx(ann), b, { permissions: { lead: { read: 'own', add: 'all' } }, rights: { history: true } }));
    await as(ann, () => access.setMemberRoles(ctx(ann), raj, [a, b]));
    const e = await as(ann, () => access.effective(ctx(ann), raj));
    expect(e.roles.map((r) => r.name)).toEqual(['Adds leads', 'Reads leads']);
    expect(e).toMatchObject({ everything: false, from_default: false, rights: { history: true, exceptions: false } });
    expect(e.levels.lead).toMatchObject({ read: 'all', add: 'all', edit: 'own', delete: 'none' });
    expect(e.stages.lead.new).toMatchObject({ edit: 'all' });
    expect(e.pipelines[pipeline].read).toBe('shared');
    // The same as what raj is told about himself, where his task roles (231) are added.
    const own = await as(raj, () => access.me(ctx(raj)));
    expect(own.rights).toMatchObject(e.rights);
  });

  it('says so for the owner and for someone on the default role', async () => {
    expect(await as(ann, () => access.effective(ctx(ann), ann))).toMatchObject({ everything: true, from_default: false, levels: { deal: { delete: 'all' } } });
    await as(ann, () => access.setMemberRoles(ctx(ann), mia, []));
    const e = await as(ann, () => access.effective(ctx(ann), mia));
    expect(e.from_default).toBe(true);
    expect(e.roles).toHaveLength(1);
  });

  it('is for admins, and only for people of their own company', async () => {
    const req = (userId: string, role: string, t = tenant) => ({ tenantId: t, userId, role });
    await expect(as(raj, () => ctl.effective(req(raj, 'member'), mia))).rejects.toThrow(/owner or an admin|permission|admin/i);
    await expect(as(zed, () => ctl.effective(req(zed, 'owner', other), raj), other)).rejects.toThrow(/not found/i);
    await expect(as(ann, () => access.effective(ctx(ann), 'nope'))).rejects.toThrow(/not found/i);
  });
});
