import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool } from 'pg';
import { AssignmentRulesService } from '../src/assignment-rules/assignment-rules.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CrmSettingsController } from '../src/crm-lists/crm-settings.controller.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { InvoicesController } from '../src/invoices/invoices.controller.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { ItemsService } from '../src/record-types/items.service.js';
import { RecordTypesService } from '../src/record-types/record-types.service.js';
import { PersonalLinksService } from '../src/web-forms/personal-links.service.js';
import { PublicFormsService } from '../src/web-forms/public-forms.service.js';
import { resetRateLimit } from '../src/web-forms/rate-limit.js';
import { TestCaptchaVerifier } from '../src/web-forms/recaptcha.js';
import { WebFormsService } from '../src/web-forms/web-forms.service.js';

/**
 * How long a new quote is valid (CRM-39): a company setting in days, given to every new quote that comes without a date, however it is made.
 * A date somebody chose, or cleared, stays; quotes that were there before do not change; an invoice never gets it.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const DAY = 86_400_000;

describe('How long a new quote is valid', () => {
  let admin: Pool;
  let db: DatabaseService;
  let http: InvoicesController, settings: CrmSettingsController;
  let tenant: string, other: string, ann: string, raj: string, zed: string, pipeline: string, stage: string;
  const stamp = Date.now();
  const req = (userId = raj, t = tenant) => ({ tenantId: t, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const setDays = (quote_valid_days: unknown, who = ann, t = tenant) => settings.save(req(who, t), { quote_valid_days });
  const dates = async (id: string) => (await q(`SELECT invoice_date::text AS date, due_date::text AS until FROM invoices WHERE id = $1`, [id]))[0] as { date: string; until: string | null };
  const make = async (body: Record<string, unknown> = {}, who = raj, t = tenant) => (await http.create(req(who, t), { invoice_type: 'quote', ...body })) as { id: string; invoice_date: string; due_date: string | null };
  const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
  const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 2 });
    [tenant, other] = (await q(`INSERT INTO tenants (name) VALUES ('Validity A'), ('Validity B') RETURNING id`)).map((r) => r.id);
    [ann, raj, zed] = (await q(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((x) => `${x}.valid${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member'), ($4, $5, 'owner')`, [ann, raj, tenant, zed, other]);
    pipeline = (await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant]))[0].id;
    stage = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline]))[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    http = new InvoicesController(new InvoicesService(db, new CustomFieldsService(db)), undefined as never);
    settings = new CrmSettingsController(db);
  });
  beforeEach(() => setDays(null).then(() => undefined));
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('is a setting of the company: 1 to 365 days or none, for people with the CRM settings right', async () => {
    expect(await settings.get(req(raj))).toMatchObject({ quote_valid_days: null });
    for (const bad of [0, 366, -5, 1.5, '30', '', true, Number.NaN, [30], {}]) await expect(setDays(bad), String(bad)).rejects.toThrow(/whole number of days from 1 to 365/);
    await expect(setDays(30, raj)).rejects.toThrow(/permission/);
    expect(await settings.get(req(raj))).toMatchObject({ quote_valid_days: null });
    for (const good of [1, 365, 30]) expect(await setDays(good)).toMatchObject({ quote_valid_days: good });
    // Other settings leave it alone, and it leaves them alone.
    expect(await settings.save(req(ann), { planned_window_minutes: 45 })).toMatchObject({ quote_valid_days: 30, planned_window_minutes: 45, repeat_sales: true });
    expect(await setDays(15)).toMatchObject({ quote_valid_days: 15, planned_window_minutes: 45, crm_mode: 'classic', allow_free_product_lines: true });
    expect(await settings.get(req(raj))).toMatchObject({ quote_valid_days: 15 });
    // The other company has its own, and starts with none.
    expect(await settings.get(req(zed, other))).toMatchObject({ quote_valid_days: null });
    expect((await make({}, zed, other)).due_date).toBeNull();
    expect(await setDays(null)).toMatchObject({ quote_valid_days: null, planned_window_minutes: 45 });
    // The database holds the same line for anything that gets past the API.
    await expect(q(`UPDATE crm_settings SET quote_valid_days = 400 WHERE tenant_id = $1`, [tenant])).rejects.toThrow(/quote_valid_days/);
  });

  it('gives no date while the setting is empty, as before', async () => {
    expect((await make()).due_date).toBeNull();
    expect((await make({ due_date: '2099-01-31' })).due_date).toBe('2099-01-31');
  });

  it('counts from the quote date, over months and leap years', async () => {
    await setDays(15);
    const fresh = await make();
    expect(fresh).toMatchObject({ invoice_date: today(), due_date: plus(today(), 15) });
    expect((await make({ invoice_date: '2028-02-20' })).due_date).toBe('2028-03-06');
    expect((await make({ invoice_date: '2027-12-20' })).due_date).toBe('2028-01-04');
    await setDays(365);
    expect((await make({ invoice_date: '2027-03-01' })).due_date).toBe('2028-02-29');
    // An invoice has no such date: its due date is agreed with the customer.
    expect((await make({ invoice_type: 'invoice' })).due_date).toBeNull();
  });

  it('takes today in India: just after midnight there, the day before in London', async () => {
    await setDays(1);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-31T18:40:00Z'));
    try {
      const made = await make();
      expect(made).toMatchObject({ invoice_date: '2027-01-01', due_date: '2027-01-02' });
    } finally {
      clock.mockRestore();
    }
  });

  it('leaves a date that was typed, and one that was cleared', async () => {
    await setDays(30);
    expect((await make({ due_date: plus(today(), 7) })).due_date).toBe(plus(today(), 7));
    expect((await make({ due_date: null })).due_date).toBeNull();
    expect((await make({ due_date: '' })).due_date).toBeNull();
    const id = (await make()).id;
    await http.update(req(), id, { due_date: null });
    expect((await dates(id)).until).toBeNull();
    // Later changes to the quote do not bring it back.
    await http.update(req(), id, { notes: 'Thank you' });
    await http.addLineItem(req(), id, { description: 'Work', quantity: 1, unit_price_in_paise: 1000 });
    expect((await dates(id)).until).toBeNull();
    for (const due_date of ['31-12-2027', 5, {}]) await expect(make({ due_date }), String(due_date)).rejects.toThrow(/must look like/);
    // A last day before the quote's own date is a slip, when it is made and when it is changed.
    await expect(make({ invoice_date: '2027-05-10', due_date: '2027-05-09' })).rejects.toThrow(/“valid until” date is before the quote date/);
    await expect(http.update(req(), id, { due_date: plus(today(), -1) })).rejects.toThrow(/“valid until” date is before the quote date/);
    const inv = await make({ invoice_type: 'invoice' });
    await expect(http.update(req(), inv.id, { due_date: plus(today(), -1) })).rejects.toThrow(/due date is before the invoice date/);
    expect((await http.update(req(), inv.id, { due_date: today() })).due_date).toBe(today());
  });

  it('follows the date of a draft while nobody has chosen another', async () => {
    await setDays(10);
    const id = (await make()).id;
    expect(await http.update(req(), id, { invoice_date: '2027-04-01' })).toMatchObject({ invoice_date: '2027-04-01', due_date: '2027-04-11' });
    // Chosen by a person: it stays where they put it.
    await http.update(req(), id, { due_date: '2027-04-30' });
    expect(await http.update(req(), id, { invoice_date: '2027-04-05' })).toMatchObject({ due_date: '2027-04-30' });
    // Both at once: what was sent counts.
    const both = (await make()).id;
    expect(await http.update(req(), both, { invoice_date: '2027-06-01', due_date: '2027-06-03' })).toMatchObject({ invoice_date: '2027-06-01', due_date: '2027-06-03' });
    // Cleared stays cleared, and a quote the customer already has keeps the date they were given.
    const cleared = (await make({ due_date: null })).id;
    expect((await http.update(req(), cleared, { invoice_date: '2027-06-01' })).due_date).toBeNull();
    const sent = await make({ invoice_date: '2027-07-01' });
    await http.updateStatus(req(), sent.id, { status: 'sent' });
    expect(await http.update(req(), sent.id, { invoice_date: '2027-07-05' })).toMatchObject({ due_date: '2027-07-11' });
    // An invoice's due date never moves by itself.
    const inv = await make({ invoice_type: 'invoice', invoice_date: '2027-07-01', due_date: '2027-07-11' });
    expect(await http.update(req(), inv.id, { invoice_date: '2027-07-05' })).toMatchObject({ due_date: '2027-07-11' });
  });

  it('does not touch the quotes that are already there', async () => {
    const before = (await make()).id;
    const typed = (await make({ due_date: '2099-01-31' })).id;
    await setDays(20);
    expect((await dates(before)).until).toBeNull();
    const with20 = (await make()).id;
    await setDays(60);
    expect(await dates(before)).toEqual({ date: today(), until: null });
    expect((await dates(typed)).until).toBe('2099-01-31');
    expect((await dates(with20)).until).toBe(plus(today(), 20));
  });

  it('is not the due date of the invoice a quote becomes', async () => {
    await setDays(30);
    const quote = await make();
    await http.addLineItem(req(), quote.id, { description: 'Work', quantity: 1, unit_price_in_paise: 100000 });
    const inv = (await http.convert(req(), quote.id)) as { id: string; invoice_type: string; due_date: string | null };
    expect(inv).toMatchObject({ invoice_type: 'invoice', due_date: null });
    expect((await dates(quote.id)).until).toBe(plus(today(), 30));
  });

  it('reaches a quote made from a deal, and one a rule makes', async () => {
    await setDays(12);
    const deal = async () => (await q(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, value, status) VALUES ($1, 'Desks', $2, $3, $4, 500000, 'open') RETURNING id`, [tenant, pipeline, stage, raj]))[0].id as string;
    expect((await make({ deal_id: await deal() })).due_date).toBe(plus(today(), 12));
    const engine = new AutomationEngine(db, new PgJobQueue(db));
    await q(`INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, settings, timing) VALUES ($1, 'deal', $2, $3, 'rule', 'create_from_source', 'Quote', '{"make":"quote"}', '{"kind":"now"}')`, [tenant, pipeline, stage]);
    const d = await deal();
    await engine.sweep(new Date(Date.now() + 5000), [tenant]);
    const step = (await q(`SELECT status, error, result FROM automation_steps WHERE record_id = $1`, [d]))[0];
    expect(step, step?.error).toMatchObject({ status: 'done' });
    expect(await dates(step.result.quote_id)).toEqual({ date: today(), until: plus(today(), 12) });
    await q(`DELETE FROM automation_rules WHERE tenant_id = $1`, [tenant]);
  });

  it('reaches a quote asked for on a public web form', async () => {
    await setDays(7);
    resetRateLimit();
    const cf = new CustomFieldsService(db);
    const notif = new NotificationsService(db);
    const rules = new AssignmentRulesService(db, notif);
    const verifier = new TestCaptchaVerifier(true);
    const forms = new WebFormsService(db, verifier);
    const pub = new PublicFormsService(
      db, new ContactsService(db, cf), new CompaniesService(db, cf), new DealsService(db, notif, cf),
      new LeadsService(db, rules, notif, new LeadStagesService(db), cf), new InvoicesService(db, cf), rules, notif, forms, verifier, new ItemsService(db, cf, new RecordTypesService(db)), new PersonalLinksService(db)
    );
    const field = (key: string, label: string) => ({ key, label, required: false, multiple: false, default: '', hint: '', show: null });
    const form = await forms.create(req(ann), { name: 'Ask for a quote', target: 'quote' });
    await forms.update(req(ann), form.id, { fields: [{ ...field('contact.name', 'Name'), required: true }, field('contact.phones', 'Phone'), field('quote.notes', 'What do you need?')] });
    const sent = (await pub.submit(form.key, { values: { 'contact.name': 'Asha Rao', 'contact.phones': '9811100001', 'quote.notes': '10 desks' } }, `10.9.${stamp % 200}.1`)) as { record_type: string; record_id: string };
    expect(sent.record_type).toBe('quote');
    expect(await dates(sent.record_id)).toEqual({ date: today(), until: plus(today(), 7) });
  });
});
