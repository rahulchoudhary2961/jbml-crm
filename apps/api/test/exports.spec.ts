import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { ExportsService } from '../src/exports/exports.service.js';
import { csvCell } from '../src/exports/csv.js';
import { requestWho } from '../src/common/request-context.js';

/** The files behind the Export buttons (CRM-34), on the real database with row-level security and CRM roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Server-side export', () => {
  let admin: Pool;
  let db: DatabaseService;
  let exp: ExportsService, invoices: InvoicesService;
  let tenant: string, ann: string, mia: string, raj: string, sue: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const file = (userId: string, kind: string, f: Record<string, unknown> = {}) => as(userId, () => exp.csv(ctx(userId), kind, f));
  const person = async (first: string, owner: string, extra: { include?: boolean; custom?: object; title?: string } = {}) =>
    (await admin.query(`INSERT INTO contacts (tenant_id, first_name, last_name, owner_id, include_in_export, custom, title) VALUES ($1, $2, 'Export', $3, $4, $5, $6) RETURNING id`, [tenant, first, owner, extra.include ?? true, JSON.stringify(extra.custom ?? {}), extra.title ?? null])).rows[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Export A') RETURNING id`)).rows[0].id;
    [ann, mia, raj, sue] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.exp${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member')`, [ann, mia, raj, sue, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    invoices = new InvoicesService(db, cf);
    const leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    exp = new ExportsService(db, cf, leads, new DealsService(db, { notify: vi.fn() } as any, cf), new ContactsService(db, cf), new CompaniesService(db, cf), invoices);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('needs the export right, however the file is asked for', async () => {
    await person('Rights', raj);
    await expect(file(raj, 'contacts')).rejects.toThrow(/permission to export/);
    await expect(file(raj, 'quotes')).rejects.toThrow(/permission to export/);
    await expect(file(mia, 'vehicles')).rejects.toThrow(/kind must be/);
    expect((await file(mia, 'contacts')).csv).toContain('Rights');
  });

  it('exports what the list shows: the person\'s reach, filters, and records marked not to be exported', async () => {
    const employee = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Employee'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'contact', 'export', 'all') ON CONFLICT (role_id, entity, action) DO UPDATE SET level = 'all'`, [employee, tenant]);
    await person('Mine', raj, { title: 'Buyer' });
    await person('Hers', sue, { title: 'Buyer' });
    await person('Secret', raj, { include: false });
    const mine = await file(raj, 'contacts');
    expect(mine.csv).toContain('Mine');
    expect(mine.csv).not.toContain('Hers');
    expect(mine).toMatchObject({ left_out: 1, truncated: false });
    expect(mine.csv).not.toContain('Secret');
    const filtered = await file(mia, 'contacts', { search: 'Hers' });
    expect(filtered.rows).toBe(1);
    expect(filtered.filename).toMatch(/^contacts-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('adds only the custom fields the person may see, with readable values', async () => {
    await admin.query(
      `INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, config, visible_to, position)
       VALUES ($1, 'contact', 'cf_aaaaaaaa01', 'Tier', 'list', $2, '{}', NULL, 1), ($1, 'contact', 'cf_aaaaaaaa02', 'Margin', 'text', '[]', '{}', $3, 2)`,
      [tenant, JSON.stringify([{ code: 'o_1', label: 'Gold' }]), [mia]]
    );
    await person('Fielded', raj, { custom: { cf_aaaaaaaa01: 'o_1', cf_aaaaaaaa02: 'secret-margin' } });
    const forRaj = await file(mia, 'contacts', { search: 'Fielded' });
    expect(forRaj.csv.split('\r\n')[0]).toContain('Tier');
    expect(forRaj.csv).toContain('Gold');
    expect(forRaj.csv).toContain('Margin');
    expect(forRaj.csv).toContain('secret-margin');
    const other = await file(ann, 'contacts', { search: 'Fielded' });
    expect(other.csv).not.toContain('Margin');
    expect(other.csv).not.toContain('secret-margin');
  });

  it('writes invoices in rupees and keeps cells from running as formulas', async () => {
    const inv = await as(mia, () => invoices.createInvoice(tenant, { invoice_type: 'invoice' } as any, mia));
    await admin.query(`UPDATE invoices SET bill_to_name = '=HYPERLINK("http://evil")', total_in_paise = 123456, invoice_date = '2026-03-05' WHERE id = $1`, [inv.id]);
    const f = await file(mia, 'invoices');
    expect(f.csv).toContain('1234.56');
    expect(f.csv).toContain('05 Mar 2026');
    expect(f.csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('+91 98765 43210')).toBe('+91 98765 43210');
    expect(csvCell('-12.50')).toBe('-12.50');
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect((await file(mia, 'quotes')).csv).not.toContain('1234.56');
  });

  it('exports leads and deals with stage names, rupees and the owner', async () => {
    await admin.query(`INSERT INTO leads (tenant_id, name, phone, source, status, owner_id, expected_value) VALUES ($1, 'Asha Rao', '+919811100001', 'Web', 'new', $2, 16788000)`, [tenant, mia]);
    const l = await file(mia, 'leads', { search: 'Asha' });
    expect(l.rows).toBe(1);
    const row = l.csv.split('\r\n')[1];
    expect(row).toContain('Asha Rao');
    expect(row).toContain('167880.00');
    expect(row).not.toContain(',new,');
    await expect(file(raj, 'leads')).rejects.toThrow(/permission to export/);
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    const stage = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Talking', 1, 30, '[]') RETURNING id`, [pipeline])).rows[0].id;
    const pipe = { pipeline, stage, name: 'Talking' };
    await admin.query(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, value, owner_id) VALUES ($1, 'Steel order', $2, $3, 16788000, $4)`, [tenant, pipe.pipeline, pipe.stage, mia]);
    const d = await file(mia, 'deals');
    expect(d.csv).toContain(`Steel order,,,${pipe.name},167880.00`);
  });
});
