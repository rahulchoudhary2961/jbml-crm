import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { AssignmentRulesService } from '../src/assignment-rules/assignment-rules.service.js';
import { CrmSettingsController } from '../src/crm-lists/crm-settings.controller.js';
import { requestWho } from '../src/common/request-context.js';

/** CRM mode (CRM-38): with leads (classic) or without (simple, every enquiry is a deal with a contact), on the real database. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('CRM mode', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService, rules: AssignmentRulesService, settings: CrmSettingsController;
  let tenant: string, bare: string, ann: string, raj: string, zed: string;
  let key: string, bareKey: string, pipeline: string, firstStage: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const submit = async (k: string, who: { name: string; phone?: string; email?: string; message?: string }) => {
    const { normalizePhone, normalizeLowercase } = await import('../src/common/db-helpers.js');
    const r = await db.queryNoContext('SELECT out_lead_id, out_tenant_id, out_kind, out_deal_id, out_owner_id, out_contact_id FROM public_form_submit($1, $2, $3, $4, $5, $6, $7)', [
      k, who.name, who.email ?? '', who.phone ?? '', normalizePhone(who.phone), normalizeLowercase(who.email), who.message ?? '',
    ]);
    return r.rows[0] as { out_lead_id: string | null; out_kind: string; out_deal_id: string | null; out_contact_id: string | null };
  };
  const setMode = (mode: string, repeat?: boolean) =>
    admin.query(`INSERT INTO crm_settings (tenant_id, crm_mode, repeat_sales) VALUES ($1, $2, COALESCE($3, true)) ON CONFLICT (tenant_id) DO UPDATE SET crm_mode = $2, repeat_sales = COALESCE($3, crm_settings.repeat_sales)`, [tenant, mode, repeat ?? null]);
  const count = async (table: string, t = tenant) => (await admin.query(`SELECT count(*)::int n FROM ${table} WHERE tenant_id = $1`, [t])).rows[0].n as number;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, bare] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Mode A'), ('Mode B no pipeline') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.mode${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, bare]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    firstStage = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 15, '[]'), ($1, 'Won', 2, 100, '[]') RETURNING id`, [pipeline])).rows[0].id;
    key = (await admin.query(`INSERT INTO lead_forms (tenant_id, key, name, created_by) VALUES ($1, $2, 'Website', $3) RETURNING key`, [tenant, `k${stamp}a`, ann])).rows[0].key;
    bareKey = (await admin.query(`INSERT INTO lead_forms (tenant_id, key, name, created_by) VALUES ($1, $2, 'Website', $3) RETURNING key`, [bare, `k${stamp}b`, zed])).rows[0].key;
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    rules = new AssignmentRulesService(db, { notify: vi.fn().mockResolvedValue(undefined) } as any);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    settings = new CrmSettingsController(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, bare]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('keeps making leads from the web form in classic mode', async () => {
    const r = await submit(key, { name: 'Classic Visitor', phone: '9811100001' });
    expect(r.out_kind).toBe('lead');
    expect(r.out_lead_id).toBeTruthy();
    expect(await count('deals')).toBe(0);
    expect(await count('contacts')).toBe(0);
  });

  it('makes a contact and a deal, and no lead, from the web form without leads', async () => {
    await setMode('simple');
    const before = await count('leads');
    const r = await submit(key, { name: 'Asha Rao Shah', phone: '98111 00002', email: 'Asha@Example.in', message: 'Need 500 tonnes of TMT bars' });
    expect(r.out_kind).toBe('deal');
    expect(r.out_lead_id).toBeNull();
    expect(await count('leads')).toBe(before);
    const deal = (await admin.query(`SELECT d.*, c.first_name, c.last_name, c.phone_normalized, c.email_lower, c.source AS contact_source FROM deals d JOIN contacts c ON c.id = d.contact_id WHERE d.id = $1`, [r.out_deal_id])).rows[0];
    expect(deal).toMatchObject({ pipeline_id: pipeline, stage_id: firstStage, status: 'open', name: 'Enquiry from Asha Rao Shah', win_probability: 15, first_name: 'Asha Rao', last_name: 'Shah', phone_normalized: '+919811100002', email_lower: 'asha@example.in', source: 'Web form: Website' });
    expect(deal.owner_id).toBeNull();
    // The deal's timeline starts with where it came from, and an incoming enquiry waits for someone.
    const lines = (await admin.query(`SELECT activity_type, new_value, body FROM deal_activities WHERE deal_id = $1 ORDER BY activity_type`, [r.out_deal_id])).rows;
    expect(lines).toEqual([
      { activity_type: 'created', new_value: 'Enquiry from Asha Rao Shah', body: null },
      { activity_type: 'enquiry', new_value: 'Web form: Website', body: 'Need 500 tonnes of TMT bars' },
    ]);
    expect((await admin.query(`SELECT kind, incoming_kind, completed_at FROM crm_activities WHERE deal_id = $1`, [r.out_deal_id])).rows).toEqual([{ kind: 'incoming', incoming_kind: 'enquiry', completed_at: null }]);
  });

  it('links a known client to their contact: a new deal, or the open deal when the company chose that', async () => {
    const contacts = await count('contacts');
    const again = await submit(key, { name: 'Asha R', phone: '+91 98111 00002' });
    expect(again.out_kind).toBe('repeat_deal');
    expect(await count('contacts')).toBe(contacts);
    expect((await admin.query(`SELECT contact_id FROM deals WHERE id = $1`, [again.out_deal_id])).rows[0].contact_id).toBe(again.out_contact_id);
    // With repeat records off, a known client's enquiry goes onto their open deal.
    await setMode('simple', false);
    const deals = await count('deals');
    const third = await submit(key, { name: 'Asha R', email: 'asha@example.in', message: 'One more thing' });
    expect(third.out_kind).toBe('deal_enquiry');
    expect(await count('deals')).toBe(deals);
    expect((await admin.query(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'enquiry' ORDER BY created_at DESC LIMIT 1`, [third.out_deal_id])).rows[0].body).toBe('One more thing');
    await setMode('simple', true);
  });

  it('gives the new deal an owner from the assignment rules, with the rule on its timeline', async () => {
    await admin.query(`INSERT INTO assignment_rules (tenant_id, name, rule_type, assigned_to_user_id, is_active, priority) VALUES ($1, 'All to Raj', 'fixed_user', $2, true, 1)`, [tenant, raj]);
    const r = await submit(key, { name: 'Needs An Owner', phone: '9811100003' });
    const done = await rules.assignDeal(tenant, r.out_deal_id!, 'Web form');
    expect(done).toMatchObject({ assigned_to_user_id: raj, rule: 'All to Raj' });
    expect((await admin.query(`SELECT owner_id FROM deals WHERE id = $1`, [r.out_deal_id])).rows[0].owner_id).toBe(raj);
    expect((await admin.query(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'owner_change'`, [r.out_deal_id])).rows[0].body).toBe('By the rule “All to Raj”');
    // The enquiry waiting for someone moves to the owner too.
    expect((await admin.query(`SELECT responsible_id FROM crm_activities WHERE deal_id = $1`, [r.out_deal_id])).rows[0].responsible_id).toBe(raj);
    // Already owned: nothing changes.
    expect((await rules.assignDeal(tenant, r.out_deal_id!, 'Web form')).assigned_to_user_id).toBe(raj);
    expect(await count('deal_activities')).toBeGreaterThan(0);
  });

  it('turns new leads off but keeps the ones already there, and brings them back on switching again', async () => {
    const existing = await count('leads');
    expect(existing).toBe(1);
    await expect(as(ann, () => leads.createLead(tenant, { name: 'Manual lead' }, ann))).rejects.toThrow(/Leads are turned off/);
    expect(await count('leads')).toBe(existing);
    expect((await as(ann, () => leads.list({ tenantId: tenant, userId: ann }, {}, { take: 50 }))).leads.map((l: { name: string }) => l.name)).toEqual(['Classic Visitor']);
    await setMode('classic');
    expect((await as(ann, () => leads.createLead(tenant, { name: 'Manual lead' }, ann))).name).toBe('Manual lead');
    expect(await count('leads')).toBe(existing + 1);
    expect((await submit(key, { name: 'Classic Again', phone: '9811100004' })).out_kind).toBe('lead');
  });

  it('still takes a lead when a company without leads has no pipeline to put a deal in', async () => {
    await admin.query(`INSERT INTO crm_settings (tenant_id, crm_mode) VALUES ($1, 'simple')`, [bare]);
    const r = await submit(bareKey, { name: 'No Pipeline Yet', phone: '9811100005' });
    expect(r.out_kind).toBe('lead');
    expect(await count('deals', bare)).toBe(0);
  });

  it('is changed in CRM settings only by people with the right, and only to a known mode', async () => {
    const req = (userId: string) => ({ tenantId: tenant, userId });
    expect(await as(ann, () => settings.get(req(ann)))).toMatchObject({ crm_mode: 'classic' });
    await expect(as(raj, () => settings.save(req(raj), { crm_mode: 'simple' }))).rejects.toThrow(/permission/);
    await expect(as(ann, () => settings.save(req(ann), { crm_mode: 'leadless' }))).rejects.toThrow(/classic or simple/);
    expect(await as(ann, () => settings.save(req(ann), { crm_mode: 'simple' }))).toMatchObject({ crm_mode: 'simple', repeat_sales: true });
    expect(await as(raj, () => settings.get(req(raj)))).toMatchObject({ crm_mode: 'simple' });
    // Switching back keeps the other settings.
    expect(await as(ann, () => settings.save(req(ann), { crm_mode: 'classic' }))).toMatchObject({ crm_mode: 'classic', planned_window_minutes: 15 });
  });
});
