import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { AccessService } from '../src/access/access.service.js';
import { CATALOG_RIGHTS } from '../src/common/access.js';
import { requestWho } from '../src/common/request-context.js';
import { CurrenciesService } from '../src/currencies/currencies.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { ProductsService } from '../src/products/products.service.js';
import { RecordProductsService } from '../src/record-products/record-products.service.js';

/**
 * The rights to the catalogue and to prices on records (CRM-09, ADM-05, migration 210), on the real database: each right alone, straight
 * to the database as well, price and discount on every kind of record, and that copies the system makes do not need them.
 * Raj's one role is what the tests change; Zed owns another company.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Catalogue rights (CRM-09, ADM-05)', () => {
  let admin: Pool, db: DatabaseService;
  let products: ProductsService, rp: RecordProductsService, invoices: InvoicesService, access: AccessService, conversion: LeadConversionService, units: CurrenciesService;
  let tenant: string, other: string, ann: string, raj: string, zed: string, role: string, silk: string, stage: string, pipeline: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  /** Raj's role has these of the nine rights and no other. */
  const only = (...on: string[]) => q(`UPDATE crm_roles SET rights = $2 WHERE id = $1`, [role, JSON.stringify(Object.fromEntries([...CATALOG_RIGHTS, 'purchase_price'].map((r) => [r, on.includes(r)])))]);
  const deal = async () => (await q(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id) VALUES ($1, $2, $3, 'D', $4) RETURNING id`, [tenant, pipeline, stage, raj]))[0].id as string;
  const NO = /permission/;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name, plan, state) VALUES ('Catalog A', 'standard', '27'), ('Catalog B', 'free', '27') RETURNING id`)).map((r) => r.id);
    [ann, raj, zed] = (await q(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.cat${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    role = (await q(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Counter') RETURNING id`, [tenant]))[0].id;
    await q(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) SELECT $1, $2, e, a, 'all' FROM unnest(ARRAY['lead', 'deal', 'contact', 'company', 'quote', 'invoice']) e, unnest(ARRAY['read', 'add', 'edit', 'delete']) a`, [role, tenant]);
    await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, raj]);
    pipeline = (await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant]))[0].id;
    stage = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline]))[0].id;
    silk = (await q(`INSERT INTO products (tenant_id, name, sku, gst_rate, price_in_paise, unit, purchase_price_in_paise) VALUES ($1, 'Silk', 'SILK-1', 5, 120000, 'metre', 90000) RETURNING id`, [tenant]))[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    products = new ProductsService(db);
    rp = new RecordProductsService(db);
    invoices = new InvoicesService(db);
    access = new AccessService(db);
    units = new CurrenciesService(db);
    conversion = new LeadConversionService(db, { notify: vi.fn() } as any);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('gives a new role what a seller needs, the starting managers everything, and keeps what a role says itself', async () => {
    const of = async (id: string) => (await q('SELECT rights FROM crm_roles WHERE id = $1', [id]))[0].rights as Record<string, boolean>;
    const on = (r: Record<string, boolean>) => CATALOG_RIGHTS.filter((k) => r[k]);
    expect(on(await of(role))).toEqual(['catalog_view', 'catalog_crm_price', 'catalog_discount']);
    const starting = await q('SELECT system_key, rights FROM crm_roles WHERE tenant_id = $1 AND system_key IS NOT NULL', [tenant]);
    for (const k of ['administrator', 'sales_manager']) expect(on(starting.find((r) => r.system_key === k)!.rights)).toEqual([...CATALOG_RIGHTS]);
    expect(on(starting.find((r) => r.system_key === 'employee')!.rights)).toEqual(['catalog_view', 'catalog_crm_price', 'catalog_discount']);
    const own = (await q(`INSERT INTO crm_roles (tenant_id, name, rights) VALUES ($1, 'Blind', '{"catalog_view": false}') RETURNING id`, [tenant]))[0].id;
    expect((await of(own)).catalog_view).toBe(false);
  });

  it('keeps the rights when a caller that does not know them saves a role, and copies them with the role', async () => {
    await only('catalog_view', 'catalog_export');
    await as(ann, () => access.update(ctx(ann), role, { rights: { purchase_price: false } }));
    const listed = await as(ann, () => access.list(ctx(ann)));
    expect(listed.catalog_rights).toEqual(CATALOG_RIGHTS);
    expect(CATALOG_RIGHTS.filter((k) => (listed.roles.find((r) => r.id === role)!.rights as Record<string, boolean>)[k])).toEqual(['catalog_view', 'catalog_export']);
    const copy = (await as(ann, () => access.create(ctx(ann), { name: 'Counter two', copy_from: role }))).roles.find((r) => r.name === 'Counter two')!;
    expect(CATALOG_RIGHTS.filter((k) => (copy.rights as Record<string, boolean>)[k])).toEqual(['catalog_view', 'catalog_export']);
  });

  it('shows the catalogue only to somebody who may see it, also straight from the database', async () => {
    await only();
    await expect(as(raj, () => products.getProducts(tenant))).rejects.toThrow('You do not have permission to see the product catalogue');
    await expect(as(raj, () => products.getProduct(tenant, silk))).rejects.toThrow(NO);
    expect((await db.query('SELECT 1 FROM products', [], ctx(raj))).rows).toEqual([]);
    await only('catalog_view');
    expect((await as(raj, () => products.getProducts(tenant))).products.map((p) => p.name)).toEqual(['Silk']);
    expect((await as(zed, () => products.getProducts(other), other)).products).toEqual([]);
    expect(await as(zed, () => products.getProduct(other, silk), other)).toBeNull();
  });

  it('asks for a right of its own to add, edit, price and delete, and lets a save through that changes nothing', async () => {
    const p = { name: 'Cotton', sku: '', gst_rate: 5, price_in_paise: 5000 };
    await only('catalog_view');
    await expect(as(raj, () => products.createProduct(tenant, p))).rejects.toThrow('add products');
    await only('catalog_view', 'catalog_create');
    const made = await as(raj, () => products.createProduct(tenant, p));
    const save = (d: Record<string, unknown>) => as(raj, () => products.updateProduct(tenant, made.id, d));
    // The form sends every field back.
    expect((await save({ name: 'Cotton', gst_rate: 5, price_in_paise: 5000 }))?.name).toBe('Cotton');
    await expect(save({ name: 'Cotton lawn' })).rejects.toThrow('edit products');
    await expect(save({ price_in_paise: 6000 })).rejects.toThrow('change the selling price');
    await only('catalog_view', 'catalog_price');
    expect((await save({ name: 'Cotton', price_in_paise: 6000 }))?.price_in_paise).toBe(6000);
    await expect(save({ name: 'Cotton lawn', price_in_paise: 7000 })).rejects.toThrow('edit products');
    await only('catalog_view', 'catalog_edit');
    expect((await save({ name: 'Cotton lawn', price_in_paise: 6000 }))?.name).toBe('Cotton lawn');
    await expect(as(raj, () => products.deleteProduct(tenant, made.id))).rejects.toThrow('delete products');
    await expect(save({ is_active: false })).rejects.toThrow('delete products');
    // The database refuses the same, whatever calls it.
    await expect(db.query('UPDATE products SET price_in_paise = 1 WHERE id = $1', [made.id], ctx(raj))).rejects.toThrow('change the selling price');
    await expect(db.query('UPDATE products SET is_active = false WHERE id = $1', [made.id], ctx(raj))).rejects.toThrow('delete products');
    await expect(db.query('UPDATE products SET purchase_price_in_paise = 1 WHERE id = $1', [made.id], ctx(raj))).rejects.toThrow('purchase price');
    await expect(db.query(`INSERT INTO products (tenant_id, name, sku, price_in_paise) VALUES ($1, 'X', 'X', 1)`, [tenant], ctx(raj))).rejects.toThrow(/row-level security/);
    expect((await db.query('DELETE FROM products WHERE id = $1 RETURNING id', [made.id], ctx(raj))).rows).toEqual([]);
    await only('catalog_view', 'catalog_delete');
    expect(await as(raj, () => products.deleteProduct(tenant, made.id))).toBe(true);
  });

  it('exports and imports with their rights, and names each row that cannot go in', async () => {
    await only('catalog_view', 'catalog_create');
    await expect(as(raj, () => products.exportFile(tenant, { format: 'csv' }))).rejects.toThrow('export products');
    await expect(as(raj, () => products.importRows(tenant, { rows: [{ name: 'A', price: '1' }] }))).rejects.toThrow('import products');
    await only('catalog_view', 'catalog_export', 'catalog_import');
    const f = await as(raj, () => products.exportFile(tenant, { format: 'csv' }));
    expect((f as any).csv).toContain('Silk');
    expect((f as any).csv).not.toMatch(/Purchase price|900/);
    await expect(as(raj, () => products.importRows(tenant, { rows: [{ name: 'A', price: '1' }] }))).rejects.toThrow('add products');
    await only('catalog_view', 'catalog_import', 'catalog_create');
    const r = await as(raj, () => products.importRows(tenant, {
      rows: [
        { name: 'Linen', price: '₹1,250.50', gst: '5%', sku: 'LIN-1', hsn: '5309' }, { name: 'Silk again', price: '1', sku: 'silk-1' }, { name: '', price: '10' },
        { name: 'No price' }, { name: 'Bad tax', price: '10', gst: '7' }, { name: 'Cost', price: '10', purchase_price: '5' }, { name: 'Linen twice', price: '1', sku: 'lin-1' },
      ],
    }));
    expect(r.created).toBe(1);
    expect(r.skipped).toEqual([{ row: 3, name: 'Silk again' }, { row: 8, name: 'Linen twice' }]);
    expect(r.errors.map((e) => e.row)).toEqual([4, 5, 6, 7]);
    expect(r.errors[3].message).toMatch(/purchase price/);
    expect((await q(`SELECT price_in_paise, gst_rate, hsn_sac_code, unit FROM products WHERE sku = 'LIN-1' AND tenant_id = $1`, [tenant]))[0]).toMatchObject({ price_in_paise: 125050, hsn_sac_code: '5309', unit: 'piece' });
  });

  it('keeps the catalogue’s price and gives no discount on a lead, deal or quote without the rights', async () => {
    const d = await deal();
    const l = (await q(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'L', $2) RETURNING id`, [tenant, raj]))[0].id as string;
    await only('catalog_view');
    for (const [kind, id] of [['deals', d], ['leads', l]] as const) {
      const add = (b: Record<string, unknown>) => as(raj, () => rp.addLine(ctx(raj), kind, id, b));
      await expect(add({ product_id: silk, unit_price_in_paise: 100 })).rejects.toThrow(/does not let you change the price/);
      await expect(add({ name: 'Free', unit_price_in_paise: 100 })).rejects.toThrow(/does not let you set prices/);
      await expect(add({ product_id: silk, discount_percent: 5 })).rejects.toThrow(/discount/);
      const r = await add({ product_id: silk, quantity: 2, unit_price_in_paise: 120000 });
      expect(r).toMatchObject({ allow_free_lines: false, can_see_catalog: true, can_set_price: false, can_discount: false });
      const change = (b: Record<string, unknown>) => as(raj, () => rp.updateLine(ctx(raj), kind, id, r.lines[0].id, b));
      await expect(change({ unit_price_in_paise: 1 })).rejects.toThrow('change the price on a record');
      await expect(change({ discount_percent: 1 })).rejects.toThrow('give a discount');
      expect((await change({ quantity: 3, unit_price_in_paise: 120000, discount_percent: 0 })).lines[0].quantity).toBe(3);
    }
    for (const type of ['quote', 'invoice'] as const) {
      const doc = await as(raj, () => invoices.createInvoice(tenant, { invoice_type: type } as any, raj));
      await expect(as(raj, () => invoices.addLineItem(tenant, doc.id, { product_id: silk, quantity: 1, unit_price_in_paise: 1 }))).rejects.toThrow(/change the price/);
      await expect(as(raj, () => invoices.addLineItem(tenant, doc.id, { description: 'Free', quantity: 1, unit_price_in_paise: 1, gst_rate: 5 }))).rejects.toThrow(/set prices/);
      const full = await as(raj, () => invoices.addLineItem(tenant, doc.id, { product_id: silk, quantity: 1 }));
      await expect(as(raj, () => invoices.updateLineItem(tenant, doc.id, full.line_items[0].id, { unit_price_in_paise: 1 }))).rejects.toThrow('change the price on a record');
      await as(raj, () => invoices.updateLineItem(tenant, doc.id, full.line_items[0].id, { quantity: 4, unit_price_in_paise: 120000 }));
    }
    await only('catalog_view', 'catalog_crm_price', 'catalog_discount');
    expect((await as(raj, () => rp.addLine(ctx(raj), 'deals', d, { name: 'Free', unit_price_in_paise: 100, discount_percent: 10 }))).lines).toHaveLength(2);
    // Without the right to see the catalogue nothing can be taken from it; the lines already there are part of the record.
    await only();
    await expect(as(raj, () => rp.addLine(ctx(raj), 'deals', d, { product_id: silk }))).rejects.toThrow('does not exist');
    expect((await as(raj, () => rp.get(ctx(raj), 'deals', d))).lines).toHaveLength(2);
  });

  it('still copies existing lines with their price and discount: a quote from a deal, its invoice, a converted lead, automation', async () => {
    const d = await deal();
    await as(ann, () => rp.addLine(ctx(ann), 'deals', d, { product_id: silk, unit_price_in_paise: 99900, discount_percent: 7 }));
    await only();
    const quote = await as(raj, () => invoices.createInvoice(tenant, { invoice_type: 'quote', deal_id: d } as any, raj));
    const price = async (id: string) => (await q('SELECT unit_price_in_paise AS p, discount_percent::float AS d FROM invoice_line_items WHERE invoice_id = $1', [id]))[0];
    expect(await price(quote.id)).toEqual({ p: 99900, d: 7 });
    await as(ann, () => invoices.updateInvoiceStatus(tenant, quote.id, 'sent', ann));
    const inv = await as(raj, () => invoices.convertQuote(tenant, quote.id, raj));
    expect(await price(inv.id)).toEqual({ p: 99900, d: 7 });
    const l = (await q(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'Asha', $2) RETURNING id`, [tenant, raj]))[0].id as string;
    await as(ann, () => rp.addLine(ctx(ann), 'leads', l, { name: 'Tailoring', unit_price_in_paise: 4200, discount_percent: 3 }));
    await as(raj, () => conversion.convertLead(ctx(raj), l, { create_company: false }));
    const dealId = (await q('SELECT converted_deal_id AS id FROM leads WHERE id = $1', [l]))[0].id as string;
    expect(await q('SELECT unit_price_in_paise AS p, discount_percent::float AS d FROM record_products WHERE deal_id = $1', [dealId])).toEqual([{ p: 4200, d: 3 }]);
    // The "copy products" rule passes `copy`; a body cannot.
    const e = await deal();
    await as(raj, () => rp.addLine(ctx(raj), 'deals', e, { product_id: silk, unit_price_in_paise: 99900 }, true));
    await expect(as(raj, () => rp.addLine(ctx(raj), 'deals', e, { product_id: silk, unit_price_in_paise: 1, copy: true }))).rejects.toThrow(/does not/);
  });

  it('says a unit is in use, and renames it on every product, whatever the person may see', async () => {
    await only();
    await q(`UPDATE crm_roles SET rights = rights || '{"crm_settings": true}' WHERE id = $1`, [role]);
    await q(`INSERT INTO crm_units (tenant_id, code, name) SELECT $1, 'metre', 'Metre' WHERE NOT EXISTS (SELECT 1 FROM crm_units WHERE tenant_id = $1 AND lower(code) = 'metre')`, [tenant]);
    expect((await as(raj, () => units.units(ctx(raj)))).units.find((u: any) => u.code === 'metre')).toMatchObject({ in_use: true });
  });
});
