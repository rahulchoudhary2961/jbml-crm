import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { AssignmentRulesService } from '../src/assignment-rules/assignment-rules.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { WebFormsService } from '../src/web-forms/web-forms.service.js';
import { ItemsService } from '../src/record-types/items.service.js';
import { RecordTypesService } from '../src/record-types/record-types.service.js';
import { PersonalLinksService } from '../src/web-forms/personal-links.service.js';
import { PublicFormsService } from '../src/web-forms/public-forms.service.js';
import { TestCaptchaVerifier } from '../src/web-forms/recaptcha.js';
import { resetRateLimit } from '../src/web-forms/rate-limit.js';
import { cleanRedirect, visibleKeys } from '../src/web-forms/form-fields.js';

/** CRM forms, fully (CRM-01): fields, show rules, consent, duplicates, hidden tags, the owner queue and protection, on the real database. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Web forms', () => {
  let admin: Pool;
  let db: DatabaseService;
  let forms: WebFormsService, pub: PublicFormsService;
  const verifier = new TestCaptchaVerifier(true);
  let tenant: string, other: string, ann: string, raj: string, meena: string, zed: string, pipeline: string, secret: string;
  const stamp = Date.now();
  let n = 0;
  const ip = () => `10.0.${stamp % 200}.${++n}`;
  const A = () => ({ tenantId: tenant, userId: ann });
  const setMode = (mode: string, repeat = true) =>
    admin.query(`INSERT INTO crm_settings (tenant_id, crm_mode, repeat_sales) VALUES ($1, $2, $3) ON CONFLICT (tenant_id) DO UPDATE SET crm_mode = $2, repeat_sales = $3`, [tenant, mode, repeat]);
  const f = (key: string, label: string, extra: Record<string, unknown> = {}) => ({ key, label, required: false, multiple: false, default: '', hint: '', show: null, ...extra });
  /** A new form with these fields and settings; returns its key and id. */
  async function mk(target: 'lead' | 'deal' | 'quote', fields: ReturnType<typeof f>[], extra: Record<string, unknown> = {}) {
    // Tests make many forms; the company limit is tested on its own below.
    if ((await admin.query(`SELECT count(*)::int n FROM lead_forms WHERE tenant_id = $1`, [tenant])).rows[0].n >= 20) await admin.query(`DELETE FROM lead_forms WHERE id IN (SELECT id FROM lead_forms WHERE tenant_id = $1 ORDER BY created_at LIMIT 12)`, [tenant]);
    const created = await forms.create(A(), { name: `F${++n}`, target });
    await forms.update(A(), created.id, { fields, ...extra });
    return { key: created.key as string, id: created.id as string };
  }
  const send = (key: string, values: Record<string, unknown>, extra: Record<string, unknown> = {}) => pub.submit(key, { values, ...extra }, ip()) as Promise<any>;
  const rows = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows;
  const count = async (table: string, t = tenant) => (await admin.query(`SELECT count(*)::int n FROM ${table} WHERE tenant_id = $1`, [t])).rows[0].n as number;
  const history = async (col: string, id: string) => rows(`SELECT body FROM crm_history WHERE ${col} = $1 AND kind = 'note'`, [id]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 2 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Forms A'), ('Forms B') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, meena, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['ann', 'raj', 'meena', 'zed'].map((x) => `${x}.wf${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role, status) VALUES ($1, $5, 'owner', 'active'), ($2, $5, 'member', 'active'), ($3, $5, 'member', 'active'), ($4, $5, 'member', 'deactivated')`, [ann, raj, meena, zed, tenant]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Won', 2, 100, '[]')`, [pipeline]);
    // A staff-only custom field and an open one, on every kind of record a form touches.
    await admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, visible_to) VALUES
      ($1, 'lead', 'cf_0000000001', 'Budget note', 'text', '[]', NULL),
      ($1, 'lead', 'cf_0000000002', 'Internal score', 'text', '[]', ARRAY[$2]::uuid[]),
      ($1, 'lead', 'cf_0000000003', 'Plan', 'list', '[{"code":"basic","label":"Basic"},{"code":"pro","label":"Pro"}]', NULL),
      ($1, 'deal', 'cf_0000000004', 'Campaign id', 'text', '[]', NULL)`, [tenant, ann]);
    secret = 'cf_0000000002';
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    const notif = new NotificationsService(db);
    const rules = new AssignmentRulesService(db, notif);
    forms = new WebFormsService(db, verifier);
    pub = new PublicFormsService(
      db, new ContactsService(db, cf), new CompaniesService(db, cf), new DealsService(db, notif, cf),
      new LeadsService(db, rules, notif, new LeadStagesService(db), cf), new InvoicesService(db, cf), rules, notif, forms, verifier, new ItemsService(db, cf, new RecordTypesService(db)), new PersonalLinksService(db)
    );
  });
  beforeEach(() => resetRateLimit());
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, raj, meena, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  describe('fields and validation', () => {
    it('checks every kind of answer like the app’s own forms', async () => {
      const { key } = await mk('deal', [
        f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone'), f('contact.emails', 'Email'),
        f('company.name', 'Company'), f('company.gstin', 'GSTIN'), f('deal.value', 'Budget'), f('deal.expected_close_date', 'Needed by'),
      ]);
      await expect(send(key, { 'contact.name': '' })).rejects.toThrow(/Name is required/);
      await expect(send(key, { 'contact.name': 'A B', 'contact.phones': '12345' })).rejects.toThrow(/10-digit/);
      await expect(send(key, { 'contact.name': 'A B', 'contact.emails': 'nope' })).rejects.toThrow(/valid email/);
      await expect(send(key, { 'contact.name': 'A B', 'contact.phones': '9811200001', 'company.gstin': '27AAA' })).rejects.toThrow(/GSTIN/);
      await expect(send(key, { 'contact.name': 'A B', 'contact.phones': '9811200001', 'deal.value': 'lots' })).rejects.toThrow(/rupees/);
      await expect(send(key, { 'contact.name': 'A B', 'contact.phones': '9811200001', 'deal.expected_close_date': '31-12-2026' })).rejects.toThrow(/date/);
      // Nothing was made by the refused ones.
      expect(await count('contacts')).toBe(0);
      await send(key, { 'contact.name': 'Asha Rao', 'contact.phones': '98112 00002', 'contact.emails': 'Asha@Example.in', 'company.name': 'Rao Steel', 'company.gstin': '27AAPFU0939F1ZV', 'deal.value': '1,67,880', 'deal.expected_close_date': '2026-12-31' });
      const d = (await rows(`SELECT d.value, d.expected_close_date::text, c.phone_normalized, c.email_lower, co.gstin, co.state_code FROM deals d JOIN contacts c ON c.id = d.contact_id JOIN companies co ON co.id = d.company_id WHERE d.tenant_id = $1`, [tenant]))[0];
      expect(d).toMatchObject({ value: 16788000, expected_close_date: '2026-12-31', phone_normalized: '+919811200002', email_lower: 'asha@example.in', gstin: '27AAPFU0939F1ZV', state_code: '27' });
    });

    it('takes several phones when the field allows it, and only the first when it does not', async () => {
      const { key } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phones', { multiple: true })]);
      await send(key, { 'lead.name': 'Multi One', 'lead.phones': ['9811200011', '9811200012'] });
      const l = (await rows(`SELECT phones FROM leads WHERE tenant_id = $1 AND name = 'Multi One'`, [tenant]))[0];
      expect(l.phones.map((p: any) => p.value)).toEqual(['9811200011', '9811200012']);
      const one = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')]);
      await send(one.key, { 'lead.name': 'Single One', 'lead.phones': ['9811200013', '9811200014'] });
      expect((await rows(`SELECT phones FROM leads WHERE name = 'Single One' AND tenant_id = $1`, [tenant]))[0].phones).toHaveLength(1);
    });

    it('uses the default value when nothing is sent, and stores custom fields by their rules', async () => {
      const { key } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.city', 'City', { default: 'Pune' }), f('lead.custom.cf_0000000003', 'Plan'), f('lead.phones', 'Phone')]);
      await expect(send(key, { 'lead.name': 'Cu One', 'lead.phones': '9811200021', 'lead.custom.cf_0000000003': 'platinum' })).rejects.toThrow(/choose one of the listed/);
      await send(key, { 'lead.name': 'Cu One', 'lead.phones': '9811200021', 'lead.custom.cf_0000000003': 'pro' });
      const l = (await rows(`SELECT city, custom FROM leads WHERE tenant_id = $1 AND name = 'Cu One'`, [tenant]))[0];
      expect(l.city).toBe('Pune');
      expect(l.custom).toEqual({ cf_0000000003: 'pro' });
    });

    it('never offers or accepts a staff-only custom field', async () => {
      await expect(mk('lead', [f('lead.name', 'Name'), f(`lead.custom.${secret}`, 'Score')])).rejects.toThrow(/cannot be on this form/);
      const meta = await forms.meta(A());
      expect(meta.catalog.lead.map((x: any) => x.key)).not.toContain(`lead.custom.${secret}`);
      expect(meta.catalog.lead.map((x: any) => x.key)).toContain('lead.custom.cf_0000000003');
      // Even a form that someone slipped the field into by hand drops it for the public.
      const { key, id } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')]);
      await admin.query(`UPDATE lead_forms SET fields = fields || $2::jsonb WHERE id = $1`, [id, JSON.stringify([f(`lead.custom.${secret}`, 'Score')])]);
      await send(key, { 'lead.name': 'Sneaky', 'lead.phones': '9811200031', [`lead.custom.${secret}`]: '99' });
      expect((await rows(`SELECT custom FROM leads WHERE name = 'Sneaky' AND tenant_id = $1`, [tenant]))[0].custom).toEqual({});
    });

    it('names the fields staff must fill on every save, and an enquiry without them still arrives', async () => {
      await admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, visible_to, required_stages) VALUES
        ($1, 'lead', 'cf_00000000a1', 'Area', 'text', '[]', NULL, '{*}'),
        ($1, 'lead', 'cf_00000000a2', 'Risk', 'text', '[]', ARRAY[$2]::uuid[], '{*}'),
        ($1, 'lead', 'cf_00000000a3', 'Visit', 'text', '[]', NULL, '{qualified}')`, [tenant, ann]);
      try {
        const meta = (await forms.meta(A())) as any;
        expect(meta.required_custom.lead).toEqual(expect.arrayContaining([
          { key: 'lead.custom.cf_00000000a1', label: 'Area', can_ask: true },
          { key: 'lead.custom.cf_00000000a2', label: 'Risk', can_ask: false },
        ]));
        expect(meta.required_custom.lead).toHaveLength(2);
        expect(meta.required_custom.deal).toEqual([]);
        const plain = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone'), f('lead.custom.cf_0000000003', 'Plan')]);
        await send(plain.key, { 'lead.name': 'No Area', 'lead.phones': '9811200041', 'lead.custom.cf_0000000003': 'pro' });
        expect(await rows(`SELECT custom FROM leads WHERE name = 'No Area' AND tenant_id = $1`, [tenant])).toEqual([{ custom: { cf_0000000003: 'pro' } }]);
        // On the form as a required question, a visitor is asked for it.
        const asks = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone'), f('lead.custom.cf_00000000a1', 'Area', { required: true })]);
        await expect(send(asks.key, { 'lead.name': 'Asked', 'lead.phones': '9811200042' })).rejects.toThrow(/Area is required/);
      } finally {
        await admin.query(`DELETE FROM custom_fields WHERE tenant_id = $1 AND code LIKE 'cf_00000000a%'`, [tenant]);
      }
    });

    it('refuses fields that staff decide, like the owner', async () => {
      await expect(mk('lead', [f('lead.name', 'Name'), f('lead.owner', 'Owner')])).rejects.toThrow(/cannot be on this form/);
      await expect(mk('lead', [f('lead.status', 'Status'), f('lead.name', 'Name')])).rejects.toThrow(/cannot be on this form/);
    });
  });

  describe('show rules', () => {
    it('hides a field by an earlier answer, on the server too: a hidden field is ignored', async () => {
      const { key } = await mk('lead', [
        f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone'),
        f('lead.custom.cf_0000000003', 'Plan'),
        f('lead.company_name', 'Company', { required: true, show: { field: 'lead.custom.cf_0000000003', op: 'is', value: 'pro' } }),
        f('lead.city', 'City', { show: { field: 'lead.custom.cf_0000000003', op: 'is_not', value: 'pro' } }),
        f('lead.title', 'Title', { show: { field: 'lead.city', op: 'filled' } }),
      ]);
      // Plan is "basic": the company field is hidden (so not required, and ignored), the city shows.
      await send(key, { 'lead.name': 'Rule One', 'lead.phones': '9811200041', 'lead.custom.cf_0000000003': 'basic', 'lead.company_name': 'Sent anyway', 'lead.city': 'Nashik', 'lead.title': 'Boss' });
      const a = (await rows(`SELECT company_name, city, title FROM leads WHERE name = 'Rule One' AND tenant_id = $1`, [tenant]))[0];
      expect(a).toMatchObject({ company_name: null, city: 'Nashik', title: 'Boss' });
      // Plan "pro": the company field shows and is required.
      await expect(send(key, { 'lead.name': 'Rule Two', 'lead.phones': '9811200042', 'lead.custom.cf_0000000003': 'pro' })).rejects.toThrow(/Company is required/);
      // A field depending on a hidden field is hidden too.
      await send(key, { 'lead.name': 'Rule Three', 'lead.phones': '9811200043', 'lead.custom.cf_0000000003': 'pro', 'lead.company_name': 'Acme', 'lead.city': 'Ignored', 'lead.title': 'Ignored too' });
      expect((await rows(`SELECT company_name, city, title FROM leads WHERE name = 'Rule Three' AND tenant_id = $1`, [tenant]))[0]).toMatchObject({ company_name: 'Acme', city: null, title: null });
    });

    it('only lets a rule depend on a field above it', async () => {
      await expect(mk('lead', [f('lead.name', 'Name', { show: { field: 'lead.city', op: 'filled' } }), f('lead.city', 'City')])).rejects.toThrow(/field above it/);
      expect(visibleKeys([f('a.x', 'a'), f('b.y', 'b', { show: { field: 'a.x', op: 'is', value: 'yes' } })] as any, { 'a.x': ['no', 'yes'] }).has('b.y')).toBe(true);
    });
  });

  describe('duplicates', () => {
    const personFields = [f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone'), f('contact.title', 'Job title'), f('contact.billing_address', 'Address'), f('company.name', 'Company'), f('deal.description', 'Details')];

    it('merge fills only empty fields of the matched contact and logs the whole submission on the timeline', async () => {
      const company = (await rows(`INSERT INTO companies (tenant_id, name) VALUES ($1, 'Old Co') RETURNING id`, [tenant]))[0].id;
      const contact = (await rows(`INSERT INTO contacts (tenant_id, first_name, last_name, title, phone_normalized, phone, phones, company_id) VALUES ($1, 'Asha', 'Merge', NULL, '+919811200051', '9811200051', '[{"value":"9811200051","type":"mobile"}]', $2) RETURNING id`, [tenant, company]))[0].id;
      const { key } = await mk('deal', personFields, { duplicate_mode: 'merge', hidden_names: ['campaign_id'] });
      const r = await send(key, { 'contact.name': 'Different Person', 'contact.phones': '98112 00051', 'contact.title': 'Buyer', 'contact.billing_address': '12 MG Road', 'company.name': 'New Co', 'deal.description': 'Need 5 tonnes' }, { hidden: { utm_source: 'google', campaign_id: 'C-77' } });
      expect(r.record_type).toBe('deal');
      const c = (await rows(`SELECT first_name, last_name, title, billing_address FROM contacts WHERE id = $1`, [contact]))[0];
      // Empty ones filled; the filled name stays.
      expect(c).toEqual({ first_name: 'Asha', last_name: 'Merge', title: 'Buyer', billing_address: '12 MG Road' });
      expect(await count('contacts')).toBeGreaterThanOrEqual(1);
      expect(await rows(`SELECT 1 FROM contacts WHERE tenant_id = $1 AND phone_normalized = '+919811200051'`, [tenant])).toHaveLength(1);
      // The matched company's name stays "Old Co" (merge does not overwrite).
      expect((await rows(`SELECT name FROM companies WHERE id = $1`, [company]))[0].name).toBe('Old Co');
      // The whole submission is on the contact's timeline: every answer, the form, the tags, the time.
      const lines = await history('contact_id', contact);
      expect(lines).toHaveLength(1);
      const body = lines[0].body as string;
      expect(body).toContain('merged into this contact');
      for (const want of ['Name: Different Person', 'Phone: 98112 00051', 'Job title: Buyer', 'Address: 12 MG Road', 'Company: New Co', 'Details: Need 5 tonnes', 'utm_source=google', 'campaign_id=C-77', 'IST']) expect(body).toContain(want);
      expect(body).toContain('Job title: empty → Buyer');
      expect(body).not.toContain('First name: Asha →');
      // And on the new deal's timeline too.
      const deal = (await rows(`SELECT id FROM deals WHERE tenant_id = $1 AND contact_id = $2`, [tenant, contact]))[0];
      const dl = await rows(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'enquiry'`, [deal.id]);
      expect(dl[0].body).toContain('Need 5 tonnes');
    });

    it('merge on a lead fills only its empty fields', async () => {
      const lead = (await rows(`INSERT INTO leads (tenant_id, name, phone, phone_normalized, phones, city, company_name) VALUES ($1, 'Lead Merge', '9811200061', '+919811200061', '[{"value":"9811200061","type":"mobile"}]', 'Surat', NULL) RETURNING id`, [tenant]))[0].id;
      const { key } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone'), f('lead.city', 'City'), f('lead.company_name', 'Company'), f('lead.notes', 'Message')], { duplicate_mode: 'merge' });
      const before = await count('leads');
      await send(key, { 'lead.name': 'Someone Else', 'lead.phones': '9811200061', 'lead.city': 'Mumbai', 'lead.company_name': 'Mehta Traders', 'lead.notes': 'Call me' });
      expect(await count('leads')).toBe(before);
      expect((await rows(`SELECT name, city, company_name, notes FROM leads WHERE id = $1`, [lead]))[0]).toEqual({ name: 'Lead Merge', city: 'Surat', company_name: 'Mehta Traders', notes: 'Call me' });
      const log = (await rows(`SELECT body FROM lead_activities WHERE lead_id = $1 AND activity_type = 'enquiry'`, [lead]))[0].body as string;
      for (const want of ['Name: Someone Else', 'City: Mumbai', 'Company: Mehta Traders', 'Message: Call me', 'merged into this lead']) expect(log).toContain(want);
    });

    it('replace sets the submitted fields on the matched contact', async () => {
      const contact = (await rows(`INSERT INTO contacts (tenant_id, first_name, title, phone_normalized, phone, phones) VALUES ($1, 'Rita', 'Old title', '+919811200071', '9811200071', '[{"value":"9811200071","type":"mobile"}]') RETURNING id`, [tenant]))[0].id;
      const { key } = await mk('deal', personFields, { duplicate_mode: 'replace' });
      await send(key, { 'contact.name': 'Rita Sen', 'contact.phones': '9811200071', 'contact.title': 'New title' });
      expect((await rows(`SELECT first_name, last_name, title FROM contacts WHERE id = $1`, [contact]))[0]).toMatchObject({ title: 'New title' });
      expect((await history('contact_id', contact))[0].body).toContain('replaced fields on this contact');
    });

    it('adds a phone or email the contact does not have yet, under merge and replace, and never drops one (CRM-01)', async () => {
      const contact = (await rows(`INSERT INTO contacts (tenant_id, first_name, phone_normalized, phone, phones, emails, email, email_lower) VALUES ($1, 'Rita', '+919811200075', '9811200075', '[{"value":"9811200075","type":"mobile"},{"value":"9811200076","type":"work"}]', '[{"value":"rita@old.in","type":"work"}]', 'rita@old.in', 'rita@old.in') RETURNING id`, [tenant]))[0].id;
      const fields = [...personFields, f('contact.emails', 'Email')];
      const read = async () => (await rows('SELECT phone, phones, emails FROM contacts WHERE id = $1', [contact]))[0];
      for (const [how, phone, email, phones, emails] of [
        ['merge', '98112 00076', 'rita@new.in', ['9811200075', '9811200076'], ['rita@old.in', 'rita@new.in']],
        ['replace', '9811200077', 'RITA@new.in', ['9811200075', '9811200076', '9811200077'], ['rita@old.in', 'rita@new.in']],
      ] as const) {
        const { key } = await mk('deal', fields, { duplicate_mode: how });
        await send(key, { 'contact.name': 'Rita', 'contact.phones': phone, 'contact.emails': email });
        const c = await read();
        expect(c.phones.map((p: any) => p.value)).toEqual(phones);
        expect(c.emails.map((p: any) => p.value)).toEqual(emails);
        expect(c.phone).toBe('9811200075');
      }
    });

    it('allow always creates new records, even for the same phone', async () => {
      const { key } = await mk('deal', personFields, { duplicate_mode: 'allow' });
      await send(key, { 'contact.name': 'Twin One', 'contact.phones': '9811200081' });
      await send(key, { 'contact.name': 'Twin Two', 'contact.phones': '9811200081' });
      expect(await rows(`SELECT 1 FROM contacts WHERE tenant_id = $1 AND phone_normalized = '+919811200081'`, [tenant])).toHaveLength(2);
    });

    it('adds to the client’s open deal instead of making a new one', async () => {
      const contact = (await rows(`INSERT INTO contacts (tenant_id, first_name, phone_normalized, phone, phones) VALUES ($1, 'Open', '+919811200091', '9811200091', '[{"value":"9811200091","type":"mobile"}]') RETURNING id`, [tenant]))[0].id;
      const stage = (await rows(`SELECT id FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position LIMIT 1`, [pipeline]))[0].id;
      const deal = (await rows(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, contact_id, status, owner_id) VALUES ($1, 'Existing deal', $2, $3, $4, 'open', $5) RETURNING id`, [tenant, pipeline, stage, contact, raj]))[0].id;
      const { key } = await mk('deal', personFields, { duplicate_mode: 'open_deal' });
      const before = await count('deals');
      const r = await send(key, { 'contact.name': 'Open', 'contact.phones': '9811200091', 'deal.description': 'More please' });
      expect(r.kind).toBe('deal_enquiry');
      expect(await count('deals')).toBe(before);
      expect((await rows(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'enquiry'`, [deal]))[0].body).toContain('More please');
      expect(await rows(`SELECT 1 FROM crm_activities WHERE deal_id = $1 AND kind = 'incoming'`, [deal])).toHaveLength(1);
      expect(await rows(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'deal_enquiry'`, [raj])).toHaveLength(1);
    });
  });

  describe('what a form creates', () => {
    it('makes a lead, with the form as its source, and logs the submission', async () => {
      await setMode('classic');
      const { key } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone'), f('lead.notes', 'Message')]);
      const r = await send(key, { 'lead.name': 'Lead Maker', 'lead.phones': '9811200101', 'lead.notes': 'Hello' });
      expect(r.record_type).toBe('lead');
      const l = (await rows(`SELECT source, notes, status FROM leads WHERE id = $1`, [r.record_id]))[0];
      expect(l).toMatchObject({ notes: 'Hello', status: 'new' });
      expect(l.source).toMatch(/^Web form: F/);
      expect((await rows(`SELECT body FROM lead_activities WHERE lead_id = $1 AND activity_type = 'enquiry'`, [r.record_id]))[0].body).toContain('Message: Hello');
      expect((await rows(`SELECT count(*)::int n FROM form_submissions WHERE record_id = $1`, [r.record_id]))[0].n).toBe(1);
    });

    it('makes a quote with its client', async () => {
      const { key } = await mk('quote', [f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone'), f('company.name', 'Company'), f('quote.notes', 'What do you need?')]);
      const r = await send(key, { 'contact.name': 'Quote Seeker', 'contact.phones': '9811200111', 'company.name': 'Seeker Ltd', 'quote.notes': '10 desks' });
      expect(r.record_type).toBe('quote');
      const q = (await rows(`SELECT invoice_type, status, notes, contact_id, bill_to_name FROM invoices WHERE id = $1`, [r.record_id]))[0];
      expect(q).toMatchObject({ invoice_type: 'quote', status: 'draft', notes: '10 desks', contact_id: r.contact_id });
      expect(await rows(`SELECT 1 FROM companies WHERE id = $1 AND name = 'Seeker Ltd'`, [r.company_id])).toHaveLength(1);
      expect((await history('invoice_id', r.record_id))[0].body).toContain('Quote Seeker');
    });

    it('without leads, a lead form makes a contact and a deal instead, and the builder offers no lead', async () => {
      const { key, id } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone'), f('lead.notes', 'Message')]);
      await setMode('simple');
      try {
        const meta = await forms.meta(A());
        expect(meta.targets).toEqual(['deal', 'quote', 'client']);
        await expect(forms.update(A(), id, { target: 'lead' })).rejects.toThrow(/Leads are turned off/);
        const leadsBefore = await count('leads');
        const r = await send(key, { 'lead.name': 'Simple Visitor', 'lead.phones': '9811200121', 'lead.notes': 'Need info' });
        expect(r.record_type).toBe('deal');
        expect(await count('leads')).toBe(leadsBefore);
        expect((await rows(`SELECT c.first_name, c.last_name, d.description FROM deals d JOIN contacts c ON c.id = d.contact_id WHERE d.id = $1`, [r.record_id]))[0]).toEqual({ first_name: 'Simple', last_name: 'Visitor', description: 'Need info' });
        const created = await forms.create(A(), { name: 'Auto', target: 'lead' });
        expect(created.target).toBe('deal');
      } finally {
        await setMode('classic');
      }
    });
  });

  describe('consent (DPDP Act)', () => {
    it('refuses a submission without consent and stores the exact text, version and time with it', async () => {
      const { key, id } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')], { consent_required: true, consent_text: 'I agree that Forms A may store my details.' });
      const info = await pub.info(key);
      expect(info.consent?.text).toBe('I agree that Forms A may store my details.');
      await expect(send(key, { 'lead.name': 'No Consent', 'lead.phones': '9811200131' })).rejects.toThrow(/tick the box/);
      await expect(send(key, { 'lead.name': 'No Consent', 'lead.phones': '9811200131' }, { consent: false })).rejects.toThrow(/tick the box/);
      await expect(send(key, { 'lead.name': 'Stale', 'lead.phones': '9811200132' }, { consent: true, consent_hash: 'oldhash' })).rejects.toThrow(/updated/);
      const r = await send(key, { 'lead.name': 'With Consent', 'lead.phones': '9811200133' }, { consent: true, consent_hash: info.consent!.hash });
      const sub = (await rows(`SELECT consent FROM form_submissions WHERE record_id = $1`, [r.record_id]))[0].consent;
      expect(sub).toMatchObject({ text: 'I agree that Forms A may store my details.', ticked: true, hash: info.consent!.hash });
      expect(sub.version).toBeGreaterThanOrEqual(1);
      expect(Date.parse(sub.at)).toBeGreaterThan(Date.now() - 60_000);
      const log = (await rows(`SELECT body FROM lead_activities WHERE lead_id = $1 AND activity_type = 'enquiry'`, [r.record_id]))[0].body as string;
      expect(log).toContain('Consent given');
      expect(log).toContain('I agree that Forms A may store my details.');
      expect(log).toContain('IST');
      // Changing the text moves the version on.
      const was = (await forms.get(A(), id)).consent_version;
      const changed = await forms.update(A(), id, { consent_text: 'New wording.' });
      expect(changed.consent_version).toBe(was + 1);
    });
  });

  describe('hidden fields', () => {
    it('stores campaign tags on a lead, lists extra names, and ignores any other name', async () => {
      const { key } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')], { hidden_names: ['campaign_id', 'Bad Name'.toLowerCase().replace(' ', '_')] });
      const r = await send(key, { 'lead.name': 'Tagged', 'lead.phones': '9811200141' }, { hidden: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'diwali', campaign_id: 'C-9', sneaky: 'x' } });
      const l = (await rows(`SELECT utm_source, utm_medium, utm_campaign FROM leads WHERE id = $1`, [r.record_id]))[0];
      expect(l).toEqual({ utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'diwali' });
      const sub = (await rows(`SELECT hidden FROM form_submissions WHERE record_id = $1`, [r.record_id]))[0].hidden;
      expect(sub).toEqual({ utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'diwali', campaign_id: 'C-9' });
    });

    it('puts a tag into the deal’s custom field of the same name', async () => {
      const { key } = await mk('deal', [f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone')], { hidden_names: ['campaign_id'] });
      const r = await send(key, { 'contact.name': 'Tag Deal', 'contact.phones': '9811200142' }, { hidden: { campaign_id: 'C-5', utm_source: 'mail' } });
      expect((await rows(`SELECT custom FROM deals WHERE id = $1`, [r.record_id]))[0].custom).toEqual({ cf_0000000004: 'C-5' });
    });
  });

  describe('owners', () => {
    const lead = (key: string, name: string, p: string) => send(key, { 'lead.name': name, 'lead.phones': p });
    const fields = [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')];

    it('takes turns, skips inactive people and people away today, and tells the new owner', async () => {
      const { key } = await mk('lead', fields, { queue: [ann, raj, meena] });
      const owners: string[] = [];
      for (let i = 0; i < 4; i++) owners.push((await lead(key, `Queue ${i}`, `98112002${10 + i}`)).owner_id);
      expect(owners).toEqual([ann, raj, meena, ann]);
      expect((await rows(`SELECT owner_id FROM leads WHERE name = 'Queue 1' AND tenant_id = $1`, [tenant]))[0].owner_id).toBe(raj);
      expect(await rows(`SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'lead_assigned'`, [raj])).not.toHaveLength(0);
      // Raj is away until tomorrow (IST): skipped.
      const tomorrow = new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10);
      await forms.setAway(A(), raj, tomorrow);
      const next: string[] = [];
      for (let i = 0; i < 3; i++) next.push((await lead(key, `Away ${i}`, `98112003${10 + i}`)).owner_id);
      expect(next).not.toContain(raj);
      expect(new Set(next)).toEqual(new Set([ann, meena]));
      // An away date in the past does not count.
      await forms.setAway(A(), raj, '2020-01-01');
      const back: string[] = [];
      for (let i = 0; i < 3; i++) back.push((await lead(key, `Back ${i}`, `98112004${10 + i}`)).owner_id);
      expect(back).toContain(raj);
      await forms.setAway(A(), raj, null);
    });

    it('skips a person who is no longer an active member', async () => {
      const { key } = await mk('lead', fields, { queue: [ann, meena] });
      await admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [meena, tenant]);
      try {
        const owners: string[] = [];
        for (let i = 0; i < 3; i++) owners.push((await lead(key, `Inactive ${i}`, `98112005${10 + i}`)).owner_id);
        expect(new Set(owners)).toEqual(new Set([ann]));
      } finally {
        await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [meena, tenant]);
      }
    });

    it('falls back to the assignment rules, then to no owner, when everyone is away', async () => {
      const { key } = await mk('lead', fields, { queue: [raj, meena] });
      const tomorrow = new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10);
      await forms.setAway(A(), raj, tomorrow);
      await forms.setAway(A(), meena, tomorrow);
      try {
        const a = await lead(key, 'Nobody Home', '9811200611');
        expect(a.owner_id).toBeNull();
        expect((await rows(`SELECT owner_id FROM leads WHERE id = $1`, [a.record_id]))[0].owner_id).toBeNull();
        const rule = (await rows(`INSERT INTO assignment_rules (tenant_id, name, rule_type, assigned_to_user_id, priority) VALUES ($1, 'Fallback', 'fixed_user', $2, 1) RETURNING id`, [tenant, ann]))[0].id;
        const b = await lead(key, 'Rules Home', '9811200612');
        expect((await rows(`SELECT owner_id, assigned_rule FROM leads WHERE id = $1`, [b.record_id]))[0]).toEqual({ owner_id: ann, assigned_rule: 'Fallback' });
        await admin.query(`DELETE FROM assignment_rules WHERE id = $1`, [rule]);
      } finally {
        await forms.setAway(A(), raj, null);
        await forms.setAway(A(), meena, null);
      }
    });

    it('only accepts active members of the company in the queue', async () => {
      const { id } = await mk('lead', fields);
      await expect(forms.update(A(), id, { queue: [zed] })).rejects.toThrow(/active member/);
      const [o] = (await rows(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`outsider.wf${stamp}@example.com`]));
      try {
        await expect(forms.update(A(), id, { queue: [o.id] })).rejects.toThrow(/active member/);
      } finally {
        await admin.query(`DELETE FROM users WHERE id = $1`, [o.id]);
      }
    });
  });

  describe('after sending', () => {
    it('tells the page what to do next, and refuses addresses that are not web pages', async () => {
      const { key, id } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')], { after_action: 'redirect', redirect_url: 'https://example.in/thanks' });
      const r = await send(key, { 'lead.name': 'Redirected', 'lead.phones': '9811200711' });
      expect(r.after).toEqual({ action: 'redirect', message: null, redirect_url: 'https://example.in/thanks' });
      await expect(forms.update(A(), id, { redirect_url: 'javascript:alert(1)' })).rejects.toThrow(/https/);
      await expect(forms.update(A(), id, { redirect_url: 'data:text/html,hi' })).rejects.toThrow(/https/);
      await expect(forms.update(A(), id, { redirect_url: 'not a url' })).rejects.toThrow(/web address/);
      await expect(forms.update(A(), id, { redirect_url: '' })).rejects.toThrow(/Enter the page/);
      expect(cleanRedirect('http://example.in/a?b=1')).toBe('http://example.in/a?b=1');
      expect(() => cleanRedirect('JaVaScRiPt:alert(1)')).toThrow();
      const reset = await forms.update(A(), id, { after_action: 'reset', thank_you: 'Sent. Send another?' });
      expect(reset.after_action).toBe('reset');
      expect((await send(key, { 'lead.name': 'Again', 'lead.phones': '9811200712' })).after).toMatchObject({ action: 'reset', message: 'Sent. Send another?' });
    });
  });

  describe('protection', () => {
    it('checks reCAPTCHA through the verifier, and skips it when no secret is set up', async () => {
      const { key } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')], { recaptcha_site_key: 'site-key' });
      expect((await pub.info(key)).recaptcha_site_key).toBe('site-key');
      await expect(send(key, { 'lead.name': 'Robot', 'lead.phones': '9811200721' })).rejects.toThrow(/robot/);
      await expect(send(key, { 'lead.name': 'Robot', 'lead.phones': '9811200721' }, { captcha: 'fail' })).rejects.toThrow(/robot/);
      await send(key, { 'lead.name': 'Human', 'lead.phones': '9811200722' }, { captcha: 'pass' });
      expect(await rows(`SELECT 1 FROM leads WHERE name = 'Human' AND tenant_id = $1`, [tenant])).toHaveLength(1);
      // With no secret configured the check is skipped, and the page is not given a site key.
      const off = new PublicFormsService((pub as any).db, (pub as any).contacts, (pub as any).companies, (pub as any).deals, (pub as any).leads, (pub as any).invoices, (pub as any).rules, (pub as any).notifications, forms, new TestCaptchaVerifier(false), (pub as any).items, (pub as any).links);
      expect((await off.info(key)).recaptcha_site_key).toBeNull();
      await off.submit(key, { values: { 'lead.name': 'No Secret', 'lead.phones': '9811200723' } }, ip());
      expect((await forms.meta(A())).recaptcha_configured).toBe(true);
    });

    it('ignores honeypot fills, and limits one address to ten submissions a minute', async () => {
      const { key } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')]);
      const before = await count('leads');
      await pub.submit(key, { values: { 'lead.name': 'Bot', 'lead.phones': '9811200731' }, website: 'http://spam' }, ip());
      expect(await count('leads')).toBe(before);
      const same = '203.0.113.9';
      for (let i = 0; i < 10; i++) await pub.submit(key, { values: { 'lead.name': `Rate ${i}`, 'lead.phones': `98112007${40 + i}` } }, same);
      await expect(pub.submit(key, { values: { 'lead.name': 'Rate 11', 'lead.phones': '9811200760' } }, same)).rejects.toMatchObject({ status: 429 });
    });

    it('says a closed or unknown form is not available', async () => {
      const { key, id } = await mk('lead', [f('lead.name', 'Name', { required: true })]);
      await forms.update(A(), id, { is_active: false });
      await expect(pub.info(key)).rejects.toMatchObject({ status: 410 });
      await expect(send(key, { 'lead.name': 'Late' })).rejects.toMatchObject({ status: 410 });
      await expect(pub.info('no-such-key')).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('limit', () => {
    it('stops at 25 forms a company', async () => {
      await admin.query(`DELETE FROM lead_forms WHERE tenant_id = $1`, [tenant]);
      await admin.query(`INSERT INTO lead_forms (tenant_id, key, name, created_by) SELECT $1, 'lim${stamp}' || g, 'Lim ' || g, $2 FROM generate_series(1, 25) g`, [tenant, ann]);
      await expect(forms.create(A(), { name: 'One too many' })).rejects.toThrow(/25 forms/);
      await admin.query(`DELETE FROM lead_forms WHERE tenant_id = $1`, [tenant]);
    });
  });

  describe('company isolation', () => {
    it('keeps a submission, its matches and its form management inside its own company', async () => {
      // Company B has the same phone number as a client of company A.
      const bContact = (await rows(`INSERT INTO contacts (tenant_id, first_name, title, phone_normalized, phone, phones) VALUES ($1, 'Bee', NULL, '+919811200801', '9811200801', '[{"value":"9811200801","type":"mobile"}]') RETURNING id`, [other]))[0].id;
      const { key, id } = await mk('deal', [f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone'), f('contact.title', 'Title')], { duplicate_mode: 'merge' });
      await send(key, { 'contact.name': 'Aye', 'contact.phones': '9811200801', 'contact.title': 'Boss' });
      // B's contact is untouched, and A got its own contact.
      expect((await rows(`SELECT first_name, title FROM contacts WHERE id = $1`, [bContact]))[0]).toEqual({ first_name: 'Bee', title: null });
      expect(await rows(`SELECT 1 FROM contacts WHERE tenant_id = $1 AND phone_normalized = '+919811200801'`, [tenant])).toHaveLength(1);
      expect(await count('deals', other)).toBe(0);
      expect(await rows(`SELECT 1 FROM notifications WHERE tenant_id = $1`, [other])).toHaveLength(0);
      // Another company's admin cannot see or change this form.
      const stranger = { tenantId: other, userId: zed };
      await expect(forms.get(stranger, id)).rejects.toThrow();
      expect((await db.query(`SELECT id FROM lead_forms`, [], { tenantId: other })).rows).toHaveLength(0);
    });

    it('needs the right to change CRM settings to manage forms', async () => {
      await expect(forms.list({ tenantId: tenant, userId: raj })).rejects.toThrow(/permission/);
      await expect(forms.create({ tenantId: tenant, userId: raj }, { name: 'Nope' })).rejects.toThrow(/permission/);
    });
  });

  describe('old forms', () => {
    it('keep working with the old four-field body, and are the four classic fields in the builder', async () => {
      const key = `old${stamp}`;
      await admin.query(`INSERT INTO lead_forms (tenant_id, key, name, created_by) VALUES ($1, $2, 'Old one', $3)`, [tenant, key, ann]);
      const info = await pub.info(key);
      expect(info.fields.map((x: any) => x.key)).toEqual(['lead.name', 'lead.phones', 'lead.emails', 'lead.notes']);
      const r = await pub.submit(key, { name: 'Old Embed', email: 'old@example.in', phone: '9811200901', message: 'hi', utm_source: 'mail' }, ip());
      expect(r).toMatchObject({ received: true });
      expect((await rows(`SELECT name, notes, source, utm_source FROM leads WHERE tenant_id = $1 AND name = 'Old Embed'`, [tenant]))[0]).toEqual({ name: 'Old Embed', notes: 'hi', source: 'Web form: Old one', utm_source: 'mail' });
      expect((await rows(`SELECT submissions FROM lead_forms WHERE key = $1`, [key]))[0].submissions).toBe(1);
      await expect(pub.submit(key, { name: 'Bad', phone: '123' }, ip())).rejects.toThrow(/10-digit/);
      // Saving it in the builder moves it to the new behaviour.
      const row = (await forms.list(A())).forms.find((x: any) => x.key === key);
      const saved = await forms.update(A(), row.id, { fields: [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')] });
      expect(saved.legacy).toBe(false);
    });
  });

  it('a quote form quotes as the company of ours it names (CRM-11), and as the default one when that is switched off', async () => {
    const [own] = await rows("INSERT INTO own_companies (tenant_id, name, prefix, state) VALUES ($1, 'Form Traders', 'FT', '29') RETURNING id", [tenant]);
    const { key, id } = await mk('quote', [f('contact.name', 'Name'), f('contact.phones', 'Phone')], { seller: own.id });
    const quote = async (phone: string) => (await rows('SELECT own_company_id, invoice_number FROM invoices WHERE id = $1', [(await send(key, { 'contact.name': 'Quo Ted', 'contact.phones': [phone] })).record_id]))[0];
    expect(await quote('9811100881')).toMatchObject({ own_company_id: own.id, invoice_number: expect.stringMatching(/^Q\/FT\//) });
    await rows('UPDATE own_companies SET is_active = false WHERE id = $1', [own.id]);
    expect((await quote('9811100882')).own_company_id).toBeNull();
    await rows('UPDATE own_companies SET is_active = true WHERE id = $1', [own.id]);
    await rows('INSERT INTO crm_settings (tenant_id, default_seller_id) VALUES ($1, $2) ON CONFLICT (tenant_id) DO UPDATE SET default_seller_id = EXCLUDED.default_seller_id', [tenant, own.id]);
    await forms.update(A(), id, { seller: 'main' });
    expect((await quote('9811100883')).own_company_id).toBeNull();
    await forms.update(A(), id, { seller: null });
    expect((await quote('9811100884')).own_company_id).toBe(own.id);
    await expect(forms.update(A(), id, { seller: tenant })).rejects.toThrow(/one of your companies/);
    await rows('UPDATE crm_settings SET default_seller_id = NULL WHERE tenant_id = $1', [tenant]);
  });

  it('asks the client’s legal details (CRM-08), checks them, and fills them in on a new and a known client', async () => {
    const meta = (await forms.meta(A())) as any;
    const keys = meta.catalog.contact.map((x: any) => x.key);
    expect(keys).toEqual(expect.arrayContaining(['contact.detail.kind', 'contact.detail.gstin', 'contact.detail.udyam']));
    // A company's GSTIN and PAN are fields of its own.
    expect(meta.catalog.company.map((x: any) => x.key)).not.toContain('company.detail.gstin');
    const ask = [f('contact.name', 'Name'), f('contact.phones', 'Mobile'), f('contact.detail.udyam', 'Udyam no.'), f('contact.detail.pan', 'PAN'), f('company.name', 'Firm'), f('company.detail.tan', 'TAN')];
    const { key } = await mk('deal', ask, { duplicate_mode: 'merge' });
    const values = { 'contact.name': 'Udi Shah', 'contact.phones': ['9811100777'], 'company.name': 'Udi & Co' };
    await expect(send(key, { ...values, 'contact.detail.udyam': '12' })).rejects.toThrow(/Udyam no\. is not right/);
    const r = await send(key, { ...values, 'contact.detail.udyam': 'udyam-mh-01-0001234', 'company.detail.tan': 'muma12345b' });
    const person = async () => (await rows('SELECT p.details, t.name FROM contacts p JOIN detail_templates t ON t.id = p.detail_template_id WHERE p.id = $1', [r.contact_id]))[0];
    expect(await person()).toEqual({ details: { udyam: 'UDYAM-MH-01-0001234' }, name: 'Sole proprietor' });
    expect((await rows('SELECT details FROM companies WHERE id = $1', [r.company_id]))[0].details).toEqual({ tan: 'MUMA12345B' });
    // Merging fills what is empty and leaves the rest.
    await send(key, { ...values, 'contact.detail.udyam': 'UDYAM-GJ-01-0009999', 'contact.detail.pan': 'AAPFU0939F' });
    expect((await person()).details).toEqual({ udyam: 'UDYAM-MH-01-0001234', pan: 'AAPFU0939F' });
    await forms.update(A(), (await rows('SELECT id FROM lead_forms WHERE key = $1', [key]))[0]?.id, { duplicate_mode: 'replace' });
    await send(key, { ...values, 'contact.detail.pan': 'BBPFU0939F' });
    expect((await person()).details).toEqual({ udyam: 'UDYAM-MH-01-0001234', pan: 'BBPFU0939F' });
    await expect(mk('lead', [f('lead.name', 'Name'), f('lead.detail.pan', 'PAN')])).rejects.toThrow(/cannot be on this form/);
  });
});
