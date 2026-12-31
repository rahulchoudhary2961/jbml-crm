import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { requestWho } from '../src/common/request-context.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { FormLayoutsController } from '../src/form-layouts/form-layouts.controller.js';
import { FormLayoutsService } from '../src/form-layouts/form-layouts.service.js';
import { NamedLayoutsService } from '../src/form-layouts/named-layouts.service.js';

/** Named form layouts for chosen employees (ADM-13, migration 203). ann owns the company, raj and mia are employees; zed owns another one. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Named form layouts', () => {
  let admin: Pool, db: DatabaseService, layouts: FormLayoutsService, named: NamedLayoutsService, ctl: FormLayoutsController, cf: CustomFieldsService;
  let tenant: string, other: string, ann: string, raj: string, mia: string, zed: string, sales: string, exports_: string, theirs: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: (req: any) => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, () => fn({ tenantId: t, userId }));
  const form = (title: string, fields: string[], hidden: string[] = []) => ({ sections: [{ id: 'main', title, fields }], hidden });
  const seen = (userId: string, pipeline?: string) => as(userId, (r) => ctl.get(r, 'deal', pipeline)) as Promise<any>;
  const make = async (name: string, body: Record<string, unknown> = {}) => (await as(ann, (r) => ctl.createNamed(r, { entity: 'deal', name, ...body }))).id;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Named A'), ('Named B') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, mia, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['ann', 'raj', 'mia', 'zed'].map((n) => `${n}.named${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [ann, raj, mia, zed, tenant, other]);
    [sales, exports_, theirs] = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true), ($1, 'Exports', false), ($2, 'Theirs', true) RETURNING id`, [tenant, other])).rows.map((r) => r.id);
    db = new DatabaseService();
    await db.onModuleInit();
    layouts = new FormLayoutsService(db);
    named = new NamedLayoutsService(db, layouts);
    ctl = new FormLayoutsController(layouts, db, named);
    cf = new CustomFieldsService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, raj, mia, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('nothing changes for a company without one, and there is nothing to switch', async () => {
    expect(await seen(raj, sales)).toMatchObject({ layout: null, source: 'default', current: 'standard', options: [{ id: 'standard' }] });
  });

  let calls: string;
  it('shows a layout at once to the people it is given to, in its pipeline only', async () => {
    await as(ann, (r) => ctl.saveStandard(r, { entity: 'deal', layout: form('Company', ['name', 'value', 'owner']) }));
    calls = await make('Call centre', { pipeline_id: sales, user_ids: [raj] });
    // It starts as a copy of the company's.
    expect((await as(ann, (r) => ctl.oneNamed(r, calls))).layout!.sections[0].title).toBe('Company');
    await as(ann, (r) => ctl.updateNamed(r, calls, { layout: form('Calls', ['name', 'contact_id'], ['value']) }));
    const mine = await seen(raj, sales);
    expect(mine).toMatchObject({ source: 'named', current: calls });
    expect(mine.layout.sections[0].title).toBe('Calls');
    expect(mine.options).toEqual([{ id: 'standard', name: 'Standard layout' }, { id: calls, name: 'Call centre' }]);
    expect((await seen(raj, exports_)).layout.sections[0].title).toBe('Company');
    expect((await seen(mia, sales)).options).toHaveLength(1);
  });

  it('lets the person switch between standard, their own and the given ones, and keeps the choice', async () => {
    const pick = (choice: string, userId = raj) => as(userId, (r) => ctl.choose(r, { entity: 'deal', pipeline_id: sales, choice }));
    expect((await pick('standard')).layout!.sections[0].title).toBe('Company');
    expect((await seen(raj, sales)).current).toBe('standard');
    await expect(pick('personal')).rejects.toThrow(/not one you can use/);
    await pick(calls);
    // Arranging their own puts them on it.
    await as(raj, (r) => ctl.savePersonal(r, { entity: 'deal', pipeline_id: sales, layout: form('Raj', ['name', 'owner']) }));
    expect(await seen(raj, sales)).toMatchObject({ source: 'personal', current: 'personal' });
    expect((await pick(calls)).current).toBe(calls);
    // Without the right to arrange their own, that choice goes away; back with it.
    await pick('personal');
    await as(ann, (r) => ctl.settings(r, { entity: 'deal', allow_personal: false }));
    expect(await seen(raj, sales)).toMatchObject({ source: 'named', current: calls });
    expect((await seen(raj, sales)).options.map((o: any) => o.id)).toEqual(['standard', calls]);
    await as(ann, (r) => ctl.settings(r, { entity: 'deal', allow_personal: true }));
    expect((await seen(raj, sales)).current).toBe('personal');
    // Not given to mia, so she cannot switch to it by its id.
    await expect(pick(calls, mia)).rejects.toThrow(/not one you can use/);
  });

  it('taking someone off, giving it to everyone, renaming and deleting take effect on the next look', async () => {
    await as(raj, (r) => ctl.choose(r, { entity: 'deal', pipeline_id: sales, choice: calls }));
    await as(ann, (r) => ctl.updateNamed(r, calls, { user_ids: [mia], name: '  Phone   team ' }));
    expect((await seen(raj, sales)).source).toBe('personal');
    expect((await seen(mia, sales)).options[1]).toEqual({ id: calls, name: 'Phone team' });
    await as(ann, (r) => ctl.updateNamed(r, calls, { for_everyone: true, user_ids: [] }));
    expect((await seen(raj, sales)).current).toBe(calls);
    await as(ann, (r) => ctl.removeNamed(r, calls));
    expect(await seen(mia, sales)).toMatchObject({ source: 'standard', options: [{ id: 'standard' }] });
    expect((await as(ann, (r) => ctl.listNamed(r, 'deal'))).layouts).toEqual([]);
  });

  it('never hides the name or a field that must always be filled, and refuses names used twice, strangers and other pipelines', async () => {
    const field = await cf.create({ tenantId: tenant, userId: ann }, { entity: 'deal', label: 'PO number', type: 'text' });
    await admin.query(`UPDATE custom_fields SET required_stages = '{*}' WHERE tenant_id = $1 AND code = $2`, [tenant, field.code]);
    const id = await make('Strict');
    const save = (layout: unknown) => as(ann, (r) => ctl.updateNamed(r, id, { layout }));
    await expect(save(form('X', ['value'], ['name']))).rejects.toThrow(/name field cannot be hidden/);
    await expect(save(form('X', ['value']))).rejects.toThrow(/must be on the form/);
    await expect(save(form('X', ['name'], [field.code]))).rejects.toThrow(/PO number field cannot be hidden/);
    await expect(make('strict')).rejects.toThrow(/already a layout with this name/);
    await make('Strict', { pipeline_id: sales });
    await expect(make('  ')).rejects.toThrow(/name/);
    await expect(make('P', { user_ids: [zed] })).rejects.toThrow(/Choose people from the list/);
    await expect(make('P', { pipeline_id: theirs })).rejects.toThrow(/pipeline does not exist/);
    await expect(as(ann, (r) => ctl.createNamed(r, { entity: 'boxes:deal', name: 'P' }))).rejects.toThrow(/fields of a form/);
  });

  it('gives a layout to a department and those under it, ranked between a person and everyone', async () => {
    const top = (await admin.query(`INSERT INTO departments (tenant_id, name) VALUES ($1, 'Sales team') RETURNING id`, [tenant])).rows[0].id as string;
    const under = (await admin.query(`INSERT INTO departments (tenant_id, name, parent_id) VALUES ($1, 'North desk', $2) RETURNING id`, [tenant, top])).rows[0].id as string;
    const all = await make('Aaa everyone', { for_everyone: true });
    const team = await make('Bbb team', { department_ids: [top] });
    const desk = await make('Ccc desk', { department_ids: [under] });
    const names = async (who: string) => ((await seen(who, sales)).options as { id: string }[]).map((o) => o.id).filter((id) => [all, team, desk].includes(id));
    expect(await names(raj)).toEqual([all]);
    await admin.query(`INSERT INTO department_members (tenant_id, department_id, user_id) VALUES ($1, $2, $3)`, [tenant, under, raj]);
    // Their own department first, then the one above, then everyone's.
    expect(await names(raj)).toEqual([desk, team, all]);
    expect(await names(mia)).toEqual([all]);
    await as(ann, (r) => ctl.updateNamed(r, team, { user_ids: [raj] }));
    expect((await names(raj))[0]).toBe(team);
    await expect(make('Zz ghost', { department_ids: [raj] })).rejects.toThrow(/departments/);
    await as(ann, (r) => ctl.updateNamed(r, desk, { department_ids: [] }));
    expect(await names(raj)).toEqual([team, all]);
    for (const id of [all, team, desk]) await as(ann, (r) => ctl.removeNamed(r, id));
    await admin.query('DELETE FROM departments WHERE id IN ($1, $2)', [under, top]);
  });

  it('is made and changed only with the layout right, and only inside the company', async () => {
    const id = await make('Private');
    for (const act of [
      (r: any) => ctl.listNamed(r, 'deal'), (r: any) => ctl.oneNamed(r, id), (r: any) => ctl.createNamed(r, { entity: 'deal', name: 'Mine' }),
      (r: any) => ctl.updateNamed(r, id, { name: 'Mine' }), (r: any) => ctl.removeNamed(r, id),
    ]) await expect(as(raj, act as any)).rejects.toThrow(/permission/);
    // The database says no as well, past the controller.
    await expect(as(raj, () => named.create({ tenantId: tenant, userId: raj }, { entity: 'deal', name: 'Mine' }))).rejects.toThrow(/row-level security/);
    await expect(as(zed, (r) => ctl.oneNamed(r, id), other)).rejects.toThrow(/does not exist/);
    await expect(as(zed, (r) => ctl.removeNamed(r, id), other)).rejects.toThrow(/does not exist/);
    expect((await as(zed, (r) => ctl.listNamed(r, 'deal'), other)).layouts).toEqual([]);
    // One person's choice cannot be read by another.
    await as(ann, (r) => ctl.updateNamed(r, id, { for_everyone: true }));
    await as(mia, (r) => ctl.choose(r, { entity: 'deal', choice: id }));
    expect((await as(raj, (r) => db.query('SELECT 1 FROM crm_layout_choices WHERE user_id = $1', [mia], r))).rows).toHaveLength(0);
  });
});
