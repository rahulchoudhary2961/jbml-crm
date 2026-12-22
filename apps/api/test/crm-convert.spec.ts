import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';

/**
 * Lead conversion (CRM-05) and the CRM record links (CRM-06, CRM-08), run as crm_app
 * so RLS applies. Another company must never see or reuse these records.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Lead conversion and CRM links', () => {
  let admin: Pool;
  let db: DatabaseService;
  let conversion: LeadConversionService;
  let leads: LeadsService;
  let contacts: ContactsService;
  let companies: CompaniesService;
  let tenantA: string, tenantB: string, userA: string, userB: string;
  const stamp = Date.now();

  const newLead = async (fields: Record<string, unknown>) =>
    (
      await admin.query(
        `INSERT INTO leads (tenant_id, name, email, email_lower, phone, phone_normalized, gstin, company_name, title, source, notes, expected_value, owner_id)
         VALUES ($1, $2, $3, lower($3), $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [tenantA, fields.name, fields.email ?? null, fields.phone ?? null, fields.pn ?? null, fields.gstin ?? null,
         fields.company_name ?? null, fields.title ?? null, fields.source ?? null, fields.notes ?? null, fields.expected_value ?? null, userA]
      )
    ).rows[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Convert A'), ('Convert B') RETURNING id`)).rows.map((r) => r.id);
    [userA, userB] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`ca.${stamp}@example.com`, `cb.${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $4, 'owner')`, [userA, userB, tenantA, tenantB]);
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenantA])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability) VALUES ($1, 'New', 1, 10), ($1, 'Won soon', 2, 80)`, [pipeline]);

    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = { notify: vi.fn() } as any;
    conversion = new LeadConversionService(db, notifications);
    leads = new LeadsService(db, { assignLead: vi.fn(), assignUnowned: vi.fn() } as any, notifications, new LeadStagesService(db));
    contacts = new ContactsService(db);
    companies = new CompaniesService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [userA, userB]);
    await admin.query('DELETE FROM users WHERE email = $1', [`uma.${stamp}@example.com`]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('prefills the convert form from the lead', async () => {
    const id = await newLead({ name: 'Priya Shah', company_name: 'Shah Traders', title: 'Owner', source: 'IndiaMART', expected_value: 5000000 });
    const p = await conversion.preview(tenantA, id);
    expect(p.values.contact).toMatchObject({ first_name: 'Priya', last_name: 'Shah', title: 'Owner' });
    expect(p.values.company).toMatchObject({ name: 'Shah Traders' });
    expect(p.values.deal).toMatchObject({ name: 'Shah Traders deal', value: 5000000, source: 'IndiaMART' });
    expect(p.values.deal.pipeline_id).toBeTruthy();
  });

  it('carries every lead field across and links the lead to what it became', async () => {
    // Names with an "s" used to be split on the letter s.
    const id = await newLead({
      name: 'Suresh Kumar Das', email: 'Suresh@Example.com', phone: '98765 43210', pn: '+919876543210',
      gstin: '27AAPFU0939F1ZV', company_name: 'Das Steels', title: 'Buyer', source: 'Web form', notes: 'Wants 200 units', expected_value: 15000000,
    });
    await admin.query(`INSERT INTO tasks (tenant_id, number, title, created_by, responsible_id, related_type, related_id) VALUES ($1, 9001, 'Call back', $2, $2, 'lead', $3)`, [tenantA, userA, id]);

    const r = await conversion.convertLead({ tenantId: tenantA, userId: userA }, id, {});
    expect(r.company_created).toBe(true);
    expect(r.deal).toBeTruthy();

    const contact = (await admin.query(`SELECT * FROM contacts WHERE id = $1`, [r.contact!.id])).rows[0];
    expect(contact).toMatchObject({ first_name: 'Suresh', last_name: 'Kumar Das', phone: '98765 43210', phone_normalized: '+919876543210', title: 'Buyer', company_id: r.company_id });
    const company = (await admin.query(`SELECT * FROM companies WHERE id = $1`, [r.company_id])).rows[0];
    expect(company).toMatchObject({ name: 'Das Steels', gstin: '27AAPFU0939F1ZV', state_code: '27', pan: 'AAPFU0939F' });
    const deal = (await admin.query(`SELECT * FROM deals WHERE id = $1`, [r.deal!.id])).rows[0];
    expect(deal).toMatchObject({ contact_id: r.contact!.id, company_id: r.company_id, source: 'Web form', lead_id: id, owner_id: userA, win_probability: 10 });
    expect(Number(deal.value)).toBe(15000000);

    const acts = (await admin.query(`SELECT activity_type, body FROM deal_activities WHERE deal_id = $1`, [r.deal!.id])).rows;
    expect(acts.map((a) => a.activity_type as string).sort((a, b) => a.localeCompare(b))).toEqual(['created', 'note']);
    expect(acts.find((a) => a.activity_type === 'note').body).toContain('Wants 200 units');
    const task = (await admin.query(`SELECT related_type, related_id FROM tasks WHERE number = 9001 AND tenant_id = $1`, [tenantA])).rows[0];
    expect(task).toEqual({ related_type: 'deal', related_id: r.deal!.id });

    const status = await conversion.getLeadConversionStatus(tenantA, id);
    expect(status).toMatchObject({ status: 'converted', contact_id: r.contact!.id, company_id: r.company_id, deal_id: r.deal!.id });
    expect(status.converted_at).toBeTruthy();

    await expect(conversion.convertLead({ tenantId: tenantA, userId: userA }, id, {})).rejects.toThrow(/already converted/);
  });

  it('stops on an existing person or company, then reuses them when chosen', async () => {
    const id = await newLead({ name: 'Suresh K', phone: '+91 98765 43210', pn: '+919876543210', company_name: 'das steels' });
    const err = await conversion.convertLead({ tenantId: tenantA, userId: userA }, id, {}).catch((e) => e);
    expect(err.getStatus?.()).toBe(409);
    const dup = err.getResponse().duplicates;
    expect(dup.contacts).toHaveLength(1);
    expect(dup.companies).toHaveLength(1);
    const before = (await admin.query(`SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1`, [tenantA])).rows[0].n;

    const r = await conversion.convertLead({ tenantId: tenantA, userId: userA }, id, { contact_id: dup.contacts[0].id, company_id: dup.companies[0].id });
    expect(r.contact!.id).toBe(dup.contacts[0].id);
    expect(r.company_created).toBe(false);
    expect((await admin.query(`SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1`, [tenantA])).rows[0].n).toBe(before);
  });

  it('links any contact chosen from the list, even one the person may see but not change', async () => {
    const uma = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`uma.${stamp}@example.com`])).rows[0].id as string;
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'member')`, [uma, tenantA]);
    const role = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Looks up everyone') RETURNING id`, [tenantA])).rows[0].id;
    await admin.query(
      `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level)
       VALUES ($1, $2, 'contact', 'read', 'all'), ($1, $2, 'lead', 'read', 'own'), ($1, $2, 'lead', 'edit', 'own'), ($1, $2, 'deal', 'add', 'all'), ($1, $2, 'deal', 'read', 'own')`,
      [role, tenantA]
    );
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenantA, role, uma]);
    const other = (await admin.query(`INSERT INTO contacts (tenant_id, first_name, owner_id, visible_to_all) VALUES ($1, 'Not Umas', $2, false) RETURNING id`, [tenantA, userA])).rows[0].id;
    const lead = await newLead({ name: 'Picked Contact' });
    await admin.query(`UPDATE leads SET owner_id = $2 WHERE id = $1`, [lead, uma]);

    const r = await conversion.convertLead({ tenantId: tenantA, userId: uma }, lead, { contact_id: other, create_company: false, skip_duplicate_check: true });
    expect(r.contact!.id).toBe(other);
    expect((await admin.query(`SELECT contact_id FROM deals WHERE id = $1`, [r.deal!.id])).rows[0].contact_id).toBe(other);

    // Another company's contact is not found.
    const theirs = (await admin.query(`INSERT INTO contacts (tenant_id, first_name) VALUES ($1, 'Theirs') RETURNING id`, [tenantB])).rows[0].id;
    const second = await newLead({ name: 'Second Pick' });
    await expect(conversion.convertLead({ tenantId: tenantA, userId: userA }, second, { contact_id: theirs, skip_duplicate_check: true })).rejects.toThrow(/does not exist/);
  });

  it('keeps "converted" for the convert action', async () => {
    const id = await newLead({ name: 'Manual Status' });
    await expect(leads.updateLead(tenantA, id, { status: 'converted' })).rejects.toThrow(/Convert/);
    const res = await leads.bulk(tenantA, { ids: [id], action: 'status', status: 'qualified' });
    expect(res.updated).toBe(1);
  });

  it('flags duplicate people and companies on save', async () => {
    const c = await contacts.createContact(tenantA, { first_name: 'Copy', phone: '9876543210' });
    expect(c.duplicates.length).toBeGreaterThan(0);
    const co = await companies.createCompany(tenantA, { name: 'DAS STEELS' });
    expect(co.duplicates.length).toBeGreaterThan(0);
  });

  it('another company sees none of it', async () => {
    const id = (await admin.query(`SELECT id FROM leads WHERE tenant_id = $1 LIMIT 1`, [tenantA])).rows[0].id;
    await expect(conversion.preview(tenantB, id)).rejects.toThrow(/not found/i);
    await expect(conversion.convertLead({ tenantId: tenantB, userId: userB }, id, {})).rejects.toThrow(/not found/i);
    expect(await contacts.getDuplicates(tenantB, { phone: '9876543210' })).toHaveLength(0);
    expect(await companies.getDuplicates(tenantB, { name: 'Das Steels' })).toHaveLength(0);
    const aContact = (await admin.query(`SELECT id FROM contacts WHERE tenant_id = $1 LIMIT 1`, [tenantA])).rows[0].id;
    const aCompany = (await admin.query(`SELECT id FROM companies WHERE tenant_id = $1 LIMIT 1`, [tenantA])).rows[0].id;
    expect(await contacts.getRelated(tenantB, aContact)).toBeNull();
    expect(await companies.getRelated(tenantB, aCompany)).toBeNull();
    // B cannot reuse A's contact by id in its own conversion.
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'B', true) RETURNING id`, [tenantB])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'New', 1)`, [pipeline]);
    const bLead = (await admin.query(`INSERT INTO leads (tenant_id, name) VALUES ($1, 'B lead') RETURNING id`, [tenantB])).rows[0].id;
    await expect(conversion.convertLead({ tenantId: tenantB, userId: userB }, bLead, { contact_id: aContact })).rejects.toThrow(/does not exist/);
    await expect(conversion.convertLead({ tenantId: tenantB, userId: userB }, bLead, { company_id: aCompany, skip_duplicate_check: true })).rejects.toThrow(/does not exist/);
  });
});
