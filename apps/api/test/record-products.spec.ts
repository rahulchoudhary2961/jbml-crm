import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { RecordProductsService } from '../src/record-products/record-products.service.js';
import { ProductsService } from '../src/products/products.service.js';
import { CrmSettingsController } from '../src/crm-lists/crm-settings.controller.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Products on leads and deals (CRM-09) on the real database with row-level security: totals equal a quote's to the paisa,
 * the amount follows the lines until it is typed, the catalogue-only setting, the purchase price right, who may read or change a
 * record's lines, lead conversion, a quote made from a deal, and isolation between companies.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Products on records', () => {
  let admin: Pool;
  let db: DatabaseService;
  let rp: RecordProductsService, invoices: InvoicesService, conversion: LeadConversionService, products: ProductsService, settings: CrmSettingsController;
  let tenant: string, other: string, ann: string, sam: string, eve: string, zed: string;
  let pipeline: string, stage: string, coIntra: string, coInter: string, widget: string, service: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const newDeal = async (name: string, owner: string, company: string | null = null, value: number | null = null) =>
    (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, company_id, value, win_probability) VALUES ($1, $2, $3, $4, $5, $6, $7, 10) RETURNING id`, [tenant, pipeline, stage, name, owner, company, value])).rows[0].id as string;
  const newLead = async (name: string, owner: string, expected: number | null = null) =>
    (await admin.query(`INSERT INTO leads (tenant_id, name, owner_id, expected_value) VALUES ($1, $2, $3, $4) RETURNING id`, [tenant, name, owner, expected])).rows[0].id as string;
  const add = (user: string, kind: string, id: string, body: Record<string, unknown>) => as(user, () => rp.addLine(ctx(user), kind, id, body));
  const get = (user: string, kind: string, id: string) => as(user, () => rp.get(ctx(user), kind, id));
  const dealRow = async (id: string) => (await admin.query(`SELECT value, value_manual, products_total_in_paise, products_count FROM deals WHERE id = $1`, [id])).rows[0];

  // Lines chosen to hit rounding: a fractional quantity, half-paise results, a discount with a fraction, four GST slabs.
  const LINES = [
    { name: 'Steel rod', quantity: 3, unit_price_in_paise: 33333, discount_percent: 10, tax_rate: 18 },
    { name: 'Cable (m)', quantity: 2.5, unit_price_in_paise: 199, discount_percent: 0, tax_rate: 5 },
    { name: 'Fitting', quantity: 0.33, unit_price_in_paise: 1999, discount_percent: 12.5, tax_rate: 12 },
    { name: 'Service visit', quantity: 1, unit_price_in_paise: 100001, discount_percent: 0, tax_rate: 28 },
    { name: 'Odd paise', quantity: 7, unit_price_in_paise: 1005, discount_percent: 3.33, tax_rate: 0.25 },
  ];

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, plan, state) VALUES ('Products A', 'standard', '27'), ('Products B', 'free', '27') RETURNING id`)).rows.map((r) => r.id);
    [ann, sam, eve, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['ann', 'sam', 'eve', 'zed'].map((n) => `${n}.rprod${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [ann, sam, eve, zed, tenant, other]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    stage = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).rows[0].id;
    // Sam reads every deal and lead but changes only his own. Eve has the starting Employee role: her own records only.
    const seller = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Seller') RETURNING id`, [tenant])).rows[0].id;
    for (const e of ['deal', 'lead'])
      for (const [a, l] of [['read', 'all'], ['edit', 'own'], ['add', 'all'], ['delete', 'none']])
        await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, $3, $4, $5)`, [seller, tenant, e, a, l]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, seller, sam]);
    [coIntra, coInter] = (await admin.query(`INSERT INTO companies (tenant_id, name, state_code) VALUES ($1, 'Pune Works', '27'), ($1, 'Bengaluru Works', '29') RETURNING id`, [tenant])).rows.map((r) => r.id);
    [widget, service] = (await admin.query(`INSERT INTO products (tenant_id, name, sku, hsn_sac_code, gst_rate, price_in_paise, unit, purchase_price_in_paise) VALUES ($1, 'Widget', 'W-1', '847130', 18, 250000, 'piece', 150000), ($1, 'Install', 'S-1', '998313', 18, 500000, 'visit', NULL) RETURNING id`, [tenant])).rows.map((r) => r.id);
    db = new DatabaseService();
    await db.onModuleInit();
    rp = new RecordProductsService(db);
    invoices = new InvoicesService(db);
    conversion = new LeadConversionService(db, { notify: vi.fn() } as any);
    products = new ProductsService(db);
    settings = new CrmSettingsController(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, sam, eve, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  for (const [label, company, split] of [['same state (CGST + SGST)', 'intra', 'cgst'], ['another state (IGST)', 'inter', 'igst']] as const) {
    it(`a quote made from a deal has the deal's totals to the paisa, ${label}`, async () => {
      const deal = await newDeal(`Totals ${company}`, ann, company === 'intra' ? coIntra : coInter);
      for (const l of LINES) await add(ann, 'deals', deal, l);
      const d = await get(ann, 'deals', deal);
      expect(d.lines).toHaveLength(5);
      const quote = await as(ann, () => invoices.createInvoice(tenant, { deal_id: deal, invoice_type: 'quote' }, ann));
      expect(quote!.line_items).toHaveLength(5);
      expect(Number(quote!.subtotal_in_paise)).toBe(d.totals.subtotal);
      expect(Number(quote!.total_tax_in_paise)).toBe(d.totals.tax);
      expect(Number(quote!.total_in_paise)).toBe(d.totals.total);
      expect([Number(quote!.cgst_amount_in_paise), Number(quote!.sgst_amount_in_paise), Number(quote!.igst_amount_in_paise)]).toEqual([d.totals.cgst, d.totals.sgst, d.totals.igst]);
      if (split === 'cgst') expect(d.totals.igst).toBe(0);
      else expect(d.totals.cgst + d.totals.sgst).toBe(0);
      // Every line carries its quantity, price, discount, tax and unit.
      expect(quote!.line_items.map((x: any) => [x.description, Number(x.quantity), Number(x.unit_price_in_paise), Number(x.discount_percent), Number(x.gst_rate), Number(x.line_total_in_paise)]))
        .toEqual(d.lines.map((x: any) => [x.name, x.quantity, x.unit_price_in_paise, x.discount_percent, x.tax_rate, x.line_total_in_paise]));
      // The deal's own total (incl. tax) is what the quote's invoice would come to, and the deal's amount follows it.
      expect(Number((await dealRow(deal)).value)).toBe(d.totals.total);
      const log = (await admin.query(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'activity'`, [deal])).rows;
      expect(log.some((r) => /^Quote .* created$/.test(r.body))).toBe(true);
    });
  }

  it('the same lines typed straight onto a quote give the same totals as on a deal', async () => {
    const plain = LINES.map((l) => ({ ...l, discount_percent: 0 }));
    const deal = await newDeal('No discount', ann, coInter);
    for (const l of plain) await add(ann, 'deals', deal, l);
    const d = await get(ann, 'deals', deal);
    const quote = await as(ann, () => invoices.createInvoice(tenant, { invoice_type: 'quote', company_id: coInter }, ann));
    for (const l of plain) await invoices.addLineItem(tenant, quote!.id, { description: l.name, quantity: l.quantity, unit_price_in_paise: l.unit_price_in_paise, gst_rate: l.tax_rate });
    const q = await invoices.getInvoice(tenant, quote!.id);
    expect([Number(q!.subtotal_in_paise), Number(q!.total_tax_in_paise), Number(q!.total_in_paise), Number(q!.igst_amount_in_paise)]).toEqual([d.totals.subtotal, d.totals.tax, d.totals.total, d.totals.igst]);
  });

  it('a quote from a deal with no lines still gets one line, and an invoice made from a quote keeps the discounts', async () => {
    const bare = await newDeal('Bare deal', ann, coIntra, 1180000);
    const q1 = await as(ann, () => invoices.createInvoice(tenant, { deal_id: bare, invoice_type: 'quote' }, ann));
    expect(q1!.line_items).toHaveLength(1);
    expect(Number(q1!.line_items[0].unit_price_in_paise)).toBe(1180000);
    const deal = await newDeal('With lines', ann, coIntra);
    await add(ann, 'deals', deal, LINES[0]);
    const q2 = await as(ann, () => invoices.createInvoice(tenant, { deal_id: deal, invoice_type: 'quote' }, ann));
    const inv = await as(ann, () => invoices.convertQuote(tenant, q2!.id, ann));
    expect(Number(inv!.total_in_paise)).toBe(Number(q2!.total_in_paise));
    expect(Number(inv!.line_items[0].discount_percent)).toBe(10);
  });

  it('a catalogue line fills its price, tax, unit and code; the amount follows the lines until it is typed', async () => {
    const deal = await newDeal('Follows', ann);
    let r = await add(ann, 'deals', deal, { product_id: widget, quantity: 2 });
    expect(r.lines[0]).toMatchObject({ name: 'Widget', unit: 'piece', hsn_sac_code: '847130', unit_price_in_paise: 250000, tax_rate: 18, line_total_in_paise: 500000, tax_in_paise: 90000, total_in_paise: 590000 });
    expect(r.amount).toBe(590000);
    expect(r.amount_manual).toBe(false);
    r = await add(ann, 'deals', deal, { product_id: service, discount_percent: 10 });
    expect(r.amount).toBe(590000 + 450000 + 81000);
    // Editing a line moves the amount.
    r = await as(ann, () => rp.updateLine(ctx(ann), 'deals', deal, r.lines[0].id, { quantity: 1 }));
    expect(r.amount).toBe(295000 + 531000);
    // Typing an amount keeps it, whatever the lines do after.
    await as(ann, () => (db.query(`UPDATE deals SET value = 999900 WHERE id = $1`, [deal], ctx(ann))));
    expect((await dealRow(deal)).value_manual).toBe(true);
    r = await add(ann, 'deals', deal, { product_id: widget });
    expect(r.amount).toBe(999900);
    expect(r.amount_manual).toBe(true);
    expect(r.totals.total).toBe(295000 + 531000 + 295000);
    // Back to the products' total.
    r = await as(ann, () => rp.useProductsTotal(ctx(ann), 'deals', deal));
    expect(r.amount_manual).toBe(false);
    expect(r.amount).toBe(r.totals.total);
    // Removing every line leaves a zero amount while it follows the lines.
    for (const l of r.lines) r = await as(ann, () => rp.removeLine(ctx(ann), 'deals', deal, l.id));
    expect(r.lines).toHaveLength(0);
    expect(r.amount).toBe(0);
    expect((await dealRow(deal)).products_count).toBe(0);
  });

  it('a deal that already had an amount keeps it when a line is added', async () => {
    const deal = await newDeal('Typed first', ann, null, 777700);
    const r = await add(ann, 'deals', deal, { product_id: widget });
    expect(r.amount).toBe(777700);
    expect(r.amount_manual).toBe(true);
  });

  it('refuses lines that are not in the catalogue when the company turns that off', async () => {
    const deal = await newDeal('Free lines', ann);
    expect((await add(ann, 'deals', deal, { name: 'Typed line', unit_price_in_paise: 1000 })).lines).toHaveLength(1);
    expect((await as(ann, () => settings.get({ tenantId: tenant, userId: ann })))).toMatchObject({ allow_free_product_lines: true });
    await as(ann, () => settings.save({ tenantId: tenant, userId: ann }, { allow_free_product_lines: false }));
    await expect(add(ann, 'deals', deal, { name: 'Another typed line', unit_price_in_paise: 1000 })).rejects.toThrow(/catalogue/);
    expect((await add(ann, 'deals', deal, { product_id: widget })).lines).toHaveLength(2);
    await as(ann, () => settings.save({ tenantId: tenant, userId: ann }, { allow_free_product_lines: true }));
    expect((await add(ann, 'deals', deal, { name: 'Typed again', unit_price_in_paise: 1000 })).lines).toHaveLength(3);
  });

  it('checks quantity, price, discount and GST rate', async () => {
    const deal = await newDeal('Checks', ann);
    await expect(add(ann, 'deals', deal, { name: 'x', quantity: 0, unit_price_in_paise: 1 })).rejects.toThrow(/Quantity/);
    await expect(add(ann, 'deals', deal, { name: 'x', quantity: 1.234, unit_price_in_paise: 1 })).rejects.toThrow(/Quantity/);
    await expect(add(ann, 'deals', deal, { name: 'x', unit_price_in_paise: 10.5 })).rejects.toThrow(/Price/);
    await expect(add(ann, 'deals', deal, { name: 'x', unit_price_in_paise: 1, discount_percent: 101 })).rejects.toThrow(/Discount/);
    await expect(add(ann, 'deals', deal, { name: 'x', unit_price_in_paise: 1, tax_rate: 17 })).rejects.toThrow(/GST/);
    await expect(add(ann, 'deals', deal, { product_id: '00000000-0000-0000-0000-000000000000', quantity: 1 })).rejects.toThrow(/does not exist/);
  });

  it('keeps the purchase price from people without the right, in lines, totals, the catalogue and the columns', async () => {
    const deal = await newDeal('Cost', eve, coIntra);
    const withRight = await add(ann, 'deals', deal, { product_id: widget, quantity: 2 });
    expect(withRight.lines[0]).toMatchObject({ purchase_price_in_paise: 150000, margin_in_paise: 200000 });
    expect(withRight.totals).toMatchObject({ cost: 300000, margin: 200000 });
    const seen = await get(eve, 'deals', deal);
    expect(JSON.stringify(seen)).not.toMatch(/purchase_price|margin|"cost"/);
    expect(seen.columns).not.toContain('margin');
    await expect(as(eve, () => rp.updateLine(ctx(eve), 'deals', deal, seen.lines[0].id, { purchase_price_in_paise: 1 }))).rejects.toThrow(/permission/);
    await expect(as(eve, () => rp.saveColumns(ctx(eve), { columns: ['name', 'margin'] }))).rejects.toThrow(/permission/);
    // The catalogue: the field only for people with the right (the controller passes the right to the service).
    expect((await products.getProducts(tenant, {}, false)).products[0]).not.toHaveProperty('purchase_price_in_paise');
    expect((await products.getProducts(tenant, {}, true)).products.find((p: any) => p.name === 'Widget')).toMatchObject({ purchase_price_in_paise: 150000 });
    const created = await products.createProduct(tenant, { name: 'Hidden cost', sku: 'H-1', gst_rate: 18, price_in_paise: 1000, purchase_price_in_paise: 400 }, false);
    expect(created).not.toHaveProperty('purchase_price_in_paise');
    expect((await admin.query(`SELECT purchase_price_in_paise FROM products WHERE id = $1`, [created.id])).rows[0].purchase_price_in_paise).toBeNull();
    // The right is on the roles screen and the Administrator role has it.
    expect((await admin.query(`SELECT rights ->> 'purchase_price' AS p FROM crm_roles WHERE tenant_id = $1 AND system_key = 'administrator'`, [tenant])).rows[0].p).toBe('true');
  });

  it('shows lines only to people who can see the record, and lets only those who can edit it change them', async () => {
    const annsDeal = await newDeal('Ann only', ann);
    const samsDeal = await newDeal('Sam own', sam);
    await add(ann, 'deals', annsDeal, { product_id: widget });
    // Eve (own records only) cannot see Ann's deal or its lines.
    await expect(get(eve, 'deals', annsDeal)).rejects.toThrow(/not found/i);
    expect((await admin.query(`SELECT count(*)::int AS n FROM record_products WHERE deal_id = $1`, [annsDeal])).rows[0].n).toBe(1);
    expect((await as(eve, () => db.query(`SELECT id FROM record_products WHERE deal_id = $1`, [annsDeal], ctx(eve)))).rows).toHaveLength(0);
    // Sam reads every deal but edits only his own.
    const seen = await get(sam, 'deals', annsDeal);
    expect(seen.lines).toHaveLength(1);
    expect(seen.can_edit).toBe(false);
    await expect(add(sam, 'deals', annsDeal, { product_id: widget })).rejects.toThrow(/does not let you change/);
    await expect(as(sam, () => rp.updateLine(ctx(sam), 'deals', annsDeal, seen.lines[0].id, { quantity: 9 }))).rejects.toThrow(/does not let you change/);
    await expect(as(sam, () => rp.removeLine(ctx(sam), 'deals', annsDeal, seen.lines[0].id))).rejects.toThrow(/does not let you change/);
    // The database says no too, whatever the service does.
    await expect(as(sam, () => db.query(`INSERT INTO record_products (tenant_id, deal_id, name, quantity, unit_price_in_paise, line_total_in_paise) VALUES ($1, $2, 'x', 1, 1, 1)`, [tenant, annsDeal], ctx(sam)))).rejects.toThrow();
    expect((await as(sam, () => db.query(`DELETE FROM record_products WHERE deal_id = $1 RETURNING id`, [annsDeal], ctx(sam)))).rows).toHaveLength(0);
    const own = await add(sam, 'deals', samsDeal, { product_id: widget });
    expect(own.can_edit).toBe(true);
    expect((await get(ann, 'deals', samsDeal)).lines).toHaveLength(1);
  });

  it('keeps one company away from the products of another', async () => {
    const deal = await newDeal('Isolated', ann);
    await add(ann, 'deals', deal, { product_id: widget });
    await expect(get(zed, 'deals', deal)).rejects.toThrow();
    await expect(as(zed, () => rp.addLine({ tenantId: other, userId: zed }, 'deals', deal, { name: 'x', unit_price_in_paise: 1 }), other)).rejects.toThrow();
    expect((await admin.query(`SELECT count(*)::int AS n FROM record_products WHERE deal_id = $1`, [deal])).rows[0].n).toBe(1);
    expect((await as(zed, () => db.query(`SELECT id FROM record_products`, [], ctx(zed, other)), other)).rows).toHaveLength(0);
  });

  it('puts products on leads, and the lines move to the deal on conversion', async () => {
    const lead = await newLead('Lead with products', ann);
    let r = await add(ann, 'leads', lead, { product_id: widget, quantity: 3, discount_percent: 5 });
    r = await add(ann, 'leads', lead, { name: 'Training day', unit_price_in_paise: 1200000, tax_rate: 18 });
    expect(r.amount).toBe(r.totals.total);
    expect((await admin.query(`SELECT expected_value, expected_value_manual, products_count FROM leads WHERE id = $1`, [lead])).rows[0]).toMatchObject({ expected_value: r.totals.total, expected_value_manual: false, products_count: 2 });
    const res = await as(ann, () => conversion.convertLead(ctx(ann), lead, { create_company: false }));
    const dealId = res.deal!.id as string;
    expect((await admin.query(`SELECT count(*)::int AS n FROM record_products WHERE lead_id = $1`, [lead])).rows[0].n).toBe(0);
    const onDeal = await get(ann, 'deals', dealId);
    expect(onDeal.lines.map((l: any) => l.name)).toEqual(['Widget', 'Training day']);
    expect(onDeal.totals.total).toBe(r.totals.total);
    expect(onDeal.amount).toBe(r.totals.total);
    expect(onDeal.amount_manual).toBe(false);
    expect((await admin.query(`SELECT expected_value_manual, products_count, products_total_in_paise FROM leads WHERE id = $1`, [lead])).rows[0]).toMatchObject({ products_count: 0, products_total_in_paise: 0 });
    // A converted lead's products are not edited any more.
    await expect(add(ann, 'leads', lead, { product_id: widget })).rejects.toThrow(/converted/);
  });

  it('keeps a hand-typed expected value through conversion', async () => {
    const lead = await newLead('Typed expected', ann, 5000000);
    await add(ann, 'leads', lead, { product_id: widget });
    const r = await get(ann, 'leads', lead);
    expect(r.amount).toBe(5000000);
    expect(r.amount_manual).toBe(true);
    const res = await as(ann, () => conversion.convertLead(ctx(ann), lead, { create_company: false }));
    const onDeal = await get(ann, 'deals', res.deal!.id);
    expect(onDeal.lines).toHaveLength(1);
    expect(onDeal.amount).toBe(5000000);
    expect(onDeal.amount_manual).toBe(true);
  });

  it('keeps the order of lines and saves columns per person, with an admin applying one to everyone', async () => {
    const deal = await newDeal('Order', ann);
    const a = await add(ann, 'deals', deal, { name: 'A', unit_price_in_paise: 100 });
    const b = await add(ann, 'deals', deal, { name: 'B', unit_price_in_paise: 200 });
    const ids = b.lines.map((l: any) => l.id).reverse();
    const re = await as(ann, () => rp.reorder(ctx(ann), 'deals', deal, ids));
    expect(re.lines.map((l: any) => l.name)).toEqual(['B', 'A']);
    expect(a.lines).toHaveLength(1);
    await expect(as(ann, () => rp.reorder(ctx(ann), 'deals', deal, [ids[0]]))).rejects.toThrow(/every line/);

    expect((await as(eve, () => rp.getColumns(ctx(eve)))).source).toBe('default');
    const mine = await as(eve, () => rp.saveColumns(ctx(eve), { columns: ['quantity', 'total'] }));
    expect(mine).toMatchObject({ source: 'personal', columns: ['name', 'quantity', 'total'], can_apply: false });
    expect((await as(sam, () => rp.getColumns(ctx(sam)))).source).toBe('default');
    await expect(as(eve, () => rp.saveColumns(ctx(eve), { columns: ['name', 'price'], everyone: true }))).rejects.toThrow(/permission/);
    await as(ann, () => rp.saveColumns(ctx(ann), { columns: ['name', 'price', 'tax', 'margin'], everyone: true }));
    // Everyone's own choice is gone; people without the cost right just do not get the cost columns.
    expect((await as(eve, () => rp.getColumns(ctx(eve)))).columns).toEqual(['name', 'price', 'tax']);
    expect((await as(eve, () => rp.getColumns(ctx(eve)))).source).toBe('company');
    expect((await as(ann, () => rp.getColumns(ctx(ann)))).columns).toEqual(['name', 'price', 'tax', 'margin']);
    const back = await as(eve, () => rp.saveColumns(ctx(eve), { columns: ['name', 'unit'] }));
    expect(back.source).toBe('personal');
    expect((await as(eve, () => rp.saveColumns(ctx(eve), { reset: true }))).source).toBe('company');
  });
});
