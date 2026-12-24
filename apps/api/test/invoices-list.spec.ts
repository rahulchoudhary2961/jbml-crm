import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { ExportsService } from '../src/exports/exports.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { SavedViewsService } from '../src/views/saved-views.service.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * The quote and invoice lists (CRM-34), on the real database with row-level security and CRM roles on.
 * Mia is a Sales manager (reads everything); Raj and Sue are Employees (their own documents).
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Quote and invoice lists', () => {
  let admin: Pool;
  let db: DatabaseService;
  let invoices: InvoicesService, cf: CustomFieldsService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const make = async (userId: string, type: 'quote' | 'invoice', set: { name?: string; total?: number; paid?: number; status?: string; pay?: string; date?: string; due?: string }) => {
    const inv = await as(userId, () => invoices.createInvoice(tenant, { invoice_type: type } as any, userId));
    await admin.query(
      `UPDATE invoices SET bill_to_name = COALESCE($2, bill_to_name), total_in_paise = COALESCE($3, total_in_paise), paid_amount_in_paise = COALESCE($4, paid_amount_in_paise),
              status = COALESCE($5, status), payment_status = COALESCE($6, payment_status), invoice_date = COALESCE($7::date, invoice_date), due_date = COALESCE($8::date, due_date) WHERE id = $1`,
      [inv.id, set.name ?? null, set.total ?? null, set.paid ?? null, set.status ?? null, set.pay ?? null, set.date ?? null, set.due ?? null]
    );
    return inv.id as string;
  };
  const numbers = async (userId: string, raw: Record<string, unknown>) => (await as(userId, () => invoices.list(ctx(userId), raw, { take: 200 }))).invoices.map((i: { bill_to_name: string }) => i.bill_to_name);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Invoice List A'), ('Invoice List B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue] = (
      await admin.query(
        `INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`,
        ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.ilist${stamp}@example.com`)
      )
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member')`, [ann, mia, raj, sue, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    cf = new CustomFieldsService(db);
    invoices = new InvoicesService(db, cf);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('filters, searches, sorts and pages on the server, and works out unpaid and overdue by India\'s date', async () => {
    const tomorrow = (await admin.query(`SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + 1)::text AS d`)).rows[0].d;
    const yesterday = (await admin.query(`SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date - 1)::text AS d`)).rows[0].d;
    await make(raj, 'invoice', { name: 'Late Co', total: 100000, paid: 0, status: 'sent', pay: 'unpaid', date: '2031-01-05', due: yesterday });
    await make(raj, 'invoice', { name: 'Early Co', total: 50000, paid: 20000, status: 'sent', pay: 'partial', date: '2031-01-10', due: tomorrow });
    await make(sue, 'invoice', { name: 'Paid Co', total: 70000, paid: 70000, status: 'paid', pay: 'paid', date: '2031-02-01', due: yesterday });
    await make(sue, 'invoice', { name: 'Gone Co', total: 30000, paid: 0, status: 'cancelled', pay: 'unpaid', date: '2031-02-02', due: yesterday });
    await make(raj, 'quote', { name: 'Quote Co', total: 90000, status: 'sent', date: '2031-01-20' });
    expect((await numbers(mia, { type: 'invoice', sort: 'total', dir: 'desc' }))).toEqual(['Late Co', 'Paid Co', 'Early Co', 'Gone Co']);
    expect(await numbers(mia, { type: 'quote' })).toEqual(['Quote Co']);
    expect(await numbers(mia, { type: 'invoice', search: 'early' })).toEqual(['Early Co']);
    const num = (await as(mia, () => invoices.list(ctx(mia), { type: 'invoice', search: 'Late' }))).invoices[0].invoice_number as string;
    expect(await numbers(mia, { type: 'invoice', search: num })).toEqual(['Late Co']);
    // Not paid excludes paid and cancelled; overdue needs a past due date too.
    expect((await numbers(mia, { type: 'invoice', status: 'unpaid', sort: 'total', dir: 'desc' }))).toEqual(['Late Co', 'Early Co']);
    expect(await numbers(mia, { type: 'invoice', status: 'overdue' })).toEqual(['Late Co']);
    expect(await numbers(mia, { type: 'invoice', status: 'paid' })).toEqual(['Paid Co']);
    expect(await numbers(mia, { type: 'invoice', from: '2031-01-06', to: '2031-01-31' })).toEqual(['Early Co']);
    expect(await numbers(mia, { type: 'invoice', owner: sue, sort: 'total' })).toEqual(['Paid Co', 'Gone Co']);
    expect(await numbers(mia, { type: 'invoice', sort: 'date', dir: 'asc' })).toEqual(['Late Co', 'Early Co', 'Paid Co', 'Gone Co']);
    // Employees see only their own; another company none.
    expect(await numbers(sue, { type: 'invoice', sort: 'total' })).toEqual(['Paid Co', 'Gone Co']);
    expect((await db.query('SELECT id FROM invoices', [], { tenantId: other })).rows).toEqual([]);
    // Bad input.
    await expect(as(mia, () => invoices.list(ctx(mia), { type: 'receipt' }))).rejects.toBeInstanceOf(BadRequestException);
    await expect(as(mia, () => invoices.list(ctx(mia), { type: 'quote', status: 'overdue' }))).rejects.toThrow(/Only invoices/);
    await expect(as(mia, () => invoices.list(ctx(mia), { sort: 'colour' }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reports the money figures over every invoice the person may see', async () => {
    await admin.query(`INSERT INTO invoice_payments (invoice_id, amount_in_paise, payment_method) SELECT id, total_in_paise, 'upi' FROM invoices WHERE tenant_id = $1 AND bill_to_name = 'Paid Co'`, [tenant]);
    const s = (await as(mia, () => invoices.list(ctx(mia), { type: 'invoice', status: 'paid' }))).stats as Record<string, number>;
    // Outstanding: Late 100000 + Early 30000 (20000 paid). Overdue: Late. Paid this month: Paid Co. Billed: all but the cancelled one.
    expect(s).toMatchObject({ outstanding: 130000, outstanding_count: 2, overdue: 100000, overdue_count: 1, paid_month: 70000, paid_month_count: 1, billed: 220000, billed_count: 3 });
    // The figures ignore the stage; an Employee's cover their own invoices only.
    expect(((await as(sue, () => invoices.list(ctx(sue), { type: 'invoice' }))).stats as Record<string, number>)).toMatchObject({ outstanding: 0, paid_month: 70000, billed: 70000 });
    expect((await as(mia, () => invoices.list(ctx(mia), { type: 'quote' }))).stats).toBeNull();
  });

  it('lets the money figures follow every filter but the stage', async () => {
    const stats = async (raw: Record<string, unknown>) => (await as(mia, () => invoices.list(ctx(mia), { type: 'invoice', ...raw }))).stats as Record<string, number>;
    expect(await stats({ search: 'Late' })).toMatchObject({ outstanding: 100000, overdue: 100000, paid_month: 0, billed: 100000, billed_count: 1 });
    expect(await stats({ owner: raj })).toMatchObject({ outstanding: 130000, outstanding_count: 2, billed: 150000 });
    expect(await stats({ from: '2031-01-06', to: '2031-01-31', status: 'overdue' })).toMatchObject({ outstanding: 30000, overdue: 0, billed_count: 1 });
    expect(await stats({ stage: 'paid' })).toEqual(await stats({}));
    expect(await stats({ search: 'nobody at all' })).toMatchObject({ outstanding: 0, billed: 0, billed_count: 0 });
  });

  it('filters the list, the board, the deadlines, the figures, the file and the bulk actions by custom fields alike, and sorts by them', async () => {
    const field = (entity: string, code: string, label: string, type: string, options = '[]', visible: string[] | null = null) =>
      admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, config, visible_to, position) VALUES ($1, $2, $3, $4, $5, $6, '{}', $7, 1)`, [tenant, entity, code, label, type, options, visible]);
    const [tier, value, secret, quoteText] = ['cf_aaaaaaaa01', 'cf_aaaaaaaa02', 'cf_aaaaaaaa03', 'cf_aaaaaaaa04'];
    await field('invoice', tier, 'Tier', 'list', '[{"code":"gold","label":"Gold"},{"code":"tin","label":"Tin"}]');
    await field('invoice', value, 'Order value', 'money');
    await field('invoice', secret, 'Margin', 'number', '[]', [ann]);
    await field('quote', quoteText, 'Site', 'text');
    const tomorrow = (await admin.query(`SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + 1)::text AS d`)).rows[0].d;
    const add = async (type: 'quote' | 'invoice', name: string, total: number, custom: Record<string, unknown>) => {
      const id = await make(mia, type, { name, total, due: tomorrow });
      await admin.query(`UPDATE invoices SET custom = $2 WHERE id = $1`, [id, JSON.stringify(custom)]);
      return id;
    };
    const g1 = await add('invoice', 'Cf Gold A', 1000, { [tier]: 'gold', [value]: 900000, [secret]: 5 });
    await add('invoice', 'Cf Gold B', 2000, { [tier]: 'gold', [value]: 100000, [secret]: 9 });
    await add('invoice', 'Cf Tin', 4000, { [tier]: 'tin', [value]: 500000 });
    await add('quote', 'Cf Quote', 500, { [quoteText]: 'Pune yard' });
    await add('quote', 'Cf Quote 2', 700, { [quoteText]: 'Delhi' });

    const gold = { type: 'invoice', [tier]: 'gold' };
    expect(await numbers(mia, { ...gold, sort: value, dir: 'asc' })).toEqual(['Cf Gold B', 'Cf Gold A']);
    expect(await numbers(mia, { ...gold, sort: value, dir: 'desc' })).toEqual(['Cf Gold A', 'Cf Gold B']);
    // Money is typed in rupees.
    expect(await numbers(mia, { type: 'invoice', [value]: '4000..6000' })).toEqual(['Cf Tin']);
    expect(await numbers(mia, { ...gold, search: 'gold b' })).toEqual(['Cf Gold B']);
    expect(await numbers(mia, { type: 'quote', [quoteText]: 'pune' })).toEqual(['Cf Quote']);
    expect((await as(mia, () => invoices.list(ctx(mia), gold))).stats).toMatchObject({ outstanding: 3000, billed: 3000, billed_count: 2 });

    const board = (await as(mia, () => invoices.board(ctx(mia), gold))) as { columns?: { total: number }[] };
    expect(JSON.stringify(board)).toContain('Cf Gold A');
    expect(JSON.stringify(board)).not.toContain('Cf Tin');
    const due = JSON.stringify(await as(mia, () => invoices.deadlines(ctx(mia), gold)));
    expect(due).toContain('Cf Gold B');
    expect(due).not.toContain('Cf Tin');

    const file = await as(mia, () => new ExportsService(db, cf, null as never, null as never, null as never, null as never, invoices).file(ctx(mia), 'invoices', gold));
    expect(file.rows).toBe(2);
    expect(file.csv).toContain('Cf Gold A');
    expect(file.csv).not.toContain('Cf Tin');

    // A change to many reaches exactly those the filter shows.
    const r = await as(mia, () => invoices.bulk(ctx(mia), { filter: gold, action: 'assign', owner_id: raj }));
    expect(r.updated).toBe(2);
    expect((await admin.query(`SELECT bill_to_name FROM invoices WHERE tenant_id = $1 AND owner_id = $2 AND bill_to_name LIKE 'Cf %' ORDER BY 1`, [tenant, raj])).rows.map((x) => x.bill_to_name)).toEqual(['Cf Gold A', 'Cf Gold B']);

    // A field Mia may not see does not filter her list, so an old view still opens; but it must not hand over everything.
    expect(await numbers(mia, { ...gold, [secret]: '9..' })).toHaveLength(2);
    expect(await numbers(ann, { ...gold, [secret]: '9..' })).toEqual(['Cf Gold B']);
    for (const code of [secret, 'cf_00000000ff']) {
      await expect(as(mia, () => invoices.bulk(ctx(mia), { filter: { ...gold, [code]: '9..' }, action: 'assign', owner_id: sue }))).rejects.toThrow(/no longer exists/);
      await expect(as(mia, () => invoices.list(ctx(mia), { ...gold, sort: code }))).rejects.toThrow(/sort must be one of/);
    }
    expect((await admin.query(`SELECT owner_id FROM invoices WHERE id = $1`, [g1])).rows[0].owner_id).toBe(raj);
  }, 60_000);

  it('sorts by payment, and keeps custom filters and the person\'s own column order in a saved view', async () => {
    const paid = (await as(mia, () => invoices.list(ctx(mia), { type: 'invoice', from: '2031-01-01', to: '2031-02-01', sort: 'payment' }))).invoices.map((i: { payment_status: string }) => i.payment_status);
    expect(paid).toEqual(['paid', 'partial', 'unpaid']);
    const views = new SavedViewsService(db);
    const saved = await as(mia, () => views.create(ctx(mia), { entity: 'quotes', name: 'Pune', filters: { search: 'cf', cf_aaaaaaaa04: 'pune' }, columns: ['cf_aaaaaaaa04', 'total', 'date', 'valid_until', 'client'], layout: 'list' }));
    expect(saved).toMatchObject({ filters: { search: 'cf', cf_aaaaaaaa04: 'pune' }, columns: ['cf_aaaaaaaa04', 'total', 'date', 'valid_until', 'client'] });
    const inv = await as(mia, () => views.create(ctx(mia), { entity: 'invoices', name: 'Owed', columns: ['payment', 'due', 'date'], layout: 'list' }));
    expect(inv.columns).toEqual(['payment', 'due', 'date']);
    // Views saved before the list had a column picker hold no columns, and still save that way.
    expect((await as(mia, () => views.create(ctx(mia), { entity: 'invoices', name: 'Old', columns: [], layout: 'board' }))).columns).toEqual([]);
  });

  it('pages a long list in a stable order with the real total', async () => {
    for (let i = 0; i < 60; i++) await make(mia, 'invoice', { name: `Bulk ${String(i).padStart(2, '0')}`, total: 1000 + (i % 7) });
    const seen: string[] = [];
    let total = 0;
    for (let skip = 0; skip < 60; skip += 25) {
      const r = await as(mia, () => invoices.list(ctx(mia), { type: 'invoice', search: 'Bulk ', sort: 'total' }, { skip, take: 25 }));
      total = r.total;
      seen.push(...r.invoices.map((x: { id: string }) => x.id));
    }
    expect(total).toBe(60);
    expect(new Set(seen).size).toBe(60);
    expect((await as(mia, () => invoices.list(ctx(mia), { type: 'invoice', search: 'Bulk ' }, { skip: 900, take: 25 }))).total).toBe(60);
    // Sixty numbered invoices are made one at a time (the number series is locked), so this one is given more time on a busy machine.
  }, 120_000);

  it('hands over many, deletes only quotes (an invoice is cancelled, never deleted), and keeps saved views', async () => {
    const q1 = await make(mia, 'quote', { name: 'Bulkq 1' });
    const q2 = await make(mia, 'quote', { name: 'Bulkq 2' });
    const r = await as(mia, () => invoices.bulk(ctx(mia), { filter: { type: 'quote', search: 'Bulkq' }, action: 'assign', owner_id: raj }));
    expect(r.updated).toBe(2);
    expect((await admin.query(`SELECT owner_id FROM invoices WHERE id = ANY($1::uuid[])`, [[q1, q2]])).rows.map((x) => x.owner_id)).toEqual([raj, raj]);
    const del = await as(mia, () => invoices.bulk(ctx(mia), { filter: { type: 'quote', search: 'Bulkq' }, action: 'delete' }));
    expect(del.updated).toBe(2);
    expect(await numbers(mia, { type: 'quote', search: 'Bulkq' })).toEqual([]);
    // Invoices are left as they were, and named.
    const inv = (await as(mia, () => invoices.list(ctx(mia), { type: 'invoice', search: 'Bulk 01' }))).invoices[0].id as string;
    const keep = await as(mia, () => invoices.bulk(ctx(mia), { ids: [inv], action: 'delete' }));
    expect(keep.updated).toBe(0);
    expect(keep.skipped.map((s) => s.id)).toEqual([inv]);
  });
});
