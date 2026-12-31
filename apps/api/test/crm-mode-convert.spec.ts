import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Converting the leads in progress when a company starts working without leads (CRM-38), on the real database. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Converting active leads on a mode switch', () => {
  let admin: Pool;
  let db: DatabaseService;
  let conversion: LeadConversionService;
  let tenant: string, owner: string, member: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const lead = async (name: string, company: string | null, status = 'new') =>
    (await admin.query(`INSERT INTO leads (tenant_id, name, company_name, status, owner_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [tenant, name, company, status, owner])).rows[0].id as string;
  const made = async (id: string) => (await admin.query(`SELECT status, converted_contact_id, converted_company_id, converted_deal_id FROM leads WHERE id = $1`, [id])).rows[0];
  const activity = async (leadId: string) =>
    (await admin.query(`INSERT INTO crm_activities (tenant_id, lead_id, kind, subject, deadline, responsible_id) VALUES ($1, $2, 'todo', 'Call back', now() + interval '1 day', $3) RETURNING id`, [tenant, leadId, owner])).rows[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Mode convert') RETURNING id`)).rows[0].id;
    [owner, member] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`mco${stamp}@example.com`, `mcm${stamp}@example.com`])).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member')`, [owner, member, tenant]);
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability) VALUES ($1, 'New', 1, 10)`, [pipeline]);
    db = new DatabaseService();
    await db.onModuleInit();
    conversion = new LeadConversionService(db, { notify: vi.fn().mockResolvedValue(undefined) } as any);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [owner, member]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('lists only leads still in progress, and only for people who may change CRM settings', async () => {
    const open = await lead('In progress', null);
    await lead('Lost', null, 'unqualified');
    const r = await as(owner, () => conversion.activeLeadIds({ tenantId: tenant, userId: owner, role: 'owner' }));
    expect(r).toEqual({ ids: [open], total: 1 });
    await expect(as(member, () => conversion.activeLeadIds({ tenantId: tenant, userId: member, role: 'member' }))).rejects.toThrow();
    await admin.query('DELETE FROM leads WHERE tenant_id = $1', [tenant]);
  });

  it('makes a contact, a company or both, and a contact for a lead with no company', async () => {
    const ctx = { tenantId: tenant, userId: owner };
    const onlyContact = await lead('Asha', 'Asha Mills');
    const onlyCompany = await lead('Bala', 'Bala Traders');
    const noCompany = await lead('Chitra', null);
    await as(owner, () => conversion.convertMany(ctx, [onlyContact], { client: 'contact' }));
    const r = await as(owner, () => conversion.convertMany(ctx, [onlyCompany, noCompany], { client: 'company' }));
    expect(r).toEqual({ converted: 2, skipped: [] });
    expect(await made(onlyContact)).toMatchObject({ status: 'converted', converted_company_id: null, converted_contact_id: expect.any(String), converted_deal_id: expect.any(String) });
    expect(await made(onlyCompany)).toMatchObject({ converted_contact_id: null, converted_company_id: expect.any(String) });
    expect(await made(noCompany)).toMatchObject({ converted_company_id: null, converted_contact_id: expect.any(String) });
  });

  it('moves planned activities to the deal, or marks them done when asked', async () => {
    const ctx = { tenantId: tenant, userId: owner };
    const keep = await lead('Keep', null);
    const close = await lead('Close', null);
    const kept = await activity(keep);
    const closed = await activity(close);
    await as(owner, () => conversion.convertMany(ctx, [keep], { client: 'both' }));
    await as(owner, () => conversion.convertMany(ctx, [close], { client: 'both', complete_activities: true }));
    const row = async (id: string) => (await admin.query(`SELECT lead_id, deal_id, completed_at FROM crm_activities WHERE id = $1`, [id])).rows[0];
    expect(await row(kept)).toMatchObject({ lead_id: null, deal_id: expect.any(String), completed_at: null });
    expect(await row(closed)).toMatchObject({ lead_id: close, deal_id: null, completed_at: expect.any(Date) });
  });

  it('gives a lead that has a GSTIN but no company name a contact, and leaves unanswered enquiries open', async () => {
    const id = (await admin.query(`INSERT INTO leads (tenant_id, name, gstin, status, owner_id) VALUES ($1, 'Gst only', '27AAPFU0939F1ZV', 'new', $2) RETURNING id`, [tenant, owner])).rows[0].id;
    const enquiry = (await admin.query(`INSERT INTO crm_activities (tenant_id, lead_id, kind, incoming_kind, subject, responsible_id) VALUES ($1, $2, 'incoming', 'enquiry', 'Asked for a price', $3) RETURNING id`, [tenant, id, owner])).rows[0].id;
    await as(owner, () => conversion.convertMany({ tenantId: tenant, userId: owner }, [id], { client: 'company', complete_activities: true }));
    expect(await made(id)).toMatchObject({ converted_company_id: null, converted_contact_id: expect.any(String) });
    expect((await admin.query(`SELECT deal_id, completed_at FROM crm_activities WHERE id = $1`, [enquiry])).rows[0]).toMatchObject({ deal_id: expect.any(String), completed_at: null });
  });

  it('names every lead it could not convert for someone who cannot see it', async () => {
    const id = await lead('Hidden', null);
    const r = await as(member, () => conversion.convertMany({ tenantId: tenant, userId: member }, [id], { client: 'both' }));
    expect(r.converted + r.skipped.length).toBe(1);
    expect((await made(id)).status).toBe(r.converted ? 'converted' : 'new');
  });

  it('marks done only the kinds the company chose, on any conversion', async () => {
    await admin.query(`INSERT INTO crm_settings (tenant_id, close_on_convert) VALUES ($1, '{todo}') ON CONFLICT (tenant_id) DO UPDATE SET close_on_convert = '{todo}'`, [tenant]);
    const id = await lead('By setting', null);
    const todo = await activity(id);
    const call = (await admin.query(`INSERT INTO crm_activities (tenant_id, lead_id, kind, subject, deadline, responsible_id) VALUES ($1, $2, 'call', 'Ring', now() + interval '1 day', $3) RETURNING id`, [tenant, id, owner])).rows[0].id;
    await as(owner, () => conversion.convertLead({ tenantId: tenant, userId: owner }, id, {}));
    const done = async (a: string) => (await admin.query(`SELECT completed_at FROM crm_activities WHERE id = $1`, [a])).rows[0].completed_at;
    expect(await done(todo)).not.toBeNull();
    expect(await done(call)).toBeNull();
    await admin.query(`UPDATE crm_settings SET close_on_convert = '{}' WHERE tenant_id = $1`, [tenant]);
  });

  it('refuses a client choice it does not know', async () => {
    const id = await lead('Dev', null);
    await expect(as(owner, () => conversion.convertMany({ tenantId: tenant, userId: owner }, [id], { client: 'vendor' as never }))).rejects.toThrow('client must be');
  });
});
