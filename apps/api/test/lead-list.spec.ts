import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';

/**
 * Server-side lead list (CRM-03), timeline (CRM-20), to-do counters (CRM-21), merge (CRM-22)
 * and history moving to the deal (CRM-05). Runs as crm_app so RLS applies.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Lead list, timeline and merge', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService;
  let conversion: LeadConversionService;
  let tenantA: string, tenantB: string, ann: string, ajay: string, bea: string;
  const stamp = Date.now();
  const A = () => ({ tenantId: tenantA, userId: ann });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('List A'), ('List B') RETURNING id`)).rows.map((r) => r.id);
    [ann, ajay, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, [
        `ann.l${stamp}@example.com`, `ajay.l${stamp}@example.com`, `bea.l${stamp}@example.com`,
      ])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, ajay, bea, tenantA, tenantB]);
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenantA])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [pipeline]);

    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = { notify: vi.fn() } as any;
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, notifications, new LeadStagesService(db));
    conversion = new LeadConversionService(db, notifications);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, ajay, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('filters, sorts and pages on the server, past 1,000 leads', async () => {
    await admin.query(
      `INSERT INTO leads (tenant_id, name, status, source, owner_id, phone, phone_normalized, created_at)
       SELECT $1, 'Bulk ' || lpad(g::text, 4, '0'), CASE WHEN g % 4 = 0 THEN 'qualified' ELSE 'new' END,
              CASE WHEN g % 2 = 0 THEN 'Website' ELSE 'IndiaMART' END,
              CASE WHEN g % 5 = 0 THEN $2::uuid END, '98' || lpad(g::text, 8, '0'), '98' || lpad(g::text, 8, '0'),
              now() - (g || ' minutes')::interval
       FROM generate_series(1, 1200) g`,
      [tenantA, ann]
    );
    // What an import does after a big load: refresh the statistics, so the planner knows the table is large.
    await admin.query(`SELECT crm_analyze_people()`);
    const page = await leads.list(A(), {}, { take: 25, skip: 0 });
    expect(page.total).toBe(1200);
    expect(page.leads).toHaveLength(25);
    expect(page.tabs.all).toBe(1200);
    expect(page.tabs.in_work).toBe(1200);
    expect(page.tabs.closed).toBe(0);
    expect(page.tabs.my).toBe(240);
    expect(page.tabs.unassigned).toBe(960);
    // Newest first by default; a later page continues without repeating.
    const next = await leads.list(A(), {}, { take: 25, skip: 25 });
    expect(new Set([...page.leads, ...next.leads].map((l) => l.id)).size).toBe(50);

    const web = await leads.list(A(), { source: 'Website', status: 'qualified', sort: 'name', dir: 'asc' }, { take: 10 });
    expect(web.total).toBe(300);
    expect(web.leads[0].name).toBe('Bulk 0004');
    // Tab counts ignore the tab but keep the other filters.
    expect(web.tabs.all).toBe(300);
    expect(web.sources.sort()).toEqual(['IndiaMART', 'Website']);

    const found = await leads.list(A(), { search: '98000000' }, {});
    expect(found.total).toBeGreaterThan(0);
    // Wildcards in the search are text, not patterns.
    expect((await leads.list(A(), { search: '%' }, {})).total).toBe(0);
    await expect(leads.list(A(), { sort: 'password_hash' }, {})).rejects.toThrow(/sort must be/);
    await expect(leads.list(A(), { tab: 'x' }, {})).rejects.toThrow(/tab must be/);
    await expect(leads.list(A(), { owner: "1' OR '1'='1" }, {})).rejects.toThrow(/owner must be/);
  });

  it('bulk-assigns every matching lead by filter in under 10 seconds and logs each', async () => {
    const t0 = Date.now();
    const r = await leads.bulk(tenantA, { filter: { source: 'Website', status: 'new', owner: 'none' }, action: 'assign', owner_id: ajay }, ann);
    expect(Date.now() - t0).toBeLessThan(10000);
    expect(r.updated).toBe(240);
    const logged = (await admin.query(`SELECT count(*)::int AS n FROM lead_activities WHERE tenant_id = $1 AND activity_type = 'owner_change' AND new_value = $2`, [tenantA, ajay])).rows[0].n;
    expect(logged).toBe(240);
    // A filter that matches nothing is refused, not "everything".
    await expect(leads.bulk(tenantA, { filter: { search: 'zzzz-no-match' }, action: 'delete' }, ann)).rejects.toThrow(/at least one/);
  });

  it('counts overdue, pending and idle leads from their open to-dos, for the person asking', async () => {
    const [l1, l2, l3] = (
      await admin.query(
        `INSERT INTO leads (tenant_id, name, status, owner_id) VALUES ($1, 'Todo overdue', 'contacted', $2), ($1, 'Todo later', 'contacted', $2), ($1, 'Todo done', 'contacted', $2) RETURNING id`,
        [tenantA, ann]
      )
    ).rows.map((r) => r.id);
    await admin.query(
      `INSERT INTO tasks (tenant_id, number, title, responsible_id, created_by, deadline, related_type, related_id, status)
       VALUES ($1, 900001, 'Call back', $2, $2, now() - interval '2 days', 'lead', $3, 'new'),
              ($1, 900002, 'Send quote', $2, $2, now() + interval '3 days', 'lead', $4, 'new'),
              ($1, 900003, 'Old call', $2, $2, now() - interval '5 days', 'lead', $5, 'done')`,
      [tenantA, ann, l1, l2, l3]
    );
    const overdue = await leads.list(A(), { counter: 'overdue' }, {});
    expect(overdue.leads.map((l) => l.id)).toEqual([l1]);
    expect(overdue.leads[0]).toMatchObject({ open_tasks: 1, overdue_tasks: 1 });
    // "pending" is a to-do for later (CRM-21's "planned"); that old id still works.
    const pending = await leads.list(A(), { counter: 'pending' }, {});
    expect(pending.leads.map((l) => l.id)).toEqual([l2]);
    expect((await leads.list(A(), { counter: 'planned' }, {})).leads.map((l) => l.id)).toEqual([l2]);
    // A done to-do does not make a lead "planned" or "overdue"; it counts as having none.
    const idle = await leads.list(A(), { counter: 'idle', status: 'contacted' }, {});
    expect(idle.leads.map((l) => l.id)).toEqual([l3]);
    // The chips count the asker's own leads (CRM-32): these are Ann's.
    expect(overdue.counters).toMatchObject({ overdue: 1, pending: 1 });
  });

  it('writes the timeline, merges duplicates and moves history to the deal', async () => {
    const keep = await leads.createLead(tenantA, { name: 'Merge Keep', phone: '9811100001', source: 'Website' }, ann);
    const dupe = await leads.createLead(tenantA, { name: 'Merge Dupe', phone: '9811100001', email: 'dupe@example.in', company_name: 'Dupe Traders', notes: 'Wants 50 units' }, ann);
    expect(keep.duplicates ?? []).toHaveLength(0);
    expect(dupe.duplicates).toHaveLength(1);

    await leads.updateLead(tenantA, keep.id, { status: 'contacted' }, ann);
    await leads.updateLead(tenantA, keep.id, { city: 'Pune', notes: 'Asked for a call' }, ann);
    await leads.addNote(A(), keep.id, 'Spoke on the phone');
    await expect(leads.addNote(A(), keep.id, '   ')).rejects.toThrow(/Write the note/);

    const t1 = await leads.getTimeline(tenantA, keep.id);
    const types = t1.activities.map((a) => a.activity_type);
    expect(types).toEqual(expect.arrayContaining(['created', 'status_change', 'updated', 'note']));
    expect(t1.activities.find((a) => a.activity_type === 'status_change')).toMatchObject({ old_value: 'new', new_value: 'contacted' });
    // The edit line names the fields, never their values.
    expect(t1.activities.find((a) => a.activity_type === 'updated')?.body).toBe('Changed city, notes');

    const merged = await leads.merge(A(), { keep_id: keep.id, merge_ids: [dupe.id] });
    expect(merged.merged).toBe(1);
    expect(merged.filled).toEqual(expect.arrayContaining(['emails', 'company_name']));
    const after = (await leads.getLead(tenantA, keep.id))!;
    expect(after).toMatchObject({ email: 'dupe@example.in', company_name: 'Dupe Traders', status: 'contacted' });
    expect(after.notes).toContain('Wants 50 units');
    expect(await leads.getLead(tenantA, dupe.id)).toBeNull();
    const t2 = await leads.getTimeline(tenantA, keep.id);
    expect(t2.activities.filter((a) => a.activity_type === 'created')).toHaveLength(2);
    expect(t2.activities[0].activity_type).toBe('merged');
    await expect(leads.merge(A(), { keep_id: keep.id, merge_ids: [keep.id] })).rejects.toThrow(/at least one/);

    const out = await conversion.convertLead(A(), keep.id, { create_deal: true });
    const dealId = out.deal!.id as string;
    const copied = (await admin.query(`SELECT body FROM deal_activities WHERE deal_id = $1 AND body LIKE 'Lead history:%'`, [dealId])).rows.map((r) => r.body as string);
    expect(copied.some((b) => b.includes('status changed from New to Contacted'))).toBe(true);
    expect(copied.some((b) => b.includes('note: Spoke on the phone'))).toBe(true);
    const t3 = await leads.getTimeline(tenantA, keep.id);
    expect(t3.activities[0].activity_type).toBe('converted');
    expect(t3.converted_deal_id).toBe(dealId);
    // Converted leads cannot be merged.
    const other = await leads.createLead(tenantA, { name: 'Merge Other' }, ann);
    await expect(leads.merge(A(), { keep_id: keep.id, merge_ids: [other.id] })).rejects.toThrow(/converted/);
  });

  it('shows nothing of one company to another', async () => {
    const mine = await leads.createLead(tenantA, { name: 'Private lead' }, ann);
    const theirs = { tenantId: tenantB, userId: bea };
    expect((await leads.list(theirs, {}, {})).total).toBe(0);
    await expect(leads.getTimeline(tenantB, mine.id)).rejects.toThrow(/not found/i);
    await expect(leads.addNote(theirs, mine.id, 'hello')).rejects.toThrow(/not found/i);
    await expect(leads.merge(theirs, { keep_id: mine.id, merge_ids: [mine.id, 'x'] })).rejects.toThrow();
    expect((await leads.bulk(tenantB, { ids: [mine.id], action: 'delete' }, bea)).updated).toBe(0);
    // Forging a timeline row for another company is refused by RLS.
    await expect(
      db.query(`INSERT INTO lead_activities (tenant_id, lead_id, activity_type) VALUES ($1, $2, 'note')`, [tenantA, mine.id], { tenantId: tenantB })
    ).rejects.toThrow(/row-level security/);
  });
});
