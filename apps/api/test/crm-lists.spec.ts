import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CrmListsService } from '../src/crm-lists/crm-lists.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { isAdmin, requireAdmin } from '../src/common/admin.js';

/** Dropdown lists and stage colours (CRM-27): seeding, renames reaching records, swaps, limits and isolation. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Dropdown lists', () => {
  let admin: Pool;
  let db: DatabaseService;
  let lists: CrmListsService;
  let leads: LeadsService;
  let stages: LeadStagesService;
  let tenantA: string, tenantB: string, ann: string, bea: string;
  const stamp = Date.now();
  const A = () => ({ tenantId: tenantA, userId: ann });
  const items = async (list: string, t = tenantA) => (await lists.list(t)).lists[list].items as { id: string; name: string; is_system: boolean; in_use: number }[];
  const names = async (list: string, t = tenantA) => (await items(list, t)).map((i) => i.name);
  /** The list as the settings screen would send it back, with an edit applied. */
  const resend = async (list: string, edit: (rows: { id?: string; name: string }[]) => { id?: string; name: string }[]) =>
    lists.save(A(), list, { items: edit((await items(list)).map((i) => ({ id: i.id, name: i.name }))) });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('List A'), ('List B') RETURNING id`)).rows.map((r) => r.id);
    [ann, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`ann.l${stamp}@example.com`, `bea.l${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $4, 'owner')`, [ann, bea, tenantA, tenantB]);
    db = new DatabaseService();
    await db.onModuleInit();
    lists = new CrmListsService(db);
    stages = new LeadStagesService(db);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, stages);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [ann, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('gives every new company the default lists', async () => {
    const all = (await lists.list(tenantA)).lists;
    expect(Object.keys(all).sort()).toEqual(['call_result', 'company_size', 'company_type', 'contact_type', 'deal_type', 'industry', 'salutation', 'source']);
    expect(await names('salutation')).toEqual(['Mr.', 'Mrs.', 'Ms.', 'Dr.']);
    expect(await names('source')).toContain('IndiaMART');
    expect((await items('source')).every((i) => i.is_system)).toBe(true);
  });

  it('renames a value everywhere, old records included, and keeps one-company-only', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Old Walkin', phone: '9800001111', source: 'Walk-in' }, ann);
    const other = await admin.query(`INSERT INTO leads (tenant_id, name, source) VALUES ($1, 'Their Walkin', 'Walk-in') RETURNING id`, [tenantB]);
    const rule = (await admin.query(`INSERT INTO assignment_rules (tenant_id, name, rule_type, source_match, priority, is_active) VALUES ($1, 'Walk-ins', 'source', 'walk-in', 1, true) RETURNING id`, [tenantA])).rows[0].id;
    const view = (
      await admin.query(`INSERT INTO saved_views (tenant_id, user_id, entity, name, filters) VALUES ($1, $2, 'leads', 'Walk-in leads', '{"source":"Walk-in"}') RETURNING id`, [tenantA, ann])
    ).rows[0].id;

    const out = await resend('source', (rows) => rows.map((r) => (r.name === 'Walk-in' ? { ...r, name: 'Showroom visit' } : r)));
    expect(out.lists.source.items.map((i: any) => i.name)).toContain('Showroom visit');
    expect((await leads.getLead(tenantA, lead.id)).source).toBe('Showroom visit');
    expect((await admin.query(`SELECT source_match FROM assignment_rules WHERE id = $1`, [rule])).rows[0].source_match).toBe('Showroom visit');
    expect((await admin.query(`SELECT filters FROM saved_views WHERE id = $1`, [view])).rows[0].filters.source).toBe('Showroom visit');
    // Another company's records and lists are untouched.
    expect((await admin.query(`SELECT source FROM leads WHERE id = $1`, [other.rows[0].id])).rows[0].source).toBe('Walk-in');
    expect(await names('source', tenantB)).toContain('Walk-in');
  });

  it('lets two values swap names and still reach every record', async () => {
    const mk = (n: string, source: string) => leads.createLead(tenantA, { name: n, source }, ann);
    const a = await mk('Swap A', 'Referral');
    const b = await mk('Swap B', 'Trade fair');
    await resend('source', (rows) => rows.map((r) => (r.name === 'Referral' ? { ...r, name: 'Trade fair' } : r.name === 'Trade fair' ? { ...r, name: 'Referral' } : r)));
    expect((await leads.getLead(tenantA, a.id)).source).toBe('Trade fair');
    expect((await leads.getLead(tenantA, b.id)).source).toBe('Referral');
  });

  it('adds values, reorders them, and reports values records hold that the list lacks', async () => {
    await admin.query(`INSERT INTO leads (tenant_id, name, source) VALUES ($1, 'Odd one', 'Cold mail'), ($1, 'Odd two', 'cold mail')`, [tenantA]);
    const before = (await lists.list(tenantA)).lists.source;
    expect(before.unlisted).toEqual([{ name: expect.stringMatching(/cold mail/i), count: 2 }]);
    await resend('source', (rows) => [...rows, { name: 'Cold mail' }]);
    const after = (await lists.list(tenantA)).lists.source;
    expect(after.unlisted).toEqual([]);
    expect(after.items.at(-1)).toMatchObject({ name: 'Cold mail', in_use: 2, is_system: false });
    await resend('industry', (rows) => [...rows].reverse());
    expect((await names('industry'))[0]).toBe('Other');
  });

  it('keeps default sources but lets other lists lose values; refuses bad input', async () => {
    await expect(resend('source', (rows) => rows.filter((r) => r.name !== 'Website'))).rejects.toThrow(/default value/);
    await resend('deal_type', (rows) => rows.filter((r) => r.name !== 'Rent'));
    expect(await names('deal_type')).not.toContain('Rent');
    await expect(resend('deal_type', (rows) => [...rows, { name: 'sale' }])).rejects.toThrow(/twice/);
    await expect(resend('deal_type', (rows) => [...rows, { name: '  ' }])).rejects.toThrow(/needs a name/);
    await expect(resend('deal_type', (rows) => [...rows, { name: 'x'.repeat(51) }])).rejects.toThrow(/under 50/);
    await expect(lists.save(A(), 'nope', { items: [] })).rejects.toThrow(/Unknown list/);
    await expect(resend('deal_type', (rows) => [...rows, { id: '00000000-0000-0000-0000-000000000000', name: 'Ghost' }])).rejects.toThrow(/no longer exists/);
    await expect(lists.save(A(), 'deal_type', { items: Array.from({ length: 101 }, (_, i) => ({ name: `V${i}` })) })).rejects.toThrow(/at most 100/);
  });

  it('cannot see or change another company’s lists', async () => {
    const theirs = (await items('deal_type', tenantB))[0];
    await expect(lists.save(A(), 'deal_type', { items: [{ id: theirs.id, name: 'Hijacked' }] })).rejects.toThrow(/no longer exists/);
    expect((await items('deal_type', tenantB))[0].name).toBe(theirs.name);
    await expect(
      db.query(`INSERT INTO crm_lists (tenant_id, list, name, position) VALUES ($1, 'deal_type', 'Sneaky', 9)`, [tenantA], { tenantId: tenantB })
    ).rejects.toThrow(/row-level security/);
  });

  it('remembers the name a default value came with through a rename, and going back reaches every record again', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Restore me', source: 'Advertising' }, ann);
    const find = async (list: string, name: string) => ((await items(list)) as any[]).find((i) => i.name === name);
    await resend('source', (rows) => rows.map((r) => (r.name === 'Advertising' ? { ...r, name: 'Hoardings' } : r)));
    expect((await leads.getLead(tenantA, lead.id)).source).toBe('Hoardings');
    const renamed = await find('source', 'Hoardings');
    expect(renamed.default_name).toBe('Advertising');
    // What the button does: the old name in the same row, then the ordinary save.
    await resend('source', (rows) => rows.map((r) => (r.id === renamed.id ? { ...r, name: renamed.default_name } : r)));
    expect((await leads.getLead(tenantA, lead.id)).source).toBe('Advertising');
    await resend('deal_type', (rows) => [...rows, { name: 'Hire purchase' }]);
    expect((await find('deal_type', 'Hire purchase')).default_name).toBeNull();
    expect((await find('salutation', 'Dr.')).default_name).toBe('Dr.');
  });

  it('remembers the names of default pipeline stages, in new and copied pipelines too', async () => {
    const deals = new DealsService(db, {} as any);
    await admin.query(`UPDATE tenants SET plan = 'standard' WHERE id = $1`, [tenantA]);
    const p = await deals.createPipeline(A(), { name: 'Exports' });
    expect(p.stages.map((s: any) => s.default_name)).toEqual(['New', 'Qualified', 'Proposal sent', 'Negotiation']);
    const saved = await deals.saveStages(A(), p.id, { stages: [{ ...p.stages[0], name: 'Enquiry' }, ...p.stages.slice(1), { name: 'Shipping' }] });
    expect(saved.stages[0]).toMatchObject({ name: 'Enquiry', default_name: 'New' });
    expect(saved.stages[4]).toMatchObject({ name: 'Shipping', default_name: null });
    const copy = await deals.copyPipeline(A(), p.id, {});
    expect(copy.stages.map((s: any) => s.default_name)).toEqual(['New', 'Qualified', 'Proposal sent', 'Negotiation', null]);
  });

  it('the stage names the settings pages offer to restore are the ones companies start with', async () => {
    const lead = (await admin.query(`SELECT code, name FROM lead_stages WHERE tenant_id = $1`, [tenantB])).rows;
    expect(Object.fromEntries(lead.map((s) => [s.code, s.name]))).toEqual({ new: 'New', contacted: 'Contacted', qualified: 'Qualified', unqualified: 'Not a fit', converted: 'Converted' });
    const docs = (await admin.query(`SELECT kind, code, name FROM document_stages WHERE tenant_id = $1`, [tenantB])).rows;
    const of = (kind: string) => Object.fromEntries(docs.filter((d) => d.kind === kind).map((d) => [d.code, d.name]));
    expect(of('quote')).toEqual({ draft: 'Draft', sent: 'Sent', viewed: 'Viewed', accepted: 'Accepted', rejected: 'Rejected' });
    expect(of('invoice')).toEqual({ draft: 'Draft', sent: 'Sent', viewed: 'Viewed', paid: 'Paid', overdue: 'Overdue', cancelled: 'Cancelled' });
  });

  it('lets only the owner or an admin through the settings check', async () => {
    const member = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`mem.l${stamp}@example.com`])).rows[0].id;
    try {
      await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'member')`, [member, tenantA]);
      expect(await isAdmin(db, tenantA, ann)).toBe(true);
      expect(await isAdmin(db, tenantA, member)).toBe(false);
      // Being the owner of another company gives no say here.
      expect(await isAdmin(db, tenantA, bea)).toBe(false);
      await expect(requireAdmin(db, { tenantId: tenantA, userId: member }, 'change the lists')).rejects.toThrow(/Only the owner or an admin can change the lists/);
      await expect(requireAdmin(db, { tenantId: tenantA, userId: ann }, 'change the lists')).resolves.toBeUndefined();
    } finally {
      await admin.query(`DELETE FROM users WHERE id = $1`, [member]);
    }
  });

  it('gives stages a palette colour, rejects others, and keeps it through a rename', async () => {
    const cur = (await stages.list(tenantA)).stages as any[];
    const body = (patch: Record<string, unknown>) => ({
      stages: cur.map((s) => ({ code: s.code, name: s.name, semantic: s.semantic, required_fields: s.required_fields, ...(s.code === 'contacted' ? patch : {}) })),
    });
    const out = await stages.save(A(), body({ color: 'amber' }));
    expect(out.stages.find((s: any) => s.code === 'contacted').color).toBe('amber');
    expect(out.stages.find((s: any) => s.code === 'new').color).toBeNull();
    await expect(stages.save(A(), body({ color: 'hotpink' }))).rejects.toThrow(/palette/);
    const renamed = await stages.save(A(), body({ color: 'amber', name: 'Reached out' }));
    expect(renamed.stages.find((s: any) => s.code === 'contacted')).toMatchObject({ name: 'Reached out', color: 'amber' });
    const cleared = await stages.save(A(), body({ color: null, name: 'Reached out' }));
    expect(cleared.stages.find((s: any) => s.code === 'contacted').color).toBeNull();
  });
});
