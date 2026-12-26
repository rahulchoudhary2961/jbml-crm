import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { requestWho } from '../src/common/request-context.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { FormLayoutsService } from '../src/form-layouts/form-layouts.service.js';
import { ProductsService } from '../src/products/products.service.js';

/** The company's own fields and the form of a product (CRM-09, ADM-13) on the real database. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Own fields and form of products (CRM-09, ADM-13)', () => {
  let admin: Pool, db: DatabaseService, fields: CustomFieldsService, layouts: FormLayoutsService, products: ProductsService;
  let tenant: string, other: string, ann: string, raj: string, zed: string, role: string, colour: string, width: string;
  const stamp = Date.now();
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const rights = (r: Record<string, boolean>) => q('UPDATE crm_roles SET rights = $2 WHERE id = $1', [role, JSON.stringify(r)]);
  const make = (name: string, custom: Record<string, unknown>) => as(ann, () => products.createProduct(tenant, { name, price_in_paise: 1000, gst_rate: 5, custom } as any));
  const custom = async (id: string) => (await q('SELECT custom FROM products WHERE id = $1', [id]))[0].custom;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name, plan, state) VALUES ('Product fields A', 'standard', '27'), ('Product fields B', 'standard', '27') RETURNING id`)).map((r) => r.id);
    [ann, raj, zed] = (await q(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.pf${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    role = (await q(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Counter') RETURNING id`, [tenant]))[0].id;
    await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, raj]);
    db = new DatabaseService();
    await db.onModuleInit();
    fields = new CustomFieldsService(db);
    layouts = new FormLayoutsService(db);
    products = new ProductsService(db);
    colour = (await as(ann, () => fields.create(ctx(ann), { entity: 'product', label: 'Colour', type: 'text' }))).code;
    width = (await as(ann, () => fields.create(ctx(ann), { entity: 'product', label: 'Width', type: 'number' }))).code;
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('keeps the values of a product, and changing one leaves the others', async () => {
    const p = await make('Silk', { [colour]: 'Red', [width]: '44' });
    expect(p.custom).toEqual({ [colour]: 'Red', [width]: 44 });
    const after = await as(ann, () => products.updateProduct(tenant, p.id, { custom: { [colour]: 'Blue' } }));
    expect(after!.custom).toEqual({ [colour]: 'Blue', [width]: 44 });
    await as(ann, () => products.updateProduct(tenant, p.id, { name: 'Silk 2' }));
    expect(await custom(p.id)).toEqual({ [colour]: 'Blue', [width]: 44 });
    await expect(make('Bad', { [width]: 'wide' })).rejects.toThrow(/Width/);
  });

  it('needs the right to edit products for them, and nothing when they stay as they were', async () => {
    const p = await make('Cotton', { [colour]: 'White' });
    await rights({ catalog_view: true, catalog_edit: false, catalog_price: true });
    await expect(as(raj, () => products.updateProduct(tenant, p.id, { custom: { [colour]: 'Black' } }))).rejects.toThrow(/permission/);
    expect((await as(raj, () => products.updateProduct(tenant, p.id, { price_in_paise: 2000, custom: { [colour]: 'White' } })))!.price_in_paise).toBeTruthy();
    expect(await custom(p.id)).toEqual({ [colour]: 'White' });
    await rights({ catalog_view: true, catalog_edit: true });
    await as(raj, () => products.updateProduct(tenant, p.id, { custom: { [colour]: 'Black' } }));
    expect(await custom(p.id)).toEqual({ [colour]: 'Black' });
  });

  it('brings them in from a sheet and writes them to one', async () => {
    const r = await as(ann, () => products.importRows(tenant, { rows: [
      { name: 'Linen', price: '100', gst: '5', custom: { [colour]: 'Green', [width]: '60' } },
      { name: 'Wool', price: '100', gst: '5', custom: { [width]: 'wide' } },
    ] }));
    expect(r.created).toBe(1);
    expect(r.errors[0]).toMatchObject({ row: 3 });
    expect((await q(`SELECT custom FROM products WHERE tenant_id = $1 AND name = 'Linen'`, [tenant]))[0].custom).toEqual({ [colour]: 'Green', [width]: 60 });
    const file = await as(ann, () => products.exportFile(tenant, { format: 'csv' }));
    const text = file.csv!;
    expect(text).toMatch(/Colour/);
    expect(text).toMatch(/Linen.*Green/);
  });

  it('has its own form layout, with a name, a price and a GST rate that always show, and no page of boxes', async () => {
    const l = await as(ann, () => layouts.get(ctx(ann), 'product')) as any;
    expect(JSON.stringify(l)).toContain('hsn_sac_code');
    expect(() => layouts.entity('boxes:product')).toThrow(/Choose/);
    expect(layouts.entity('product')).toBe('product');
  });

  it('asks for a required field on the form, and takes the values away with the field', async () => {
    const must = await as(ann, () => fields.create(ctx(ann), { entity: 'product', label: 'Mill', type: 'text', required_stages: ['*'] }));
    await expect(make('Jute', {})).rejects.toThrow(/Mill/);
    const p = await make('Jute', { [must.code]: 'Surat', [colour]: 'Brown' });
    await as(ann, () => fields.remove(ctx(ann), must.id));
    expect(await custom(p.id)).toEqual({ [colour]: 'Brown' });
  });

  it('clears the values of a deleted field for a person who may manage fields but not products', async () => {
    const f = await as(ann, () => fields.create(ctx(ann), { entity: 'product', label: 'Shelf', type: 'text' }));
    const p = await make('Silk on a shelf', { [f.code]: 'A1' });
    await rights({ fields: true, catalog_view: false, catalog_edit: false });
    expect(await as(raj, () => fields.usage(tenant, f.id))).toMatchObject({ records: 1 });
    expect(await as(raj, () => fields.remove(ctx(raj), f.id))).toMatchObject({ records_cleared: 1 });
    expect(await custom(p.id)).toEqual({});
  });

  it('does not show another company’s fields', async () => {
    expect((await as(zed, () => fields.list(ctx(zed, other), 'product'), other)).fields).toEqual([]);
    const theirs = await as(zed, () => products.createProduct(other, { name: 'Theirs', price_in_paise: 1, gst_rate: 5, custom: { [colour]: 'Red' } } as any), other).catch((e) => e.message);
    if (typeof theirs !== 'string') expect(theirs.custom).toEqual({});
  });
});
