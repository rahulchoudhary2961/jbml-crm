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
import { ItemsService } from '../src/record-types/items.service.js';
import { RecordTypesService } from '../src/record-types/record-types.service.js';
import { WebFormsService } from '../src/web-forms/web-forms.service.js';
import { PersonalLinksService } from '../src/web-forms/personal-links.service.js';
import { PublicFormsService } from '../src/web-forms/public-forms.service.js';
import { FORM_TEMPLATES } from '../src/web-forms/form-templates.js';
import { TestCaptchaVerifier } from '../src/web-forms/recaptcha.js';
import { resetRateLimit } from '../src/web-forms/rate-limit.js';
import { cleanFormFields, visibleKeys } from '../src/web-forms/form-fields.js';

/** The rest of Bitrix24's CRM forms (CRM-01): client-only and record type forms, templates, active deal, personal links, show rules, analytics and look. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Web forms: client, items, personal links, rules and look', () => {
  let admin: Pool;
  let db: DatabaseService;
  let forms: WebFormsService, pub: PublicFormsService, links: PersonalLinksService;
  let tenant: string, other: string, ann: string, raj: string, zed: string, pipeline: string, second: string, type: string, otherType: string;
  const stamp = Date.now();
  let n = 0;
  const ip = () => `10.7.${stamp % 200}.${++n}`;
  const A = () => ({ tenantId: tenant, userId: ann });
  const f = (key: string, label: string, extra: Record<string, unknown> = {}) => ({ key, label, required: false, multiple: false, default: '', hint: '', show: null, ...extra });
  const rows = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows;
  const phone = () => `98${String(stamp % 1e6).padStart(6, '0')}${String(++n).padStart(2, '0')}`;
  async function mk(target: string, fields: ReturnType<typeof f>[], extra: Record<string, unknown> = {}) {
    if ((await rows(`SELECT count(*)::int n FROM lead_forms WHERE tenant_id = $1`, [tenant]))[0].n >= 22) await admin.query(`DELETE FROM lead_forms WHERE tenant_id = $1`, [tenant]);
    const created = await forms.create(A(), { name: `F${++n}`, target, ...(target === 'item' ? { record_type_id: extra.record_type_id ?? type } : {}) });
    await forms.update(A(), created.id, { fields, ...extra });
    return { key: created.key as string, id: created.id as string };
  }
  const send = (key: string, values: Record<string, unknown>, extra: Record<string, unknown> = {}) => pub.submit(key, { values, ...extra }, ip()) as Promise<any>;
  const contact = async (first: string, last: string, ph: string, company: string | null = null, t = tenant) => {
    const co = company ? (await rows(`INSERT INTO companies (tenant_id, name) VALUES ($1, $2) RETURNING id`, [t, company]))[0].id : null;
    return (await rows(`INSERT INTO contacts (tenant_id, first_name, last_name, company_id, phone, phone_normalized, phones, owner_id) VALUES ($1, $2, $3, $4, $5, '+91' || $5, jsonb_build_array(jsonb_build_object('value', $5::text, 'type', 'mobile')), $6) RETURNING id`, [t, first, last, co, ph, t === tenant ? ann : zed]))[0].id as string;
  };
  const deal = async (name: string, contactId: string, extra: { created?: string; updated?: string; visible?: boolean; owner?: string; status?: string } = {}) =>
    (await rows(
      `INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, contact_id, owner_id, visible_to_all, created_at, updated_at)
       VALUES ($1, $2, $3, (SELECT id FROM pipeline_stages WHERE pipeline_id = $3 ORDER BY position LIMIT 1), $4, $5, $6, $7, $8) RETURNING id`,
      [tenant, name, pipeline, contactId, extra.owner ?? ann, extra.visible ?? true, extra.created ?? new Date(), extra.updated ?? new Date()]))[0].id as string;
  const tokenOf = (path: string) => new URL(path, 'https://x.in').searchParams.get('personal')!;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 2 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('More A'), ('More B') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((x) => `${x}.wfm${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role, status) VALUES ($1, $4, 'owner', 'active'), ($2, $4, 'member', 'active'), ($3, $5, 'owner', 'active')`, [ann, raj, zed, tenant, other]);
    await admin.query(`INSERT INTO crm_settings (tenant_id, crm_mode, repeat_sales) VALUES ($1, 'classic', true) ON CONFLICT (tenant_id) DO UPDATE SET crm_mode = 'classic', repeat_sales = true`, [tenant]);
    pipeline = (await rows(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant]))[0].id;
    second = (await rows(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Service', false) RETURNING id`, [tenant]))[0].id;
    for (const p of [pipeline, second]) await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Won', 2, 100, '[]')`, [p]);
    const mkType = async (t: string) => {
      const id = (await rows(`INSERT INTO crm_record_types (tenant_id, name) VALUES ($1, 'Service requests') RETURNING id`, [t]))[0].id;
      await admin.query(`INSERT INTO crm_record_type_stages (tenant_id, record_type_id, name, position) VALUES ($1, $2, 'New', 1), ($1, $2, 'Done', 2)`, [t, id]);
      return id as string;
    };
    type = await mkType(tenant);
    otherType = await mkType(other);
    await admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, visible_to, required_stages) VALUES
      ($1, $2, 'cf_00000000a1', 'Serial number', 'text', '[]', NULL, '{*}'), ($1, $2, 'cf_00000000a2', 'Staff note', 'text', '[]', ARRAY[$3]::uuid[], '{}')`, [tenant, `type:${type}`, ann]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    const notif = new NotificationsService(db);
    const rules = new AssignmentRulesService(db, notif);
    const verifier = new TestCaptchaVerifier(false);
    forms = new WebFormsService(db, verifier);
    links = new PersonalLinksService(db);
    pub = new PublicFormsService(
      db, new ContactsService(db, cf), new CompaniesService(db, cf), new DealsService(db, notif, cf),
      new LeadsService(db, rules, notif, new LeadStagesService(db), cf), new InvoicesService(db, cf), rules, notif, forms, verifier, new ItemsService(db, cf, new RecordTypesService(db)), links
    );
  });
  beforeEach(() => resetRateLimit());
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  describe('only the client', () => {
    const fields = () => [f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone'), f('contact.title', 'Title'), f('company.name', 'Company')];
    it('makes a contact and a company, gives them to the queue, and no lead or deal', async () => {
      const { key } = await mk('client', fields(), { queue: [raj] });
      const before = (await rows(`SELECT (SELECT count(*) FROM leads WHERE tenant_id = $1)::int l, (SELECT count(*) FROM deals WHERE tenant_id = $1)::int d`, [tenant]))[0];
      const r = await send(key, { 'contact.name': 'Asha Rao', 'contact.phones': phone(), 'company.name': 'Rao Steel' });
      expect(r).toMatchObject({ kind: 'contact', record_type: 'contact', owner_id: raj });
      expect((await rows(`SELECT c.first_name, c.owner_id, co.name, co.owner_id AS co_owner FROM contacts c JOIN companies co ON co.id = c.company_id WHERE c.id = $1`, [r.record_id]))[0]).toEqual({ first_name: 'Asha', owner_id: raj, name: 'Rao Steel', co_owner: raj });
      expect((await rows(`SELECT (SELECT count(*) FROM leads WHERE tenant_id = $1)::int l, (SELECT count(*) FROM deals WHERE tenant_id = $1)::int d`, [tenant]))[0]).toEqual(before);
    });

    it('keeps the answers on a known contact without changing it, or fills it in when set to merge', async () => {
      const ph = phone();
      const id = await contact('Meera', 'Iyer', ph);
      const { key, id: form } = await mk('client', fields());
      const r = await send(key, { 'contact.name': 'M Iyer', 'contact.phones': ph, 'contact.title': 'Buyer' });
      expect(r).toMatchObject({ kind: 'contact_enquiry', record_id: id, owner_id: ann });
      expect((await rows(`SELECT first_name, title FROM contacts WHERE id = $1`, [id]))[0]).toEqual({ first_name: 'Meera', title: null });
      expect((await rows(`SELECT body FROM crm_history WHERE contact_id = $1 AND kind = 'note'`, [id]))[0].body).toMatch(/Title: Buyer/);
      await forms.update(A(), form, { duplicate_mode: 'merge' });
      expect((await send(key, { 'contact.name': 'M Iyer', 'contact.phones': ph, 'contact.title': 'Buyer' })).kind).toBe('contact_merged');
      expect((await rows(`SELECT first_name, title FROM contacts WHERE id = $1`, [id]))[0]).toEqual({ first_name: 'Meera', title: 'Buyer' });
    });
  });

  describe('an item of a record type', () => {
    it('makes a new item every time, linked to its client, with the type’s own fields', async () => {
      const { key } = await mk('item', [f('item.title', 'What broke?', { required: true }), f('item.amount', 'Budget'), f('item.custom.cf_00000000a1', 'Serial'), f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone')], { queue: [raj] });
      const ph = phone();
      const one = await send(key, { 'item.title': 'Lift stuck', 'item.amount': '1,250', 'item.custom.cf_00000000a1': 'SN-9', 'contact.name': 'Dev Shah', 'contact.phones': ph });
      const two = await send(key, { 'item.title': 'Lift stuck', 'contact.name': 'Dev Shah', 'contact.phones': ph });
      expect(two.record_id).not.toBe(one.record_id);
      const i = (await rows(`SELECT i.title, i.amount_in_paise, i.owner_id, i.custom, l.contact_id FROM crm_items i JOIN crm_item_links l ON l.item_id = i.id WHERE i.id = $1`, [one.record_id]))[0];
      expect(i).toMatchObject({ title: 'Lift stuck', owner_id: raj, custom: { cf_00000000a1: 'SN-9' }, contact_id: one.contact_id });
      expect(Number(i.amount_in_paise)).toBe(125000);
      expect(two.contact_id).toBe(one.contact_id);
      expect((await rows(`SELECT body FROM crm_history WHERE item_id = $1 AND kind = 'note'`, [one.record_id]))[0].body).toMatch(/created this item/);
      expect((await rows(`SELECT record_type FROM form_submissions WHERE record_id = $1`, [one.record_id]))[0].record_type).toBe('item');
    });

    it('never offers a staff-only field, names the required ones, and refuses another company’s type', async () => {
      const meta: any = await forms.meta(A());
      const t = meta.record_types.find((x: any) => x.id === type);
      expect(t.fields.map((x: any) => x.key)).toEqual(['item.custom.cf_00000000a1']);
      expect(t.required_custom.map((x: any) => x.label)).toEqual(['Serial number']);
      expect(meta.record_types.map((x: any) => x.id)).not.toContain(otherType);
      await expect(forms.create(A(), { name: 'Theirs', target: 'item', record_type_id: otherType })).rejects.toThrow(/record type/);
      const { id } = await mk('item', [f('item.title', 'T', { required: true })]);
      await expect(forms.update(A(), id, { record_type_id: otherType })).rejects.toThrow(/record type/);
      await expect(forms.update(A(), id, { fields: [f('item.title', 'T'), f('item.custom.cf_00000000a2', 'S')] })).rejects.toThrow(/cannot be on this form/);
    });

    it('refuses client fields when the type cannot be linked to them, and closes when the type is deleted', async () => {
      const gone = (await rows(`INSERT INTO crm_record_types (tenant_id, name, link_contacts) VALUES ($1, 'Short lived', false) RETURNING id`, [tenant]))[0].id;
      await admin.query(`INSERT INTO crm_record_type_stages (tenant_id, record_type_id, name, position) VALUES ($1, $2, 'New', 1)`, [tenant, gone]);
      const { key, id } = await mk('item', [f('item.title', 'T', { required: true })], { record_type_id: gone });
      await expect(forms.update(A(), id, { fields: [f('item.title', 'T'), f('contact.name', 'N')] })).rejects.toThrow(/cannot be linked to contacts/);
      await admin.query(`DELETE FROM crm_record_types WHERE id = $1`, [gone]);
      await expect(pub.info(key)).rejects.toMatchObject({ status: 410 });
      await expect(send(key, { 'item.title': 'x' })).rejects.toMatchObject({ status: 410 });
    });
  });

  describe('templates', () => {
    it('makes a working form from every one, and none that makes leads when leads are off', async () => {
      await admin.query(`DELETE FROM lead_forms WHERE tenant_id = $1`, [tenant]);
      for (const t of FORM_TEMPLATES) {
        const form = await forms.create(A(), { name: t.name, template: t.id });
        expect(form.target).toBe(t.targets[0]);
        expect((await pub.info(form.key)).fields.length).toBeGreaterThan(1);
      }
      await expect(forms.create(A(), { name: 'x', template: 'nope' })).rejects.toThrow(/ready-made/);
      await admin.query(`UPDATE crm_settings SET crm_mode = 'simple' WHERE tenant_id = $1`, [tenant]);
      expect((await forms.meta(A())).templates.every((t) => t.target !== 'lead')).toBe(true);
      expect((await forms.create(A(), { name: 'Simple', template: 'contact' })).target).toBe('deal');
      await admin.query(`UPDATE crm_settings SET crm_mode = 'classic' WHERE tenant_id = $1`, [tenant]);
    });
  });

  describe('deals', () => {
    const fields = () => [f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone'), f('deal.name', 'Subject'), f('deal.description', 'Details'), f('deal.value', 'Budget')];
    it('uses the client’s active deal made last, under both replace and merge', async () => {
      for (const how of ['merge', 'replace'] as const) {
        const ph = phone();
        const c = await contact('Kiran', 'Das', ph);
        // The older deal was changed later: "made last" still wins.
        await deal('Older', c, { created: '2026-01-01', updated: '2026-12-30' });
        const last = await deal('Newer', c, { created: '2026-06-01', updated: '2026-06-01' });
        const { key, id } = await mk('deal', fields(), { duplicate_mode: how, use_active_deal: true });
        const r = await send(key, { 'contact.name': 'Kiran Das', 'contact.phones': ph, 'deal.name': 'Typed name', 'deal.description': 'More desks', 'deal.value': '500' });
        expect(r.record_id).toBe(last);
        expect((await rows(`SELECT name, description, value FROM deals WHERE id = $1`, [last]))[0]).toMatchObject({ name: how === 'merge' ? 'Newer' : 'Typed name', description: 'More desks', value: 50000 });
        // Off: a new deal, as before.
        await forms.update(A(), id, { use_active_deal: false });
        expect((await send(key, { 'contact.name': 'Kiran Das', 'contact.phones': ph })).kind).toBe('repeat_deal');
        expect((await rows(`SELECT count(*)::int n FROM deals WHERE contact_id = $1`, [c]))[0].n).toBe(3);
      }
    });

    it('puts new deals into the chosen pipeline, and only one of the company’s own', async () => {
      const { key, id } = await mk('deal', fields(), { pipeline_id: second });
      const r = await send(key, { 'contact.name': 'Pipe One', 'contact.phones': phone() });
      expect((await rows(`SELECT pipeline_id FROM deals WHERE id = $1`, [r.record_id]))[0].pipeline_id).toBe(second);
      const theirs = (await rows(`INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'B') RETURNING id`, [other]))[0].id;
      await expect(forms.update(A(), id, { pipeline_id: theirs })).rejects.toThrow(/pipelines/);
    });
  });

  describe('personal links', () => {
    const fields = () => [f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone'), f('contact.title', 'Title'), f('company.name', 'Company'), f('deal.description', 'Your view')];
    const greeting = { title: 'Hello {{first_name}}!', intro: 'From {{company_name}}?' };

    it('greets the client, fills in only names, and saves the answers on the deal', async () => {
      const ph = phone();
      const c = await contact('Nila', 'Sen', ph, 'Sen Mills');
      const d = await deal('Mill job', c);
      const { key, id } = await mk('deal', fields(), greeting);
      const link = await links.create(A(), { form_id: id, deal_id: d });
      expect(link.path).toMatch(new RegExp(`^/f/${key}\\?personal=[A-Za-z0-9_-]{43}$`));
      const days = (new Date(link.expires_at).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(13.9);
      expect(days).toBeLessThan(14.1);
      const token = tokenOf(link.path);
      // The database never holds the secret itself.
      expect(JSON.stringify(await rows(`SELECT * FROM form_personal_links WHERE form_id = $1`, [id]))).not.toContain(token);
      const info = await pub.info(key, token, ip());
      expect(info).toMatchObject({ title: 'Hello Nila!', intro: 'From Sen Mills?', personal: true, prefill: { 'contact.name': 'Nila Sen', 'company.name': 'Sen Mills' } });
      expect(JSON.stringify(info)).not.toContain(ph);
      expect(JSON.stringify(info)).not.toContain(c);
      expect(JSON.stringify(info)).not.toContain(d);
      // No phone is typed: the link says who it is.
      const r = await send(key, { 'contact.name': 'Nila Sen', 'deal.description': 'All good' }, { personal: token });
      expect(r).toMatchObject({ record_type: 'deal', record_id: d, contact_id: c });
      expect((await rows(`SELECT description FROM deals WHERE id = $1`, [d]))[0].description).toBe('All good');
      expect((await rows(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'enquiry'`, [d]))[0].body).toMatch(/personal link/);
      expect((await rows(`SELECT count(*)::int n FROM deals WHERE contact_id = $1`, [c]))[0].n).toBe(1);
      // A second answer does not write over what the deal already says; it is on the timeline.
      await send(key, { 'contact.name': 'Nila Sen', 'deal.description': 'Changed my mind' }, { personal: token });
      expect((await rows(`SELECT description FROM deals WHERE id = $1`, [d]))[0].description).toBe('All good');
    });

    it('gives the plain form for a link that is old, wrong, for another form or for a deleted client', async () => {
      const c = await contact('Omar', 'Ali', phone());
      const { key, id } = await mk('deal', fields(), greeting);
      const { key: key2 } = await mk('deal', fields(), greeting);
      const token = tokenOf((await links.create(A(), { form_id: id, contact_id: c })).path);
      const plain = { title: 'Hello!', personal: false, prefill: {} };
      expect((await pub.info(key, token)).personal).toBe(true);
      expect(await pub.info(key2, token)).toMatchObject(plain);
      expect(await pub.info(key, 'x'.repeat(43))).toMatchObject(plain);
      expect(await pub.info(key, { a: 1 })).toMatchObject(plain);
      expect(await pub.info(key)).toMatchObject(plain);
      await admin.query(`UPDATE contacts SET deleted_at = now() WHERE id = $1`, [c]);
      expect(await pub.info(key, token)).toMatchObject(plain);
      await admin.query(`UPDATE contacts SET deleted_at = NULL WHERE id = $1`, [c]);
      await admin.query(`UPDATE form_personal_links SET expires_at = now() - interval '1 second' WHERE contact_id = $1`, [c]);
      expect(await pub.info(key, token)).toMatchObject(plain);
      // On sending, an old link does not decide who the client is.
      const r = await send(key, { 'contact.name': 'Someone Else', 'contact.phones': phone() }, { personal: token });
      expect(r.contact_id).not.toBe(c);
    });

    it('leaves no loose comma where a tag was empty', async () => {
      const { key, id } = await mk('client', [f('contact.name', 'Name', { required: true })], { title: 'How did we do, {{first_name}}?', intro: 'Dear {{first_name}},\n12 MG Road,\nPune' });
      expect(await pub.info(key)).toMatchObject({ title: 'How did we do?', intro: 'Dear\n12 MG Road,\nPune' });
      // A client without a company: only that tag goes, the filled one keeps its comma.
      const token = tokenOf((await links.create(A(), { form_id: id, contact_id: await contact('Asha', 'Rao', phone()) })).path);
      expect(await pub.info(key, token)).toMatchObject({ title: 'How did we do, Asha?', intro: 'Dear Asha,\n12 MG Road,\nPune' });
    });

    it('on an item form, makes the item and leaves the answers on the deal', async () => {
      const c = await contact('Item', 'Person', phone());
      const d = await deal('Item job', c);
      const { key, id } = await mk('item', [f('item.title', 'What broke?', { required: true })]);
      const token = tokenOf((await links.create(A(), { form_id: id, deal_id: d })).path);
      const r = await send(key, { 'item.title': 'Pump leaks' }, { personal: token });
      expect((await rows(`SELECT contact_id, deal_id FROM crm_item_links WHERE item_id = $1 ORDER BY contact_id NULLS LAST`, [r.record_id])).map((x) => [x.contact_id, x.deal_id])).toEqual([[c, null], [null, d]]);
      expect((await rows(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'enquiry'`, [d]))[0].body).toMatch(/What broke\?: Pump leaks/);
    });

    it('works on a lead form too, as a lead of that contact', async () => {
      const c = await contact('Lead', 'Person', phone());
      const { key, id } = await mk('lead', [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone')]);
      const token = tokenOf((await links.create(A(), { form_id: id, contact_id: c })).path);
      const r = await send(key, { 'lead.name': 'Lead Person' }, { personal: token });
      expect((await rows(`SELECT contact_id FROM leads WHERE id = $1`, [r.record_id]))[0].contact_id).toBe(c);
    });

    it('limits how often links can be tried from one address', async () => {
      const { key } = await mk('deal', fields());
      for (let i = 0; i < 30; i++) await pub.info(key, 'x'.repeat(43), '10.99.0.1');
      await expect(pub.info(key, 'x'.repeat(43), '10.99.0.1')).rejects.toMatchObject({ status: 429 });
      await expect(pub.info(key, undefined, '10.99.0.1')).resolves.toBeTruthy();
    });

    it('is made only for a record the person can see, needs no right to change forms, and stays in its company', async () => {
      const c = await contact('Priv', 'Ate', phone());
      const open = await deal('Open one', c, { owner: raj });
      const hidden = await deal('Hidden one', c, { visible: false, owner: ann });
      const { key, id } = await mk('deal', fields(), greeting);
      const R = { tenantId: tenant, userId: raj };
      await expect(links.create(R, { form_id: id, deal_id: hidden })).rejects.toThrow(/not found/);
      expect((await links.forms(R)).forms.map((x: any) => x.id)).toContain(id);
      // Raj may not see Ann's contact unless his role says so; with his own contact it works.
      await admin.query(`UPDATE contacts SET owner_id = $2 WHERE id = $1`, [c, raj]);
      const made = await links.create(R, { form_id: id, deal_id: open });
      await expect(forms.update(R, id, { title: 'x' })).rejects.toThrow(/permission/);
      // Another company: neither the form, the deal nor the contact exists for it, and it sees no links.
      const Z = { tenantId: other, userId: zed };
      await expect(links.create(Z, { form_id: id, deal_id: open })).rejects.toThrow(/Form not found/);
      const theirForm = await forms.create(Z, { name: 'B form', target: 'client' });
      await expect(links.create(Z, { form_id: theirForm.id, contact_id: c })).rejects.toThrow(/cannot see/);
      expect((await db.query(`SELECT * FROM form_personal_links`, [], { tenantId: other })).rows).toHaveLength(0);
      expect(await links.find(other, id, tokenOf(made.path))).toBeNull();
      expect((await pub.info(theirForm.key, tokenOf(made.path))).personal).toBe(false);
      expect(key).toBeTruthy();
    });

    it('refuses closed and old forms, and a deal without a contact', async () => {
      const c = await contact('Clo', 'Sed', phone());
      const { id } = await mk('deal', fields());
      await forms.update(A(), id, { is_active: false });
      await expect(links.create(A(), { form_id: id, contact_id: c })).rejects.toThrow(/closed/);
      await forms.update(A(), id, { is_active: true });
      const bare = await deal('No contact', null as any);
      await expect(links.create(A(), { form_id: id, deal_id: bare })).rejects.toThrow(/Add a contact/);
    });
  });

  describe('show rules', () => {
    const fields = [
      { key: 'city', show: null, type: 'list', options: [{ code: 'o1', label: 'Mumbai' }, { code: 'o2', label: 'Navi Mumbai' }, { code: 'o3', label: 'Pune' }] },
      { key: 'how', show: null, type: 'text' },
      { key: 'agree', show: null, type: 'boolean' },
    ];
    const shows = (show: any, a: Record<string, unknown>) => visibleKeys([...fields, { key: 'x', show }] as any, a).has('x');
    it('knows equal, not equal, not empty, contains and does not contain', () => {
      const one = (field: string, op: string, value?: string) => ({ action: 'show', match: 'all', rules: [{ field, op, value }] });
      expect(shows(one('city', 'is', 'o1'), { city: 'o1' })).toBe(true);
      expect(shows(one('city', 'is_not', 'o1'), { city: 'o2' })).toBe(true);
      expect(shows(one('how', 'filled'), { how: '' })).toBe(false);
      expect(shows(one('city', 'contains', 'mumbai'), { city: 'o2' })).toBe(true);
      expect(shows(one('city', 'contains', 'mumbai'), { city: 'o3' })).toBe(false);
      expect(shows(one('how', 'not_contains', 'courier'), { how: 'By COURIER' })).toBe(false);
      expect(shows(one('how', 'not_contains', 'courier'), {})).toBe(true);
      expect(shows(one('agree', 'is', 'false'), {})).toBe(true);
      expect(shows(one('agree', 'filled'), { agree: false })).toBe(false);
    });
    it('puts several conditions together, shows or hides, and still reads rules saved earlier', () => {
      const rules = [{ field: 'city', op: 'is', value: 'o3' }, { field: 'how', op: 'is', value: 'courier' }];
      const a = { city: 'o3', how: 'post' };
      expect(shows({ action: 'show', match: 'all', rules }, a)).toBe(false);
      expect(shows({ action: 'show', match: 'any', rules }, a)).toBe(true);
      expect(shows({ action: 'hide', match: 'any', rules }, a)).toBe(false);
      expect(shows({ action: 'hide', match: 'all', rules }, a)).toBe(true);
      expect(shows({ field: 'city', op: 'is', value: 'o3' }, a)).toBe(true);
    });
    it('are checked on saving and applied again when an answer is sent', async () => {
      const rule = (rules: unknown[], more = {}) => f('lead.city', 'City', { show: { action: 'show', match: 'all', rules, ...more } });
      const base = [f('lead.name', 'Name', { required: true }), f('lead.phones', 'Phone'), f('lead.notes', 'Notes')];
      expect(() => cleanFormFields([...base, rule([{ field: 'lead.address', op: 'filled' }])], 'lead', {})).toThrow(/above it/);
      expect(() => cleanFormFields([...base, rule([{ field: 'lead.notes', op: 'contains', value: ' ' }])], 'lead', {})).toThrow(/contain/);
      expect(() => cleanFormFields([...base, rule([{ field: 'lead.notes', op: 'regex', value: 'x' }])], 'lead', {})).toThrow(/show rule/);
      expect(() => cleanFormFields([...base, rule([{ field: 'lead.notes', op: 'filled' }], { action: 'delete' })], 'lead', {})).toThrow(/show or hide/);
      expect(cleanFormFields([...base, rule([])], 'lead', {})[3].show).toBeNull();
      const { key } = await mk('lead', [...base, rule([{ field: 'lead.notes', op: 'contains', value: 'visit' }])]);
      const r = await send(key, { 'lead.name': 'Hidden City', 'lead.phones': phone(), 'lead.notes': 'call me', 'lead.city': 'Pune' });
      expect((await rows(`SELECT city FROM leads WHERE id = $1`, [r.record_id]))[0].city).toBeNull();
    });
  });

  describe('messages, analytics and look', () => {
    it('accepts only a measurement ID, never a script or another kind of code', async () => {
      const { key, id } = await mk('client', [f('contact.name', 'Name', { required: true })]);
      for (const bad of ['UA-12345-1', 'GTM-ABC123', '<script>alert(1)</script>', "G-AB');alert(1)//", 'G-A']) await expect(forms.update(A(), id, { analytics_id: bad })).rejects.toThrow(/measurement ID/);
      await forms.update(A(), id, { analytics_id: 'g-abc1234567' });
      expect((await pub.info(key)).analytics_id).toBe('G-ABC1234567');
      await expect(admin.query(`UPDATE lead_forms SET analytics_id = 'x' WHERE id = $1`, [id])).rejects.toThrow(/analytics_id_check/);
      expect((await forms.update(A(), id, { analytics_id: '' })).analytics_id).toBeNull();
    });

    it('keeps the messages, the pause, hints, autocomplete and the look, also on a copy; earlier forms look as before', async () => {
      const { key, id } = await mk('client', [f('contact.name', 'Name', { required: true, hint: 'As on your bill', hint_on_focus: true, autocomplete: true }), f('contact.phones', 'Phone', { autocomplete: false })]);
      expect(await pub.info(key)).toMatchObject({ title: null, fail_message: null, redirect_delay: 0, field_style: 'standard', shadow: false, border_sides: ['top', 'right', 'bottom', 'left'], page_color: null, analytics_id: null });
      const look = { field_style: 'modern', shadow: true, border_sides: ['left', 'top'], page_color: '#FFF7ED' };
      await forms.update(A(), id, { ...look, thank_you: 'Done', fail_message: 'Call us on 98765 43210', after_action: 'redirect', redirect_url: 'https://example.in/ok', redirect_delay: 5 });
      const copy = await forms.duplicate(A(), id);
      await forms.update(A(), copy.id, { is_active: true });
      for (const k of [key, copy.key]) {
        const info = await pub.info(k);
        expect(info).toMatchObject({ field_style: 'modern', shadow: true, border_sides: ['top', 'left'], page_color: '#FFF7ED', fail_message: 'Call us on 98765 43210', redirect_delay: 5 });
        expect(info.fields[0]).toMatchObject({ hint_on_focus: true, autocomplete: true });
        expect(info.fields[1]).toMatchObject({ hint_on_focus: false, autocomplete: false });
      }
      await expect(forms.update(A(), id, { redirect_delay: 61 })).rejects.toThrow(/60/);
      await expect(forms.update(A(), id, { border_sides: ['middle'] })).rejects.toThrow(/Borders/);
      await expect(forms.update(A(), id, { page_color: 'url(x)' })).rejects.toThrow(/colour/);
    });

    it('needs the right to change CRM settings', async () => {
      const { id } = await mk('client', [f('contact.name', 'Name', { required: true })]);
      await expect(forms.update({ tenantId: tenant, userId: raj }, id, { analytics_id: 'G-ABC1234567' })).rejects.toThrow(/permission/);
      await expect(forms.create({ tenantId: tenant, userId: raj }, { name: 'x', template: 'contact' })).rejects.toThrow(/permission/);
    });
  });

  describe('the list of forms', () => {
    const list = async (id: string) => ((await forms.list(A())).forms as any[]).find((f) => f.id === id);
    it('counts viewers and submissions for 14 days, compares with the 14 before, and can start again', async () => {
      const { key, id } = await mk('client', [f('contact.name', 'Name', { required: true }), f('contact.phones', 'Phone')]);
      expect(await list(id)).toMatchObject({ views_14: 0, sent_14: 0, conversion: null, trend: 'collecting' });
      for (let i = 0; i < 4; i++) await pub.info(key, undefined, ip());
      const made = await send(key, { 'contact.name': 'Meera Iyer', 'contact.phones': phone() });
      expect(await list(id)).toMatchObject({ views_14: 4, sent_14: 1, conversion: 25, submissions: 1 });
      await admin.query(`UPDATE lead_forms SET created_at = now() - interval '60 days' WHERE id = $1`, [id]);
      await admin.query(`INSERT INTO form_days (tenant_id, form_id, day, views, submissions) VALUES ($1, $2, current_date - 20, 10, 3), ($1, $2, current_date - 40, 9, 9)`, [tenant, id]);
      expect(await list(id)).toMatchObject({ sent_14: 1, sent_before: 3, trend: 'down' });
      await expect(forms.resetCounters({ tenantId: tenant, userId: raj }, id)).rejects.toThrow(/permission/);
      await forms.resetCounters(A(), id);
      expect(await list(id)).toMatchObject({ views_14: 0, sent_14: 0, sent_before: 0, submissions: 0 });
      expect((await rows(`SELECT 1 FROM form_submissions WHERE record_id = $1`, [made.record_id])).length).toBe(1);
    });

    it('opens, closes and deletes several at once, noting who did it, and never another company’s', async () => {
      const a = await mk('client', [f('contact.name', 'Name', { required: true })]);
      const b = await mk('client', [f('contact.name', 'Name', { required: true })]);
      expect(await forms.bulk(A(), { ids: [a.id, b.id], action: 'close' })).toEqual({ changed: 2 });
      expect(await list(a.id)).toMatchObject({ is_active: false, active_changed_by_name: expect.stringContaining('ann.') });
      expect(await forms.bulk({ tenantId: other, userId: zed }, { ids: [a.id], action: 'delete' })).toEqual({ changed: 0 });
      await expect(forms.bulk({ tenantId: tenant, userId: raj }, { ids: [a.id], action: 'open' })).rejects.toThrow(/permission/);
      await expect(forms.bulk(A(), { ids: [a.id], action: 'burn' })).rejects.toThrow(/open, close or delete/);
      expect(await forms.bulk(A(), { ids: [a.id, b.id], action: 'delete' })).toEqual({ changed: 2 });
    });
  });
});
