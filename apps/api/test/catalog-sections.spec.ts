import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { CATALOG_RIGHTS } from '../src/common/access.js';
import { requestWho } from '../src/common/request-context.js';
import { DatabaseService } from '../src/database/database.service.js';
import { PostgresFileStorage } from '../src/documents/storage.js';
import { MAX_PHOTO_BYTES, PhotosService } from '../src/products/photos.service.js';
import { ProductsService } from '../src/products/products.service.js';
import { SectionsService } from '../src/products/sections.service.js';
import { RecordProductsService } from '../src/record-products/record-products.service.js';

/** Sections of the catalogue and product photos (CRM-09, migration 211) on the real database. Raj's role is changed by the tests; Zed owns another company. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Sections and photos of the catalogue (CRM-09)', () => {
  let admin: Pool, db: DatabaseService, sections: SectionsService, photos: PhotosService, products: ProductsService;
  let tenant: string, other: string, ann: string, raj: string, zed: string, role: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const only = (...on: string[]) => q(`UPDATE crm_roles SET rights = $2 WHERE id = $1`, [role, JSON.stringify(Object.fromEntries(CATALOG_RIGHTS.map((r) => [r, on.includes(r)])))]);
  const add = (name: string, parent_id: string | null = null, user = ann) => as(user, () => sections.create(ctx(user), { name, parent_id }));
  const product = (name: string, section_id: string | null = null) => as(ann, () => products.createProduct(tenant, { name, sku: `${name}-${stamp}`, gst_rate: 5, price_in_paise: 100, section_id }));
  const names = async (opts: { section?: string; q?: string }, user = ann) => (await as(user, () => products.getProducts(tenant, opts))).products.map((p) => p.name);
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('picture')]);
  const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('picture')]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name, plan) VALUES ('Sections A', 'standard'), ('Sections B', 'free') RETURNING id`)).map((r) => r.id);
    [ann, raj, zed] = (await q(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.sec${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    role = (await q(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Counter') RETURNING id`, [tenant]))[0].id;
    await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, raj]);
    db = new DatabaseService();
    await db.onModuleInit();
    sections = new SectionsService(db);
    photos = new PhotosService(db, new PostgresFileStorage(db));
    products = new ProductsService(db);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('lists the products of a section with those inside it, of none, and by a search in it', async () => {
    const sarees = await add('Sarees'), silk = await add('Silk', sarees.id), fabric = await add('Fabric');
    await product('Banarasi', silk.id);
    await product('Cotton saree', sarees.id);
    await product('Raw silk', fabric.id);
    await product('Thread 100%');
    expect(await names({ section: sarees.id })).toEqual(['Banarasi', 'Cotton saree']);
    expect(await names({ section: silk.id })).toEqual(['Banarasi']);
    expect(await names({ section: 'none' })).toEqual(['Thread 100%']);
    expect(await names({ q: 'SILK' })).toEqual(['Raw silk']);
    expect(await names({ q: 'cot', section: sarees.id })).toEqual(['Cotton saree']);
    expect(await names({ q: '100%' })).toEqual(['Thread 100%']);
    expect(await names({ q: '%' })).toEqual(['Thread 100%']);
    await expect(names({ section: 'x' })).rejects.toThrow('does not exist');
    const l = await as(ann, () => sections.list(ctx(ann)));
    expect(l.sections.map((s) => [s.name, s.products])).toEqual([['Fabric', 1], ['Sarees', 1], ['Silk', 1]]);
    expect(l.without_section).toBe(1);
  });

  it('refuses the same name in one place, a section inside itself, and too many levels', async () => {
    const a = await add('Level 1'), b = await add('Level 2', a.id), c = await add('Level 3', b.id), d = await add('Level 4', c.id);
    await expect(add('level 1')).rejects.toThrow('already a section with this name');
    await expect(add('  ')).rejects.toThrow('name');
    await expect(add('A / B')).rejects.toThrow('slash');
    await add('Level 1', a.id);
    await expect(as(ann, () => sections.update(ctx(ann), a.id, { parent_id: c.id }))).rejects.toThrow('into itself');
    await expect(as(ann, () => sections.update(ctx(ann), a.id, { parent_id: a.id }))).rejects.toThrow('into itself');
    const e = await add('Level 5', d.id);
    await expect(add('Level 6', e.id)).rejects.toThrow('at most 5 deep');
    const top = await add('Top');
    await expect(as(ann, () => sections.update(ctx(ann), a.id, { parent_id: top.id }))).rejects.toThrow('at most 5 deep');
    expect((await as(ann, () => sections.update(ctx(ann), e.id, { parent_id: null, name: 'Loose' }))).parent_id).toBeNull();
  });

  it('moves what was in a removed section one level up and deletes no product', async () => {
    const a = await add('Gifts'), b = await add('Boxes', a.id), same = await add('Boxes', b.id);
    const p = await product('Red box', b.id), deep = await product('Tiny box', same.id);
    expect(await as(ann, () => sections.remove(ctx(ann), b.id))).toEqual({ deleted: true, products_moved: 1 });
    const now = await as(ann, () => sections.list(ctx(ann)));
    expect(now.sections.find((s) => s.id === same.id)).toMatchObject({ name: 'Boxes', parent_id: a.id });
    expect((await as(ann, () => products.getProduct(tenant, p.id)))?.section_id).toBe(a.id);
    expect((await as(ann, () => products.getProduct(tenant, deep.id)))?.section_id).toBe(same.id);
    await add('Boxes');
    await expect(as(ann, () => sections.remove(ctx(ann), a.id))).rejects.toThrow('“Boxes” would move up');
    await expect(as(ann, () => sections.remove(ctx(ann), b.id))).rejects.toThrow('not found');
  });

  it('is changed only with the right to edit products, and seen only with the right to see them', async () => {
    const s = await add('Guarded'), p = await product('Guarded thing', s.id);
    await only('catalog_view');
    expect((await as(raj, () => sections.list(ctx(raj)))).sections.length).toBeGreaterThan(0);
    await expect(add('Mine', null, raj)).rejects.toThrow('permission');
    await expect(as(raj, () => sections.remove(ctx(raj), s.id))).rejects.toThrow('permission');
    await expect(as(raj, () => photos.set(ctx(raj), p.id, PNG))).rejects.toThrow('edit products');
    await expect(db.query(`INSERT INTO product_sections (tenant_id, name) VALUES ($1, 'Mine')`, [tenant], ctx(raj))).rejects.toThrow(/row-level security/);
    expect((await db.query(`UPDATE product_sections SET name = 'Mine' WHERE id = $1 RETURNING id`, [s.id], ctx(raj))).rows).toEqual([]);
    await expect(as(raj, () => products.updateProduct(tenant, p.id, { section_id: null }))).rejects.toThrow('edit products');
    await only();
    await expect(as(raj, () => sections.list(ctx(raj)))).rejects.toThrow('see the product catalogue');
    await expect(as(raj, () => photos.read(ctx(raj), p.id))).rejects.toThrow('see the product catalogue');
    expect((await db.query('SELECT 1 FROM product_sections', [], ctx(raj))).rows).toEqual([]);
  });

  it('keeps a photo by its bytes, replaces it without leaving the old one, and shows it on record lines', async () => {
    const p = await product('Pictured');
    expect(p.has_photo).toBe(false);
    await expect(as(ann, () => photos.read(ctx(ann), p.id))).rejects.toThrow('no photo');
    await expect(as(ann, () => photos.set(ctx(ann), p.id, Buffer.from('<svg onload=alert(1)>')))).rejects.toThrow('PNG or JPEG');
    await expect(as(ann, () => photos.set(ctx(ann), p.id, Buffer.concat([PNG, Buffer.alloc(MAX_PHOTO_BYTES)])))).rejects.toThrow('under 2 MB');
    await as(ann, () => photos.set(ctx(ann), p.id, PNG));
    await as(ann, () => photos.set(ctx(ann), p.id, JPG));
    const f = await as(ann, () => photos.read(ctx(ann), p.id));
    expect(f.contentType).toBe('image/jpeg');
    expect(f.data.equals(JPG)).toBe(true);
    const files = () => q(`SELECT 1 FROM stored_files WHERE tenant_id = $1 AND key LIKE '%/products/%'`, [tenant]);
    expect(await files()).toHaveLength(1);
    const pipeline = (await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'S', true) RETURNING id`, [tenant]))[0].id;
    const stage = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline]))[0].id;
    const deal = (await q(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id) VALUES ($1, $2, $3, 'D', $4) RETURNING id`, [tenant, pipeline, stage, ann]))[0].id;
    const lines = await as(ann, () => new RecordProductsService(db).addLine(ctx(ann), 'deals', deal, { product_id: p.id }));
    expect(lines.lines[0].has_photo).toBe(true);
    await as(ann, () => photos.clear(ctx(ann), p.id));
    expect(await files()).toHaveLength(0);
    expect((await as(ann, () => products.getProduct(tenant, p.id)))?.has_photo).toBe(false);
  });

  it('imports and exports the section by its path, making a new one only for somebody who may', async () => {
    await only('catalog_view', 'catalog_import', 'catalog_create');
    const rows = [{ name: 'Imported A', price: '10', section: 'sarees/ silk' }, { name: 'Imported B', price: '10', section: 'New / Deep' }];
    const r = await as(raj, () => products.importRows(tenant, { rows }));
    expect(r).toMatchObject({ created: 1, errors: [{ row: 3, message: 'There is no section “New / Deep”' }] });
    const o = await as(ann, () => products.importRows(tenant, { rows: [rows[1], { name: 'Imported C', price: '1', section: 'new/deep' }, { name: 'Too deep', price: '1', section: 'a/b/c/d/e/f' }] }));
    expect(o).toMatchObject({ created: 2, errors: [{ row: 4 }] });
    const deep = (await as(ann, () => sections.list(ctx(ann)))).sections.find((s) => s.name === 'Deep')!;
    expect(await names({ section: deep.id })).toEqual(['Imported B', 'Imported C']);
    const f = (await as(ann, () => products.exportFile(tenant, { format: 'csv', section: deep.id }))) as { csv?: string; rows: number };
    expect(f.rows).toBe(2);
    expect(f.csv).toContain('New / Deep');
  });

  it('stays inside its company', async () => {
    const s = await add('Ours'), p = await product('Ours only', s.id);
    await as(ann, () => photos.set(ctx(ann), p.id, PNG));
    const zctx = ctx(zed, other);
    expect((await as(zed, () => sections.list(zctx), other)).sections).toEqual([]);
    await expect(as(zed, () => sections.update(zctx, s.id, { name: 'Theirs' }), other)).rejects.toThrow('not found');
    await expect(as(zed, () => sections.create(zctx, { name: 'X', parent_id: s.id }), other)).rejects.toThrow('does not exist');
    await expect(as(zed, () => products.createProduct(other, { name: 'X', sku: 'X', gst_rate: 5, price_in_paise: 1, section_id: s.id }), other)).rejects.toThrow('does not exist');
    await expect(as(zed, () => photos.read(zctx, p.id), other)).rejects.toThrow('not found');
    // Even around the API the pair of company and section does not match.
    await expect(q(`INSERT INTO products (tenant_id, name, sku, price_in_paise, section_id) VALUES ($1, 'X', 'Y', 1, $2)`, [other, s.id])).rejects.toThrow(/foreign key/);
  });
});
