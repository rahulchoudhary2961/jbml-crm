import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../src/database/database.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { TeamService } from '../src/team/team.service.js';
import { requestWho } from '../src/common/request-context.js';

/** What the quote and invoice editor relies on (CRM-39, ADM-05): Ann owns the company, Vic may only look at documents. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Quotes and invoices: customer, rights and messages', () => {
  let admin: Pool, db: DatabaseService, invoices: InvoicesService, team: TeamService;
  let tenant: string, ann: string, vic: string, company: string;
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const line = { description: 'Cloth', quantity: 1, unit_price_in_paise: 16788000, gst_rate: 0 };
  const quote = async () => {
    const q = await as(ann, () => invoices.createInvoice(tenant, { invoice_type: 'quote', company_id: company } as any, ann));
    await admin.query(
      `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise) VALUES ($1, $2, $3, $4, $5, $4)`,
      [q.id, line.description, line.quantity, line.unit_price_in_paise, line.gst_rate]
    );
    return q.id as string;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Document Rights') RETURNING id`)).rows[0].id;
    [ann, vic] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`ann.dr${Date.now()}@example.com`, `vic.dr${Date.now()}@example.com`])).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member')`, [ann, vic, tenant]);
    const role = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`UPDATE crm_role_permissions SET level = 'none' WHERE role_id = $1 AND entity IN ('quote', 'invoice') AND action <> 'read'`, [role]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, vic]);
    company = (await admin.query(`INSERT INTO companies (tenant_id, name, gstin, billing_address, state_code) VALUES ($1, 'Acme Traders', '27AAPFU0939F1ZV', 'Pune', '27') RETURNING id`, [tenant])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    invoices = new InvoicesService(db, new CustomFieldsService(db));
    team = new TeamService(db, {} as any);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [ann, vic]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('an invoice made from a quote billed to a company keeps the customer', async () => {
    const inv = await as(ann, async () => invoices.convertQuote(tenant, await quote(), ann));
    expect(inv).toMatchObject({ invoice_type: 'invoice', bill_to_name: 'Acme Traders', bill_to_gstin: '27AAPFU0939F1ZV', bill_to_address: 'Pune', place_of_supply: '27' });
  });

  it('says whether a quote has an invoice that still stands, so an accepted one without can still be turned into one', async () => {
    const id = await quote();
    const has = async () => (await as(ann, () => invoices.getInvoice(tenant, id))).has_invoice;
    await as(ann, () => invoices.updateInvoiceStatus(tenant, id, 'accepted', ann));
    expect(await has()).toBe(false);
    const inv = await as(ann, () => invoices.convertQuote(tenant, id, ann));
    expect(await has()).toBe(true);
    await as(ann, () => invoices.removeInvoice(tenant, inv.id, ann));
    expect(await has()).toBe(false);
  });

  it('saves a new document together with its items, and uses no number when it is refused (CRM-11, CRM-39)', async () => {
    const make = (extra: object) => as(ann, () => invoices.createInvoice(tenant, { invoice_type: 'invoice', company_id: company, ...extra } as any, ann));
    const first = await make({ line_items: [{ description: 'Cloth', quantity: 2, unit_price_in_paise: 10000, gst_rate: 18 }, { description: 'Thread', unit_price_in_paise: 5000, gst_rate: 0 }] });
    expect(first.line_items.map((l: any) => l.description)).toEqual(['Cloth', 'Thread']);
    expect(first.total_in_paise).toBe(28600);
    const count = async () => (await admin.query('SELECT count(*)::int AS n FROM invoices WHERE tenant_id = $1', [tenant])).rows[0].n;
    const before = await count();
    await expect(make({ line_items: [{ description: 'Fine', unit_price_in_paise: 1 }, { description: '', unit_price_in_paise: 1 }] })).rejects.toThrow('Describe the item');
    await expect(make({ line_items: 'x' })).rejects.toThrow('must be a list');
    expect(await count()).toBe(before);
    const next = await make({});
    const n = (x: any) => Number(/(\d+)$/.exec(x.invoice_number)![1]);
    expect(n(next)).toBe(n(first) + 1);
  });

  it('makes a deal from a quote: customer, items, amount and custom fields come along, and the quote and its invoice belong to it (CRM-06, CRM-09)', async () => {
    const cf = new CustomFieldsService(db);
    const deals = new DealsService(db, { notifyPerson: async () => {}, notify: async () => {} } as any);
    const who = { tenantId: tenant, userId: ann };
    const q1 = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows[0];
    const pipe = (await q1("INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'From quotes') RETURNING id", [tenant])).id;
    await admin.query("INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'New', 0)", [pipe]);
    const field = await as(ann, () => cf.create(who, { entity: 'quote', label: 'Fabric', type: 'text' } as any)) as any;
    const id = (await as(ann, () => invoices.createInvoice(tenant, {
      invoice_type: 'quote', company_id: company, custom: { [field.code]: 'Silk' },
      line_items: [{ description: 'Cloth', quantity: 2, unit_price_in_paise: 10000, gst_rate: 18 }, { description: 'Thread', unit_price_in_paise: 5000, gst_rate: 0 }],
    } as any, ann))).id as string;
    const inv = await as(ann, () => invoices.convertQuote(tenant, id, ann)) as any;

    const start = await as(ann, () => deals.quoteStart(who, id));
    expect(start).toMatchObject({ contact: null, company: { id: company, name: 'Acme Traders' }, items: 2, value: 28600 });
    // Deals have no such field yet: it is named, and made only when asked for.
    expect(await as(ann, () => cf.carry(who, 'quote', id, 'deal'))).toEqual({ custom: {}, unmatched: ['Fabric'] });
    const carried = await as(ann, () => cf.carry(who, 'quote', id, 'deal', true));
    expect(Object.values(carried.custom)).toEqual(['Silk']);
    await expect(as(ann, () => cf.carry(who, 'invoice', inv.id, 'deal'))).rejects.toThrow('cannot be carried');

    // Someone who may only look at quotes cannot make a deal from one, and nothing is left behind.
    const body = { name: start.name, pipeline_id: pipe, company_id: company, quote_id: id, custom: carried.custom };
    await expect(as(vic, () => deals.createDeal({ tenantId: tenant, userId: vic }, body))).rejects.toBeInstanceOf(ForbiddenException);
    expect((await q1('SELECT count(*)::int AS n FROM deals WHERE pipeline_id = $1', [pipe])).n).toBe(0);

    const d = await as(ann, () => deals.createDeal(who, { ...body, value: 28600 })) as any;
    expect(await q1('SELECT value, value_manual, products_count, company_id, custom FROM deals WHERE id = $1', [d.id])).toMatchObject({ value: 28600, value_manual: false, products_count: 2, company_id: company, custom: carried.custom });
    expect((await admin.query('SELECT name, quantity, line_total_in_paise, tax_in_paise FROM record_products WHERE deal_id = $1 ORDER BY position', [d.id])).rows)
      .toEqual([{ name: 'Cloth', quantity: '2.00', line_total_in_paise: 20000, tax_in_paise: 3600 }, { name: 'Thread', quantity: '1.00', line_total_in_paise: 5000, tax_in_paise: 0 }]);
    for (const x of [id, inv.id]) expect((await q1('SELECT deal_id FROM invoices WHERE id = $1', [x])).deal_id).toBe(d.id);
    await expect(as(ann, () => deals.createDeal(who, body))).rejects.toThrow('already belongs to a deal');
    await expect(as(ann, () => deals.createDeal(who, { ...body, quote_id: inv.id }))).rejects.toThrow('That quote does not exist');

    // With another amount typed, that amount stays.
    const second = await quote();
    const e = await as(ann, () => deals.createDeal(who, { ...body, quote_id: second, value: 100000 })) as any;
    expect(await q1('SELECT value, value_manual FROM deals WHERE id = $1', [e.id])).toMatchObject({ value: 100000, value_manual: true });
  });

  it('adds the items after the ones a deal brings', async () => {
    const pipe = (await admin.query("INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'Sales') RETURNING id", [tenant])).rows[0];
    pipe.stage = (await admin.query("INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'New', 0) RETURNING id", [pipe.id])).rows[0].id;
    const deal = (await admin.query("INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, value, owner_id) VALUES ($1, $2, $3, 'Silk order', 100000, $4) RETURNING id", [tenant, pipe.id, pipe.stage, ann])).rows[0].id;
    const q = await as(ann, () => invoices.createInvoice(tenant, { invoice_type: 'quote', deal_id: deal, line_items: [{ description: 'Delivery', unit_price_in_paise: 5000, gst_rate: 0 }] } as any, ann));
    expect(q.line_items.map((l: any) => l.description)).toEqual(['Silk order', 'Delivery']);
  });

  it('refuses a person who can only look, instead of reporting success or "not found"', async () => {
    const id = await quote();
    await expect(as(vic, () => invoices.removeInvoice(tenant, id, vic))).rejects.toBeInstanceOf(ForbiddenException);
    expect((await admin.query('SELECT deleted_at FROM invoices WHERE id = $1', [id])).rows[0].deleted_at).toBeNull();
    const inv = await as(ann, () => invoices.convertQuote(tenant, id, ann));
    await expect(as(vic, () => invoices.recordPayment(tenant, inv.id, { amount_in_paise: 100 }))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(as(ann, () => invoices.recordPayment(tenant, inv.id, { amount_in_paise: 16788001 }))).rejects.toThrow('That is more than the ₹1,67,880 still due');
    expect(await as(ann, () => invoices.recordPayment(tenant, inv.id, { amount_in_paise: 16788000 }))).toMatchObject({ payment_status: 'paid' });
    expect(await as(ann, async () => invoices.removeInvoice(tenant, await quote(), ann))).toEqual({ deleted: true });
  });

  it('the company profile takes ordinary email addresses and UPI IDs, and refuses broken ones', async () => {
    const save = (b: Record<string, unknown>) => as(ann, () => team.updateCompanyProfile({ tenantId: tenant, userId: ann }, { name: 'Document Rights', ...b }));
    expect(await save({ email: 'sales@acmestores.com', upi_id: 'a.b-c_d@okaxis' })).toMatchObject({ email: 'sales@acmestores.com', upi_id: 'a.b-c_d@okaxis' });
    for (const email of ['sales@acme', 'sa les@acme.com', 'a@b@c.com']) await expect(save({ email })).rejects.toThrow('Enter a valid email');
    await expect(save({ upi_id: 'a;b@okaxis' })).rejects.toThrow(/UPI ID/);
  });
});
