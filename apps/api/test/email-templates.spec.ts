import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { EmailTemplatesService, MAX_TEMPLATES } from '../src/email-templates/email-templates.service.js';

/**
 * Email templates (CRM-41): rendering from every kind of record under the asking person's own reach, hidden custom fields,
 * escaping, sanitising on save, personal and shared visibility in the database, tenant isolation and the right to share.
 * Ann owns the company (all rights). Mia has a role with the "CRM settings" right. Raj is an Employee: his own records only.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Email templates', () => {
  let admin: Pool;
  let app: Pool;
  let db: DatabaseService;
  let svc: EmailTemplatesService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, zed: string;
  let pipeline: string, stage: string;
  const stamp = Date.now();
  const ctx = (userId: string, tenantId = tenant) => ({ tenantId, userId });
  const one = async (sql: string, params: unknown[]) => (await admin.query(sql, params)).rows[0].id as string;
  const mk = (userId: string, t: Record<string, unknown>) => svc.create(ctx(userId), { name: `T${Math.random()}`, body: 'Hi', ...t });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    app = new Pool({ connectionString: appUrl, max: 1 });
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Templates A'), ('Templates B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, zed] = (
      await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann Owner'), ($2, 'x', 'Mia Settings'), ($3, 'x', 'Raj Employee'), ($4, 'x', 'Zed Other') RETURNING id`, ['ann', 'mia', 'raj', 'zed'].map((n) => `${n}.tpl${stamp}@example.com`))
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [ann, mia, raj, zed, tenant, other]);
    // Mia: may change CRM settings, and read every record.
    const role = await one(`INSERT INTO crm_roles (tenant_id, name, rights) VALUES ($1, 'Template admin', '{"crm_settings": true}') RETURNING id`, [tenant]);
    await admin.query(
      `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) SELECT $1, $2, e, 'read', 'all' FROM unnest(ARRAY['lead', 'deal', 'contact', 'company', 'quote', 'invoice']) e`,
      [role, tenant]
    );
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, mia]);
    pipeline = await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant]);
    stage = await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Proposal', 1, 10, '[]') RETURNING id`, [pipeline]);
    db = new DatabaseService();
    await db.onModuleInit();
    svc = new EmailTemplatesService(db, new CustomFieldsService(db));
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, zed]);
    await admin.end();
    await app.end();
    await db.onModuleDestroy();
  });

  describe('rendering', () => {
    let company: string, contact: string, deal: string;

    beforeAll(async () => {
      await admin.query(
        `INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, config, visible_to, position) VALUES
           ($1, 'deal', 'cf_aaaaaaaa01', 'Tier', 'list', '[{"code":"o_1","label":"Gold"},{"code":"o_2","label":"Silver"}]', '{}', NULL, 1),
           ($1, 'deal', 'cf_aaaaaaaa02', 'Margin', 'text', '[]', '{}', $2, 2),
           ($1, 'deal', 'cf_aaaaaaaa03', 'Budget', 'money', '[]', '{}', NULL, 3),
           ($1, 'deal', 'cf_aaaaaaaa04', 'Review on', 'date', '[]', '{}', NULL, 4),
           ($1, 'deal', 'cf_aaaaaaaa05', 'Rush', 'boolean', '[]', '{}', NULL, 5),
           ($1, 'deal', 'cf_aaaaaaaa06', 'Extras', 'multilist', '[{"code":"x_1","label":"Setup"},{"code":"x_2","label":"Training"}]', '{}', NULL, 6),
           ($1, 'deal', 'cf_aaaaaaaa07', 'Notes', 'text', '[]', '{}', NULL, 7),
           ($1, 'deal', 'cf_aaaaaaaa08', 'Seats', 'number', '[]', '{}', NULL, 8),
           ($1, 'deal', 'cf_aaaaaaaa09', 'Buyer', 'person', '[]', '{}', NULL, 9),
           ($1, 'deal', 'cf_aaaaaaaa0a', 'Partner', 'record', '[]', '{"target":"company"}', NULL, 10)`,
        [tenant, [ann]]
      );
      company = await one(`INSERT INTO companies (tenant_id, name, phone, website, owner_id) VALUES ($1, 'Acme Traders', '+919800000001', 'acme.in', $2) RETURNING id`, [tenant, ann]);
      contact = await one(`INSERT INTO contacts (tenant_id, first_name, last_name, email, phone, title, company_id, owner_id) VALUES ($1, 'Asha', 'Rao', 'asha@acme.in', '+919811122233', 'Buyer', $2, $3) RETURNING id`, [tenant, company, ann]);
      deal = await one(
        `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, value, expected_close_date, contact_id, company_id, owner_id, status, custom)
         VALUES ($1, $2, $3, 'Annual supply', 16788000, '2027-03-05', $4, $5, $6, 'open', $7) RETURNING id`,
        [tenant, pipeline, stage, contact, company, ann, JSON.stringify({ cf_aaaaaaaa01: 'o_1', cf_aaaaaaaa02: 'secret-margin', cf_aaaaaaaa03: 250050, cf_aaaaaaaa04: '2027-01-09', cf_aaaaaaaa05: true, cf_aaaaaaaa06: ['x_1', 'x_2'], cf_aaaaaaaa08: 1234567, cf_aaaaaaaa09: mia, cf_aaaaaaaa0a: company })]
      );
    });

    it('fills a deal with each kind of field, in Indian formats', async () => {
      const t = await mk(ann, {
        record_type: 'deal',
        subject: 'Proposal: {{deal_title}} for {{client_name}}',
        body: [
          'Dear {{client_name}} ({{company_name}}),',
          'Amount {{deal_amount}} at stage {{deal_stage}}, closing {{deal_close_date}}.',
          'Contact: {{client_email}} {{client_phone}} Job: {{job_title}}',
          'Tier {{cf_aaaaaaaa01}}, budget {{cf_aaaaaaaa03}}, review {{cf_aaaaaaaa04}}, rush {{cf_aaaaaaaa05}}, extras {{cf_aaaaaaaa06}}, seats {{cf_aaaaaaaa08}}',
          'Buyer {{cf_aaaaaaaa09}}, partner {{cf_aaaaaaaa0a}}',
          'Owner {{owner_name}} <{{owner_email}}>, you are {{my_name}}. Created {{created_date}}.',
        ].join('\n'),
      });
      const r = await svc.render(ctx(ann), t.id, 'deal', deal);
      expect(r.subject).toBe('Proposal: Annual supply for Asha Rao');
      const lines = r.body.split('\n');
      expect(lines[0]).toBe('Dear Asha Rao (Acme Traders),');
      expect(lines[1]).toBe('Amount ₹1,67,880 at stage Proposal, closing 05 Mar 2027.');
      expect(lines[2]).toBe('Contact: asha@acme.in +919811122233 Job:');
      expect(lines[3]).toBe('Tier Gold, budget ₹2,500.50, review 09 Jan 2027, rush Yes, extras Setup, Training, seats 12,34,567');
      expect(lines[4]).toBe('Buyer Mia Settings, partner Acme Traders');
      expect(lines[5]).toMatch(/^Owner Ann Owner <ann\.tpl\d+@example\.com>, you are Ann Owner\. Created \d{2} [A-Z][a-z]{2} \d{4}\.$/);
      expect(r.body).not.toContain('{{');
      expect(r.body).not.toContain('secret-margin');
    });

    it('leaves nothing behind for empty values, unknown fields and fields from another kind of record', async () => {
      const bare = await one(`INSERT INTO deals (tenant_id, pipeline_id, name, owner_id, status) VALUES ($1, $2, 'Bare', $3, 'open') RETURNING id`, [tenant, pipeline, ann]);
      const t = await mk(ann, {
        subject: 'Re: {{client_name}}',
        body: 'Dear {{client_name}},\nAmount: {{deal_amount}}\nClosing {{deal_close_date}} for {{cf_aaaaaaaa01}} {{lead_name}} {{made_up}}\n\nRegards,\n{{my_name}}',
      });
      const r = await svc.render(ctx(ann), t.id, 'deal', bare);
      expect(r.subject).toBe('');
      expect(r.body).toBe('Dear,\nClosing for\n\nRegards,\nAnn Owner');
      expect(r.body + r.subject + r.html).not.toMatch(/\{\{|\}\}|undefined|null/);
      expect(r.empty).toEqual(expect.arrayContaining(['client_name', 'deal_amount', 'made_up']));
    });

    it('renders a hidden custom field as nothing for someone not allowed to see it', async () => {
      // Mia reads every deal, but the Margin field is limited to Ann.
      const t = await mk(ann, { record_type: 'deal', scope: 'shared', body: 'Margin: {{cf_aaaaaaaa02}}\nTier: {{cf_aaaaaaaa01}}' });
      expect((await svc.render(ctx(ann), t.id, 'deal', deal)).body).toBe('Margin: secret-margin\nTier: Gold');
      const hidden = await svc.render(ctx(mia), t.id, 'deal', deal);
      expect(hidden.body).toBe('Tier: Gold');
      expect(hidden.empty).toContain('cf_aaaaaaaa02');
      // And it is not offered in the picker, either.
      expect((await svc.fieldList(ctx(mia), 'deal')).fields.map((f) => f.key)).not.toContain('cf_aaaaaaaa02');
      expect((await svc.fieldList(ctx(ann), 'deal')).fields.map((f) => f.key)).toContain('cf_aaaaaaaa02');
    });

    it('reads the record as the person asking: a record out of their reach is not found, and a linked contact they cannot see is blank', async () => {
      const t = await mk(raj, { record_type: 'deal', body: 'For {{client_name}} at {{company_name}}: {{deal_title}}' });
      // Raj is an Employee: he sees only his own records, and this deal is Ann's.
      await expect(svc.render(ctx(raj), t.id, 'deal', deal)).rejects.toThrow(/not found/i);
      const mine = await one(`INSERT INTO deals (tenant_id, pipeline_id, name, contact_id, owner_id, status) VALUES ($1, $2, 'Raj deal', $3, $4, 'open') RETURNING id`, [tenant, pipeline, contact, raj]);
      const r = await svc.render(ctx(raj), t.id, 'deal', mine);
      // The contact and company are Ann's: Raj sees the deal but not the people on it, so nothing about them is merged in.
      expect(r.body).toBe('For at: Raj deal');
      expect(r.body).not.toMatch(/Asha|Acme/);
    });

    it('fills leads, contacts, companies, quotes and invoices', async () => {
      const lead = await one(`INSERT INTO leads (tenant_id, name, company_name, email, phone, expected_value, owner_id) VALUES ($1, 'Vikram Shah', 'Shah Steel', 'v@shah.in', '+919822200000', 5000000, $2) RETURNING id`, [tenant, ann]);
      const l = await mk(ann, { record_type: 'lead', body: '{{lead_name}} / {{client_name}} / {{company_name}} / {{client_email}} / {{client_phone}} / {{lead_amount}}' });
      expect((await svc.render(ctx(ann), l.id, 'lead', lead)).body).toBe('Vikram Shah / Vikram Shah / Shah Steel / v@shah.in / +919822200000 / ₹50,000');

      const c = await mk(ann, { record_type: 'contact', body: '{{client_name}} {{job_title}} {{company_name}} {{client_phone}}' });
      expect((await svc.render(ctx(ann), c.id, 'contact', contact)).body).toBe('Asha Rao Buyer Acme Traders +919811122233');

      const co = await mk(ann, { record_type: 'company', body: '{{client_name}} {{company_website}} {{client_phone}}' });
      expect((await svc.render(ctx(ann), co.id, 'company', company)).body).toBe('Acme Traders acme.in +919800000001');

      const quote = await one(
        `INSERT INTO invoices (tenant_id, invoice_type, invoice_number, financial_year, total_in_paise, invoice_date, due_date, contact_id, owner_id)
         VALUES ($1, 'quote', 'Q-TPL-1', '2026-27', 11800000, '2026-12-01', '2026-12-31', $2, $3) RETURNING id`,
        [tenant, contact, ann]
      );
      const q = await mk(ann, { record_type: 'quote', body: 'Quote {{document_number}} for {{client_name}}: {{document_total}}, dated {{document_date}}, valid until {{document_due_date}}' });
      expect((await svc.render(ctx(ann), q.id, 'quote', quote)).body).toBe('Quote Q-TPL-1 for Asha Rao: ₹1,18,000, dated 01 Dec 2026, valid until 31 Dec 2026');
      // The activity form asks with "invoice" for the quotes-and-invoices table; the row says which it is.
      expect((await svc.render(ctx(ann), q.id, 'invoice', quote)).body).toContain('Q-TPL-1');
      // A template for invoices does not fit a quote.
      const inv = await mk(ann, { record_type: 'invoice', body: 'x {{document_number}}' });
      await expect(svc.render(ctx(ann), inv.id, 'invoice', quote)).rejects.toThrow(/not quotes|for invoices/);
      expect((await svc.list(ctx(ann), 'invoice', quote)).templates.map((x: { id: string }) => x.id)).not.toContain(inv.id);
      expect((await svc.list(ctx(ann), 'invoice', quote)).templates.map((x: { id: string }) => x.id)).toContain(q.id);
    });

    it('refuses a template for one kind of record on another', async () => {
      const t = await mk(ann, { record_type: 'lead', body: 'x' });
      await expect(svc.render(ctx(ann), t.id, 'deal', deal)).rejects.toThrow(/for leads, not deals/);
    });

    it('escapes every merged value, so no script or markup gets through record data', async () => {
      const evil = await one(`INSERT INTO leads (tenant_id, name, company_name, owner_id) VALUES ($1, $2, $3, $4) RETURNING id`, [tenant, '<script>alert(1)</script>Eve <b>& "Co"</b>', "<img src=x onerror=alert('x')>Evil {{my_name}}", ann]);
      const t = await mk(ann, { record_type: 'lead', subject: 'Hi {{lead_name}}', body: 'Dear {{lead_name}}\nat {{company_name}}' });
      const r = await svc.render(ctx(ann), t.id, 'lead', evil);
      expect(r.subject).toBe('Hi Eve & "Co"');
      expect(r.body + r.subject).not.toMatch(/<|script|onerror/i);
      expect(r.html).not.toMatch(/<(?!br>)/);
      expect(r.html).toContain('Eve &amp; &quot;Co&quot;');
      // A value that looks like a merge field is not expanded.
      expect(r.body).toContain('Evil my_name');
    });

    it('previews an unsaved draft with the same rules', async () => {
      const r = await svc.preview(ctx(ann), { subject: 'Hi {{client_name}}', body: '<b>Total</b> {{deal_amount}} {{nothing}}', record_type: 'deal' }, 'deal', deal);
      expect(r).toMatchObject({ subject: 'Hi Asha Rao', body: 'Total ₹1,67,880' });
    });

    it('searches records for a preview within the person\'s own reach', async () => {
      expect((await svc.recordSearch(ctx(ann), 'deal', 'annual')).results.map((x: { id: string }) => x.id)).toContain(deal);
      expect((await svc.recordSearch(ctx(raj), 'deal', 'annual')).results).toEqual([]);
    });
  });

  describe('saving', () => {
    it('strips markup from a template when it is saved', async () => {
      const t = await mk(ann, { name: 'Dirty <i>one</i>', subject: 'Hello <script>x()</script>{{client_name}}', body: 'Line <b>one</b><img src=x onerror=alert(1)>\r\nLine two {{client_name}}   ' });
      expect(t).toMatchObject({ name: 'Dirty one', subject: 'Hello {{client_name}}', body: 'Line one\nLine two {{client_name}}' });
      const again = await svc.update(ctx(ann), t.id, { body: '<iframe src=x></iframe>Plain' });
      expect(again.body).toBe('Plain');
      expect(again.subject).toBe('Hello {{client_name}}');
    });

    it('checks the name, the content, the kind and the scope', async () => {
      await expect(svc.create(ctx(ann), { name: '  ', body: 'x' })).rejects.toThrow(/name/);
      await expect(svc.create(ctx(ann), { name: 'Empty', subject: '', body: '<b></b>' })).rejects.toThrow(/subject or a body/);
      await expect(svc.create(ctx(ann), { name: 'Bad kind', body: 'x', record_type: 'task' })).rejects.toThrow(/record_type/);
      await expect(svc.create(ctx(ann), { name: 'Bad scope', body: 'x', scope: 'team' })).rejects.toThrow(/scope/);
      await expect(svc.create(ctx(ann), { name: 'Long', body: 'x'.repeat(4001) })).rejects.toThrow(/at most 4000/);
    });

    it('refuses two templates with the same name for the same person, but not for different people', async () => {
      await svc.create(ctx(ann), { name: 'Same name', body: 'x' });
      await expect(svc.create(ctx(ann), { name: 'same NAME', body: 'y' })).rejects.toThrow(/already have a template/);
      await expect(svc.create(ctx(raj), { name: 'Same name', body: 'z' })).resolves.toBeTruthy();
    });

    it('stops at the limit, as a limit and not a failure', async () => {
      await admin.query(`INSERT INTO email_templates (tenant_id, name, body, scope, created_by) SELECT $1, 'Bulk ' || g, 'x', 'personal', $2 FROM generate_series(1, $3) g`, [tenant, zed, MAX_TEMPLATES]);
      // Zed belongs to the other company, so insert for him there, not here.
      await admin.query(`DELETE FROM email_templates WHERE created_by = $1 AND tenant_id = $2`, [zed, tenant]);
      await admin.query(`INSERT INTO email_templates (tenant_id, name, body, scope, created_by) SELECT $1, 'Bulk ' || g, 'x', 'personal', $2 FROM generate_series(1, $3) g`, [other, zed, MAX_TEMPLATES]);
      await expect(svc.create(ctx(zed, other), { name: 'One too many', body: 'x' })).rejects.toMatchObject({ status: 402 });
    });
  });

  describe('who sees and changes what', () => {
    it('keeps a personal template to its author, in the database itself', async () => {
      const mine = await mk(raj, { name: 'Raj private', scope: 'personal' });
      const shared = await mk(ann, { name: 'Everyone sees', scope: 'shared' });
      const names = async (u: string) => (await svc.list(ctx(u))).templates.map((t: { name: string }) => t.name);
      expect(await names(raj)).toEqual(expect.arrayContaining(['Raj private', 'Everyone sees']));
      // Not even the owner or a settings admin sees Raj's personal template.
      for (const u of [ann, mia]) {
        const seen = await names(u);
        expect(seen).toContain('Everyone sees');
        expect(seen).not.toContain('Raj private');
      }
      await expect(svc.update(ctx(ann), mine.id, { name: 'Taken' })).rejects.toThrow(/not found/i);
      await expect(svc.remove(ctx(mia), mine.id)).rejects.toThrow(/not found/i);
      await expect(svc.render(ctx(ann), mine.id, 'lead', await one(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'L', $2) RETURNING id`, [tenant, ann]))).rejects.toThrow(/not found/i);
      // Direct SQL as the app, with no help from the service: the row is simply not there.
      const c = await app.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenant, ann]);
        expect((await c.query(`SELECT id FROM email_templates WHERE id = $1`, [mine.id])).rows).toEqual([]);
        expect((await c.query(`UPDATE email_templates SET name = 'x' WHERE id = $1`, [mine.id])).rowCount).toBe(0);
        expect((await c.query(`DELETE FROM email_templates WHERE id = $1`, [mine.id])).rowCount).toBe(0);
        await c.query('ROLLBACK');
      } finally {
        c.release();
      }
      expect((await svc.list(ctx(raj), 'lead')).templates.some((t: { id: string }) => t.id === shared.id)).toBe(true);
    });

    it('needs the CRM settings right to create or change a template for everyone', async () => {
      await expect(svc.create(ctx(raj), { name: 'Raj for all', body: 'x', scope: 'shared' })).rejects.toThrow(/permission/);
      const shared = await mk(mia, { name: 'Mia for all', scope: 'shared' });
      expect(shared.scope).toBe('shared');
      await expect(svc.update(ctx(raj), shared.id, { body: 'changed' })).rejects.toThrow(/permission/);
      await expect(svc.remove(ctx(raj), shared.id)).rejects.toThrow(/permission/);
      // Nor can he make his own personal one shared.
      const own = await mk(raj, { name: 'Raj own' });
      await expect(svc.update(ctx(raj), own.id, { scope: 'shared' })).rejects.toThrow(/permission/);
      // The list tells him what he can change.
      const list = (await svc.list(ctx(raj))).templates as { id: string; can_edit: boolean }[];
      expect(list.find((t) => t.id === shared.id)?.can_edit).toBe(false);
      expect(list.find((t) => t.id === own.id)?.can_edit).toBe(true);
      expect((await svc.list(ctx(raj))).can_share).toBe(false);
      expect((await svc.list(ctx(mia))).can_share).toBe(true);
      // The database says the same without the service: an insert of a shared template is refused for Raj.
      const c = await app.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenant, raj]);
        await expect(c.query(`INSERT INTO email_templates (tenant_id, name, body, scope, created_by) VALUES ($1, 'sneak', 'x', 'shared', $2)`, [tenant, raj])).rejects.toThrow(/row-level security/);
        await c.query('ROLLBACK');
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenant, raj]);
        expect((await c.query(`UPDATE email_templates SET body = 'hacked' WHERE id = $1`, [shared.id])).rowCount).toBe(0);
        await c.query('ROLLBACK');
      } finally {
        c.release();
      }
      // Mia can change and delete the shared one, and so can Ann.
      expect((await svc.update(ctx(mia), shared.id, { body: 'changed' })).body).toBe('changed');
      expect((await svc.update(ctx(ann), shared.id, { name: 'Renamed by Ann' })).name).toBe('Renamed by Ann');
      await expect(svc.remove(ctx(ann), shared.id)).resolves.toEqual({ deleted: true });
    });

    it('lets an author change and delete a personal template', async () => {
      const t = await mk(raj, { name: 'Raj edit me' });
      expect((await svc.update(ctx(raj), t.id, { subject: 'New subject' })).subject).toBe('New subject');
      await expect(svc.remove(ctx(raj), t.id)).resolves.toEqual({ deleted: true });
      await expect(svc.remove(ctx(raj), t.id)).rejects.toThrow(/not found/i);
    });

    it('keeps companies apart', async () => {
      const t = await mk(ann, { name: 'Tenant A shared', scope: 'shared' });
      expect((await svc.list(ctx(zed, other))).templates.map((x: { id: string }) => x.id)).not.toContain(t.id);
      await expect(svc.render(ctx(zed, other), t.id, 'lead', await one(`INSERT INTO leads (tenant_id, name) VALUES ($1, 'Other lead') RETURNING id`, [other]))).rejects.toThrow(/not found/i);
      await expect(svc.update(ctx(zed, other), t.id, { body: 'x' })).rejects.toThrow(/not found/i);
      await expect(svc.remove(ctx(zed, other), t.id)).rejects.toThrow(/not found/i);
      // A record of the other company is not found in this one, whatever the template.
      const foreign = await one(`INSERT INTO leads (tenant_id, name) VALUES ($1, 'Foreign lead') RETURNING id`, [other]);
      await expect(svc.render(ctx(ann), t.id, 'lead', foreign)).rejects.toThrow(/not found/i);
      // And the names may repeat across companies.
      await expect(svc.create(ctx(zed, other), { name: 'Tenant A shared', body: 'x', scope: 'shared' })).resolves.toBeTruthy();
    });
  });
});
