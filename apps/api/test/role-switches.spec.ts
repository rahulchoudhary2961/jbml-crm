import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { ExportsService } from '../src/exports/exports.service.js';
import { ReportsService } from '../src/reports/reports.service.js';
import { RecordTypesService } from '../src/record-types/record-types.service.js';
import { ItemsService } from '../src/record-types/items.service.js';
import { RecordProductsService } from '../src/record-products/record-products.service.js';
import { FormLayoutsService } from '../src/form-layouts/form-layouts.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { AutomationService } from '../src/automation/automation.service.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { AccessService } from '../src/access/access.service.js';
import { canEditSql, canMoveSql, crmLevel, hasRight, withCompanyWide } from '../src/common/access.js';
import { guardMessage } from '../src/common/pg-exception.filter.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * The role switches of ADM-05 (migrations 137 and 138) on the real database, as people with ordinary roles: moving to another stage,
 * editing as observer, own form layout, managing automation per kind of record, and levels that differ at single stages.
 * Raj holds one role the tests change; Tia holds that role and a second one; Sue has no role, so she has the default one.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Role switches (ADM-05)', () => {
  let admin: Pool, db: DatabaseService;
  let leads: LeadsService, deals: DealsService, invoices: InvoicesService, items: ItemsService, types: RecordTypesService, access: AccessService;
  let automation: AutomationService, layouts: FormLayoutsService, exportsSvc: ExportsService, reports: ReportsService, products: RecordProductsService, conversion: LeadConversionService;
  let tenant: string, other: string, ann: string, raj: string, tia: string, sue: string, zed: string;
  let main: string, second: string, employee: string;
  let sales: string, partners: string, dNew: string, dMid: string, dLast: string, pNew: string;
  let type: any, type2: any, docs: Record<string, string>;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];
  /** Saves a role the way the settings page does. */
  const set = (roleId: string, body: Record<string, unknown>) => as(ann, () => access.update(ctx(ann), roleId, body));
  const levels = (read: string, edit: string, del = 'none', more: Record<string, unknown> = {}) => ({ read, add: 'all', edit, delete: del, export: 'all', import: 'none', ...more });
  const everyKind = (l: Record<string, unknown>) => Object.fromEntries(['lead', 'deal', 'contact', 'company', 'quote', 'invoice'].map((e) => [e, l]));
  /** The guard's own words, which the API passes on with a 403. */
  const refusal = async (p: Promise<unknown>) => {
    const e = await p.then(() => null, (x) => x);
    expect(e, 'it was let through').not.toBeNull();
    return guardMessage(e) ?? `NOT A GUARD MESSAGE: ${e.message}`;
  };

  const lead = async (name: string, owner: string | null = raj, status = 'new', visible = true) =>
    (await one(`INSERT INTO leads (tenant_id, name, owner_id, status, visible_to_all) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [tenant, name, owner, status, visible])).id as string;
  const deal = async (name: string, owner: string = raj, stage = dNew, status = 'open', visible = true, pipeline = sales) =>
    (await one(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, status, visible_to_all, value) VALUES ($1, $2, $3, $4, $5, $6, $7, 100000) RETURNING id`, [tenant, pipeline, stage, name, owner, status, visible])).id as string;
  let n = 0;
  const doc = async (kind: 'quote' | 'invoice', code: string, owner: string = raj, visible = true) => {
    n++;
    return (await one(
      `INSERT INTO invoices (tenant_id, invoice_type, invoice_number, financial_year, stage_id, status, owner_id, visible_to_all)
       SELECT $1, $2, 'T-' || $3::text, '26-27', s.id, s.code, $4, $5 FROM document_stages s WHERE s.id = $6 RETURNING id`,
      [tenant, kind, n, owner, visible, docs[`${kind}:${code}`]]
    )).id as string;
  };
  const item = async (title: string, owner: string = raj, stage = 0, visible = true, t = type) =>
    (await one(`INSERT INTO crm_items (tenant_id, record_type_id, stage_id, title, owner_id, visible_to_all) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [tenant, t.id, t.stages[stage].id, title, owner, visible])).id as string;
  const stageOf = async (table: string, id: string) => {
    const r = await one(`SELECT * FROM ${table} WHERE id = $1`, [id]);
    return table === 'leads' ? r.status : table === 'deals' && r.status !== 'open' ? r.status : r.stage_id;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name, plan) VALUES ('Switches A', 'standard'), ('Switches B', 'standard') RETURNING id`)).map((r) => r.id);
    [ann, raj, tia, sue, zed] = (await q(`INSERT INTO users (email, password_hash, full_name) SELECT x || '.sw' || $1 || '@example.com', 'x', initcap(x) FROM unnest(ARRAY['ann','raj','tia','sue','zed']) x RETURNING id`, [String(stamp)])).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $6, 'owner'), ($2, $6, 'member'), ($3, $6, 'member'), ($4, $6, 'member'), ($5, $7, 'member')`, [ann, raj, tia, sue, zed, tenant, other]);
    [main, second] = (await q(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Main'), ($1, 'Second') RETURNING id`, [tenant])).map((r) => r.id);
    employee = (await one(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND system_key = 'employee'`, [tenant])).id;
    await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $4), ($1, $2, $5), ($1, $3, $5)`, [tenant, main, second, raj, tia]);
    [sales, partners] = (await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true), ($1, 'Partners', false) RETURNING id`, [tenant])).map((r) => r.id);
    [dNew, dMid, dLast] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Offer', 2, 40, '[]'), ($1, 'Closing', 3, 80, '[]') RETURNING id`, [sales])).map((r) => r.id);
    pNew = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [partners])).id;
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db), notify = { notify: vi.fn() } as any;
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, notify, new LeadStagesService(db), cf);
    deals = new DealsService(db, notify, cf);
    invoices = new InvoicesService(db, cf);
    types = new RecordTypesService(db);
    items = new ItemsService(db, cf, types);
    access = new AccessService(db);
    automation = new AutomationService(db, new AutomationEngine(db, new PgJobQueue(db)));
    layouts = new FormLayoutsService(db);
    products = new RecordProductsService(db);
    reports = new ReportsService(db);
    conversion = new LeadConversionService(db, notify, cf);
    exportsSvc = new ExportsService(db, cf, leads, deals, new ContactsService(db, cf), new CompaniesService(db, cf), invoices);
    const stages = [{ name: 'Draft', semantic: 'open' }, { name: 'Signed', semantic: 'won' }];
    type = await as(ann, () => types.create(ctx(ann), { name: 'Contracts', stages }));
    type2 = await as(ann, () => types.create(ctx(ann), { name: 'Visits', stages }));
    docs = Object.fromEntries((await q(`SELECT kind || ':' || code AS k, id FROM document_stages WHERE tenant_id = $1 AND code IS NOT NULL`, [tenant])).map((r) => [r.k, r.id]));
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ann, raj, tia, sue, zed]]);
    await admin.end();
    await db.onModuleDestroy();
  });
  beforeEach(async () => {
    for (const t of ['crm_role_permissions', 'crm_role_pipeline_permissions', 'crm_role_type_permissions', 'crm_role_stage_permissions']) await q(`DELETE FROM ${t} WHERE role_id IN ($1, $2)`, [main, second]);
    await q(`DELETE FROM crm_role_stage_permissions WHERE tenant_id = $1`, [tenant]);
    await q(`DELETE FROM crm_role_permissions WHERE tenant_id = $1 AND action IN ('move', 'automation', 'observer')`, [tenant]);
    // The rights about prices (210) are not what these tests are about: as on every role that was there before them.
    await q(`UPDATE crm_roles SET rights = '{"catalog_view": true, "catalog_crm_price": true, "catalog_discount": true}' WHERE id IN ($1, $2)`, [main, second]);
    for (const t of ['leads', 'deals', 'invoices', 'crm_items', 'automation_rules', 'form_layouts']) await q(`DELETE FROM ${t} WHERE tenant_id = $1`, [tenant]);
    await set(main, { permissions: everyKind(levels('all', 'all', 'all')), type_permissions: { [type.id]: levels('all', 'all', 'all'), [type2.id]: levels('all', 'all', 'all') } });
  });

  describe('move to stage', () => {
    it('follows "edit" while nobody has set it, for a role’s people, two roles, the default role and the owner', async () => {
      const l = await lead('A'), d = await deal('A'), i = await item('A'), quote = await doc('quote', 'draft');
      await as(raj, () => leads.updateLead(tenant, l, { status: 'contacted' }, raj));
      await as(raj, () => deals.updateDeal(ctx(raj), d, { stage_id: dMid }));
      await as(raj, () => items.changeStage(ctx(raj), i, type.stages[1].id));
      await as(raj, () => invoices.moveToStage(ctx(raj), quote, docs['quote:sent']));
      expect([await stageOf('leads', l), await stageOf('deals', d), await stageOf('crm_items', i), await stageOf('invoices', quote)]).toEqual(['contacted', dMid, type.stages[1].id, docs['quote:sent']]);
      // Sue has the default role: it edits her own records, so it moves them.
      const s = await lead('Sue', sue);
      await as(sue, () => leads.updateLead(tenant, s, { status: 'contacted' }, sue));
      expect((await as(raj, () => access.me(ctx(raj)))).levels.lead.move).toBe('all');
      expect((await as(sue, () => access.me(ctx(sue)))).levels.lead.move).toBe('own');
    });

    it('refuses every way of moving when the role may not, says why, and still saves the other fields', async () => {
      await set(main, { permissions: Object.fromEntries(['lead', 'deal', 'quote', 'invoice'].map((e) => [e, { move: 'none' }])), type_permissions: { [type.id]: { move: 'none' } } });
      const l = await lead('Lead one'), d = await deal('Deal one'), i = await item('Item one'), quote = await doc('quote', 'draft'), inv = await doc('invoice', 'draft');
      // The record form, inline edit and the board all come here.
      expect(await refusal(as(raj, () => leads.updateLead(tenant, l, { status: 'contacted' }, raj)))).toBe('Your role does not let you move “Lead one” out of “New”. Ask an admin if you need to.');
      expect(await refusal(as(raj, () => leads.bulk(tenant, { ids: [l], action: 'status', status: 'contacted' }, raj)))).toMatch(/does not let you move “Lead one”/);
      expect(await refusal(as(raj, () => conversion.convertLead(ctx(raj), l, { skip_duplicate_check: true } as any)))).toMatch(/does not let you move “Lead one”/);
      expect(await refusal(as(raj, () => deals.updateDeal(ctx(raj), d, { stage_id: dMid })))).toMatch(/move “Deal one” out of “New”/);
      expect(await refusal(as(raj, () => deals.updateDeal(ctx(raj), d, { status: 'won' })))).toMatch(/move “Deal one”/);
      expect(await refusal(as(raj, () => deals.bulk(ctx(raj), { ids: [d], action: 'stage', stage_id: dMid })))).toMatch(/move “Deal one”/);
      expect(await refusal(as(raj, () => deals.bulk(ctx(raj), { ids: [d], action: 'status', status: 'lost' })))).toMatch(/move “Deal one”/);
      expect(await refusal(as(raj, () => items.changeStage(ctx(raj), i, type.stages[1].id)))).toMatch(/move “Item one” out of “Draft”/);
      const bulk = await as(raj, () => items.bulk(ctx(raj), type.id, { ids: [i], action: 'stage', stage_id: type.stages[1].id }));
      expect(bulk).toMatchObject({ updated: 0, skipped: [{ id: i, reason: expect.stringMatching(/does not let you move/) }] });
      expect(await refusal(as(raj, () => invoices.moveToStage(ctx(raj), quote, docs['quote:sent'])))).toMatch(/does not let you move/);
      expect(await refusal(as(raj, () => invoices.updateInvoiceStatus(tenant, inv, 'sent', raj)))).toMatch(/does not let you move/);
      expect(await refusal(as(raj, () => invoices.removeInvoice(tenant, inv, raj)))).toMatch(/does not let you move/);
      // Straight at the table, as any other code would.
      expect(await refusal(db.query(`UPDATE leads SET status = 'contacted' WHERE id = $1`, [l], ctx(raj)))).toMatch(/does not let you move/);
      expect([await stageOf('leads', l), await stageOf('deals', d), await stageOf('crm_items', i), await stageOf('invoices', quote), await stageOf('invoices', inv)]).toEqual(['new', dNew, type.stages[0].id, docs['quote:draft'], docs['invoice:draft']]);
      // Everything else can still be changed, also together with the stage it is already in.
      expect((await as(raj, () => leads.updateLead(tenant, l, { notes: 'called', status: 'new' }, raj)))?.notes).toBe('called');
      expect((await as(raj, () => deals.updateDeal(ctx(raj), d, { description: 'big', stage_id: dNew })))?.description).toBe('big');
      expect((await as(raj, () => items.update(ctx(raj), i, { title: 'Item two' }))).title).toBe('Item two');
      // The owner of the company, and work of the system, are not held back.
      await as(ann, () => leads.updateLead(tenant, l, { status: 'contacted' }, ann));
      await db.query(`UPDATE leads SET status = 'qualified' WHERE id = $1`, [l], { tenantId: tenant, system: true });
      expect(await stageOf('leads', l)).toBe('qualified');
      // Another record type keeps its own answer.
      const v = await item('Visit', raj, 0, true, type2);
      await as(raj, () => items.changeStage(ctx(raj), v, type2.stages[1].id));
    });

    it.each([['own', [true, false, false]], ['shared', [true, true, false]], ['all', [true, true, true]], ['none', [false, false, false]]] as const)('at "%s" reaches exactly those records', async (level, expected) => {
      await set(main, { permissions: { lead: { move: level }, deal: { move: level }, quote: { move: level } }, type_permissions: { [type.id]: { move: level } } });
      const tried = async (make: (owner: string, visible: boolean) => Promise<string>, go: (id: string) => Promise<unknown>) => {
        const out: boolean[] = [];
        for (const [owner, visible] of [[raj, false], [sue, true], [sue, false]] as const) {
          const id = await make(owner, visible);
          out.push(await go(id).then(() => true, (e) => { expect(guardMessage(e)).toMatch(/does not let you move/); return false; }));
        }
        return out;
      };
      expect(await tried((o, v) => lead('L', o, 'new', v), (id) => as(raj, () => leads.updateLead(tenant, id, { status: 'contacted' }, raj)))).toEqual(expected);
      expect(await tried((o, v) => deal('D', o, dNew, 'open', v), (id) => as(raj, () => deals.updateDeal(ctx(raj), id, { stage_id: dMid })))).toEqual(expected);
      expect(await tried((o, v) => doc('quote', 'draft', o, v), (id) => as(raj, () => invoices.moveToStage(ctx(raj), id, docs['quote:sent'])))).toEqual(expected);
      expect(await tried((o, v) => item('I', o, 0, v), (id) => as(raj, () => items.changeStage(ctx(raj), id, type.stages[1].id)))).toEqual(expected);
    });

    it('adds up over two roles, differs per pipeline, and is taken off again with "as edit"', async () => {
      await set(main, { permissions: { lead: { move: 'none' }, deal: { move: 'none' } }, pipeline_permissions: { [partners]: { move: 'all' } } });
      await set(second, { permissions: { lead: { edit: 'own', move: 'own' } } });
      const mine = await lead('Tia', tia), hers = await lead('Sue', sue);
      await as(tia, () => leads.updateLead(tenant, mine, { status: 'contacted' }, tia));
      expect(await refusal(as(tia, () => leads.updateLead(tenant, hers, { status: 'contacted' }, tia)))).toMatch(/does not let/);
      const here = await deal('Sales'), there = await deal('Partner', raj, pNew, 'open', true, partners);
      expect(await refusal(as(raj, () => deals.updateDeal(ctx(raj), here, { status: 'won' })))).toMatch(/does not let/);
      await as(raj, () => deals.updateDeal(ctx(raj), there, { status: 'won' }));
      expect(await stageOf('deals', there)).toBe('won');
      const r = await set(main, { permissions: { deal: { move: null } } });
      expect(r.roles.find((x) => x.id === main)!.switches.deal.move).toBeNull();
      await as(raj, () => deals.updateDeal(ctx(raj), here, { status: 'won' }));
      // The default role can be held back too.
      await set(employee, { permissions: { lead: { move: 'none' } } });
      expect(await refusal(as(sue, () => leads.updateLead(tenant, hers, { status: 'contacted' }, sue)))).toMatch(/does not let/);
    });

    it('lets payments, an accepted quote’s invoice and automation through, which are not the person’s choice of a stage', async () => {
      await set(main, { permissions: { lead: { move: 'none' }, quote: { move: 'none' }, invoice: { move: 'none' } } });
      const inv = await as(raj, () => invoices.createInvoice(tenant, { invoice_type: 'invoice' } as any, raj));
      await as(raj, () => invoices.addLineItem(tenant, inv.id, { description: 'Work', quantity: 1, unit_price_in_paise: 10000, gst_rate: 0 } as any));
      await as(ann, () => invoices.updateInvoiceStatus(tenant, inv.id, 'sent', ann));
      const total = Number((await one('SELECT total_in_paise AS t FROM invoices WHERE id = $1', [inv.id])).t);
      await as(raj, () => invoices.recordPayment(tenant, inv.id, { amount_in_paise: total, payment_method: 'cash' }));
      expect(await stageOf('invoices', inv.id)).toBe(docs['invoice:paid']);
      const quote = await as(raj, () => invoices.createInvoice(tenant, { invoice_type: 'quote' } as any, raj));
      await as(raj, () => invoices.addLineItem(tenant, quote.id, { description: 'Work', quantity: 1, unit_price_in_paise: 10000, gst_rate: 0 } as any));
      await as(ann, () => invoices.updateInvoiceStatus(tenant, quote.id, 'sent', ann));
      await as(raj, () => invoices.convertQuote(tenant, quote.id, raj));
      expect(await stageOf('invoices', quote.id)).toBe(docs['quote:accepted']);
      // A rule moves the lead as Raj, although Raj may not.
      const l = await lead('Ruled');
      await db.transaction(async (c) => {
        await c.query(`SELECT set_config('app.chain', $1, true)`, [l]);
        await c.query(`UPDATE leads SET status = 'contacted' WHERE id = $1`, [l]);
      }, ctx(raj));
      expect(await stageOf('leads', l)).toBe('contacted');
    });
  });

  describe('edit as observer', () => {
    const observe = (l: string, u: string) => q(`INSERT INTO lead_observers (tenant_id, lead_id, user_id) VALUES ($1, $2, $3)`, [tenant, l, u]);
    it('lets an observer see the lead, and change it only while the switch is on', async () => {
      await set(main, { permissions: { lead: levels('own', 'own', 'own') } });
      const watched = await lead('Watched', sue, 'new', false), notMine = await lead('Hidden', sue, 'new', false);
      await observe(watched, raj);
      const seen = async (u = raj) => (await as(u, () => leads.list(ctx(u), {}, { take: 50 }))).leads.map((l: any) => [l.name, l.can_edit]);
      expect(await seen()).toEqual([['Watched', false]]);
      await expect(as(raj, () => leads.updateLead(tenant, watched, { notes: 'x' }, raj))).rejects.toThrow(/does not let you change it/);
      await set(main, { permissions: { lead: { observer: 'all' } } });
      expect(await seen()).toEqual([['Watched', true]]);
      expect((await as(raj, () => leads.updateLead(tenant, watched, { notes: 'from Raj' }, raj)))?.notes).toBe('from Raj');
      await expect(as(raj, () => leads.updateLead(tenant, notMine, { notes: 'x' }, raj))).rejects.toThrow(/not found/);
      // Product lines are part of the lead. Moving and deleting still follow their own levels.
      await as(raj, () => products.addLine(ctx(raj), 'leads', watched, { name: 'Item', quantity: 1, unit_price_in_paise: 5000, tax_rate: 0 }));
      expect(await refusal(as(raj, () => leads.updateLead(tenant, watched, { status: 'contacted' }, raj)))).toMatch(/does not let you move/);
      await expect(as(raj, () => leads.deleteLead(tenant, watched, raj))).rejects.toThrow(/permission to delete/);
      // Also for a role that otherwise reaches no lead at all; not for somebody whose roles do not have it, and not in another company.
      await set(main, { permissions: { lead: levels('none', 'none') } });
      expect(await seen()).toEqual([['Watched', true]]);
      await observe(watched, sue);
      await observe(watched, zed);
      expect((await as(zed, () => db.query('SELECT id FROM leads', [], ctx(zed, other)), other)).rows).toEqual([]);
      await set(main, { permissions: { lead: { observer: 'none' } } });
      expect(await seen().catch(() => [])).toEqual([]);
    });

    it('does not let a person who can only look make themselves an observer to change the lead', async () => {
      await set(main, { permissions: { lead: levels('all', 'own') } });
      const l = await lead('Sue’s', sue), mine = await lead('Mine');
      // Observing opens the record, so this holds whether or not a role has the switch (182).
      expect(await refusal(as(raj, () => leads.setObservers(ctx(raj), l, [raj])))).toMatch(/cannot choose who observes it/);
      await set(main, { permissions: { lead: { observer: 'all' } } });
      expect(await refusal(as(raj, () => leads.setObservers(ctx(raj), l, [raj])))).toMatch(/cannot choose who observes it/);
      expect(await as(raj, () => leads.bulk(tenant, { ids: [l], action: 'observers', user_ids: [raj] }, raj))).toEqual({ updated: 0 });
      expect(await refusal(as(raj, () => db.query(`INSERT INTO lead_observers (tenant_id, lead_id, user_id) VALUES ($1, $2, $3)`, [tenant, l, raj], ctx(raj))))).toMatch(/cannot choose who observes it/);
      await expect(as(raj, () => leads.updateLead(tenant, l, { notes: 'x' }, raj))).rejects.toThrow(/does not let you change it/);
      expect(await as(raj, () => leads.setObservers(ctx(raj), mine, [sue]))).toHaveLength(1);
      expect(await as(ann, () => leads.setObservers(ctx(ann), l, [raj]))).toHaveLength(1);
      expect(await as(raj, () => leads.setObservers(ctx(raj), l, [raj, tia]))).toHaveLength(2);
    });
  });

  describe('own form layout', () => {
    const layout = { sections: [{ title: 'Mine', fields: ['first_name', 'phones', 'emails'] }], hidden: [] };
    it('is on until an admin takes it away; then the person has the company’s layout, and theirs comes back with the right', async () => {
      expect(await hasRight(db, ctx(raj), 'own_layout')).toBe(true);
      expect(await hasRight(db, ctx(sue), 'own_layout')).toBe(true);
      await as(raj, () => layouts.savePersonal(ctx(raj), { entity: 'lead', layout }));
      expect((await as(raj, () => layouts.get(ctx(raj), 'lead'))).source).toBe('personal');
      await set(main, { rights: { own_layout: false } });
      expect(await hasRight(db, ctx(raj), 'own_layout')).toBe(false);
      expect((await as(raj, () => access.me(ctx(raj)))).rights.own_layout).toBe(false);
      expect((await as(raj, () => layouts.get(ctx(raj), 'lead'))).source).toBe('default');
      await expect(as(raj, () => layouts.savePersonal(ctx(raj), { entity: 'lead', layout }))).rejects.toThrow();
      // The company's own layout is still there for them, a second role without the "no" gives the right back, and the owner always has it.
      await as(ann, () => layouts.saveStandard(ctx(ann), { entity: 'lead', layout }));
      expect((await as(raj, () => layouts.get(ctx(raj), 'lead'))).source).toBe('standard');
      expect(await hasRight(db, ctx(tia), 'own_layout')).toBe(true);
      expect(await hasRight(db, ctx(ann), 'own_layout')).toBe(true);
      // An old caller that does not name it leaves it as it is.
      await set(main, { rights: { pipelines: true } });
      expect(await hasRight(db, ctx(raj), 'own_layout')).toBe(false);
      await set(main, { rights: { own_layout: true } });
      expect((await as(raj, () => layouts.get(ctx(raj), 'lead'))).source).toBe('personal');
    });
  });

  describe('manage automation per kind of record', () => {
    const rule = (stage: string) => ({ stage, kind: 'rule', type: 'comment', name: 'Say hello', settings: { text: 'Hello' }, timing: { kind: 'now' }, conditions: [] });
    const save = (u: string, entity: string, stage: string, group?: string) => as(u, () => automation.save(ctx(u), { entity, pipeline_id: group, items: [rule(stage)] }));
    it('starts from the role’s general right, then differs per kind and per record type', async () => {
      await expect(save(raj, 'lead', 'new')).rejects.toThrow(/permission/);
      await set(main, { rights: { automation: true } });
      await save(raj, 'lead', 'new');
      await save(raj, 'deal', dNew, sales);
      await save(raj, 'item', type.stages[0].id, type.id);
      // Not for leads, and not for one record type.
      await set(main, { permissions: { lead: { automation: 'none' } }, type_permissions: { [type2.id]: { automation: 'none' } } });
      await expect(save(raj, 'lead', 'new')).rejects.toThrow(/permission/);
      await expect(save(raj, 'item', type2.stages[0].id, type2.id)).rejects.toThrow(/permission/);
      await save(raj, 'deal', dNew, sales);
      expect((await as(raj, () => automation.board(ctx(raj), 'lead'))).can_edit).toBe(false);
      expect((await as(raj, () => automation.board(ctx(raj), 'deal', sales))).can_edit).toBe(true);
      // The database refuses too, whatever the code asks.
      expect((await db.query(`DELETE FROM automation_rules WHERE entity = 'lead'`, [], ctx(raj))).rowCount).toBe(0);
      await expect(db.query(`INSERT INTO workflow_definitions (tenant_id, entity, name, start_mode, steps) VALUES ($1, 'lead', 'x', 'manual', '[]')`, [tenant], ctx(raj))).rejects.toThrow(/row-level security/);
      // Moving rules needs both ends.
      const rules = await q(`SELECT id, entity FROM automation_rules WHERE tenant_id = $1`, [tenant]);
      const of = (e: string) => rules.filter((r) => r.entity === e).map((r) => r.id);
      await expect(as(raj, () => automation.transfer(ctx(raj), { entity: 'item', ids: of('item'), mode: 'move', to_pipeline_id: type2.id, to_stage: type2.stages[0].id }))).rejects.toThrow(/permission/);
      await expect(as(raj, () => automation.undoTransfer(ctx(raj), { undo: { mode: 'copy', created: of('lead') } }))).rejects.toThrow(/permission/);
      expect(await q(`SELECT 1 FROM automation_rules WHERE tenant_id = $1 AND entity = 'lead'`, [tenant])).toHaveLength(1);
    });

    it('can be given for one kind only, adds up, and the general right still answers "for any kind"', async () => {
      await set(second, { permissions: { quote: { automation: 'all' } } });
      await save(tia, 'quote', docs['quote:draft']);
      await expect(save(tia, 'invoice', docs['invoice:draft'])).rejects.toThrow(/permission/);
      await expect(save(raj, 'quote', docs['quote:draft'])).rejects.toThrow(/permission/);
      await expect(save(sue, 'quote', docs['quote:draft'])).rejects.toThrow(/permission/);
      expect(await hasRight(db, ctx(tia), 'automation')).toBe(true);
      expect(await hasRight(db, ctx(raj), 'automation')).toBe(false);
      await save(ann, 'invoice', docs['invoice:draft']);
      // Changing the general right is meant for every kind.
      await set(second, { rights: { automation: true } });
      await set(second, { rights: { automation: false } });
      await expect(save(tia, 'quote', docs['quote:draft'])).rejects.toThrow(/permission/);
    });
  });

  describe('permissions per stage', () => {
    const names = async (u: string) => (await as(u, () => leads.list(ctx(u), {}, { take: 50 }))).leads.map((l: any) => l.name).sort();
    it('hides, opens and locks leads by the stage they are in, in every list, count, export, report and bulk action', async () => {
      await set(main, { stage_permissions: { lead: { qualified: { read: 'own' }, contacted: { edit: 'none', delete: 'none' } } } });
      const [a, b, c] = [await lead('New', sue), await lead('Contacted', sue, 'contacted'), await lead('Qualified', sue, 'qualified')];
      await lead('Qualified mine', raj, 'qualified');
      expect(await names(raj)).toEqual(['Contacted', 'New', 'Qualified mine']);
      expect(await names(ann)).toHaveLength(4);
      const page = await as(raj, () => leads.list(ctx(raj), {}, { take: 50 }));
      expect(page.total).toBe(3);
      expect(Object.fromEntries(page.leads.map((l: any) => [l.name, l.can_edit]))).toEqual({ New: true, Contacted: false, 'Qualified mine': true });
      const buckets = async (u: string) => Object.values((await as(u, () => leads.columns(ctx(u), {}))).columns).reduce((s, c) => s + c.total, 0);
      expect([await buckets(ann), await buckets(raj)]).toEqual([4, 3]);
      expect(await as(raj, () => leads.getLead(tenant, c))).toBeNull();
      const file = await as(raj, () => exportsSvc.file(ctx(raj), 'leads', { format: 'csv' }));
      expect(JSON.stringify(file)).toContain('Qualified mine');
      expect(JSON.stringify(file)).not.toMatch(/\nQualified,/);
      const people = async (u: string) => (await as(u, () => reports.people(ctx(u), {}))).rows.reduce((s, r) => s + r.leads_new, 0);
      expect([await people(ann), await people(raj)]).toEqual([4, 3]);
      await expect(as(raj, () => leads.updateLead(tenant, b, { notes: 'x' }, raj))).rejects.toThrow(/does not let you change it/);
      expect((await as(raj, () => leads.bulk(tenant, { ids: [a, b, c], action: 'assign', owner_id: raj }, raj))).updated).toBe(1);
      expect(await as(raj, () => leads.deleteLead(tenant, b, raj))).toBe(false); // may not change it, so may not bin it
      expect(await as(raj, () => leads.deleteLead(tenant, a, raj))).toBe(true);
    });

    it('can also open one stage to a role that otherwise reaches less, and does not leak to the others', async () => {
      await set(main, { permissions: { lead: levels('own', 'own', 'own') }, stage_permissions: { lead: { new: { read: 'all' } } } });
      await lead('Pool', null), await lead('Pool two', sue, 'contacted');
      expect(await names(raj)).toEqual(['Pool']);
      expect(await crmLevel(db, ctx(raj), 'lead', 'read')).toBe('all'); // the first gate opens; the rows are judged one by one
      expect(await names(sue)).toEqual(['Pool two']);
      expect(await names(tia)).toEqual(['Pool']);
      // A second role with a wider general level wins at that stage; one role's rule never narrows the other's level.
      await set(second, { permissions: { lead: { read: 'all' } } });
      await set(main, { stage_permissions: { lead: { new: { read: 'none' } } } });
      expect(await names(tia)).toEqual(['Pool', 'Pool two']);
      expect(await names(raj)).toEqual([]);
      // Taken off: as before.
      const r = await set(main, { stage_permissions: { lead: { new: { read: null } } } });
      expect(r.roles.find((x) => x.id === main)!.stage_permissions).toEqual({});
    });

    it('deals: a stage goes before its pipeline, and Won and Lost are stages of each pipeline', async () => {
      await set(main, { pipeline_permissions: { [partners]: { read: 'own' } }, stage_permissions: { deal: { [pNew]: { read: 'all' }, [`${sales}:won`]: { read: 'own', edit: 'none' }, [dMid]: { delete: 'none' } } } });
      const [open, mid] = [await deal('Open', sue), await deal('Mid', sue, dMid)];
      const wonMine = await deal('Won mine', raj, dLast, 'won');
      await deal('Won hers', sue, dLast, 'won');
      await deal('Partner open', sue, pNew, 'open', true, partners);
      await deal('Partner won', sue, pNew, 'won', true, partners);
      const seen = async (u: string) => (await db.query('SELECT name FROM deals ORDER BY name', [], ctx(u))).rows.map((r) => r.name);
      expect(await seen(raj)).toEqual(['Mid', 'Open', 'Partner open', 'Won mine']);
      expect(await seen(ann)).toHaveLength(6);
      const won = await as(raj, () => deals.list(ctx(raj), { pipeline_id: sales, status: 'won' }, { take: 50 }));
      expect([won.total, won.deals.map((d: any) => [d.name, d.can_edit])]).toEqual([1, [['Won mine', false]]]);
      const board = await as(raj, () => deals.board(ctx(raj), { pipeline_id: sales }));
      expect([board.stages[dNew].total, board.stages[dMid].total]).toEqual([1, 1]);
      await expect(as(raj, () => deals.updateDeal(ctx(raj), wonMine, { description: 'x' }))).rejects.toThrow(/does not let you change it/);
      await expect(as(raj, () => products.addLine(ctx(raj), 'deals', wonMine, { name: 'Item', quantity: 1, unit_price_in_paise: 5000, tax_rate: 0 }))).rejects.toThrow();
      await expect(as(raj, () => deals.deleteDeal(tenant, mid, raj))).rejects.toThrow(/permission to delete/);
      expect(await as(raj, () => deals.deleteDeal(tenant, open, raj))).toBe(true);
    });

    it('quotes and invoices: read, change and delete by stage', async () => {
      await set(main, { stage_permissions: { quote: { [docs['quote:draft']]: { read: 'own' }, [docs['quote:sent']]: { edit: 'none', delete: 'none' } }, invoice: { [docs['invoice:draft']]: { read: 'none' } } } });
      await doc('quote', 'draft', sue);
      const mine = await doc('quote', 'draft'), sent = await doc('quote', 'sent');
      const hidden = await doc('invoice', 'draft');
      const list = await as(raj, () => invoices.list(ctx(raj), { type: 'quote' }, { take: 50 }));
      expect(Object.fromEntries(((list as any).invoices ?? (list as any).rows).map((x: any) => [x.id, x.can_edit]))).toEqual({ [mine]: true, [sent]: false });
      expect(await as(raj, () => invoices.getInvoice(tenant, hidden))).toBeNull();
      expect((await as(raj, () => invoices.bulk(ctx(raj), { ids: [mine, sent], action: 'delete' }))).updated).toBe(1);
    });

    it('moving out of and into a stage: only those allowed may win a deal, and nobody else puts a new one straight there', async () => {
      await set(main, { stage_permissions: { deal: { [`${sales}:won`]: { enter: 'none' }, [dLast]: { move: 'own', enter: 'none' } }, lead: { qualified: { enter: 'none' } } } });
      const d = await deal('Big'), last = await deal('Hers', sue, dLast), l = await lead('L');
      await as(raj, () => deals.updateDeal(ctx(raj), d, { stage_id: dMid }));
      expect(await refusal(as(raj, () => deals.updateDeal(ctx(raj), d, { status: 'won' })))).toBe('Your role does not let you move “Big” to “Won”. Ask an admin if you need to.');
      expect(await refusal(as(raj, () => deals.updateDeal(ctx(raj), last, { stage_id: dMid })))).toMatch(/out of “Closing”/);
      expect(await refusal(as(raj, () => deals.createDeal(ctx(raj), { name: 'Straight', pipeline_id: sales, stage_id: dLast } as any)))).toBe('Your role does not let you add a deal straight into “Closing”. Add it in the first stage instead.');
      await as(raj, () => deals.createDeal(ctx(raj), { name: 'First', pipeline_id: sales }));
      expect(await refusal(as(raj, () => leads.updateLead(tenant, l, { status: 'qualified' }, raj)))).toMatch(/to “/);
      // A second role that may, may.
      await set(second, { permissions: { deal: levels('all', 'all') } });
      await as(tia, () => deals.updateDeal(ctx(tia), d, { status: 'won' }));
      expect(await stageOf('deals', d)).toBe('won');
    });

    it('goes with its stage when that is removed, with its role when copied, and only takes stages of this company', async () => {
      const extra = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Extra', 9, 5, '[]') RETURNING id`, [sales])).id;
      await set(main, { stage_permissions: { deal: { [extra]: { read: 'own' }, [dMid]: { edit: 'own', enter: 'none' } }, quote: { [docs['quote:sent']]: { edit: 'none' } } }, permissions: { lead: { move: 'own', observer: 'all', automation: 'all' } }, rights: { own_layout: false } });
      const copy = (await as(ann, () => access.create(ctx(ann), { name: 'Copy', copy_from: main }))).roles;
      const [from, to] = [copy.find((r) => r.id === main)!, copy.find((r) => r.name === 'Copy')!];
      expect(from.stage_permissions.deal[dMid]).toEqual({ edit: 'own', enter: 'none' });
      expect([to.stage_permissions, to.switches, to.rights, to.permissions]).toEqual([from.stage_permissions, from.switches, from.rights, from.permissions]);
      await as(ann, () => access.remove(ctx(ann), to.id));
      await q('DELETE FROM pipeline_stages WHERE id = $1', [extra]);
      expect(await q('SELECT 1 FROM crm_role_stage_permissions WHERE stage = $1', [extra])).toEqual([]);
      const theirs = (await one(`SELECT id FROM document_stages WHERE tenant_id = $1 AND kind = 'quote' LIMIT 1`, [other])).id;
      await expect(set(main, { stage_permissions: { quote: { [theirs]: { read: 'all' } } } })).rejects.toThrow(/Choose stages from the list/);
      await expect(set(main, { stage_permissions: { contact: { new: { read: 'all' } } } })).rejects.toThrow(/no stages/);
      await expect(set(main, { stage_permissions: { lead: { new: { export: 'all' } } } })).rejects.toThrow(/Unknown action/);
      await expect(set(main, { permissions: { contact: { move: 'all' } } })).rejects.toThrow(/Unknown action/);
      await expect(set(main, { permissions: { lead: { read: null } } })).rejects.toThrow(/Choose a level/);
      await expect(set(main, { permissions: { lead: { observer: 'own' } } })).rejects.toThrow(/yes or no/);
      // Another company neither sees nor is touched by these rows.
      expect((await db.query('SELECT count(*)::int AS n FROM crm_role_stage_permissions', [], ctx(zed, other))).rows[0].n).toBe(0);
      await expect(db.query(`INSERT INTO crm_role_stage_permissions (role_id, tenant_id, entity, stage, action, level) VALUES ($1, $2, 'lead', 'new', 'read', 'all')`, [main, tenant], ctx(zed, other))).rejects.toThrow(/row-level security/);
    });

    it('copies a pipeline’s stage rules to its copy', async () => {
      await set(main, { stage_permissions: { deal: { [dMid]: { edit: 'own' }, [`${sales}:won`]: { enter: 'none' } } } });
      const p = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales copy', false) RETURNING id`, [tenant])).id;
      const mid = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) SELECT $1, name, position, win_probability, required_fields FROM pipeline_stages WHERE id = $2 RETURNING id`, [p, dMid])).id;
      await db.query('SELECT crm_copy_stage_permissions($1, $2)', [sales, p], ctx(ann));
      expect((await q('SELECT stage, action, level FROM crm_role_stage_permissions WHERE pipeline_id = $1 ORDER BY action', [p]))).toEqual([{ stage: mid, action: 'edit', level: 'own' }, { stage: `${p}:won`, action: 'enter', level: 'none' }]);
      await q('DELETE FROM pipelines WHERE id = $1', [p]);
    });

    it('a copied pipeline keeps its own arrangement of the deal’s boxes', async () => {
      const boxes = { sections: [{ id: 'boxes', title: 'Boxes', fields: ['timeline'] }], hidden: ['calls'] };
      await q(`INSERT INTO form_layouts (tenant_id, entity, pipeline_id, layout) VALUES ($1, 'boxes:deal', $2, $3)`, [tenant, partners, JSON.stringify(boxes)]);
      const copy = (await as(ann, () => deals.copyPipeline(ctx(ann), partners, { name: 'Partners copy' }))) as { id: string };
      expect((await one(`SELECT layout FROM form_layouts WHERE entity = 'boxes:deal' AND pipeline_id = $1`, [copy.id])).layout).toEqual(boxes);
      await q('DELETE FROM pipelines WHERE id = $1', [copy.id]);
      await q(`DELETE FROM form_layouts WHERE tenant_id = $1 AND entity = 'boxes:deal'`, [tenant]);
    });
  });

  it('what the lists say a person may change or move is what the database lets them do', async () => {
    // A spread of rules over all kinds, checked record by record against a real UPDATE.
    await set(main, {
      permissions: { lead: levels('all', 'shared', 'none', { move: 'own', observer: 'all' }), deal: levels('all', 'own', 'none', { move: 'all' }), quote: levels('all', 'shared', 'none', { move: 'none' }), invoice: levels('all', 'all') },
      pipeline_permissions: { [partners]: { edit: 'all', move: 'own' } }, type_permissions: { [type.id]: levels('all', 'shared', 'none', { move: 'own' }) },
      stage_permissions: { lead: { contacted: { edit: 'none' }, qualified: { move: 'all', edit: 'all' } }, deal: { [dMid]: { edit: 'shared', move: 'none' }, [`${partners}:lost`]: { edit: 'none' } }, quote: { [docs['quote:sent']]: { edit: 'all', move: 'shared' } }, invoice: { [docs['invoice:draft']]: { edit: 'own' } } },
    });
    await set(second, { permissions: { lead: { edit: 'own' }, deal: { edit: 'none' } }, stage_permissions: { lead: { contacted: { edit: 'own', move: 'own' } } } });
    for (const owner of [raj, sue, tia]) for (const visible of [true, false]) {
      for (const s of ['new', 'contacted', 'qualified']) {
        const id = await lead(`L ${s}`, owner, s, visible);
        if (owner === sue && visible) await q(`INSERT INTO lead_observers (tenant_id, lead_id, user_id) VALUES ($1, $2, $3)`, [tenant, id, raj]);
      }
      for (const [p, s, st] of [[sales, dNew, 'open'], [sales, dMid, 'open'], [sales, dMid, 'won'], [partners, pNew, 'open'], [partners, pNew, 'lost']]) await deal('D', owner, s, st, visible, p);
      for (const [k, c] of [['quote', 'draft'], ['quote', 'sent'], ['invoice', 'draft'], ['invoice', 'sent']] as const) await doc(k, c, owner, visible);
      await item('I', owner, 0, visible);
    }
    const target: Record<string, string> = {
      leads: `status = CASE status WHEN 'new' THEN 'contacted' ELSE 'new' END`,
      deals: `status = CASE status WHEN 'open' THEN 'lost' ELSE 'open' END`,
      invoices: `stage_id = (SELECT s.id FROM document_stages s WHERE s.kind = x.invoice_type AND s.code = CASE x.status WHEN 'draft' THEN 'sent' ELSE 'draft' END)`,
      crm_items: `stage_id = '${type.stages[1].id}'`,
    };
    let yes = 0, no = 0;
    for (const u of [raj, tia, sue, ann]) for (const table of ['leads', 'deals', 'invoices', 'crm_items'] as const) {
      const rows = (await db.query(`SELECT x.id, ${canEditSql(table, 'x')} AS edit, ${canMoveSql(table, 'x')} AS move FROM ${table} x`, [], ctx(u))).rows;
      for (const r of rows) {
        const could = (sql: string) => db.transaction(async (c) => {
          const n = (await c.query(`UPDATE ${table} x SET ${sql} WHERE id = $1`, [r.id])).rowCount;
          throw Object.assign(new Error('undo'), { n });
        }, ctx(u)).catch((e) => (e.n !== undefined ? e.n === 1 : guardMessage(e) && /out of/.test(e.message) ? false : guardMessage(e) && /” to “/.test(e.message) ? true : Promise.reject(e)));
        expect([table, r.id, await could('updated_at = now()')]).toEqual([table, r.id, r.edit]);
        expect([table, r.id, 'move', await could(target[table])]).toEqual([table, r.id, 'move', r.move]);
        if (r.move) yes++; else no++;
      }
    }
    expect(Math.min(yes, no)).toBeGreaterThan(15);
  }, 120_000);

  it('reports the first error of company-wide work, not the one that follows from it', async () => {
    await expect(db.transaction((c) => withCompanyWide(c as any, () => c.query('SELECT 1/0')), ctx(raj))).rejects.toMatchObject({ code: '22012' });
    // Inside settings work a person's marker is not set, and afterwards everything is as it was.
    const seen = await db.transaction(async (c) => {
      const now = async () => (await c.query(`SELECT concat_ws('/', current_setting('app.system', true), current_setting('app.for_person', true)) AS v`)).rows[0].v.replace(/^\/$/, '');
      const inside = await withCompanyWide(c as any, async () => [await now(), await withCompanyWide(c as any, now), await now()]);
      return [...inside, await now()];
    }, ctx(raj));
    expect(seen).toEqual(['on/on', 'on/on', 'on/on', '']);
  });

  it('a new company and a new record type need no rows of their own: they follow', async () => {
    expect(await q(`SELECT DISTINCT p.action FROM crm_role_permissions p JOIN crm_roles r ON r.id = p.role_id WHERE p.tenant_id = $1 AND p.action IN ('move', 'automation', 'observer')`, [other])).toEqual([]);
    const me = await as(zed, () => access.me(ctx(zed, other)), other);
    expect(me.levels.lead).toMatchObject({ move: me.levels.lead.edit, automation: 'none', observer: 'none' });
    expect(me.rights.own_layout).toBe(true);
    // A role with its own answer for deals gives it to a new type.
    await set(main, { permissions: { deal: { move: 'none', automation: 'all' } } });
    const t = await as(ann, () => types.create(ctx(ann), { name: 'Later', stages: [{ name: 'A', semantic: 'open' }] }));
    expect((await as(ann, () => access.list(ctx(ann)))).roles.find((r) => r.id === main)!.type_permissions[t.id]).toMatchObject({ move: 'none', automation: 'all' });
    await as(ann, () => types.remove(ctx(ann), t.id));
  });
});
