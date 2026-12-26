import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { requestWho } from '../src/common/request-context.js';
import { DatabaseService } from '../src/database/database.service.js';
import { DocumentImportService, MAX_DOCUMENTS } from '../src/invoices/document-import.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';

/** Quotes and invoices from a sheet (CRM-34, CRM-39) on the real database. Raj's one role is what the tests change; Zed owns another company. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Import of quotes and invoices (CRM-34, CRM-39)', () => {
  let admin: Pool, db: DatabaseService, importer: DocumentImportService;
  let tenant: string, other: string, ann: string, raj: string, zed: string, role: string, asha: string, silk: string;
  const stamp = Date.now();
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const run = (kind: string, rows: Record<string, unknown>[], extra: Record<string, unknown> = {}, user = ann, t = tenant) =>
    requestWho.run({ tenantId: t, userId: user }, () => importer.importRows({ tenantId: t, userId: user }, { kind, rows, ...extra }));
  const docs = (kind: string, t = tenant) => q(
    `SELECT i.*, i.invoice_date::text AS day, i.due_date::text AS last, (SELECT count(*)::int FROM invoice_line_items l WHERE l.invoice_id = i.id) AS lines
       FROM invoices i WHERE i.tenant_id = $1 AND i.invoice_type = $2 ORDER BY i.created_at, i.invoice_number`, [t, kind]);
  const level = (entity: string, action: string, l: string) => q(
    `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (role_id, entity, action) DO UPDATE SET level = EXCLUDED.level`, [role, tenant, entity, action, l]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name, plan, state) VALUES ('Doc import A', 'standard', '27'), ('Doc import B', 'standard', '27') RETURNING id`)).map((r) => r.id);
    [ann, raj, zed] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann Rao'), ($2, 'x', 'Raj Nair'), ($3, 'x', 'Zed') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.docimp${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    role = (await q(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Seller') RETURNING id`, [tenant]))[0].id;
    await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, raj]);
    await q(`INSERT INTO companies (tenant_id, name, state_code, owner_id) VALUES ($1, 'Surat Mill', '24', $2)`, [tenant, ann]);
    asha = (await q(`INSERT INTO contacts (tenant_id, first_name, last_name, owner_id) VALUES ($1, 'Asha', 'Shah', $2) RETURNING id`, [tenant, ann]))[0].id;
    silk = (await q(`INSERT INTO products (tenant_id, name, sku, gst_rate, price_in_paise, unit) VALUES ($1, 'Silk', 'S-1', 5, 120000, 'metre') RETURNING id`, [tenant]))[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    importer = new DocumentImportService(db, new InvoicesService(db));
  });
  beforeEach(async () => {
    await q('DELETE FROM invoices WHERE tenant_id = ANY($1::uuid[])', [[tenant, other]]);
    for (const e of ['quote', 'invoice', 'contact', 'company']) for (const a of ['read', 'add', 'edit', 'import']) await level(e, a, 'all');
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('makes one draft of the rows with one number, with its lines, dates, owner and the number it had', async () => {
    const r = await run('invoice', [
      { number: 'OLD/1', contact: 'Asha Shah', date: '01-04-2026', due_date: '30-04-2026', owner: 'raj nair', notes: 'By hand', item: 'Silk', quantity: '2' },
      { number: 'OLD/2', company: 'Surat Mill', item: 'Loom', quantity: '1', price: '₹1,00,000', gst: '18%', hsn: '8446', unit: 'piece' },
      { number: 'old/1', contact: 'asha  shah', item: 'Stitching', price: '50.50', gst: '0' },
    ]);
    expect(r).toMatchObject({ created: 2, contacts_created: 0, companies_created: 0, errors: [], skipped: [] });
    const all = await docs('invoice');
    const one = all.find((d) => d.import_number === 'OLD/1')!, two = all.find((d) => d.import_number === 'OLD/2')!;
    expect(one).toMatchObject({ status: 'draft', contact_id: asha, owner_id: raj, day: '2026-04-01', last: '2026-04-30', notes: 'By hand', lines: 2 });
    expect(two).toMatchObject({ status: 'draft', bill_to_name: 'Surat Mill', contact_id: null, owner_id: ann, lines: 1 });
    const items = await q('SELECT product_id, description, quantity::float AS n, unit_price_in_paise::int AS p, gst_rate::float AS g, hsn_sac_code AS h FROM invoice_line_items WHERE invoice_id = ANY($1::uuid[])', [[one.id, two.id]]);
    expect(items).toEqual(expect.arrayContaining([
      { product_id: silk, description: 'Silk', n: 2, p: 120000, g: 5, h: null },
      { product_id: null, description: 'Stitching', n: 1, p: 5050, g: 0, h: null },
      { product_id: null, description: 'Loom', n: 1, p: 10000000, g: 18, h: '8446' },
    ]));
    // 1,200 × 2 with 5% GST and 50.50 without.
    expect(Number(one.total_in_paise)).toBe(252000 + 5050);
  });

  it('gives each document the company’s next number, without a gap for a row that was left out', async () => {
    const r = await run('invoice', [
      { number: 'A', contact: 'Asha Shah', item: 'Silk' },
      { number: 'B', contact: 'Asha Shah', item: 'Silk' },
      { number: 'B', contact: 'Asha Shah', item: 'No rate here' },
      { number: 'C', contact: 'Asha Shah', item: 'Silk', gst: '7' },
      { number: 'D', contact: 'Asha Shah', item: 'Silk' },
    ]);
    expect(r.created).toBe(2);
    expect(r.errors.map((e) => e.row)).toEqual([4, 5]);
    expect(r.errors[0].message).toBe('Rate is empty');
    const all = await docs('invoice');
    expect(all.map((d) => d.import_number).sort()).toEqual(['A', 'D']);
    const n = all.map((d) => Number(/(\d+)$/.exec(d.invoice_number)![1])).sort((a, b) => a - b);
    expect(n[1] - n[0]).toBe(1);
  });

  it('leaves out a document that was brought in before, unless it is wanted twice', async () => {
    const sheet = [{ number: 'Q-7', contact: 'Asha Shah', item: 'Silk' }, { contact: 'Asha Shah', item: 'Silk' }];
    expect(await run('quote', sheet)).toMatchObject({ created: 2, skipped: [] });
    expect(await run('quote', [{ ...sheet[0], number: 'q-7' }])).toMatchObject({ created: 0, skipped: [{ row: 2, name: 'q-7' }] });
    // The same number among the invoices is another document.
    expect((await run('invoice', [sheet[0]])).created).toBe(1);
    expect((await run('quote', [sheet[0]], { skip_existing: false })).created).toBe(1);
    expect((await docs('quote')).length).toBe(3);
  });

  it('adds a new client once, also when its first document could not go in, and only when it may', async () => {
    const r = await run('quote', [
      { number: '1', contact: 'Nila Das', phone: '9812345601', item: 'Silk', gst: '7' },
      { number: '2', contact: 'Nila Das', phone: '9812345601', item: 'Silk' },
      { number: '3', contact: 'Nila Das', phone: '+91 98123 45601', item: 'Silk' },
    ]);
    expect(r).toMatchObject({ created: 2, contacts_created: 1 });
    expect(r.errors.map((e) => e.row)).toEqual([2]);
    const nila = await q(`SELECT id FROM contacts WHERE tenant_id = $1 AND first_name = 'Nila'`, [tenant]);
    expect(nila.length).toBe(1);
    expect((await docs('quote')).every((d) => d.contact_id === nila[0].id)).toBe(true);
    const no = await run('quote', [{ contact: 'Omar Ali', phone: '9812345602', item: 'Silk' }], { create_clients: false });
    expect(no).toMatchObject({ created: 0 });
    expect(no.errors.length).toBe(1);
    await level('contact', 'add', 'none');
    expect(await run('quote', [{ contact: 'Omar Ali', phone: '9812345602', item: 'Silk' }], {}, raj)).toMatchObject({ created: 0, contacts_created: 0 });
    expect((await q(`SELECT 1 FROM contacts WHERE tenant_id = $1 AND first_name = 'Omar'`, [tenant])).length).toBe(0);
  });

  it('names what is wrong with a row', async () => {
    const why = async (...rows: Record<string, unknown>[]) => (await run('invoice', rows)).errors[0]?.message;
    expect(await why({ item: 'Silk' })).toMatch(/no customer/);
    expect(await why({ number: 'X', contact: 'Asha Shah', item: '' })).toBe('Item is empty');
    expect(await why({ number: 'X', contact: 'Asha Shah', item: 'Silk', quantity: 'two' })).toMatch(/Quantity: “two” is not a number/);
    expect(await why({ number: 'X', contact: 'Asha Shah', item: 'Silk', hsn: '12' })).toMatch(/HSN\/SAC/);
    expect(await why({ number: 'X', contact: 'Asha Shah', item: 'Silk', date: '01-04-2026' }, { number: 'X', item: 'Silk', date: '02-04-2026' })).toMatch(/Date is not the same on every row of X/);
    expect(await why({ number: 'X', contact: 'Asha Shah', company: 'Surat Mill', item: 'Silk' })).toMatch(/not linked to this company/);
    expect((await docs('invoice')).length).toBe(0);
  });

  it('needs the right to import and to add, and takes a limited number', async () => {
    const row = [{ contact: 'Asha Shah', item: 'Silk' }];
    await level('invoice', 'import', 'none');
    await expect(run('invoice', row, {}, raj)).rejects.toThrow(/permission to import invoices/);
    expect((await run('quote', row, {}, raj)).created).toBe(1);
    await level('invoice', 'import', 'all');
    await level('invoice', 'add', 'none');
    await expect(run('invoice', row, {}, raj)).rejects.toThrow(/permission/);
    await expect(run('bill', row)).rejects.toThrow(/quotes or invoices/);
    await expect(run('quote', Array.from({ length: MAX_DOCUMENTS + 1 }, () => row[0]))).rejects.toThrow(/at most 500 quotes/);
  });

  it('does not see another company’s clients, products or numbers', async () => {
    await run('invoice', [{ number: 'OLD/1', contact: 'Asha Shah', item: 'Silk' }]);
    expect((await run('invoice', [{ number: 'OLD/1', contact: 'Asha Shah', phone: '9812345699', item: 'Silk' }], {}, zed, other)).errors[0].message).toBe('Rate is empty');
    expect(await run('invoice', [{ number: 'OLD/1', contact: 'Asha Shah', phone: '9812345699', item: 'Silk', price: '10' }], {}, zed, other)).toMatchObject({ created: 1, contacts_created: 1, skipped: [] });
    const [theirs] = await docs('invoice', other);
    expect(theirs.contact_id).not.toBe(asha);
    expect((await q('SELECT product_id FROM invoice_line_items WHERE invoice_id = $1', [theirs.id]))[0].product_id).toBe(null);
  });
});
