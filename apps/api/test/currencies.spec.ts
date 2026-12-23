import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { FunnelsService } from '../src/reports/funnels.service.js';
import { ReportsService } from '../src/reports/reports.service.js';
import { RecordProductsService } from '../src/record-products/record-products.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { CurrenciesService } from '../src/currencies/currencies.service.js';
import { formatMoney } from '../src/common/money.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Currencies and units (CRM-42) on the real database. Ann owns company A; Raj is an Employee there (no settings rights). Company B
 * must never see or use company A's currencies. USD is worth ₹80 from 1 Jan 2026, ₹95 from 1 Apr and ₹90 from 1 Jun.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Currencies and units', () => {
  let admin: Pool;
  let db: DatabaseService;
  let currencies: CurrenciesService, deals: DealsService, leads: LeadsService, funnels: FunnelsService, reports: ReportsService;
  let products: RecordProductsService, invoices: InvoicesService;
  let tenant: string, other: string, ann: string, raj: string, bob: string;
  let pipeline: string, s1: string, s2: string;
  const stamp = Date.now();
  const A = (userId: string) => ({ tenantId: tenant, userId });
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Cur A'), ('Cur B') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, bob] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'bob'].map((n) => `${n}.cur${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member'), ($4, $5, 'owner')`, [ann, raj, tenant, bob, other]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    currencies = new CurrenciesService(db);
    deals = new DealsService(db, { notify: vi.fn() } as any, cf);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    funnels = new FunnelsService(db);
    reports = new ReportsService(db);
    products = new RecordProductsService(db);
    invoices = new InvoicesService(db, cf);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    [s1, s2] = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Talking', 2, 50, '[]') RETURNING id`, [pipeline])).rows.map((r) => r.id);
  });

  afterAll(async () => {
    // A catalogue product referenced by an invoice line item outlives the tenant cascade (invoice_line_items.product_id has no
    // ON DELETE action, since the app only ever soft-deletes products); drop the line items first so the cascade can finish.
    await admin.query('DELETE FROM invoice_line_items WHERE invoice_id IN (SELECT id FROM invoices WHERE tenant_id IN ($1, $2))', [tenant, other]);
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, bob]);
    await admin.end();
    await db.onModuleDestroy();
  });

  describe('the list and its rates', () => {
    it('every company starts with INR, which cannot be changed or removed', async () => {
      const l = await as(ann, () => currencies.list(A(ann)));
      expect(l.currencies.map((c: any) => c.code)).toEqual(['INR']);
      expect(l.currencies[0]).toMatchObject({ symbol: '₹', decimals: 2, is_base: true });
      await expect(as(ann, () => currencies.remove(A(ann), 'INR'))).rejects.toThrow(/base currency/);
      await expect(as(ann, () => currencies.update(A(ann), 'INR', { decimals: 0 }))).rejects.toThrow(/base currency/);
      await expect(as(ann, () => currencies.create(A(ann), { code: 'INR', rate: '1' }))).rejects.toThrow(/already the base/);
    });

    it('adding a currency needs a rate and the CRM settings right', async () => {
      await expect(as(ann, () => currencies.create(A(ann), { code: 'USD' }))).rejects.toThrow(/rate must be/);
      await expect(as(raj, () => currencies.create(A(raj), { code: 'USD', rate: '80', rate_date: '2026-01-01' }))).rejects.toThrow(/permission/);
      const l = await as(ann, () => currencies.create(A(ann), { code: 'usd', rate: '80', rate_date: '2026-01-01' }));
      expect(l.currencies.find((c: any) => c.code === 'USD')).toMatchObject({ name: 'US dollar', symbol: '$', decimals: 2 });
      await expect(as(ann, () => currencies.create(A(ann), { code: 'USD', rate: '81' }))).rejects.toThrow(/already in the list/);
      await as(ann, () => currencies.create(A(ann), { code: 'EUR', rate: '90.5', rate_date: '2026-01-01' }));
      // Everyone can read the list, to pick a currency on a deal.
      expect((await as(raj, () => currencies.list(A(raj)))).currencies.map((c: any) => c.code)).toEqual(['INR', 'USD', 'EUR']);
      await expect(as(raj, () => currencies.setRate(A(raj), 'USD', { rate: '99' }))).rejects.toThrow(/permission/);
    });

    it('keeps the rate history by date: each day uses the latest rate from that day or before', async () => {
      await as(ann, () => currencies.setRate(A(ann), 'USD', { rate: '95', rate_date: '2026-04-01' }));
      await as(ann, () => currencies.setRate(A(ann), 'USD', { rate: '90', rate_date: '2026-06-01' }));
      await expect(as(ann, () => currencies.setRate(A(ann), 'USD', { rate: '90', rate_date: '2999-01-01' }))).rejects.toThrow(/not later/);
      await expect(as(ann, () => currencies.setRate(A(ann), 'USD', { rate: '-1' }))).rejects.toThrow(/above 0/);
      const r = await as(ann, () => currencies.rates(A(ann), 'USD'));
      expect(r.rates.map((x: any) => [x.rate_date, Number(x.rate)])).toEqual([['2026-06-01', 90], ['2026-04-01', 95], ['2026-01-01', 80]]);
      const on = async (d: string) => Number((await db.query(`SELECT crm_to_inr(10000, 'USD', $1::date) AS v`, [d], A(ann))).rows[0].v);
      // $100.00 is 10000 cents: ₹8,000 (800000 paise) in March, ₹9,500 in May, ₹9,000 from June; before the first rate, the first rate.
      expect(await on('2026-03-10')).toBe(800000);
      expect(await on('2026-05-31')).toBe(950000);
      expect(await on('2026-12-22')).toBe(900000);
      expect(await on('2025-06-01')).toBe(800000);
      // One rate per day: the same day again replaces it; the last rate cannot be removed.
      await as(ann, () => currencies.setRate(A(ann), 'EUR', { rate: '91', rate_date: '2026-01-01' }));
      expect((await as(ann, () => currencies.rates(A(ann), 'EUR'))).rates).toHaveLength(1);
      await expect(as(ann, () => currencies.removeRate(A(ann), 'EUR', '2026-01-01'))).rejects.toThrow(/at least one rate/);
    });
  });

  describe('deals in other currencies', () => {
    let usdWon: string;

    it('a deal is INR unless another of the company’s active currencies is chosen', async () => {
      const inr = await as(ann, () => deals.createDeal(A(ann), { name: 'Rupee deal', pipeline_id: pipeline, value: 5000000 }));
      expect(inr.currency).toBe('INR');
      await expect(as(ann, () => deals.createDeal(A(ann), { name: 'Yen', pipeline_id: pipeline, value: 1, currency: 'JPY' }))).rejects.toThrow(/not one of your currencies/);
      await as(ann, () => currencies.update(A(ann), 'EUR', { is_active: false }));
      await expect(as(ann, () => deals.createDeal(A(ann), { name: 'Euro', pipeline_id: pipeline, value: 1, currency: 'EUR' }))).rejects.toThrow(/switched off/);
      await as(ann, () => currencies.update(A(ann), 'EUR', { is_active: true }));
      const usd = await as(ann, () => deals.createDeal(A(ann), { name: 'Dollar deal', pipeline_id: pipeline, stage_id: s2, value: 10000, currency: 'USD' }));
      expect(usd).toMatchObject({ currency: 'USD', value: 10000, value_inr: 900000 });
    });

    it('filters and sorts leads by value in ₹, whatever their currency', async () => {
      // $1,000 is more than ₹80,000 at any of the rates; the other lead is ₹2,000.
      const ids = (await admin.query(
        `INSERT INTO leads (tenant_id, name, owner_id, expected_value, currency) VALUES ($1, 'Value USD', $2, 100000, 'USD'), ($1, 'Value INR', $2, 200000, 'INR') RETURNING id`,
        [tenant, ann])).rows.map((r) => r.id);
      const names = async (q: Record<string, string>) => (await as(ann, () => leads.list(A(ann), q, { take: 50 }))).leads.map((l: any) => l.name).filter((n: string) => n.startsWith('Value '));
      expect(await names({ value_min: '5000000' })).toEqual(['Value USD']);
      expect(await names({ value_max: '500000' })).toEqual(['Value INR']);
      expect(await names({ sort: 'value', dir: 'desc' })).toEqual(['Value USD', 'Value INR']);
      await admin.query('DELETE FROM leads WHERE id = ANY($1)', [ids]);
    });

    it('a USD deal shows in reports at its ₹ value on its won date, even after the rate changes', async () => {
      usdWon = (await admin.query(
        `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, value, currency, status, status_updated_at, created_at)
         VALUES ($1, $2, $3, 'Export order', $4, 250000, 'USD', 'won', '2026-03-10T15:30:00+05:30', '2026-03-02T10:00:00+05:30') RETURNING id`,
        [tenant, pipeline, s2, ann])).rows[0].id;
      await admin.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, created_at) VALUES ($1, $2, 'created', 'Export order', '2026-03-02T10:00:00+05:30')`, [tenant, usdWon]);
      await admin.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, created_at) VALUES ($1, $2, 'status_change', 'open', 'won', '2026-03-10T15:30:00+05:30')`, [tenant, usdWon]);
      // $2,500.00 won on 10 Mar 2026 at ₹80 = ₹2,00,000.
      const expected = 20000000;
      const people = await as(ann, () => reports.people(A(ann), { from: '2026-03-01', to: '2026-03-31' }));
      expect(people.rows.find((r) => r.owner_id === ann)?.deals_won_value_in_paise).toBe(expected);
      const plan = await as(ann, () => reports.salesPlan(A(ann), { month: '2026-03' }));
      expect(plan.rows.find((r) => r.user_id === ann)?.actual_in_paise).toBe(expected);
      const f = await as(ann, () => funnels.funnel(A(ann), { kind: 'deals', mode: 'conversion', from: '2026-03-01', to: '2026-03-31', pipeline_id: pipeline }));
      expect(f.won).toEqual({ count: 1, value_in_paise: expected });
      // A new rate for March (and every later change) after the deal was won does not touch it: its day's rate was ₹80.
      await as(ann, () => currencies.setRate(A(ann), 'USD', { rate: '120', rate_date: '2026-03-11' }));
      const again = await as(ann, () => reports.people(A(ann), { from: '2026-03-01', to: '2026-03-31' }));
      expect(again.rows.find((r) => r.owner_id === ann)?.deals_won_value_in_paise).toBe(expected);
      await as(ann, () => currencies.removeRate(A(ann), 'USD', '2026-03-11'));
    });

    it("a pipeline's ₹ total adds deals in different currencies at today's rate", async () => {
      const list = await as(ann, () => deals.list(A(ann), { pipeline_id: pipeline, status: 'open' }));
      // ₹50,000 (5000000 paise) + $100.00 at ₹90 (900000 paise).
      expect(list.sums?.value).toBe(5000000 + 900000);
      const board = await as(ann, () => deals.board(A(ann), { pipeline_id: pipeline }));
      expect(board.stages[s1].value).toBe(5000000);
      expect(board.stages[s2].value).toBe(900000);
      // A row keeps its own currency and amount, with its ₹ value beside it.
      const usd = list.deals.find((d: any) => d.currency === 'USD') as any;
      expect(usd).toMatchObject({ value: 10000, value_inr: 900000 });
    });

    it("changing a deal's currency converts its amount at today's rate, and is refused while it has product lines", async () => {
      const d = await as(ann, () => deals.createDeal(A(ann), { name: 'Switch', pipeline_id: pipeline, value: 900000 }));
      // ₹9,000 is $100.00 at ₹90.
      const moved = await as(ann, () => deals.updateDeal(A(ann), d.id, { currency: 'USD' }));
      expect(moved).toMatchObject({ currency: 'USD', value: 10000 });
      const tl = (await admin.query(`SELECT activity_type, new_value, body FROM deal_activities WHERE deal_id = $1`, [d.id])).rows;
      expect(tl.some((a: any) => a.activity_type === 'currency_change' && a.new_value === 'USD')).toBe(true);
      await as(ann, () => products.addLine(A(ann), 'deals', d.id, { name: 'Consulting', quantity: 1, unit_price_in_paise: 5000 }));
      await expect(as(ann, () => deals.updateDeal(A(ann), d.id, { currency: 'INR' }))).rejects.toThrow(/Remove them before changing the currency/);
    });

    it("a catalogue product added to a USD deal is priced in dollars at today's rate, and a quote from it is in ₹", async () => {
      const prod = (await admin.query(`INSERT INTO products (tenant_id, name, sku, unit, price_in_paise, gst_rate) VALUES ($1, 'Widget', 'W-1', 'box', 1800000, 18) RETURNING id`, [tenant])).rows[0].id;
      const d = await as(ann, () => deals.createDeal(A(ann), { name: 'Widgets abroad', pipeline_id: pipeline, currency: 'USD' }));
      const p = await as(ann, () => products.addLine(A(ann), 'deals', d.id, { product_id: prod, quantity: 2 }));
      // ₹18,000 at ₹90 is $200.00 (20000 cents); two of them, plus 18% tax.
      expect(p.currency).toBe('USD');
      expect(p.lines[0]).toMatchObject({ unit_price_in_paise: 20000, line_total_in_paise: 40000, unit: 'box' });
      expect(p.totals.total).toBe(47200);
      const q = await as(ann, () => invoices.createInvoice(tenant, { invoice_type: 'quote', deal_id: d.id } as any, ann));
      const lines = (await admin.query(`SELECT unit_price_in_paise, line_total_in_paise FROM invoice_line_items WHERE invoice_id = $1`, [q.id])).rows;
      expect(lines.map((l) => [Number(l.unit_price_in_paise), Number(l.line_total_in_paise)])).toEqual([[1800000, 3600000]]);
      const tl = (await admin.query(`SELECT activity_type, new_value, body FROM deal_activities WHERE deal_id = $1`, [d.id])).rows;
      expect(tl.some((a: any) => /prices in ₹ at 1 USD = ₹90/.test(a.body ?? ''))).toBe(true);
    });

    it('a lead keeps its currency, and converting it gives a deal in the same currency', async () => {
      const lead = await as(ann, () => leads.createLead(tenant, { name: 'Overseas buyer', expected_value: 50000, currency: 'EUR' } as any, ann));
      expect(lead.currency).toBe('EUR');
      await expect(as(ann, () => leads.createLead(tenant, { name: 'X', currency: 'ABC' } as any, ann))).rejects.toThrow(/not one of your currencies/);
      const upd = await as(ann, () => leads.updateLead(tenant, lead.id, { currency: 'INR' } as any, ann));
      // €500.00 at ₹91 is ₹45,500.
      expect(upd).toMatchObject({ currency: 'INR', expected_value: 4550000 });
    });

    it('a recurring template and the deals it makes keep the source deal’s currency', async () => {
      const d = await as(ann, () => deals.createDeal(A(ann), { name: 'Monthly retainer', pipeline_id: pipeline, value: 30000, currency: 'USD' }));
      const t = (await admin.query(
        `INSERT INTO deal_recurring (tenant_id, source_deal_id, name, pipeline_id, stage_id, value, owner_id, unit, every, start_date, end_kind)
         VALUES ($1, $2, 'Monthly retainer', $3, $4, 30000, $5, 'months', 1, '2026-12-01', 'never') RETURNING id, currency`, [tenant, d.id, pipeline, s1, ann])).rows[0];
      expect(t.currency).toBe('USD');
      await admin.query(`SELECT crm_run_recurring_deals(now(), 31, ARRAY[$1]::uuid[])`, [tenant]);
      const made = (await admin.query(`SELECT d.currency, d.value FROM deal_recurring_runs r JOIN deals d ON d.id = r.deal_id WHERE r.template_id = $1`, [t.id])).rows;
      expect(made.length).toBeGreaterThan(0);
      expect(made.every((m) => m.currency === 'USD' && Number(m.value) === 30000)).toBe(true);
    });

    it('a currency in use can be switched off but not removed, and its decimals cannot change', async () => {
      await expect(as(ann, () => currencies.remove(A(ann), 'USD'))).rejects.toThrow(/Switch it off instead/);
      await expect(as(ann, () => currencies.update(A(ann), 'USD', { decimals: 0 }))).rejects.toThrow(/decimals cannot change/);
      await as(ann, () => currencies.create(A(ann), { code: 'JPY', rate: '0.55', rate_date: '2026-01-01' }));
      await as(ann, () => currencies.remove(A(ann), 'JPY'));
      expect((await as(ann, () => currencies.list(A(ann)))).currencies.map((c: any) => c.code)).not.toContain('JPY');
    });
  });

  describe('another company', () => {
    it('never sees or uses company A’s currencies and rates', async () => {
      const B = { tenantId: other, userId: bob };
      const l = await as(bob, () => currencies.list(B), other);
      expect(l.currencies.map((c: any) => c.code)).toEqual(['INR']);
      await expect(as(bob, () => currencies.rates(B, 'USD'), other)).rejects.toThrow(/not found/);
      // A's rate means nothing in B: no USD there, so no conversion.
      expect((await db.query(`SELECT crm_to_inr(10000, 'USD', '2026-06-01') AS v`, [], B)).rows[0].v).toBeNull();
      // The database refuses another company's currency outright (the currency must be one of the deal's own company).
      const bp = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'B', true) RETURNING id`, [other])).rows[0].id;
      await expect(admin.query(`INSERT INTO deals (tenant_id, pipeline_id, name, currency) VALUES ($1, $2, 'Sneaky', 'USD')`, [other, bp])).rejects.toThrow(/deals_currency_fk/);
    });
  });

  describe('units of measurement', () => {
    it('start with the usual units plus every unit already in use, and need the CRM settings right to change', async () => {
      const u = await as(ann, () => currencies.units(A(ann)));
      const codes = u.units.map((x: any) => x.code);
      expect(codes).toEqual(expect.arrayContaining(['piece', 'kg', 'hour', 'box']));
      await expect(as(raj, () => currencies.addUnit(A(raj), { code: 'roll', name: 'Roll' }))).rejects.toThrow(/permission/);
      const added = await as(ann, () => currencies.addUnit(A(ann), { code: 'roll', name: 'Roll' }));
      expect(added.units.map((x: any) => x.code)).toContain('roll');
      await expect(as(ann, () => currencies.addUnit(A(ann), { code: 'ROLL' }))).rejects.toThrow(/already in the list/);
    });

    it('renaming a unit renames it on the catalogue, and removing it leaves products as they are', async () => {
      const prod = (await admin.query(`INSERT INTO products (tenant_id, name, sku, unit, price_in_paise) VALUES ($1, 'Tape', 'T-1', 'roll', 5000) RETURNING id`, [tenant])).rows[0].id;
      const u = (await as(ann, () => currencies.units(A(ann)))).units.find((x: any) => x.code === 'roll');
      expect(u.in_use).toBe(true);
      await as(ann, () => currencies.updateUnit(A(ann), u.id, { code: 'rl', name: 'Roll' }));
      expect((await admin.query(`SELECT unit FROM products WHERE id = $1`, [prod])).rows[0].unit).toBe('rl');
      await as(ann, () => currencies.removeUnit(A(ann), u.id));
      expect((await admin.query(`SELECT unit FROM products WHERE id = $1`, [prod])).rows[0].unit).toBe('rl');
      // Company B has its own list.
      const b = await as(bob, () => currencies.units({ tenantId: other, userId: bob }), other);
      expect(b.units.map((x: any) => x.code)).not.toContain('roll');
    });
  });

  describe('display', () => {
    it('shows rupees with lakh and crore grouping and other currencies with international grouping and their own decimals', () => {
      expect(formatMoney(16788000)).toBe('₹1,67,880');
      expect(formatMoney(1234567850)).toBe('₹1,23,45,678.50');
      expect(formatMoney(125050, { code: 'USD', symbol: '$', decimals: 2 })).toBe('$1,250.50');
      expect(formatMoney(1234567800, { code: 'USD', symbol: '$', decimals: 2 })).toBe('$12,345,678');
      expect(formatMoney(1250000, { code: 'JPY', symbol: '¥', decimals: 0 })).toBe('¥1,250,000');
      expect(formatMoney(1250125, { code: 'KWD', symbol: 'KWD', decimals: 3 })).toBe('KWD 1,250.125');
      expect(formatMoney(-50000)).toBe('-₹500');
    });
  });
});
