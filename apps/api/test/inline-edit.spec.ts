import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { HistoryService } from '../src/history/history.service.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Inline edit on the lists (CRM-34): each row says whether the person may change it, by the database's own rule, and a save of one
 * field goes through the record's normal update. Raj reads every contact but changes only his own.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Inline edit', () => {
  let admin: Pool;
  let db: DatabaseService;
  let contacts: ContactsService, companies: CompaniesService, invoices: InvoicesService, history: HistoryService;
  let tenant: string, ann: string, raj: string, sue: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const person = async (first: string, owner: string, custom: object = {}) =>
    (await admin.query(`INSERT INTO contacts (tenant_id, first_name, last_name, owner_id, custom) VALUES ($1, $2, 'Inline', $3, $4) RETURNING id`, [tenant, first, owner, JSON.stringify(custom)])).rows[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Inline A') RETURNING id`)).rows[0].id;
    [ann, raj, sue] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'sue'].map((n) => `${n}.inl${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $4, 'member')`, [ann, raj, sue, tenant]);
    // Raj: a role that reads all contacts and companies and quotes, and changes only his own.
    const role = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Reads all') RETURNING id`, [tenant])).rows[0].id;
    await admin.query(
      `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level)
       SELECT $1, $2, e, a, CASE a WHEN 'read' THEN 'all' WHEN 'edit' THEN 'own' ELSE 'all' END
         FROM unnest(ARRAY['contact', 'company', 'quote', 'invoice']) e, unnest(ARRAY['read', 'edit', 'add']) a`,
      [role, tenant]
    );
    await admin.query(`DELETE FROM crm_role_members WHERE tenant_id = $1 AND user_id = $2`, [tenant, raj]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, raj]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    contacts = new ContactsService(db, cf);
    companies = new CompaniesService(db, cf);
    invoices = new InvoicesService(db, cf);
    history = new HistoryService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('marks which rows the person may change, as the database decides', async () => {
    await person('Mine', raj);
    await person('Hers', sue);
    const rows = (await as(raj, () => contacts.list(ctx(raj), { sort: 'name' }, { take: 50 }))).contacts as { first_name: string; can_edit: boolean }[];
    expect(rows.map((r) => [r.first_name, r.can_edit])).toEqual([['Hers', false], ['Mine', true]]);
    // The owner changes everything.
    expect(((await as(ann, () => contacts.list(ctx(ann), { sort: 'name' }, { take: 50 }))).contacts as { can_edit: boolean }[]).every((r) => r.can_edit)).toBe(true);
    // The same for companies and quotes.
    await admin.query(`INSERT INTO companies (tenant_id, name, owner_id) VALUES ($1, 'Raj Co', $2), ($1, 'Sue Co', $3)`, [tenant, raj, sue]);
    const cos = (await as(raj, () => companies.list(ctx(raj), { sort: 'name' }, { take: 50 }))).companies as { name: string; can_edit: boolean }[];
    expect(cos.map((c) => [c.name, c.can_edit])).toEqual([['Raj Co', true], ['Sue Co', false]]);
  });

  it('tells a person who can see a record but not change it why the save failed', async () => {
    const hers = await person('Locked', sue);
    await expect(as(raj, () => contacts.updateContact(tenant, hers, { title: 'Boss' } as any, raj))).rejects.toThrow(/role does not let you change it/);
    const co = (await admin.query(`INSERT INTO companies (tenant_id, name, owner_id) VALUES ($1, 'Locked Co', $2) RETURNING id`, [tenant, sue])).rows[0].id;
    await expect(as(raj, () => companies.updateCompany(tenant, co, { industry: 'Steel' } as any, raj))).rejects.toThrow(/role does not let you change it/);
    // Somebody else's company in another tenant, or a made-up id: not found.
    await expect(as(raj, () => contacts.updateContact(tenant, '00000000-0000-0000-0000-000000000000', { title: 'x' } as any, raj))).rejects.toThrow(/not found/i);
    // Quotes: a cancelled or paid one, or someone else's, is not editable in the list.
    const q = await as(sue, () => invoices.createInvoice(tenant, { invoice_type: 'quote' } as any, sue));
    const quotes = (await as(raj, () => invoices.list(ctx(raj), { type: 'quote' }, { take: 50 }))).invoices as { id: string; can_edit: boolean }[];
    expect(quotes.find((x) => x.id === q.id)?.can_edit).toBe(false);
    await expect(as(raj, () => invoices.updateInvoice(tenant, q.id, { due_date: '2031-01-31' }, raj))).rejects.toThrow(/role does not let you change it/);
  });

  it('changes one field and keeps the rest, and the timeline says who did it', async () => {
    await admin.query(
      `INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, config, position)
       VALUES ($1, 'contact', 'cf_bbbbbbbb01', 'Tier', 'text', '[]', '{}', 1), ($1, 'contact', 'cf_bbbbbbbb02', 'Region', 'text', '[]', '{}', 2)`,
      [tenant]
    );
    const id = await person('Fields', raj, { cf_bbbbbbbb01: 'Gold', cf_bbbbbbbb02: 'West' });
    const after = await as(raj, () => contacts.updateContact(tenant, id, { custom: { cf_bbbbbbbb01: 'Silver' } } as any, raj));
    expect(after.custom).toEqual({ cf_bbbbbbbb01: 'Silver', cf_bbbbbbbb02: 'West' });
    await as(raj, () => contacts.updateContact(tenant, id, { title: 'Buyer' } as any, raj));
    const lines = (await as(raj, () => history.list(ctx(raj), 'contact', id))).lines as { kind: string; field: string; new_value: string; user_id: string }[];
    expect(lines.find((l) => l.field === 'Job title')).toMatchObject({ new_value: 'Buyer', user_id: raj });
  });
});
