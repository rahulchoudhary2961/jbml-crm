import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Who added a lead, who last changed it, the value range and the UTM tags (CRM-34), on the real database with CRM roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Lead authors, value and UTM tags', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService;
  let tenant: string, ann: string, mia: string, raj: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const names = async (userId: string, raw: Record<string, unknown>) => (await as(userId, () => leads.list(ctx(userId), { sort: 'name', dir: 'asc', ...raw }, { take: 200 }))).leads.map((l: { name: string }) => l.name);
  const row = async (id: string) => (await admin.query(`SELECT created_by, updated_by, utm_source, utm_campaign FROM leads WHERE id = $1`, [id])).rows[0];

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Lead Authors A') RETURNING id`)).rows[0].id;
    [ann, mia, raj] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'mia', 'raj'].map((n) => `${n}.lauth${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $4, 'member')`, [ann, mia, raj, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, mia, raj]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('records who added a lead and who last changed its details, not who merely touched it', async () => {
    const lead = await as(raj, () => leads.createLead(tenant, { name: 'Authored', owner_id: raj, expected_value: 5_000_000 }, raj));
    expect(await row(lead.id)).toMatchObject({ created_by: raj, updated_by: raj });
    // A manager edits a detail: she is now the last person to change it.
    await as(mia, () => leads.updateLead(tenant, lead.id, { city: 'Surat' }, mia));
    expect(await row(lead.id)).toMatchObject({ created_by: raj, updated_by: mia });
    // Bookkeeping (a focus flag, a counter) is not a change to the lead, even when a person's action causes it.
    await db.query(`UPDATE leads SET attention_at = now(), todo_undated = todo_undated + 1 WHERE id = $1`, [lead.id], { tenantId: tenant, userId: raj });
    expect(await row(lead.id)).toMatchObject({ created_by: raj, updated_by: mia });
    // A job with nobody behind it changes details without taking the credit.
    await admin.query(`UPDATE leads SET website = 'https://example.in' WHERE id = $1`, [lead.id]);
    expect(await row(lead.id)).toMatchObject({ updated_by: mia });
    // The web form has no person: created_by stays empty.
    const web = (await admin.query(`INSERT INTO leads (tenant_id, name) VALUES ($1, 'From the web') RETURNING id`, [tenant])).rows[0].id;
    expect((await row(web)).created_by).toBeNull();
  });

  it('filters by expected value, added by and changed by', async () => {
    await as(raj, () => leads.createLead(tenant, { name: 'Small', owner_id: raj, expected_value: 100_000 }, raj));
    await as(raj, () => leads.createLead(tenant, { name: 'Large', owner_id: raj, expected_value: 90_000_000 }, raj));
    await as(mia, () => leads.createLead(tenant, { name: 'Mia lead', owner_id: mia, expected_value: 2_500_000 }, mia));
    // From ₹10,000 up to ₹10,00,000 (paise): the inclusive ends count.
    expect(await names(mia, { value_min: '1000000', value_max: '100000000' })).toEqual(['Authored', 'Large', 'Mia lead']);
    expect(await names(mia, { value_min: '2500000', value_max: '2500000' })).toEqual(['Mia lead']);
    expect(await names(mia, { value_max: '100000' })).toEqual(['Small']);
    expect(await names(mia, { created_by: raj, value_min: '50000000' })).toEqual(['Large']);
    expect(await names(mia, { created_by: mia })).toEqual(['Mia lead']);
    expect(await names(mia, { created_by: 'none' })).toEqual(['From the web']);
    expect(await names(mia, { updated_by: mia })).toEqual(['Authored', 'Mia lead']);
    await expect(as(mia, () => leads.list(ctx(mia), { value_min: '12.5' }, {}))).rejects.toThrow(/amount in paise/);
    await expect(as(mia, () => leads.list(ctx(mia), { value_min: '500', value_max: '100' }, {}))).rejects.toThrow(/more than/);
    await expect(as(mia, () => leads.list(ctx(mia), { created_by: 'someone' }, {}))).rejects.toThrow(/person, none or any/);
    // Raj reads only his own leads, so the filter cannot show him anyone else's.
    expect(await names(raj, { created_by: mia })).toEqual([]);
    // A bulk action by filter uses the same filters.
    const ids = await as(mia, () => leads.idsMatching(ctx(mia), { value_min: '50000000' }));
    expect(ids).toHaveLength(1);
  });

  it('keeps the UTM tags, shows them, and filters on them without regard to case', async () => {
    const a = await as(raj, () => leads.createLead(tenant, { name: 'Tagged A', owner_id: raj, utm_source: 'Google', utm_medium: 'cpc', utm_campaign: 'Diwali-2026' }, raj));
    await as(raj, () => leads.createLead(tenant, { name: 'Tagged B', owner_id: raj, utm_source: 'newsletter' }, raj));
    expect(a).toMatchObject({ utm_source: 'Google', utm_medium: 'cpc', utm_campaign: 'Diwali-2026', utm_content: null });
    expect(await names(mia, { utm_source: 'google' })).toEqual(['Tagged A']);
    expect(await names(mia, { utm_source: 'GOOGLE', utm_campaign: 'diwali-2026' })).toEqual(['Tagged A']);
    expect(await names(mia, { utm_medium: 'email' })).toEqual([]);
    // Changing and clearing a tag.
    const changed = await as(raj, () => leads.updateLead(tenant, a.id, { utm_campaign: 'Holi-2027', utm_medium: '' }, raj));
    expect(changed).toMatchObject({ utm_campaign: 'Holi-2027', utm_medium: null });
    expect(await row(a.id)).toMatchObject({ updated_by: raj });
    // An overlong tag is cut at 200 characters, not refused with a database error.
    const long = await as(raj, () => leads.createLead(tenant, { name: 'Tagged C', owner_id: raj, utm_term: 'x'.repeat(500) }, raj));
    expect(long.utm_term).toHaveLength(200);
  });
});
