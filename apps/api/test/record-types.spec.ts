import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { FormLayoutsService } from '../src/form-layouts/form-layouts.service.js';
import { RecordTypesService, MAX_TYPES } from '../src/record-types/record-types.service.js';
import { ItemsService } from '../src/record-types/items.service.js';
import { HistoryService } from '../src/history/history.service.js';
import { ActivitiesService } from '../src/activities/activities.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { RecordProductsService } from '../src/record-products/record-products.service.js';
import { RecycleBinService } from '../src/recycle-bin/recycle-bin.service.js';
import { SavedViewsService } from '../src/views/saved-views.service.js';
import { AccessService } from '../src/access/access.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Custom record types (CRM-47), on the real database with row-level security and CRM roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Custom record types', () => {
  let admin: Pool;
  let db: DatabaseService;
  let cf: CustomFieldsService, types: RecordTypesService, items: ItemsService, history: HistoryService, act: ActivitiesService;
  let rp: RecordProductsService, bin: RecycleBinService, views: SavedViewsService, layouts: FormLayoutsService, access: AccessService;
  let tenant: string, other: string, ann: string, mgr: string, emp: string, emp2: string, zed: string;
  let empRole: string, mgrRole: string;
  let pipeline: string, stageA: string, deal: string, contact: string, company: string;
  let contracts: any;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const stage = (t: any, name: string) => t.stages.find((s: any) => s.name === name).id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Types A'), ('Types B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mgr, emp, emp2, zed] = (
      await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Mia'), ($3, 'x', 'Raj'), ($4, 'x', 'Sue'), ($5, 'x', 'Zed') RETURNING id`, ['ann', 'mgr', 'emp', 'emp2', 'zed'].map((n) => `${n}.m47${stamp}@example.com`))
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member'), ($6, $7, 'owner')`, [ann, mgr, emp, emp2, tenant, zed, other]);
    mgrRole = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND system_key = 'sales_manager'`, [tenant])).rows[0].id;
    empRole = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND system_key = 'employee'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, mgrRole, mgr]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    stageA = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).rows[0].id;
    deal = (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, status) VALUES ($1, $2, $3, 'Big deal', $4, 'open') RETURNING id`, [tenant, pipeline, stageA, emp])).rows[0].id;
    company = (await admin.query(`INSERT INTO companies (tenant_id, name, owner_id, state_code) VALUES ($1, 'Acme Pvt Ltd', $2, '27') RETURNING id`, [tenant, emp])).rows[0].id;
    contact = (await admin.query(`INSERT INTO contacts (tenant_id, first_name, last_name, owner_id) VALUES ($1, 'Cora', 'Das', $2) RETURNING id`, [tenant, emp])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    cf = new CustomFieldsService(db);
    types = new RecordTypesService(db);
    items = new ItemsService(db, cf, types);
    history = new HistoryService(db);
    act = new ActivitiesService(db, new NotificationsService(db));
    rp = new RecordProductsService(db);
    bin = new RecycleBinService(db);
    views = new SavedViewsService(db);
    layouts = new FormLayoutsService(db);
    access = new AccessService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4, $5)', [ann, mgr, emp, emp2, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('creates a type with its stages, and starts every role at its deal permissions', async () => {
    contracts = await as(ann, () => types.create(ctx(ann), { name: 'Contracts', icon: 'briefcase', color: 'success', has_products: true, stages: [
      { name: 'Draft', semantic: 'open', color: 'info' }, { name: 'Sent', semantic: 'open' }, { name: 'Signed', semantic: 'won', color: 'success' }, { name: 'Dropped', semantic: 'lost' },
    ] }));
    expect(contracts.stages.map((s: any) => [s.name, s.semantic])).toEqual([['Draft', 'open'], ['Sent', 'open'], ['Signed', 'won'], ['Dropped', 'lost']]);
    expect(contracts.levels.read).toBe('all');
    const perms = await as(ann, () => types.permissions(ctx(ann), contracts.id));
    const role = (key: string) => perms.roles.find((r: any) => r.system_key === key)!.levels;
    expect(role('sales_manager')).toMatchObject({ read: 'all', add: 'all', edit: 'all', delete: 'all', export: 'all' });
    expect(role('employee')).toMatchObject({ read: 'own', add: 'all', edit: 'own', export: 'none' });
    // An employee sees the type (own items), another company does not.
    expect((await as(emp, () => types.list(ctx(emp)))).map((t) => t.name)).toEqual(['Contracts']);
    expect(await as(zed, () => types.list(ctx(zed, other)), other)).toEqual([]);
    await expect(as(zed, () => types.get(ctx(zed, other), contracts.id), other)).rejects.toThrow(/not found/i);
    // Names are unique, the first stage must be one people work in.
    await expect(as(ann, () => types.create(ctx(ann), { name: 'contracts' }))).rejects.toThrow(/already exists/);
    await expect(as(ann, () => types.create(ctx(ann), { name: 'Bad', stages: [{ name: 'Won', semantic: 'won' }] }))).rejects.toThrow(/first stage/);
  });

  it('adds custom fields, a layout and saved views to the type with the existing services', async () => {
    const entity = `type:${contracts.id}`;
    const value = await as(ann, () => cf.create(ctx(ann), { entity, label: 'Contract value', type: 'money' }));
    const signedOn = await as(ann, () => cf.create(ctx(ann), { entity, label: 'Signed on', type: 'date', required_stages: [stage(contracts, 'Signed')] }));
    const kind = await as(ann, () => cf.create(ctx(ann), { entity, label: 'Kind', type: 'list', options: ['Annual', 'One-off'] }));
    expect((await as(ann, () => cf.list(ctx(ann), entity))).fields.map((f: any) => f.label)).toEqual(['Contract value', 'Signed on', 'Kind']);
    // Same label on a lead is fine; a stage of another type is not.
    await as(ann, () => cf.create(ctx(ann), { entity: 'lead', label: 'Kind', type: 'text' }));
    await expect(as(ann, () => cf.create(ctx(ann), { entity, label: 'Odd', type: 'text', required_stages: [stageA] }))).rejects.toThrow(/no longer exists/);
    // Another company's type, or one that does not exist, cannot hold fields.
    await expect(as(zed, () => cf.create(ctx(zed, other), { entity, label: 'Sneaky', type: 'text' }), other)).rejects.toThrow(/does not exist/);
    // Form layout for the type.
    const saved = await as(ann, () => layouts.saveStandard(ctx(ann), { entity, layout: { sections: [{ id: 'main', title: 'Contract', fields: ['title', 'stage', value.code, signedOn.code] }, { id: 'more', title: 'More', fields: ['owner', kind.code] }], hidden: ['visible_to_all'] } }));
    expect(saved.source).toBe('standard');
    expect(saved.fields.keys).toContain('title');
    await expect(as(ann, () => layouts.saveStandard(ctx(ann), { entity, layout: { sections: [{ id: 'a', title: 'A', fields: ['stage'] }], hidden: ['title'] } }))).rejects.toThrow(/name field/);
    // A saved view on the type's list.
    const v = await as(emp, () => views.create(ctx(emp), { entity, name: 'Mine', filters: { owner: emp, [kind.code]: 'x', junk: 'y' }, layout: 'board' }));
    expect(v.filters).toEqual({ owner: emp, [kind.code]: 'x' });
    expect((await as(emp, () => views.list(ctx(emp), entity as `type:${string}`))).length).toBe(1);
    contracts.fields = { value, signedOn, kind };
  });

  it('adds items, and lists them filtered, sorted and paged on the server', async () => {
    const { value, kind } = contracts.fields;
    for (let i = 1; i <= 7; i++) {
      await as(i % 2 ? emp : mgr, () =>
        items.create(ctx(i % 2 ? emp : mgr), contracts.id, { title: `Contract ${i}`, custom: { [value.code]: i * 100000, [kind.code]: kind.options[i % 2].code }, stage_id: i > 5 ? stage(contracts, 'Sent') : undefined })
      );
    }
    let page = await as(mgr, () => items.list(ctx(mgr), contracts.id, { sort: 'title', dir: 'asc', take: '3' }));
    expect(page.total).toBe(7);
    expect(page.items.map((x: any) => x.title)).toEqual(['Contract 1', 'Contract 2', 'Contract 3']);
    page = await as(mgr, () => items.list(ctx(mgr), contracts.id, { sort: 'title', dir: 'asc', take: '3', skip: '6' }));
    expect(page.items.map((x: any) => x.title)).toEqual(['Contract 7']);
    page = await as(mgr, () => items.list(ctx(mgr), contracts.id, { sort: value.code, dir: 'desc', take: '2' }));
    expect(page.items.map((x: any) => x.title)).toEqual(['Contract 7', 'Contract 6']);
    page = await as(mgr, () => items.list(ctx(mgr), contracts.id, { stage: stage(contracts, 'Sent') }));
    expect(page.total).toBe(2);
    page = await as(mgr, () => items.list(ctx(mgr), contracts.id, { [value.code]: '2000..4000', search: 'contract' }));
    expect(page.items.map((x: any) => x.title).sort()).toEqual(['Contract 2', 'Contract 3', 'Contract 4']);
    page = await as(mgr, () => items.list(ctx(mgr), contracts.id, { owner: mgr }));
    expect(page.total).toBe(3);
    // The first stage is the default; the new item belongs to its maker.
    const first = page.items[0];
    expect(first.owner_id).toBe(mgr);
    // Bad filters are refused, not ignored.
    await expect(as(mgr, () => items.list(ctx(mgr), contracts.id, { sort: 'nope' }))).rejects.toThrow(/Cannot sort/);
    await expect(as(mgr, () => items.list(ctx(mgr), contracts.id, { stage: stageA }))).rejects.toThrow(/stages/);
  });

  it('shows each person only what their role reaches: own, shared, all and none; adding can be refused', async () => {
    // Employee: own items only.
    let mine = await as(emp, () => items.list(ctx(emp), contracts.id));
    expect(mine.total).toBe(4);
    expect(mine.items.every((x: any) => x.owner_id === emp && x.can_edit)).toBe(true);
    const mgrItem = (await as(mgr, () => items.list(ctx(mgr), contracts.id, { owner: mgr }))).items[0];
    await expect(as(emp, () => items.get(ctx(emp), mgrItem.id))).rejects.toThrow(/not found/i);
    await expect(as(emp, () => items.update(ctx(emp), mgrItem.id, { title: 'Hijack' }))).rejects.toThrow(/not found/i);
    // Shared: own plus items marked visible to everyone (the default), read only.
    await as(ann, () => types.savePermissions(ctx(ann), contracts.id, { roles: { [empRole]: { read: 'shared' } } }));
    await as(mgr, () => items.update(ctx(mgr), mgrItem.id, { visible_to_all: false }));
    mine = await as(emp, () => items.list(ctx(emp), contracts.id));
    expect(mine.total).toBe(6);
    const shared = mine.items.find((x: any) => x.owner_id === mgr);
    expect(shared.can_edit).toBe(false);
    await expect(as(emp, () => items.update(ctx(emp), shared.id, { title: 'Nope' }))).rejects.toThrow(/role does not let you change/);
    // All: every item, still not the private one's edit.
    await as(ann, () => types.savePermissions(ctx(ann), contracts.id, { roles: { [empRole]: { read: 'all' } } }));
    expect((await as(emp, () => items.list(ctx(emp), contracts.id))).total).toBe(7);
    // None: nothing, and the type leaves their sidebar.
    await as(ann, () => types.savePermissions(ctx(ann), contracts.id, { roles: { [empRole]: { read: 'none' } } }));
    expect(await as(emp, () => types.list(ctx(emp)))).toEqual([]);
    await expect(as(emp, () => items.list(ctx(emp), contracts.id))).rejects.toThrow(/not found/i);
    // Adding refused.
    await as(ann, () => types.savePermissions(ctx(ann), contracts.id, { roles: { [empRole]: { read: 'own', add: 'none' } } }));
    await expect(as(emp, () => items.create(ctx(emp), contracts.id, { title: 'Not allowed' }))).rejects.toThrow(/does not let you add/);
    await expect(as(ann, () => types.savePermissions(ctx(ann), contracts.id, { roles: { [empRole]: { add: 'own' } } }))).rejects.toThrow(/yes or no/);
    await as(ann, () => types.savePermissions(ctx(ann), contracts.id, { roles: { [empRole]: { add: 'all' } } }));
    // A role copied from the Sales manager keeps its levels on the type.
    const after = await as(ann, () => access.create(ctx(ann), { name: 'Copy of managers', copy_from: mgrRole }));
    const copy = after.roles.find((r: any) => r.name === 'Copy of managers')!;
    const perms = await as(ann, () => types.permissions(ctx(ann), contracts.id));
    expect(perms.roles.find((r: any) => r.id === copy.id)!.levels.read).toBe('all');
    // Another company's people see none of it.
    await expect(as(zed, () => items.get(ctx(zed, other), mgrItem.id), other)).rejects.toThrow(/not found/i);
  });

  it('shows and edits the same record-type levels on the Roles page (AccessService), the same way deals do per pipeline', async () => {
    const listed = await as(ann, () => access.list(ctx(ann)));
    expect(listed.record_types.map((t: any) => t.name)).toEqual(['Contracts']);
    const empBefore = listed.roles.find((r: any) => r.id === empRole)!;
    expect(empBefore.type_permissions[contracts.id]).toMatchObject({ read: 'own', add: 'all' });
    await as(ann, () => access.update(ctx(ann), empRole, { type_permissions: { [contracts.id]: { read: 'all' } } }));
    await expect(as(emp2, () => items.list(ctx(emp2), contracts.id))).resolves.toBeDefined();
    // null (or "inherit") removes the override: a record type has no general level to fall back on, so it goes back to "none".
    await as(ann, () => access.update(ctx(ann), empRole, { type_permissions: { [contracts.id]: { read: null } } }));
    const after = (await as(ann, () => access.list(ctx(ann)))).roles.find((r: any) => r.id === empRole)!;
    expect(after.type_permissions[contracts.id]?.read).toBeUndefined();
    await expect(as(emp2, () => items.list(ctx(emp2), contracts.id))).rejects.toThrow(/not found/i);
    await as(ann, () => access.update(ctx(ann), empRole, { type_permissions: { [contracts.id]: { read: 'own', add: 'all' } } }));
    await expect(as(ann, () => access.update(ctx(ann), empRole, { type_permissions: { [contracts.id]: { read: 'sometimes' } } }))).rejects.toThrow(/Unknown level/);
    await expect(as(ann, () => access.update(ctx(ann), empRole, { type_permissions: { '00000000-0000-0000-0000-000000000000': { read: 'all' } } }))).rejects.toThrow(/record types from the list/);
  });

  it('moves items on the board, and asks for fields required at the stage', async () => {
    const { signedOn } = contracts.fields;
    const board = await as(mgr, () => items.board(ctx(mgr), contracts.id));
    expect(board.columns.map((c: any) => [c.stage.name, c.total])).toEqual([['Draft', 5], ['Sent', 2], ['Signed', 0], ['Dropped', 0]]);
    expect(board.columns[0].amount).toBe(0);
    const card = board.columns[1].items[0];
    await expect(as(mgr, () => items.changeStage(ctx(mgr), card.id, stage(contracts, 'Signed')))).rejects.toThrow(/Fill in the Signed on/);
    await as(mgr, () => items.update(ctx(mgr), card.id, { custom: { [signedOn.code]: '2026-12-20' } }));
    const moved = await as(mgr, () => items.changeStage(ctx(mgr), card.id, stage(contracts, 'Signed')));
    expect((moved as any).stage_name).toBe('Signed');
    const after = await as(mgr, () => items.board(ctx(mgr), contracts.id, {}, 1));
    expect(after.columns.map((c: any) => [c.total, c.items.length])).toEqual([[5, 1], [1, 1], [1, 1], [0, 0]]);
    // Bulk move skips the ones missing the field and names them.
    const drafts = (await as(mgr, () => items.list(ctx(mgr), contracts.id, { stage: stage(contracts, 'Draft') }))).items.map((x: any) => x.id);
    const r = await as(mgr, () => items.bulk(ctx(mgr), contracts.id, { ids: drafts.slice(0, 2), action: 'stage', stage_id: stage(contracts, 'Signed') }));
    expect(r.updated).toBe(0);
    expect(r.skipped[0].reason).toMatch(/Signed on/);
    // Bulk hand over: only what the person may change.
    const all = (await as(mgr, () => items.list(ctx(mgr), contracts.id))).items.map((x: any) => x.id);
    const h = await as(emp, () => items.bulk(ctx(emp), contracts.id, { ids: all, action: 'assign', owner_id: emp2 }));
    expect(h.updated).toBe(4);
    expect(h.skipped.length).toBe(3);
  });

  it('links items to deals, contacts and companies, and gives the deal its tab', async () => {
    const it1 = await as(mgr, () => items.create(ctx(mgr), contracts.id, { title: 'Linked contract', links: [{ kind: 'deal', id: deal }, { kind: 'contact', id: contact }] }));
    await as(mgr, () => items.addLink(ctx(mgr), (it1 as any).id, { kind: 'company', id: company }));
    const links = await as(mgr, () => items.listLinks(ctx(mgr), (it1 as any).id));
    expect(links.map((l: any) => [l.kind, l.name]).sort()).toEqual([['company', 'Acme Pvt Ltd'], ['contact', 'Cora Das'], ['deal', 'Big deal']]);
    // The deal's tab: one group per type that can link to deals.
    const tab = await as(mgr, () => items.linkedTo(ctx(mgr), 'deal', deal));
    expect(tab.types.map((g: any) => [g.type.name, g.items.map((i: any) => i.title)])).toEqual([['Contracts', ['Linked contract']]]);
    // Emp owns the deal but not the item, and has "own" on contracts: the tab is there, empty.
    const empTab = await as(emp, () => items.linkedTo(ctx(emp), 'deal', deal));
    expect(empTab.types[0].items).toEqual([]);
    // Another company cannot read the deal's tab.
    await expect(as(zed, () => items.linkedTo(ctx(zed, other), 'deal', deal), other)).rejects.toThrow(/not found/i);
    // A type that does not link to deals refuses one.
    const tickets = await as(ann, () => types.create(ctx(ann), { name: 'Service requests', link_deals: false, linked_type_ids: [contracts.id] }));
    const t1 = await as(ann, () => items.create(ctx(ann), tickets.id, { title: 'Broken pump' }));
    await expect(as(ann, () => items.addLink(ctx(ann), (t1 as any).id, { kind: 'deal', id: deal }))).rejects.toThrow(/cannot be linked to deals/);
    // Item to item: the request names contracts, so a contract shows it too.
    await as(ann, () => items.addLink(ctx(ann), (t1 as any).id, { kind: 'item', id: (it1 as any).id }));
    const fromContract = await as(ann, () => items.linkedTo(ctx(ann), 'item', (it1 as any).id));
    expect(fromContract.types.find((g: any) => g.type.id === tickets.id)!.items.map((i: any) => i.title)).toEqual(['Broken pump']);
    // Removing a link writes it on the timeline, named under the reader's reach.
    const dl = links.find((l: any) => l.kind === 'deal')!;
    await as(mgr, () => items.removeLink(ctx(mgr), (it1 as any).id, dl.id));
    const lines = (await as(mgr, () => history.list(ctx(mgr), 'item', (it1 as any).id))).lines;
    expect(lines.find((l: any) => l.field === 'Link removed')!.old_value).toBe('Deal: Big deal');
    contracts.linked = (it1 as any).id;
  });

  it('keeps product lines with totals as on a quote, and the amount follows them', async () => {
    const id = contracts.linked as string;
    let p = await as(mgr, () => rp.addLine(ctx(mgr), 'items', id, { name: 'Annual support', quantity: 2, unit_price_in_paise: 1000000, discount_percent: 10, tax_rate: 18 }));
    // gross 20,000.00; discount 2,000.00; net 18,000.00; GST 3,240.00; total 21,240.00 (Acme is in Maharashtra, so CGST + SGST unless the seller is elsewhere).
    expect(p.totals.subtotal).toBe(1800000);
    expect(p.totals.total).toBe(2124000);
    expect(p.amount).toBe(2124000);
    expect(p.amount_manual).toBe(false);
    const item = await as(mgr, () => items.get(ctx(mgr), id));
    expect(item.amount_in_paise).toBe(2124000);
    expect(item.products_count).toBe(1);
    // A typed amount wins until "use the products' total".
    await as(mgr, () => items.update(ctx(mgr), id, { amount_in_paise: 5000000 }));
    p = await as(mgr, () => rp.get(ctx(mgr), 'items', id));
    expect([p.amount, p.amount_manual]).toEqual([5000000, true]);
    p = await as(mgr, () => rp.useProductsTotal(ctx(mgr), 'items', id));
    expect([p.amount, p.amount_manual]).toEqual([2124000, false]);
    // Someone who cannot edit the item cannot change its lines; another company cannot see them.
    await expect(as(emp2, () => rp.addLine(ctx(emp2), 'items', id, { name: 'X', quantity: 1, unit_price_in_paise: 1 }))).rejects.toThrow(/not found|cannot/i);
    await expect(as(zed, () => rp.get(ctx(zed, other), 'items', id), other)).rejects.toThrow(/not found/i);
    // A type without products refuses lines.
    const t = (await as(ann, () => types.list(ctx(ann)))).find((x) => x.name === 'Service requests')!;
    const t1 = (await as(ann, () => items.list(ctx(ann), t.id))).items[0];
    await expect(as(ann, () => rp.addLine(ctx(ann), 'items', t1.id, { name: 'X', quantity: 1, unit_price_in_paise: 1 }))).rejects.toThrow(/has no products/);
  });

  it('writes history and keeps activities on items', async () => {
    const id = contracts.linked as string;
    const { kind } = contracts.fields;
    await as(mgr, () => items.update(ctx(mgr), id, { title: 'Linked contract v2', custom: { [kind.code]: kind.options[0].code }, owner_id: emp }));
    const lines = (await as(mgr, () => history.list(ctx(mgr), 'item', id))).lines;
    const kinds = lines.map((l: any) => l.kind);
    expect(kinds).toContain('created');
    expect(lines.find((l: any) => l.field === 'Title')).toMatchObject({ old_value: 'Linked contract', new_value: 'Linked contract v2', user_id: mgr });
    expect(lines.find((l: any) => l.field === 'Kind')).toMatchObject({ new_value: 'Annual' });
    expect(lines.find((l: any) => l.kind === 'owner_change')).toMatchObject({ new_owner: 'Raj' });
    expect(lines.find((l: any) => l.field === 'Amount')).toBeTruthy();
    // A note and an activity, which follows the owner and completes on a stage change.
    await as(emp, () => history.add(ctx(emp), 'item', id, { type: 'call', body: 'Called about renewal' }));
    const a = await as(emp, () => act.create(ctx(emp), { type: 'item', id, kind: 'todo', subject: 'Send draft', auto_complete: true }));
    expect(a.item_id).toBe(id);
    expect((await as(emp, () => act.list(ctx(emp), 'item', id))).activities.length).toBe(1);
    await as(emp, () => items.changeStage(ctx(emp), id, stage(contracts, 'Sent')));
    const done = (await as(emp, () => act.list(ctx(emp), 'item', id))).activities[0];
    expect(done.completed_at).not.toBeNull();
    const after = (await as(emp, () => history.list(ctx(emp), 'item', id))).lines;
    expect(after.find((l: any) => l.kind === 'status_change')).toMatchObject({ old_value: 'Draft', new_value: 'Sent' });
    expect(after.some((l: any) => /Completed automatically/.test(l.body ?? ''))).toBe(true);
    // Someone who cannot see the item cannot read its timeline or activities.
    await expect(as(emp2, () => history.list(ctx(emp2), 'item', id))).rejects.toThrow(/not found/i);
    await expect(as(emp2, () => act.list(ctx(emp2), 'item', id))).rejects.toThrow(/not found/i);
  });

  it('moves items to the recycle bin and back, with their links and lines', async () => {
    const id = contracts.linked as string;
    // The timeline is newest first. A database clock can step back a little, so what came before is moved well into the past.
    const older = () => admin.query(`UPDATE crm_history SET created_at = created_at - interval '1 hour' WHERE item_id = $1`, [id]);
    await older();
    // Raj (an Employee) may delete his own: Employees delete their own deals.
    await as(emp, () => items.remove(ctx(emp), id));
    await older();
    await expect(as(emp, () => items.get(ctx(emp), id))).rejects.toThrow(/not found/i);
    expect((await as(mgr, () => items.linkedTo(ctx(mgr), 'contact', contact))).types[0].items).toEqual([]);
    const binned = await as(emp, () => bin.list(ctx(emp), false, { type: 'item' }));
    expect(binned.items.map((b) => [b.name, b.detail])).toEqual([['Linked contract v2', 'Contracts']]);
    await as(emp, () => bin.restore(ctx(emp), false, [{ type: 'item', id }]));
    const back = await as(emp, () => items.get(ctx(emp), id));
    expect(back.links.length).toBe(2);
    expect(back.products_count).toBe(1);
    const lines = (await as(emp, () => history.list(ctx(emp), 'item', id))).lines.map((l: any) => l.kind);
    expect(lines.slice(0, 2)).toEqual(['restored', 'deleted']);
    // Someone without the delete level on the item is refused.
    await as(ann, () => types.savePermissions(ctx(ann), contracts.id, { roles: { [empRole]: { delete: 'none' } } }));
    await expect(as(emp, () => items.remove(ctx(emp), id))).rejects.toThrow(/does not let you delete/);
    await as(ann, () => types.savePermissions(ctx(ann), contracts.id, { roles: { [empRole]: { delete: 'own' } } }));
  });

  it('exports with the export right only, with the fields the person may see', async () => {
    await expect(as(emp, () => items.exportFile(ctx(emp), contracts.id, {}))).rejects.toThrow(/permission to export/);
    const f = await as(mgr, () => items.exportFile(ctx(mgr), contracts.id, { stage: stage(contracts, 'Draft') }));
    const lines = f.csv!.trim().split('\r\n');
    expect(f.csv!.charCodeAt(0)).toBe(0xfeff);
    expect(lines[0]).toBe('Title,Stage,Owner,Amount (₹),Created,Changed,Added by,Changed by,Contract value,Signed on,Kind');
    expect(f.rows).toBe(f.matching);
    expect(lines.length - 1).toBe(f.rows);
    expect(lines.slice(1).every((l) => l.includes(',Draft,'))).toBe(true);
    expect(f.filename).toMatch(/^contracts-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('changes stages (moving items off a removed one) and refuses deleting a type that still holds items', async () => {
    const cur = await as(ann, () => types.get(ctx(ann), contracts.id, true));
    const sent = stage(cur, 'Sent');
    const keep = cur.stages.filter((s: any) => s.id !== sent).map((s: any) => ({ id: s.id, name: s.name, color: s.color, semantic: s.semantic }));
    await expect(as(ann, () => types.saveStages(ctx(ann), contracts.id, { stages: keep }))).rejects.toThrow(/Choose a stage to move/);
    const next = await as(ann, () => types.saveStages(ctx(ann), contracts.id, { stages: [...keep, { name: 'On hold', semantic: 'open' }], moves: { [sent]: stage(cur, 'Draft') } }));
    expect(next.stages.map((s: any) => s.name)).toEqual(['Draft', 'Signed', 'Dropped', 'On hold']);
    expect((await as(mgr, () => items.list(ctx(mgr), contracts.id, { stage: stage(next, 'Draft') }))).total).toBeGreaterThan(5);
    await expect(as(ann, () => types.remove(ctx(ann), contracts.id))).rejects.toThrow(/still has/);
  });

  it('a second type works with no code change, and the limit is enforced', async () => {
    const t = (await as(ann, () => types.list(ctx(ann)))).find((x) => x.name === 'Service requests')!;
    expect(t.stages.map((s) => s.name)).toEqual(['New', 'In progress', 'Done', 'Cancelled']);
    const f = await as(ann, () => cf.create(ctx(ann), { entity: `type:${t.id}`, label: 'Priority', type: 'list', options: ['High', 'Low'], required_stages: ['*'] }));
    await expect(as(emp, () => items.create(ctx(emp), t.id, { title: 'Leaking tap' }))).rejects.toThrow(/Fill in the Priority/);
    await as(emp, () => items.create(ctx(emp), t.id, { title: 'Leaking tap', custom: { [f.code]: f.options[0].code } }));
    expect((await as(emp, () => items.board(ctx(emp), t.id))).columns[0].items.map((i: any) => i.title)).toEqual(['Leaking tap']);
    // The two types keep their items apart.
    expect((await as(emp, () => items.list(ctx(emp), contracts.id, { search: 'Leaking' }))).total).toBe(0);
    // Up to the limit, then 402.
    const have = (await as(ann, () => types.list(ctx(ann), true))).length;
    for (let i = have; i < MAX_TYPES; i++) await as(ann, () => types.create(ctx(ann), { name: `Type ${i}` }));
    await expect(as(ann, () => types.create(ctx(ann), { name: 'One too many' }))).rejects.toMatchObject({ status: 402 });
    // An empty type can be deleted, with its fields.
    const spare = (await as(ann, () => types.list(ctx(ann), true))).find((x) => x.name === `Type ${MAX_TYPES - 1}`)!;
    await as(ann, () => cf.create(ctx(ann), { entity: `type:${spare.id}`, label: 'Gone soon', type: 'text' }));
    await as(ann, () => types.remove(ctx(ann), spare.id));
    expect((await admin.query(`SELECT count(*)::int AS n FROM custom_fields WHERE entity = $1`, [`type:${spare.id}`])).rows[0].n).toBe(0);
  });

  it('works for automation with nobody behind it, as a timer calls it (no person, outside a request)', async () => {
    const sys = { tenantId: tenant };
    const { signedOn } = contracts.fields;
    const it = (await items.create(sys, contracts.id, { title: 'Made by a rule' })) as any;
    expect(it.owner_id).toBeNull();
    expect(it.stage_name).toBe('Draft');
    await expect(items.changeStage(sys, it.id, stage(contracts, 'Signed'))).rejects.toThrow(/Fill in the Signed on/);
    await items.updateFields(sys, it.id, { custom: { [signedOn.code]: '2026-12-21' } });
    expect(((await items.changeStage(sys, it.id, stage(contracts, 'Signed'))) as any).stage_name).toBe('Signed');
    expect(((await items.changeOwner(sys, it.id, emp2)) as any).owner_id).toBe(emp2);
    const lines = (await as(ann, () => history.list(ctx(ann), 'item', it.id))).lines;
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((l: any) => l.user_id === null)).toBe(true);
    await items.remove(sys, it.id);
    await expect(items.get(sys, it.id)).rejects.toThrow(/not found/i);
    // Another company's context reaches none of it.
    await expect(items.get({ tenantId: other }, contracts.linked)).rejects.toThrow(/not found/i);
  });
});
