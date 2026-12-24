import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';

/** Converting a lead asks for everything that adding the same contact, company and deal by hand asks for (CRM-05, ADM-13). */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Converting a lead: required fields', () => {
  let admin: Pool;
  let db: DatabaseService;
  let cf: CustomFieldsService;
  let conversion: LeadConversionService;
  let tenant: string, ann: string, p1: string, p2: string, s1: string, s2: string, t1: string;
  const stamp = Date.now();
  let n = 0;
  const A = () => ({ tenantId: tenant, userId: ann });
  const q = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows;
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
  const field = async (entity: string, label: string, required_stages: string[] = ['*'], extra: Record<string, unknown> = {}) => ((await cf.create(A(), { entity, label, type: 'text', required_stages, ...extra })) as { code: string }).code;
  const lead = async (extra: Record<string, unknown> = {}) =>
    (await one(`INSERT INTO leads (tenant_id, name, owner_id, company_name, custom, contact_id, company_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [
      tenant, extra.name ?? `Person ${++n}`, ann, 'company_name' in extra ? extra.company_name : `Firm ${++n}`, JSON.stringify(extra.custom ?? {}), extra.contact_id ?? null, extra.company_id ?? null,
    ])).id as string;
  const made = async () => (await one(`SELECT (SELECT count(*) FROM contacts WHERE tenant_id = $1)::int + (SELECT count(*) FROM companies WHERE tenant_id = $1)::int + (SELECT count(*) FROM deals WHERE tenant_id = $1)::int AS n`, [tenant])).n as number;
  const status = async (id: string) => (await one(`SELECT status FROM leads WHERE id = $1`, [id])).status;
  const refuse = async (id: string, body: Record<string, unknown> = {}) => {
    const before = await made();
    const err = await conversion.convertLead(A(), id, body as any).then(() => null, (e: Error) => e);
    expect(await made()).toBe(before);
    expect(await status(id)).toBe('new');
    return err?.message ?? 'converted';
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    tenant = (await one(`INSERT INTO tenants (name) VALUES ('Required A') RETURNING id`)).id;
    ann = (await one(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`ann.rq${stamp}@example.com`])).id;
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner')`, [ann, tenant]);
    [p1, p2] = (await q(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true), ($1, 'Service', false) RETURNING id`, [tenant])).map((r) => r.id);
    [s1, s2] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Later', 2, 50, '[]') RETURNING id`, [p1])).map((r) => r.id);
    t1 = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Intake', 1, 10, '["value","contact_id"]') RETURNING id`, [p2])).id;
    db = new DatabaseService();
    await db.onModuleInit();
    cf = new CustomFieldsService(db);
    conversion = new LeadConversionService(db, new NotificationsService(db), cf);
  });
  afterEach(async () => {
    await q('DELETE FROM custom_fields WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id = $1', [tenant]);
    await q('DELETE FROM users WHERE id = $1', [ann]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('names every missing field of the contact, the company and the deal at once, and makes nothing', async () => {
    const [c, co, d] = [await field('contact', 'Birthday'), await field('company', 'Segment'), await field('deal', 'Reason')];
    await field('deal', 'Only later', [s2]);
    const id = await lead();
    const msg = await refuse(id);
    expect(msg).toMatch(/Birthday of the new contact/);
    expect(msg).toMatch(/Segment of the new company/);
    expect(msg).toMatch(/Reason/);
    expect(msg).not.toMatch(/Only later/);
    // The form asks for exactly these.
    const p = (await conversion.preview(tenant, id, ann)) as any;
    expect(p.missing).toEqual({ contact: [c], company: [co], deal: { [p1]: [d], [p2]: [d] } });
    // Typed in the form, they are saved on the new records.
    const r = await conversion.convertLead(A(), id, { contact_custom: { [c]: 'June' }, company_custom: { [co]: 'Retail' }, deal_custom: { [d]: 'Price' } });
    expect((await one(`SELECT custom FROM contacts WHERE id = $1`, [r.contact!.id])).custom).toEqual({ [c]: 'June' });
    expect((await one(`SELECT custom FROM companies WHERE id = $1`, [r.company_id])).custom).toEqual({ [co]: 'Retail' });
    expect((await one(`SELECT custom FROM deals WHERE id = $1`, [r.deal!.id])).custom).toEqual({ [d]: 'Price' });
  });

  it('a value the lead carries across counts, and what is typed wins over it', async () => {
    const from = await field('lead', 'Region', []);
    const to = await field('contact', 'Region');
    const id = await lead({ custom: { [from]: 'West' } });
    expect(((await conversion.preview(tenant, id, ann)) as any).missing.contact).toEqual([]);
    const r = await conversion.convertLead(A(), id, { contact_custom: { [to]: 'East' } });
    expect((await one(`SELECT custom FROM contacts WHERE id = $1`, [r.contact!.id])).custom).toEqual({ [to]: 'East' });
    const again = await conversion.convertLead(A(), await lead({ custom: { [from]: 'West' } }), {});
    expect((await one(`SELECT custom FROM contacts WHERE id = $1`, [again.contact!.id])).custom).toEqual({ [to]: 'West' });
    // Emptying it in the form is not a way around it.
    expect(await refuse(await lead({ custom: { [from]: 'West' } }), { contact_custom: { [to]: '' } })).toMatch(/Region/);
  });

  it('the deal follows the first stage of the pipeline chosen, its own fields and the custom ones', async () => {
    const d = await field('deal', 'Machine', [t1]);
    const id = await lead();
    const p = (await conversion.preview(tenant, id, ann)) as any;
    expect(p.missing.deal).toEqual({ [p1]: [], [p2]: [d] });
    expect(p.pipelines.find((x: any) => x.id === p2).first_stage_id).toBe(t1);
    const msg = await refuse(id, { pipeline_id: p2 });
    expect(msg).toMatch(/value/i);
    expect(msg).toMatch(/Machine/);
    expect(await refuse(id, { pipeline_id: p2, create_contact: false, deal_value_in_paise: 5000, deal_custom: { [d]: 'Loom' } })).toMatch(/contact/i);
    const r = await conversion.convertLead(A(), id, { pipeline_id: p2, deal_value_in_paise: 5000, deal_custom: { [d]: 'Loom' } });
    expect(r.deal).toBeTruthy();
    // The other pipeline asks for none of it.
    expect((await conversion.convertLead(A(), await lead(), {})).deal).toBeTruthy();
  });

  it('a record that is not made is not asked for, and an existing one is not checked again', async () => {
    await field('contact', 'Birthday');
    await field('company', 'Segment');
    expect((await conversion.convertLead(A(), await lead(), { create_contact: false, create_company: false })).deal).toBeTruthy();
    const company = (await one(`INSERT INTO companies (tenant_id, name) VALUES ($1, 'Old Firm') RETURNING id`, [tenant])).id;
    const contact = (await one(`INSERT INTO contacts (tenant_id, first_name, company_id) VALUES ($1, 'Old', $2) RETURNING id`, [tenant, company])).id;
    const r = await conversion.convertLead(A(), await lead(), { contact_id: contact, company_id: company, skip_duplicate_check: true });
    expect(r.contact!.id).toBe(contact);
    const repeat = await conversion.convertLead(A(), await lead({ contact_id: contact, company_id: company }), {});
    expect(repeat.deal).toBeTruthy();
    // A lead without a company name makes no company, so nothing is asked for one.
    expect(await refuse(await lead({ company_name: null }))).not.toMatch(/Segment/);
  });

  it('many at once: those that lack something are left alone with the reason, the others are converted', async () => {
    const from = await field('lead', 'Segment', []);
    await field('company', 'Segment');
    const [ok, lacks] = [await lead({ custom: { [from]: 'Retail' } }), await lead({ name: 'Lacks Segment' })];
    const r = (await conversion.convertMany(A(), [ok, lacks], {})) as any;
    expect(r.converted).toBe(1);
    expect(r.skipped).toEqual([{ id: lacks, name: 'Lacks Segment', reason: expect.stringMatching(/Segment of the new company/) }]);
    expect(await status(lacks)).toBe('new');
  });

  it('a value typed for a field that does not exist, or of the wrong kind, is refused', async () => {
    const c = await field('contact', 'Age', ['*'], { type: 'number' });
    expect(await refuse(await lead(), { contact_custom: { [c]: 'old' } })).toMatch(/Age/);
  });
});
