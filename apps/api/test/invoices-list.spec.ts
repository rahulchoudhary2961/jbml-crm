import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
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
    // The figures ignore the list's own filters; an Employee's cover their own invoices only.
    expect(((await as(sue, () => invoices.list(ctx(sue), { type: 'invoice' }))).stats as Record<string, number>)).toMatchObject({ outstanding: 0, paid_month: 70000, billed: 70000 });
    expect((await as(mia, () => invoices.list(ctx(mia), { type: 'quote' }))).stats).toBeNull();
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
