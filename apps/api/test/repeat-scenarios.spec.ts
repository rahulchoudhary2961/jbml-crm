import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool } from 'pg';
import { AssignmentRulesService } from '../src/assignment-rules/assignment-rules.service.js';
import { ChannelAdapters } from '../src/channels/adapters.js';
import { CallsService } from '../src/channels/calls.service.js';
import { ChannelEvents } from '../src/channels/channel-events.js';
import { InboxService } from '../src/channels/inbox.service.js';
import { RecordRouter } from '../src/channels/record-router.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { requestWho } from '../src/common/request-context.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CrmSettingsController } from '../src/crm-lists/crm-settings.controller.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { ExceptionsService } from '../src/exceptions/exceptions.service.js';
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
 * The two other ways to treat a known client's enquiry while repeat leads are off (CRM-30, migration 202), through every door an enquiry
 * comes in by: a new form, an old four-field form, a message and a call. ann owns the company, raj is an employee who owns the clients.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Repeat enquiries while repeat leads are off', () => {
  let admin: Pool, db: DatabaseService, pub: PublicFormsService, inbox: InboxService, calls: CallsService, settings: CrmSettingsController;
  let tenant: string, other: string, ann: string, raj: string, zed: string, pipeline: string, stage: string, newKey: string;
  const stamp = Date.now();
  let n = 0;
  const oldKey = `scen${stamp}`;
  const q = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows;
  const phone = () => `97${String(stamp).slice(-5)}${String(++n).padStart(3, '0')}`;
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const set = (scenario: string, repeat = false, mode = 'classic') =>
    q(`INSERT INTO crm_settings (tenant_id, repeat_sales, repeat_scenario, crm_mode) VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id) DO UPDATE SET repeat_sales = $2, repeat_scenario = $3, crm_mode = $4`, [tenant, repeat, scenario, mode]);
  const contact = async (p: string, t = tenant) => (await q(`INSERT INTO contacts (tenant_id, first_name, phones, phone, owner_id) VALUES ($1, 'Client', $2, $3, $4) RETURNING id`, [t, JSON.stringify([{ value: p, type: 'mobile' }]), p, t === tenant ? raj : zed]))[0].id as string;
  const lead = async (p: string, status: string, extra: { contact?: string; company?: string; ago?: string } = {}) =>
    (await q(`INSERT INTO leads (tenant_id, name, phone, phones, status, owner_id, converted_contact_id, converted_company_id, status_updated_at) VALUES ($1, 'Earlier', $2, $3, $4, $5, $6, $7, now() - $8::interval) RETURNING id`,
      [tenant, p, JSON.stringify([{ value: p, type: 'mobile' }]), status, raj, extra.contact ?? null, extra.company ?? null, extra.ago ?? '1 day']))[0].id as string;
  const deal = async (contactId: string, status: string, name = 'Deal') => (await q(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, contact_id, status, value, owner_id) VALUES ($1, $2, $3, $4, $5, $6, 0, $7) RETURNING id`, [tenant, name, pipeline, stage, contactId, status, raj]))[0].id as string;
  const leadsWith = async (p: string) => q(`SELECT id, contact_id, status FROM leads WHERE tenant_id = $1 AND phone = $2 ORDER BY created_at DESC`, [tenant, p]);
  const history = async (col: 'contact_id' | 'company_id', id: string) => (await q(`SELECT kind, body FROM crm_history WHERE ${col} = $1 AND kind <> 'created'`, [id]));
  const send = (p: string) => pub.submit(newKey, { values: { 'lead.name': 'Caller Again', 'lead.phones': p } }, `10.9.${stamp % 200}.${++n % 250}`) as Promise<any>;
  const sendOld = (p: string) => pub.submit(oldKey, { name: 'Caller Again', phone: p, message: 'Old form' }, `10.8.${stamp % 200}.${++n % 250}`);
  const told = async (link: string) => (await q(`SELECT user_id FROM notifications WHERE tenant_id = $1 AND link = $2`, [tenant, link])).map((r) => r.user_id);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name) VALUES ('Scenario A'), ('Scenario B') RETURNING id`)).map((r) => r.id);
    [ann, raj, zed] = (await q(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((x) => `${x}.scen${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    pipeline = (await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant]))[0].id;
    stage = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability) VALUES ($1, 'New', 1, 10) RETURNING id`, [pipeline]))[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    const notif = new NotificationsService(db);
    const rules = new AssignmentRulesService(db, notif);
    const leads = new LeadsService(db, rules, notif, new LeadStagesService(db), cf);
    const contacts = new ContactsService(db, cf);
    const deals = new DealsService(db, notif, cf);
    const verifier = new TestCaptchaVerifier(true);
    const forms = new WebFormsService(db, verifier);
    pub = new PublicFormsService(db, contacts, new CompaniesService(db, cf), deals, leads, new InvoicesService(db, cf), rules, notif, forms, verifier, new ItemsService(db, cf, new RecordTypesService(db)), new PersonalLinksService(db));
    const adapters = new ChannelAdapters(db);
    const events = new ChannelEvents();
    const router = new RecordRouter(db, leads, contacts, deals, rules, new ExceptionsService(db), notif);
    inbox = new InboxService(db, adapters, router, events, notif);
    calls = new CallsService(db, adapters, router, events);
    settings = new CrmSettingsController(db);
    const made = await forms.create({ tenantId: tenant, userId: ann }, { name: 'Contact us', target: 'lead' });
    newKey = made.key;
    await q(`INSERT INTO lead_forms (tenant_id, key, name, created_by) VALUES ($1, $2, 'Old form', $3)`, [tenant, oldKey, ann]);
  });
  beforeEach(() => resetRateLimit());
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a company starts, and stays, on what it had; only people with the CRM settings right change it', async () => {
    const req = (userId: string) => ({ tenantId: tenant, userId });
    expect(await as(raj, () => settings.get(req(raj)))).toMatchObject({ repeat_sales: true, repeat_scenario: 'open' });
    await expect(as(raj, () => settings.save(req(raj), { repeat_scenario: 'legacy' }))).rejects.toThrow(/permission/);
    await expect(as(ann, () => settings.save(req(ann), { repeat_scenario: 'nope' }))).rejects.toThrow(/open, legacy or off/);
    expect(await as(ann, () => settings.save(req(ann), { repeat_sales: false, repeat_scenario: 'legacy' }))).toMatchObject({ repeat_sales: false, repeat_scenario: 'legacy' });
    // Another setting saved on its own leaves this one alone.
    expect(await as(ann, () => settings.save(req(ann), { planned_window_minutes: 20 }))).toMatchObject({ repeat_scenario: 'legacy' });
    expect(await settings.get({ tenantId: other, userId: zed })).toMatchObject({ repeat_scenario: 'open' });
  });

  it('while repeat leads are on, the scenario changes nothing', async () => {
    await set('off', true);
    const p = phone();
    const c = await contact(p);
    expect(await send(p)).toMatchObject({ kind: 'repeat_lead' });
    expect((await leadsWith(p))[0].contact_id).toBe(c);
  });

  describe('by the previous lead (legacy)', () => {
    it('converted: goes on the contact made from it, and its owner is told; no lead, even with a deal open', async () => {
      await set('legacy');
      const p = phone();
      const c = await contact(p);
      await lead(p, 'converted', { contact: c });
      await deal(c, 'open');
      expect(await send(p)).toMatchObject({ kind: 'contact_enquiry', record_type: 'contact', record_id: c });
      await sendOld(p);
      expect(await leadsWith(p)).toHaveLength(1);
      const h = await history('contact_id', c);
      expect(h).toHaveLength(2);
      expect(h[0].body).toMatch(/added to this contact as an enquiry/);
      expect(await told(`/contacts?open=${c}`)).toEqual([raj, raj]);
      expect((await q(`SELECT record_type, record_id, outcome FROM form_submissions WHERE tenant_id = $1 AND form_name = 'Old form'`, [tenant]))[0]).toEqual({ record_type: 'contact', record_id: c, outcome: 'contact_enquiry' });
    });

    it('converted into a company alone: goes on the company', async () => {
      const p = phone();
      const co = (await q(`INSERT INTO companies (tenant_id, name, owner_id) VALUES ($1, 'Made Firm', $2) RETURNING id`, [tenant, raj]))[0].id;
      await lead(p, 'converted', { company: co });
      expect(await send(p)).toMatchObject({ kind: 'company_enquiry', record_type: 'company', record_id: co });
      expect(await history('company_id', co)).toHaveLength(1);
    });

    it('lost: goes on that same lead, which stays lost', async () => {
      const p = phone();
      const l = await lead(p, 'unqualified');
      expect(await send(p)).toMatchObject({ kind: 'lead_enquiry', record_id: l });
      await sendOld(p);
      expect(await leadsWith(p)).toEqual([{ id: l, contact_id: null, status: 'unqualified' }]);
      expect(await q(`SELECT 1 FROM lead_activities WHERE lead_id = $1 AND activity_type = 'enquiry'`, [l])).toHaveLength(2);
    });

    it('the last lead closed decides, one still in work comes before it, and a stranger is an ordinary new lead', async () => {
      const p = phone();
      const c = await contact(p);
      await lead(p, 'unqualified', { ago: '10 days' });
      await lead(p, 'converted', { contact: c, ago: '2 days' });
      expect(await send(p)).toMatchObject({ kind: 'contact_enquiry', record_id: c });
      const open = await lead(p, 'contacted', { ago: '30 days' });
      expect(await send(p)).toMatchObject({ kind: 'lead_enquiry', record_id: open });
      expect(await send(phone())).toMatchObject({ kind: 'lead' });
      const stranger = phone();
      await sendOld(stranger);
      expect(await leadsWith(stranger)).toHaveLength(1);
    });
  });

  describe('by the client’s deals (both settings off)', () => {
    it('an active deal takes it; with several, the newest', async () => {
      await set('off');
      const p = phone();
      const c = await contact(p);
      await deal(c, 'won', 'Done');
      await deal(c, 'open', 'First');
      const d = await deal(c, 'open', 'Second');
      expect(await send(p)).toMatchObject({ kind: 'deal_enquiry', record_type: 'deal', record_id: d });
      await sendOld(p);
      expect(await leadsWith(p)).toHaveLength(0);
      expect(await q(`SELECT 1 FROM deal_activities WHERE deal_id = $1 AND activity_type = 'enquiry'`, [d])).toHaveLength(2);
    });

    it('finished deals: only the contact gets it', async () => {
      const p = phone();
      const c = await contact(p);
      const d = await deal(c, 'won');
      expect(await send(p)).toMatchObject({ kind: 'contact_enquiry', record_id: c });
      expect(await leadsWith(p)).toHaveLength(0);
      expect(await q(`SELECT 1 FROM deal_activities WHERE deal_id = $1 AND activity_type = 'enquiry'`, [d])).toHaveLength(0);
    });

    it('a lost lead: a new lead that is not marked as repeat, by both kinds of form', async () => {
      const p = phone();
      const l = await lead(p, 'unqualified');
      expect(await send(p)).toMatchObject({ kind: 'lead' });
      const p2 = phone();
      await contact(p2);
      await lead(p2, 'unqualified');
      await sendOld(p2);
      for (const x of [p, p2]) {
        const all = await leadsWith(x);
        expect(all).toHaveLength(2);
        expect(all.every((r) => r.contact_id === null)).toBe(true);
      }
      expect(await q(`SELECT 1 FROM lead_activities WHERE lead_id = $1 AND activity_type = 'enquiry'`, [l])).toHaveLength(0);
    });

    it('a message goes on the contact with one line, however many follow, and joins a deal once there is one', async () => {
      const p = phone();
      const c = await contact(p);
      await deal(c, 'lost');
      const say = (text: string) => inbox.receive(tenant, 'whatsapp', { threadKey: `+91${p}`, name: 'Client', phone: p, text });
      expect(await say('Hello again')).toMatchObject({ created: true, outcome: 'known_client', record: null });
      await say('Anyone there?');
      expect(await history('contact_id', c)).toEqual([{ kind: 'whatsapp', body: 'WhatsApp message: Hello again' }]);
      expect(await leadsWith(p)).toHaveLength(0);
      const conv = (await q(`SELECT id, contact_id, assigned_to, lead_id FROM conversations WHERE tenant_id = $1 AND customer_phone = $2`, [tenant, `+91${p}`]))[0];
      expect(conv).toMatchObject({ contact_id: c, assigned_to: raj, lead_id: null });
      expect(await told(`/contact-center?open=${conv.id}`)).toContain(raj);
      const d = await deal(c, 'open');
      await say('About a new order');
      expect((await q(`SELECT deal_id FROM conversations WHERE id = $1`, [conv.id]))[0].deal_id).toBe(d);
    });

    it('a missed call goes on the contact and its owner is told', async () => {
      const p = phone();
      const c = await contact(p);
      await deal(c, 'won');
      const r = await calls.receive(tenant, { direction: 'inbound', status: 'missed', from: p, to: '0441234' } as any);
      expect(r).toMatchObject({ outcome: 'known_client', record: null });
      expect((await history('contact_id', c)).map((h) => h.kind)).toEqual(['call']);
      expect(await told(`/contacts?open=${c}`)).toEqual([raj]);
      expect(await leadsWith(p)).toHaveLength(0);
    });
  });

  it('another company’s client with the same number is nobody here, and without leads the scenario is not used', async () => {
    await set('legacy');
    const p = phone();
    const theirs = await contact(p, other);
    expect(await send(p)).toMatchObject({ kind: 'lead' });
    expect(await history('contact_id', theirs)).toHaveLength(0);
    await set('legacy', false, 'simple');
    const p2 = phone();
    const c = await contact(p2);
    const d = await deal(c, 'open');
    expect(await send(p2)).toMatchObject({ kind: 'deal_enquiry', record_id: d });
  });
});
