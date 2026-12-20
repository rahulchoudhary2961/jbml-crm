import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';

/** The client on a lead (CRM-28): an existing contact and/or company, kept inside one company. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Lead client', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService;
  let conversion: LeadConversionService;
  let contacts: ContactsService;
  let tenantA: string, tenantB: string, ann: string, bea: string;
  let companyA: string, contactA: string, loneContact: string, companyB: string, contactB: string;
  const stamp = Date.now();

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Client A'), ('Client B') RETURNING id`)).rows.map((r) => r.id);
    [ann, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`ann.c${stamp}@example.com`, `bea.c${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $4, 'owner')`, [ann, bea, tenantA, tenantB]);
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenantA])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [pipeline]);
    companyA = (await admin.query(`INSERT INTO companies (tenant_id, name) VALUES ($1, 'Sharma Steel') RETURNING id`, [tenantA])).rows[0].id;
    contactA = (
      await admin.query(
        `INSERT INTO contacts (tenant_id, company_id, first_name, last_name, email, email_lower, phone, phone_normalized, title)
         VALUES ($1, $2, 'Ravi', 'Sharma', 'ravi@sharma.in', 'ravi@sharma.in', '98110 22334', '+919811022334', 'Buyer') RETURNING id`,
        [tenantA, companyA]
      )
    ).rows[0].id;
    loneContact = (await admin.query(`INSERT INTO contacts (tenant_id, first_name) VALUES ($1, 'Meena') RETURNING id`, [tenantA])).rows[0].id;
    companyB = (await admin.query(`INSERT INTO companies (tenant_id, name) VALUES ($1, 'Other Co') RETURNING id`, [tenantB])).rows[0].id;
    contactB = (await admin.query(`INSERT INTO contacts (tenant_id, first_name) VALUES ($1, 'Outsider') RETURNING id`, [tenantB])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = { notify: vi.fn() } as any;
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, notifications, new LeadStagesService(db));
    conversion = new LeadConversionService(db, notifications);
    contacts = new ContactsService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [ann, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('links a contact, brings its company and fills the empty details', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Steel order', contact_id: contactA }, ann);
    expect(lead).toMatchObject({
      contact_id: contactA,
      company_id: companyA,
      client_contact_name: 'Ravi Sharma',
      client_company_name: 'Sharma Steel',
      email: 'ravi@sharma.in',
      phone: '98110 22334',
      title: 'Buyer',
      company_name: 'Sharma Steel',
    });
    // What the form typed wins over the contact's details.
    const typed = await leads.createLead(tenantA, { name: 'Typed', contact_id: contactA, email: 'orders@sharma.in' }, ann);
    expect(typed.email).toBe('orders@sharma.in');
  });

  it('refuses a client from another company, or one that is not an id', async () => {
    await expect(leads.createLead(tenantA, { name: 'X', contact_id: contactB }, ann)).rejects.toThrow('That contact does not exist');
    await expect(leads.createLead(tenantA, { name: 'X', company_id: companyB }, ann)).rejects.toThrow('That company does not exist');
    await expect(leads.createLead(tenantA, { name: 'X', contact_id: 'nope' }, ann)).rejects.toThrow('That contact does not exist');
    const lead = await leads.createLead(tenantA, { name: 'Mine' }, ann);
    await expect(leads.updateLead(tenantA, lead.id, { contact_id: contactB }, ann)).rejects.toThrow('That contact does not exist');
  });

  it('changes and clears the client, logs it, and keeps the company when the new contact has none', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Switch', contact_id: contactA }, ann);
    const moved = await leads.updateLead(tenantA, lead.id, { contact_id: loneContact }, ann);
    expect(moved).toMatchObject({ contact_id: loneContact, company_id: companyA, client_contact_name: 'Meena' });
    const cleared = await leads.updateLead(tenantA, lead.id, { contact_id: null, company_id: null }, ann);
    expect(cleared).toMatchObject({ contact_id: null, company_id: null, client_contact_name: null });
    const tl = await leads.getTimeline(tenantA, lead.id);
    expect(tl.activities.some((a: { body: string | null }) => a.body?.includes('client contact'))).toBe(true);
  });

  it('shows the client in the list and preselects it when converting', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Convert me', contact_id: contactA, phone: '9000000001', email: 'x@y.in' }, ann);
    const page = await leads.list({ tenantId: tenantA, userId: ann }, { search: 'Convert me' });
    expect(page.leads[0]).toMatchObject({ client_contact_name: 'Ravi Sharma', client_company_name: 'Sharma Steel' });
    const p = await conversion.preview(tenantA, lead.id);
    expect(p.matches.contacts[0].id).toBe(contactA);
    expect(p.matches.companies[0].id).toBe(companyA);
  });

  it('searches clients by name, phone and company, only in its own company', async () => {
    const byName = await contacts.searchClients(tenantA, 'ravi');
    expect(byName.contacts.map((c: { id: string }) => c.id)).toEqual([contactA]);
    expect((await contacts.searchClients(tenantA, '22334')).contacts.map((c: { id: string }) => c.id)).toEqual([contactA]);
    // A number typed the way people write it still matches.
    expect((await contacts.searchClients(tenantA, '98110 22334')).contacts.map((c: { id: string }) => c.id)).toEqual([contactA]);
    expect((await contacts.searchClients(tenantA, '+91 98110-22334')).contacts.map((c: { id: string }) => c.id)).toEqual([contactA]);
    expect((await contacts.searchClients(tenantA, 'sharma st')).companies.map((c: { id: string }) => c.id)).toEqual([companyA]);
    expect((await contacts.searchClients(tenantA, 'outsider')).contacts).toEqual([]);
    expect((await contacts.searchClients(tenantA, '100%_')).contacts).toEqual([]);
  });
});
