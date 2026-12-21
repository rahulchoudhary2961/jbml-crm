import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { AccessService } from '../src/access/access.service.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Deal permissions per pipeline (CRM-36), copying a pipeline, and the default pipeline's protection, on the real database with
 * row-level security. Sam holds one role that reads every deal in Sales, only his own in Renewals and none in Partners.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Pipeline permissions and copies', () => {
  let admin: Pool;
  let db: DatabaseService;
  let deals: DealsService, access: AccessService;
  let tenant: string, other: string, ann: string, sam: string, tia: string, zed: string;
  let sales: string, renewals: string, partners: string, salesStage: string;
  let seller: string, partnerRole: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const deal = async (name: string, owner: string, pipeline: string, stage?: string) => {
    const st = stage ?? (await admin.query(`SELECT id FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position LIMIT 1`, [pipeline])).rows[0].id;
    return (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, value, win_probability) VALUES ($1, $2, $3, $4, $5, 100000, 10) RETURNING id`, [tenant, pipeline, st, name, owner])).rows[0].id as string;
  };
  const names = async (userId: string, pipeline: string) => (await as(userId, () => deals.list(ctx(userId), { pipeline_id: pipeline, sort: 'name', dir: 'asc' }, { take: 100 }))).deals.map((d: { name: string }) => d.name);
  const setPerm = (role: string, entity: string, action: string, level: string) =>
    admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (role_id, entity, action) DO UPDATE SET level = EXCLUDED.level`, [role, tenant, entity, action, level]);
  const setOver = (role: string, pipeline: string, action: string, level: string) =>
    admin.query(`INSERT INTO crm_role_pipeline_permissions (role_id, tenant_id, pipeline_id, action, level) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (role_id, pipeline_id, action) DO UPDATE SET level = EXCLUDED.level`, [role, tenant, pipeline, action, level]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, plan) VALUES ('Pipeline Perms A', 'standard'), ('Pipeline Perms B', 'free') RETURNING id`)).rows.map((r) => r.id);
    [ann, sam, tia, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['ann', 'sam', 'tia', 'zed'].map((n) => `${n}.pperm${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [ann, sam, tia, zed, tenant, other]);
    [sales, renewals, partners] = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true), ($1, 'Renewals', false), ($1, 'Partners', false) RETURNING id`, [tenant])).rows.map((r) => r.id);
    for (const p of [sales, renewals, partners]) await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Won it', 2, 100, '[]')`, [p]);
    salesStage = (await admin.query(`SELECT id FROM pipeline_stages WHERE pipeline_id = $1 AND position = 2`, [sales])).rows[0].id;
    // Sam's role: reads every deal, changes his own, adds anywhere, deletes nothing, until a pipeline says otherwise.
    [seller, partnerRole] = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Seller'), ($1, 'Partner desk') RETURNING id`, [tenant])).rows.map((r) => r.id);
    for (const [a, l] of [['read', 'all'], ['edit', 'own'], ['add', 'all'], ['delete', 'none']]) await setPerm(seller, 'deal', a, l);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3), ($1, $2, $4), ($1, $5, $4)`, [tenant, seller, sam, tia, partnerRole]);
    db = new DatabaseService();
    await db.onModuleInit();
    deals = new DealsService(db, { notify: vi.fn() } as any, new CustomFieldsService(db));
    access = new AccessService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, sam, tia, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('applies a role\'s deal levels per pipeline: read all in one, own in another, none in a third', async () => {
    await deal('Sales ann', ann, sales);
    await deal('Sales sam', sam, sales);
    await deal('Renew ann', ann, renewals);
    await deal('Renew sam', sam, renewals);
    await deal('Partner ann', ann, partners);
    // No overrides yet: the role's general level (read all) applies everywhere.
    expect(await names(sam, partners)).toEqual(['Partner ann']);
    expect(await names(sam, renewals)).toEqual(['Renew ann', 'Renew sam']);
    await setOver(seller, renewals, 'read', 'own');
    await setOver(seller, partners, 'read', 'none');
    expect(await names(sam, sales)).toEqual(['Sales ann', 'Sales sam']);
    expect(await names(sam, renewals)).toEqual(['Renew sam']);
    expect(await names(sam, partners)).toEqual([]);
    // The owner of the company is not limited by roles.
    expect(await names(ann, partners)).toEqual(['Partner ann']);
    // A deal in a pipeline Sam cannot read is not there for him, by id either.
    const hidden = (await admin.query(`SELECT id FROM deals WHERE tenant_id = $1 AND name = 'Partner ann'`, [tenant])).rows[0].id;
    expect(await as(sam, () => deals.getDeal(tenant, hidden))).toBeNull();
  });

  it('tells each row whether the person may change it, by its own pipeline', async () => {
    await setOver(seller, renewals, 'edit', 'all');
    const flags = async (pipeline: string) => Object.fromEntries((await as(sam, () => deals.list(ctx(sam), { pipeline_id: pipeline }, { take: 100 }))).deals.map((d: { name: string; can_edit: boolean }) => [d.name, d.can_edit]));
    expect(await flags(sales)).toEqual({ 'Sales ann': false, 'Sales sam': true });
    // Renewals: he can change everything he can see, and he sees only his own there.
    expect(await flags(renewals)).toEqual({ 'Renew sam': true });
    const ann1 = (await admin.query(`SELECT id FROM deals WHERE tenant_id = $1 AND name = 'Sales ann'`, [tenant])).rows[0].id;
    await expect(as(sam, () => deals.updateDeal(ctx(sam), ann1, { description: 'nope' }))).rejects.toThrow(/role does not let you change it/);
  });

  it('adds deals only where the pipeline allows it, and deletes only where it allows it', async () => {
    await setOver(seller, partners, 'add', 'none');
    await expect(as(sam, () => deals.createDeal(ctx(sam), { name: 'Not here', pipeline_id: partners }))).rejects.toThrow();
    const ok = await as(sam, () => deals.createDeal(ctx(sam), { name: 'Added in sales', pipeline_id: sales }));
    expect(ok.name).toBe('Added in sales');
    // Delete: none generally, his own in Sales.
    await expect(as(sam, () => deals.deleteDeal(tenant, ok.id, sam))).rejects.toThrow(/permission to delete/);
    await setOver(seller, sales, 'delete', 'own');
    expect(await as(sam, () => deals.deleteDeal(tenant, ok.id, sam))).toBe(true);
    const annSales = (await admin.query(`SELECT id FROM deals WHERE tenant_id = $1 AND name = 'Sales ann'`, [tenant])).rows[0].id;
    // Ann's deal is out of Sam's reach to change, so it is simply not moved.
    expect(await as(sam, () => deals.deleteDeal(tenant, annSales, sam))).toBe(false);
  });

  it('gives a person with several roles the highest level of any, pipeline by pipeline', async () => {
    // Tia also holds "Partner desk", which reads all deals in Partners only.
    await deal('Renew tia', tia, renewals);
    await setPerm(partnerRole, 'deal', 'read', 'none');
    await setOver(partnerRole, partners, 'read', 'all');
    expect(await names(tia, partners)).toEqual(['Partner ann']);
    expect(await names(tia, renewals)).toEqual(['Renew tia']);
  });

  it('shows each person the pipelines they can read, with what they may do in each', async () => {
    const forSam = await as(sam, () => deals.getPipelines(tenant));
    expect(forSam.map((p: { name: string }) => p.name)).toEqual(['Sales', 'Renewals']);
    expect(forSam.find((p: { name: string }) => p.name === 'Renewals').access).toEqual({ read: 'own', add: 'all', edit: 'all', delete: 'none' });
    expect(forSam.find((p: { name: string }) => p.name === 'Sales').access).toEqual({ read: 'all', add: 'all', edit: 'own', delete: 'own' });
    const forAnn = await as(ann, () => deals.getPipelines(tenant));
    expect(forAnn.map((p: { name: string }) => p.name)).toEqual(['Sales', 'Partners', 'Renewals'].sort((a, b) => (a === 'Sales' ? -1 : b === 'Sales' ? 1 : a.localeCompare(b))));
    expect(forAnn[0].access).toEqual({ read: 'all', add: 'all', edit: 'all', delete: 'all' });
  });

  it('edits the overrides through the roles screen, and a role copy keeps them', async () => {
    const before = (await as(ann, () => access.list(ctx(ann)))).roles.find((r: { name: string }) => r.name === 'Seller')!;
    expect(before.pipeline_permissions[renewals]).toEqual({ read: 'own', edit: 'all' });
    expect((await as(ann, () => access.list(ctx(ann)))).pipelines.map((p: { name: string }) => p.name)).toEqual(['Sales', 'Partners', 'Renewals']);
    await as(ann, () => access.update(ctx(ann), seller, { pipeline_permissions: { [renewals]: { read: null, edit: 'inherit' }, [partners]: { read: 'shared' } } }));
    const after = (await as(ann, () => access.list(ctx(ann)))).roles.find((r: { name: string }) => r.name === 'Seller')!;
    expect(after.pipeline_permissions[renewals]).toBeUndefined();
    expect(after.pipeline_permissions[partners]).toEqual({ add: 'none', read: 'shared' });
    // Back to the general level in Renewals: Sam reads every deal there again.
    expect(await names(sam, renewals)).toEqual(['Renew ann', 'Renew sam', 'Renew tia']);
    await expect(as(ann, () => access.update(ctx(ann), seller, { pipeline_permissions: { [renewals]: { read: 'sometimes' } } }))).rejects.toThrow(/Unknown level/);
    await expect(as(ann, () => access.update(ctx(ann), seller, { pipeline_permissions: { '00000000-0000-0000-0000-000000000000': { read: 'all' } } }))).rejects.toThrow(/pipelines from the list/);
    const copy = (await as(ann, () => access.create(ctx(ann), { name: 'Seller 2', copy_from: seller }))).roles.find((r: { name: string }) => r.name === 'Seller 2')!;
    expect(copy.pipeline_permissions[partners]).toEqual({ add: 'none', read: 'shared' });
  });

  it('copies a pipeline with its stages, permissions, layout and required fields', async () => {
    await admin.query(`UPDATE pipeline_stages SET color = 'success', win_probability = 60, required_fields = '["value"]' WHERE id = $1`, [salesStage]);
    await setOver(seller, sales, 'export', 'none');
    await admin.query(`INSERT INTO form_layouts (tenant_id, entity, pipeline_id, layout, allow_personal) VALUES ($1, 'deal', $2, $3, false)`, [tenant, sales, JSON.stringify({ sections: [{ id: 's1', title: 'Main', fields: ['name'] }], hidden: ['description'] })]);
    await admin.query(`INSERT INTO form_layouts (tenant_id, entity, pipeline_id, user_id, layout, allow_personal) VALUES ($1, 'deal', $2, $3, $4, false)`, [tenant, sales, sam, JSON.stringify({ sections: [], hidden: [] })]);
    await admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, config, required_stages, position) VALUES ($1, 'deal', 'cf_cccccccc01', 'Budget', 'text', '[]', '{}', $2, 1)`, [tenant, [salesStage]]);
    const copy = await as(ann, () => deals.copyPipeline(ctx(ann), sales, {}));
    expect(copy.name).toBe('Sales (copy)');
    expect(copy.is_default).toBe(false);
    expect(copy.stages.map((s: { name: string; color: string | null; win_probability: number; required_fields: string[] }) => [s.name, s.color, s.win_probability, s.required_fields])).toEqual([
      ['New', null, 10, []],
      ['Won it', 'success', 60, ['value']],
    ]);
    // Permissions: the copy gets the source's overrides.
    const perms = (await admin.query(`SELECT action, level FROM crm_role_pipeline_permissions WHERE role_id = $1 AND pipeline_id = $2 ORDER BY action`, [seller, copy.id])).rows;
    expect(perms).toEqual([{ action: 'delete', level: 'own' }, { action: 'export', level: 'none' }]);
    // Layout: the company's layout for the pipeline, not one person's.
    const layouts = (await admin.query(`SELECT user_id, layout FROM form_layouts WHERE entity = 'deal' AND pipeline_id = $1`, [copy.id])).rows;
    expect(layouts).toHaveLength(1);
    expect(layouts[0].user_id).toBeNull();
    expect(layouts[0].layout.hidden).toEqual(['description']);
    // A field required at the source's stage is required at the copy's stage.
    const copyStage = copy.stages[1].id;
    const req = (await admin.query(`SELECT required_stages FROM custom_fields WHERE code = 'cf_cccccccc01' AND tenant_id = $1`, [tenant])).rows[0].required_stages;
    expect(req.sort()).toEqual([salesStage, copyStage].sort());
    // It starts empty and works as a pipeline: a deal can be added to it.
    expect((await as(ann, () => deals.createDeal(ctx(ann), { name: 'In the copy', pipeline_id: copy.id }))).pipeline_id).toBe(copy.id);
    await expect(as(ann, () => deals.copyPipeline(ctx(ann), '00000000-0000-0000-0000-000000000000', {}))).rejects.toThrow(/not found/i);
    expect((await as(ann, () => deals.copyPipeline(ctx(ann), sales, { name: 'Named copy' }))).name).toBe('Named copy');
  });

  it('keeps the plan limit on copies, and refuses to delete the default pipeline or one that still holds deals', async () => {
    const solo = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Only', true) RETURNING id`, [other])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [solo]);
    await expect(as(zed, () => deals.copyPipeline(ctx(zed, other), solo, {}), other)).rejects.toMatchObject({ status: 402 });
    // The default pipeline stays until another one is made the default.
    await expect(as(ann, () => deals.deletePipeline(ctx(ann), sales))).rejects.toThrow(/default pipeline cannot be deleted/);
    // A pipeline with a deal in the recycle bin cannot go either.
    const binned = await deal('Binned in partners', ann, partners);
    await admin.query(`UPDATE deals SET deleted_at = now() WHERE id = $1`, [binned]);
    await admin.query(`DELETE FROM deals WHERE pipeline_id = $1 AND deleted_at IS NULL`, [partners]);
    await expect(as(ann, () => deals.deletePipeline(ctx(ann), partners))).rejects.toThrow(/recycle bin/);
    await admin.query(`DELETE FROM deals WHERE id = $1`, [binned]);
    await expect(as(ann, () => deals.deletePipeline(ctx(ann), partners))).resolves.toEqual({ deleted: true });
  });
});
