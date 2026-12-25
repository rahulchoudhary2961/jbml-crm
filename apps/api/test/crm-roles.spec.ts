import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { AccessService } from '../src/access/access.service.js';
import { hasRight } from '../src/common/access.js';
import { SearchService } from '../src/collab/search.service.js';
import { DashboardService } from '../src/dashboard/dashboard.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Roles and permissions for CRM (ADM-05): what a person reaches depends on their roles, in every query. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('CRM roles: leads', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService, deals: DealsService, contacts: ContactsService, companies: CompaniesService, invoices: InvoicesService;
  let pipeline: string, access: AccessService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string;
  const stamp = Date.now();
  /** Runs as one person, the way a request does (the interceptor remembers who asked). */
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const names = async (userId: string, raw: Record<string, unknown> = {}) => (await as(userId, () => leads.list(ctx(userId), raw, { take: 100 }))).leads.map((l: { name: string }) => l.name).sort();
  const admin_ = async (t: string) => (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Employee'`, [t])).rows[0] as { id: string };
  const role = async (name: string) => (await admin.query('SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = $2', [tenant, name])).rows[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Roles A'), ('Roles B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue] = (
      await admin.query(
        `INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`,
        ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.roles${stamp}@example.com`)
      )
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member')`, [ann, mia, raj, sue, tenant]);
    db = new DatabaseService();
    await db.onModuleInit();
    const stages = new LeadStagesService(db);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, stages, new CustomFieldsService(db));
    access = new AccessService(db);
    const notifications = { notify: vi.fn() } as any;
    const cf = new CustomFieldsService(db);
    deals = new DealsService(db, notifications, cf);
    contacts = new ContactsService(db, cf);
    companies = new CompaniesService(db, cf);
    invoices = new InvoicesService(db, cf);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [pipeline]);
    // Mia is a sales manager (sees everything); Raj and Sue have no role, so they are Employees (their own records only).
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, await role('Sales manager'), mia]);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('seeds the starting roles for a new company', async () => {
    const r = await admin.query('SELECT name, is_default FROM crm_roles WHERE tenant_id = $1 ORDER BY name', [tenant]);
    expect(r.rows).toEqual([
      { name: 'Administrator', is_default: false },
      { name: 'Employee', is_default: true },
      { name: 'Sales manager', is_default: false },
    ]);
  });

  it('shows an Employee only their own leads, everywhere a lead can appear', async () => {
    const mine = await as(raj, () => leads.createLead(tenant, { name: 'Raj Lead', phone: '9800000001' }, raj));
    const hers = await as(sue, () => leads.createLead(tenant, { name: 'Sue Lead', phone: '9800000002' }, sue));
    const nobodys = await leads.createLead(tenant, { name: 'Unowned Lead', phone: '9800000003' });
    expect(mine.owner_id).toBe(raj);
    expect(hers.owner_id).toBe(sue);

    expect(await names(raj)).toEqual(['Raj Lead']);
    expect(await names(sue)).toEqual(['Sue Lead']);
    // The total and the tab counts match what the list shows.
    const page = await as(raj, () => leads.list(ctx(raj), {}, { take: 100 }));
    expect(page.total).toBe(1);
    // Search and filters cannot reach past the role.
    expect(await names(raj, { search: 'Sue' })).toEqual([]);
    expect(await names(raj, { search: 'Lead' })).toEqual(['Raj Lead']);
    // A record by its number: it looks as if it does not exist.
    expect(await as(raj, () => leads.getLead(tenant, hers.id))).toBeNull();
    expect(await as(raj, () => leads.getLead(tenant, mine.id))).not.toBeNull();
    expect(await as(raj, () => leads.getLead(tenant, nobodys.id))).toBeNull();
    // Bulk and merge by id find nothing of other people's.
    expect(await as(raj, () => leads.idsMatching(ctx(raj), {}))).toEqual([mine.id]);

    // The manager and the owner see all three.
    expect(await names(mia)).toEqual(['Raj Lead', 'Sue Lead', 'Unowned Lead']);
    expect(await names(ann)).toEqual(['Raj Lead', 'Sue Lead', 'Unowned Lead']);
  });

  it('lets an Employee edit and delete only their own leads', async () => {
    const hers = (await names(sue)).length;
    expect(hers).toBe(1);
    const sueLead = (await as(sue, () => leads.list(ctx(sue), {}, { take: 10 }))).leads[0];
    // Raj cannot edit or delete Sue's lead.
    await expect(as(raj, () => leads.updateLead(tenant, sueLead.id, { notes: 'mine now' }, raj))).rejects.toThrow(/not found/);
    expect(await as(raj, () => leads.deleteLead(tenant, sueLead.id, raj))).toBe(false);
    expect(await names(sue)).toEqual(['Sue Lead']);
    // Raj can edit his own, and hand it to someone else.
    const rajLead = (await as(raj, () => leads.list(ctx(raj), {}, { take: 10 }))).leads[0];
    const edited = await as(raj, () => leads.updateLead(tenant, rajLead.id, { notes: 'called' }, raj));
    expect(edited?.notes).toBe('called');
  });

  it('applies a role change at once, and the highest level of several roles wins', async () => {
    expect(await names(raj)).toEqual(['Raj Lead']);
    // Make Raj a sales manager: he sees everything on his very next request.
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, await role('Sales manager'), raj]);
    expect(await names(raj)).toEqual(['Raj Lead', 'Sue Lead', 'Unowned Lead']);
    await admin.query(`DELETE FROM crm_role_members WHERE tenant_id = $1 AND user_id = $2`, [tenant, raj]);
    expect(await names(raj)).toEqual(['Raj Lead']);

    // A custom read-only role added on top of Employee: reading widens, editing does not.
    const reader = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Reader') RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'lead', 'read', 'all')`, [reader, tenant]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3), ($1, $4, $3)`, [tenant, reader, sue, await role('Employee')]);
    expect(await names(sue)).toEqual(['Raj Lead', 'Sue Lead', 'Unowned Lead']);
    const rajLead = (await as(sue, () => leads.list(ctx(sue), { search: 'Raj' }, { take: 10 }))).leads[0];
    // She can see it, so she is told why she cannot change it (CRM-34 inline edit shows this next to the cell).
    await expect(as(sue, () => leads.updateLead(tenant, rajLead.id, { notes: 'sneaky' }, sue))).rejects.toThrow(/role does not let you change it/);
    await admin.query(`DELETE FROM crm_role_members WHERE tenant_id = $1 AND user_id = $2`, [tenant, sue]);
    await admin.query(`DELETE FROM crm_roles WHERE id = $1`, [reader]);
  });

  it('refuses a person whose roles do not allow adding, and gives "visible to everyone" leads to the shared level', async () => {
    const noAdd = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Viewer') RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'lead', 'read', 'shared'), ($1, $2, 'lead', 'add', 'none')`, [noAdd, tenant]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, noAdd, sue]);
    await expect(as(sue, () => leads.createLead(tenant, { name: 'Not allowed' }, sue))).rejects.toThrow(/permission/);
    // Shared: her own, plus those marked visible to everyone (the default); a private one stays hidden.
    await leads.createLead(tenant, { name: 'Private Lead', visible_to_all: false, owner_id: raj });
    expect(await names(sue)).toEqual(['Raj Lead', 'Sue Lead', 'Unowned Lead']);
    expect(await names(mia)).toContain('Private Lead');
    await admin.query(`DELETE FROM crm_role_members WHERE tenant_id = $1 AND user_id = $2`, [tenant, sue]);
    await admin.query(`DELETE FROM crm_roles WHERE id = $1`, [noAdd]);
  });

  it('tells an Employee that a duplicate exists without showing it, and never reuses a quote number', async () => {
    const mine = await as(raj, () => leads.createLead(tenant, { name: 'Dup Mine', phone: '9811100001' }, raj));
    expect(mine.duplicates).toEqual([]);
    // Sue adds a lead with Raj's number: she is warned, but only that it exists.
    const sues = await as(sue, () => leads.createLead(tenant, { name: 'Dup Sue', phone: '9811100001' }, sue));
    expect(sues.duplicates).toHaveLength(1);
    expect(sues.duplicates[0]).toMatchObject({ id: mine.id, hidden: true, owner_id: raj, phone: null });
    expect(JSON.stringify(sues.duplicates)).not.toContain('Dup Mine');
    // The manager sees it in full.
    const seen = await as(mia, () => leads.getDuplicates(tenant, '9811100001'));
    expect(seen.map((d: any) => d.name).sort()).toEqual(['Dup Mine', 'Dup Sue']);

    // Quotes: Raj and Sue each see only their own, but the numbers are one series for the company.
    const q1 = await as(raj, () => invoices.createInvoice(tenant, { invoice_type: 'quote' } as any, raj));
    const q2 = await as(sue, () => invoices.createInvoice(tenant, { invoice_type: 'quote' } as any, sue));
    expect(q1.invoice_number).not.toBe(q2.invoice_number);
    const q3 = await as(raj, () => invoices.createInvoice(tenant, { invoice_type: 'quote' } as any, raj));
    expect(new Set([q1.invoice_number, q2.invoice_number, q3.invoice_number]).size).toBe(3);
    expect(await as(raj, () => invoices.getInvoice(tenant, q2.id))).toBeNull();
  });

  it('keeps deals, contacts and companies to their owner too, and gives new ones to whoever adds them', async () => {
    const d = await as(raj, () => deals.createDeal(ctx(raj), { name: 'Raj Deal', pipeline_id: pipeline }));
    const e = await as(sue, () => deals.createDeal(ctx(sue), { name: 'Sue Deal', pipeline_id: pipeline }));
    expect(d.owner_id).toBe(raj);
    const dealNames = async (u: string) => (await as(u, () => deals.getDealsByPipeline(tenant, pipeline))).map((x: any) => x.name).sort();
    expect(await dealNames(raj)).toEqual(['Raj Deal']);
    expect(await dealNames(mia)).toEqual(['Raj Deal', 'Sue Deal']);
    expect(await as(raj, () => deals.getDeal(tenant, e.id))).toBeNull();
    // A deal given to a colleague at creation is theirs, and the giver may not see it again.
    const gift = await as(raj, () => deals.createDeal(ctx(raj), { name: 'Gift Deal', pipeline_id: pipeline, owner_id: sue }));
    expect(gift.owner_id).toBe(sue);
    expect(await dealNames(raj)).toEqual(['Raj Deal']);

    const c = await as(raj, () => contacts.createContact(tenant, { first_name: 'Raj', last_name: 'Contact' } as any, raj));
    await as(sue, () => contacts.createContact(tenant, { first_name: 'Sue', last_name: 'Contact' } as any, sue));
    const contactNames = async (u: string) => (await as(u, () => contacts.getContacts(tenant))).contacts.map((x: any) => x.first_name).sort();
    expect(await contactNames(raj)).toEqual(['Raj']);
    expect(await contactNames(mia)).toEqual(['Raj', 'Sue']);
    await as(raj, () => companies.createCompany(tenant, { name: 'Raj Co' } as any, raj));
    await as(sue, () => companies.createCompany(tenant, { name: 'Sue Co' } as any, sue));
    expect((await as(raj, () => companies.getCompanies(tenant))).companies.map((x: any) => x.name)).toEqual(['Raj Co']);
    expect((await as(mia, () => companies.getCompanies(tenant))).companies.map((x: any) => x.name).sort()).toEqual(['Raj Co', 'Sue Co']);
    expect(c.owner_id).toBe(raj);
  });

  it('lets an admin manage roles, applies edits to the very next request, and protects the starting roles', async () => {
    const me = await as(raj, () => access.me(ctx(raj)));
    expect(me.role).toBe('member');
    expect(me.levels.lead).toEqual({ read: 'own', add: 'all', edit: 'own', delete: 'own', export: 'none', import: 'none', move: 'own', automation: 'none', observer: 'none' });
    expect(me.levels.contact.delete).toBe('none');
    expect(me.rights.pipelines).toBe(false);
    const boss = await as(ann, () => access.me(ctx(ann)));
    expect(boss.levels.lead.read).toBe('all');
    expect(boss.rights.pipelines).toBe(true);

    // A new role copied from Employee, widened to read every lead and allowed to edit pipelines.
    let list = await access.create(ctx(ann), { name: 'Team lead', copy_from: await role('Employee') });
    const teamLead = list.roles.find((r: any) => r.name === 'Team lead')!;
    expect(teamLead.permissions.lead.read).toBe('own');
    await access.update(ctx(ann), teamLead.id, { permissions: { lead: { read: 'all', export: 'all' } }, rights: { pipelines: true } });
    await access.setMemberRoles(ctx(ann), raj, [teamLead.id]);
    expect(await names(raj)).toContain('Sue Lead');
    expect((await as(raj, () => access.me(ctx(raj)))).levels.lead.export).toBe('all');
    expect(await hasRight(db, ctx(raj), 'pipelines')).toBe(true);
    expect(await hasRight(db, ctx(raj), 'stages')).toBe(false);
    expect(await hasRight(db, ctx(sue), 'pipelines')).toBe(false);
    // Take it away again: the very next request is narrower.
    await access.update(ctx(ann), teamLead.id, { permissions: { lead: { read: 'own' } }, rights: { pipelines: false } });
    expect(await names(raj)).not.toContain('Sue Lead');
    expect(await hasRight(db, ctx(raj), 'pipelines')).toBe(false);

    // Add, import and export are yes or no.
    await expect(access.update(ctx(ann), teamLead.id, { permissions: { lead: { add: 'own' } } })).rejects.toThrow(/yes or no/);
    await expect(access.update(ctx(ann), teamLead.id, { permissions: { spaceship: { read: 'all' } } })).rejects.toThrow(/Unknown kind/);
    await expect(access.update(ctx(ann), teamLead.id, { name: 'Team lead' })).resolves.toBeTruthy();
    await expect(access.create(ctx(ann), { name: 'team LEAD' })).rejects.toThrow(/already exists/);
    // The starting roles keep their names, the Administrator role cannot change, and the default cannot be deleted.
    const admin = list.roles.find((r: any) => r.system_key === 'administrator')!;
    const employee = list.roles.find((r: any) => r.system_key === 'employee')!;
    await expect(access.update(ctx(ann), admin.id, { permissions: { lead: { read: 'none' } } })).rejects.toThrow(/cannot be changed/);
    await expect(access.update(ctx(ann), employee.id, { name: 'Staff' })).rejects.toThrow(/keep their names/);
    await expect(access.remove(ctx(ann), employee.id)).rejects.toThrow(/cannot be deleted/);
    await expect(access.setMemberRoles(ctx(ann), raj, ['00000000-0000-0000-0000-000000000000'])).rejects.toThrow(/Choose roles/);

    // Deleting a role puts its people back on the default role.
    await access.remove(ctx(ann), teamLead.id);
    expect((await access.list(ctx(ann))).people.find((p: any) => p.id === raj)!.role_ids).toEqual([]);
    expect(await names(raj)).toEqual(['Dup Mine', 'Private Lead', 'Raj Lead']);
    // A different company's roles are not reachable by id.
    const foreign = (await admin_(other)).id;
    await expect(access.update(ctx(ann), foreign, { rights: { pipelines: true } })).rejects.toThrow(/not found/i);
  });

  it('limits search and the dashboard to what the person may see, like every other list', async () => {
    const search = new SearchService(db);
    const dash = new DashboardService(db);
    const titles = async (u: string, q: string) => (await as(u, () => search.search(ctx(u), q))).results.filter((r) => r.type === 'lead' || r.type === 'deal' || r.type === 'contact').map((r) => r.title).sort();
    expect(await titles(mia, 'Sue')).toContain('Sue Lead');
    expect(await titles(raj, 'Sue')).not.toContain('Sue Lead');
    expect(await titles(raj, 'Sue')).not.toContain('Sue Deal');
    expect(await titles(raj, 'Sue')).not.toContain('Sue');
    // The numbers on the dashboard are the person's own.
    const count = async (u: string) => (await as(u, () => dash.getFullDashboard(tenant, {} as any))).leads.total as number;
    const all = await count(ann);
    const mine = await count(raj);
    expect(all).toBeGreaterThan(mine);
    expect(mine).toBe((await as(raj, () => leads.list(ctx(raj), {}, { take: 1 }))).total);
  });

  it('lets an Employee hand their own record to a colleague, and never take or move anyone else’s', async () => {
    const mineA = await as(raj, () => leads.createLead(tenant, { name: 'Hand A', phone: '9822200001' }, raj));
    const mineB = await as(raj, () => leads.createLead(tenant, { name: 'Hand B', phone: '9822200002' }, raj));
    const hers = await as(sue, () => leads.createLead(tenant, { name: 'Hand Sue', phone: '9822200003' }, sue));
    // Raj gives one of his leads to Sue: it works, and the lead is hers now.
    const given = await as(raj, () => leads.updateLead(tenant, mineA.id, { owner_id: sue }, raj));
    expect(given?.owner_id).toBe(sue);
    expect(await names(raj)).not.toContain('Hand A');
    expect(await names(sue)).toContain('Hand A');
    // Raj cannot take Sue's lead, whatever he asks for.
    await expect(as(raj, () => leads.updateLead(tenant, hers.id, { owner_id: raj }, raj))).rejects.toThrow(/not found/);
    expect((await as(mia, () => leads.getLead(tenant, hers.id)))?.owner_id).toBe(sue);
    // The same in bulk: a mix of his and hers, only his moves.
    const bulk = await as(raj, () => leads.bulk(tenant, { ids: [mineB.id, hers.id], action: 'assign', owner_id: sue }, raj));
    expect(bulk.updated).toBe(1);
    expect((await as(mia, () => leads.getLead(tenant, mineB.id)))?.owner_id).toBe(sue);
    expect((await as(mia, () => leads.getLead(tenant, hers.id)))?.owner_id).toBe(sue);
    // Raj cannot pull Sue's lead to himself in bulk either.
    expect((await as(raj, () => leads.bulk(tenant, { ids: [hers.id], action: 'assign', owner_id: raj }, raj))).updated).toBe(0);
    expect((await as(mia, () => leads.getLead(tenant, hers.id)))?.owner_id).toBe(sue);
    // A deal the same way.
    const deal = await as(raj, () => deals.createDeal(ctx(raj), { name: 'Hand Deal', pipeline_id: pipeline }));
    const moved = await as(raj, () => deals.updateDeal(ctx(raj), deal.id, { owner_id: sue } as any));
    expect(moved?.owner_id).toBe(sue);
    const sueDeal = (await as(mia, () => deals.getDealsByPipeline(tenant, pipeline))).find((d: any) => d.name === 'Sue Deal');
    await expect(as(raj, () => deals.updateDeal(ctx(raj), sueDeal.id, { owner_id: raj } as any))).rejects.toThrow();
    expect((await as(mia, () => deals.getDeal(tenant, sueDeal.id)))?.owner_id).toBe(sue);
    // Hiding a record from everyone is also an edit of one's own record.
    const hidden = await as(raj, () => leads.createLead(tenant, { name: 'Hand Hidden', phone: '9822200004' }, raj));
    expect((await as(raj, () => leads.updateLead(tenant, hidden.id, { visible_to_all: false }, raj)))?.visible_to_all).toBe(false);
  });

  it('does not let an Employee reach the history, lines, payments or related records of someone else’s records', async () => {
    const conversion = new LeadConversionService(db, { notify: vi.fn() } as any, new CustomFieldsService(db));
    const hers = await as(sue, () => leads.createLead(tenant, { name: 'Child Lead', phone: '9833300001' }, sue));
    await as(sue, () => leads.addNote(ctx(sue), hers.id, 'private note'));
    const herDeal = await as(sue, () => deals.createDeal(ctx(sue), { name: 'Child Deal', pipeline_id: pipeline }));
    const herQuote = await as(sue, () => invoices.createInvoice(tenant, { invoice_type: 'quote' } as any, sue));
    await as(sue, () => invoices.addLineItem(tenant, herQuote.id, { description: 'Secret item', quantity: 1, unit_price_in_paise: 100000, gst_rate: 18 } as any));
    const herContact = await as(sue, () => contacts.createContact(tenant, { first_name: 'Child', last_name: 'Contact' } as any, sue));
    const herCompany = await as(sue, () => companies.createCompany(tenant, { name: 'Child Co' } as any, sue));
    // Sue sees her own, so this is not just an empty fixture.
    expect((await as(sue, () => leads.getTimeline(tenant, hers.id))).activities.length).toBeGreaterThan(0);
    expect(await as(sue, () => invoices.getLineItems(tenant, herQuote.id))).toHaveLength(1);

    const gone = /not found/i;
    await expect(as(raj, () => leads.getTimeline(tenant, hers.id))).rejects.toThrow(gone);
    await expect(as(raj, () => leads.getObservers(tenant, hers.id))).rejects.toThrow(gone);
    await expect(as(raj, () => leads.setObservers(ctx(raj), hers.id, [raj]))).rejects.toThrow(gone);
    await expect(as(raj, () => leads.addNote(ctx(raj), hers.id, 'sneaky'))).rejects.toThrow(gone);
    await expect(as(raj, () => conversion.preview(tenant, hers.id, raj))).rejects.toThrow(gone);
    await expect(as(raj, () => conversion.convertLead(ctx(raj), hers.id, { skip_duplicate_check: true }))).rejects.toThrow(gone);
    await expect(as(raj, () => deals.getTimeline(tenant, herDeal.id))).rejects.toThrow(gone);
    await expect(as(raj, () => deals.addActivity(ctx(raj), herDeal.id, { type: 'note', body: 'sneaky' }))).rejects.toThrow(gone);
    expect(await as(raj, () => invoices.getLineItems(tenant, herQuote.id))).toEqual([]);
    expect(await as(raj, () => invoices.getInvoice(tenant, herQuote.id))).toBeNull();
    await expect(as(raj, () => invoices.addLineItem(tenant, herQuote.id, { description: 'x', quantity: 1, unit_price_in_paise: 1, gst_rate: 0 } as any))).rejects.toThrow(gone);
    expect(await as(raj, () => invoices.updateInvoiceStatus(tenant, herQuote.id, 'sent'))).toBeNull();
    expect(await as(raj, () => contacts.getRelated(tenant, herContact.id))).toBeNull();
    expect(await as(raj, () => companies.getRelated(tenant, herCompany.id))).toBeNull();
    // And his notes did not land on her lead.
    const notes = (await as(sue, () => leads.getTimeline(tenant, hers.id))).activities.filter((a: any) => a.activity_type === 'note');
    expect(notes.map((n: any) => n.body)).toEqual(['private note']);
  });

  it('refuses a merge the person may not finish, and a bulk hand-over of deals they cannot edit', async () => {
    const a = await as(raj, () => leads.createLead(tenant, { name: 'Merge Keep', phone: '9844400001' }, raj));
    const b = await as(raj, () => leads.createLead(tenant, { name: 'Merge Drop', phone: '9844400002' }, raj));
    // Raj's own leads, but his role cannot delete anything.
    const noDelete = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Keeper') RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'lead', 'read', 'own'), ($1, $2, 'lead', 'edit', 'own'), ($1, $2, 'lead', 'delete', 'none')`, [noDelete, tenant]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, noDelete, raj]);
    await expect(as(raj, () => leads.merge(ctx(raj), { keep_id: a.id, merge_ids: [b.id] }))).rejects.toThrow(/permission/);
    expect(await as(raj, () => leads.getLead(tenant, b.id))).not.toBeNull();
    await expect(as(raj, () => leads.deleteLead(tenant, b.id, raj))).rejects.toThrow(/permission/);
    await admin.query(`DELETE FROM crm_role_members WHERE tenant_id = $1 AND user_id = $2`, [tenant, raj]);
    await admin.query(`DELETE FROM crm_roles WHERE id = $1`, [noDelete]);
    // With the default role again he can merge his own two leads.
    expect((await as(raj, () => leads.merge(ctx(raj), { keep_id: a.id, merge_ids: [b.id] }))).merged).toBe(1);

    // Deals: bulk hand-over moves only the deals he owns.
    const mine = await as(raj, () => deals.createDeal(ctx(raj), { name: 'Bulk Mine', pipeline_id: pipeline }));
    const hers = await as(sue, () => deals.createDeal(ctx(sue), { name: 'Bulk Hers', pipeline_id: pipeline }));
    const res = await as(raj, () => deals.bulk(ctx(raj), { ids: [mine.id, hers.id], action: 'assign', owner_id: sue }));
    expect(res.updated).toBe(1);
    expect((await as(mia, () => deals.getDeal(tenant, mine.id)))?.owner_id).toBe(sue);
    expect((await as(mia, () => deals.getDeal(tenant, hers.id)))?.owner_id).toBe(sue);
    const pull = await as(raj, () => deals.bulk(ctx(raj), { ids: [hers.id], action: 'assign', owner_id: raj }));
    expect(pull.updated).toBe(0);
    expect((await as(mia, () => deals.getDeal(tenant, hers.id)))?.owner_id).toBe(sue);
  });
});
