import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';

/** Configurable lead stages (CRM-24): seeding, editing, required fields, lost reasons and isolation. Runs as crm_app so RLS applies. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Lead stages', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService;
  let stages: LeadStagesService;
  let tenantA: string, tenantB: string, ann: string, bea: string;
  const stamp = Date.now();
  const A = () => ({ tenantId: tenantA, userId: ann });
  const codes = async (t = tenantA) => (await stages.list(t)).stages.map((s: any) => s.code);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Stage A'), ('Stage B') RETURNING id`)).rows.map((r) => r.id);
    [ann, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x') RETURNING id`, [`ann.s${stamp}@example.com`, `bea.s${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $4, 'owner')`, [ann, bea, tenantA, tenantB]);
    db = new DatabaseService();
    await db.onModuleInit();
    stages = new LeadStagesService(db);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, stages);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [ann, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('gives every new company the default stages', async () => {
    expect(await codes()).toEqual(['new', 'contacted', 'qualified', 'unqualified', 'converted']);
    const s = (await stages.list(tenantA)).stages;
    expect(s.find((x: any) => x.code === 'unqualified')).toMatchObject({ semantic: 'lost', name: 'Not a fit' });
    expect(s.find((x: any) => x.code === 'converted')).toMatchObject({ semantic: 'won', is_system: true });
  });

  it('adds, renames, reorders and swaps names in one save', async () => {
    const cur = (await stages.list(tenantA)).stages as any[];
    const by = (c: string) => cur.find((s) => s.code === c);
    const out = await stages.save(A(), {
      stages: [
        { code: 'new', name: 'Enquiry' },
        { code: 'qualified', name: 'Contacted', semantic: 'open' }, // swaps names with the old "Contacted"
        { code: 'contacted', name: 'Qualified', semantic: 'open', required_fields: ['phone'] },
        { name: 'Site visit', semantic: 'open', required_fields: ['expected_value', 'city'] },
        { code: 'unqualified', name: 'Lost', semantic: 'lost' },
        { code: 'converted', name: 'Won' },
      ],
    });
    expect(out.stages.map((s: any) => s.name)).toEqual(['Enquiry', 'Contacted', 'Qualified', 'Site visit', 'Lost', 'Won']);
    expect(out.stages.find((s: any) => s.name === 'Site visit').code).toMatch(/^s_/);
    expect(by('contacted').name).toBe('Contacted'); // before the save
    expect(out.stages.find((s: any) => s.code === 'contacted').name).toBe('Qualified');
  });

  it('refuses bad stage lists', async () => {
    const base = (await stages.list(tenantA)).stages.map((s: any) => ({ code: s.code, name: s.name, semantic: s.semantic, required_fields: s.required_fields }));
    const rev = [...base];
    await expect(stages.save(A(), { stages: [base[1], base[0], ...base.slice(2)] })).rejects.toThrow(/first stage/);
    await expect(stages.save(A(), { stages: base.slice(1) })).rejects.toThrow(/first stage|cannot be removed/);
    // Dropping a fixed stage is refused.
    await expect(stages.save(A(), { stages: base.filter((s: any) => s.code !== 'converted') })).rejects.toThrow(/last stage/);
    await expect(stages.save(A(), { stages: [...rev.slice(0, 1), { ...rev[1], name: 'new' }, { ...rev[2], name: 'NEW' }, ...rev.slice(3)] })).rejects.toThrow(/called/);
    await expect(stages.save(A(), { stages: [rev[0], { ...rev[1], semantic: 'won' }, ...rev.slice(2)] })).rejects.toThrow(/in work/);
    await expect(stages.save(A(), { stages: [rev[0], { ...rev[1], required_fields: ['password_hash'] }, ...rev.slice(2)] })).rejects.toThrow(/not allowed/);
    await expect(stages.save(A(), { stages: [rev[0], { code: 'zzz', name: 'x', semantic: 'open' }, ...rev.slice(1)] })).rejects.toThrow(/no longer exists/);
    await expect(stages.save(A(), { stages: Array.from({ length: 21 }, (_, i) => ({ name: `S${i}`, semantic: 'open' })) })).rejects.toThrow(/at most 20/);
    // "Converted" asks for its own details.
    await expect(stages.save(A(), { stages: [...rev.slice(0, -1), { ...rev[rev.length - 1], required_fields: ['phone'] }] })).rejects.toThrow(/cannot require/);
  });

  it('checks required fields and the lost reason when a lead moves', async () => {
    const lead = await leads.createLead(tenantA, { name: 'Stage Lead' }, ann);
    expect(lead.status).toBe('new');
    // "Qualified" (code contacted) needs a phone; "Site visit" needs a value and city.
    await expect(leads.updateLead(tenantA, lead.id, { status: 'contacted' }, ann)).rejects.toThrow(/phone number before moving the lead to “Qualified”/);
    // One save can fill the field and move.
    const moved = await leads.updateLead(tenantA, lead.id, { status: 'contacted', phone: '9811122233' }, ann);
    expect(moved?.status).toBe('contacted');
    const site = (await stages.list(tenantA)).stages.find((s: any) => s.name === 'Site visit').code;
    await expect(leads.updateLead(tenantA, lead.id, { status: site }, ann)).rejects.toThrow(/expected value and city/);
    await expect(leads.updateLead(tenantA, lead.id, { status: 'converted' }, ann)).rejects.toThrow(/Convert/);
    await expect(leads.updateLead(tenantA, lead.id, { status: 'nope' }, ann)).rejects.toThrow(/does not exist/);

    // Lost needs a reason, which is kept, shown on the timeline, and cleared when the lead is reopened.
    await expect(leads.updateLead(tenantA, lead.id, { status: 'unqualified' }, ann)).rejects.toThrow(/why the lead is lost/);
    const lost = await leads.updateLead(tenantA, lead.id, { status: 'unqualified', lost_reason: 'Budget too small' }, ann);
    expect(lost).toMatchObject({ status: 'unqualified', lost_reason: 'Budget too small' });
    const tl = await leads.getTimeline(tenantA, lead.id);
    expect(tl.activities[0]).toMatchObject({ activity_type: 'status_change', old_stage: 'Qualified', new_stage: 'Lost', body: 'Reason: Budget too small' });
    const reopened = await leads.updateLead(tenantA, lead.id, { status: 'new' }, ann);
    expect(reopened).toMatchObject({ status: 'new', lost_reason: null });
  });

  it('moves many leads, skipping and naming those missing a required field', async () => {
    const [ok, bad] = (
      await admin.query(
        `INSERT INTO leads (tenant_id, name, status, phone) VALUES ($1, 'Has phone', 'new', '9822200001'), ($1, 'No phone', 'new', NULL) RETURNING id`,
        [tenantA]
      )
    ).rows.map((r) => r.id);
    const r = await leads.bulk(tenantA, { ids: [ok, bad], action: 'status', status: 'contacted' }, ann);
    expect(r).toMatchObject({ updated: 1 });
    expect((r as any).skipped).toEqual([expect.objectContaining({ id: bad, name: 'No phone', reason: expect.stringMatching(/phone number/) })]);
    // Moving many to a lost stage needs one reason for all of them.
    await expect(leads.bulk(tenantA, { ids: [bad], action: 'status', status: 'unqualified' }, ann)).rejects.toThrow(/why these leads are lost/);
    const closed = await leads.bulk(tenantA, { ids: [bad], action: 'status', status: 'unqualified', lost_reason: 'Wrong number' }, ann);
    expect(closed).toMatchObject({ updated: 1, skipped: [] });
    expect((await admin.query(`SELECT lost_reason FROM leads WHERE id = $1`, [bad])).rows[0].lost_reason).toBe('Wrong number');
  });

  it('keeps leads in a stage that is removed only after choosing where they go', async () => {
    const cur = (await stages.list(tenantA)).stages as any[];
    const site = cur.find((s) => s.name === 'Site visit');
    await admin.query(`INSERT INTO leads (tenant_id, name, status) VALUES ($1, 'In site visit', $2)`, [tenantA, site.code]).catch(() => undefined);
    const list = cur.filter((s) => s.code !== site.code).map((s) => ({ code: s.code, name: s.name, semantic: s.semantic, required_fields: s.required_fields }));
    await expect(stages.save(A(), { stages: list })).rejects.toThrow(/Choose a stage/);
    const out = await stages.save(A(), { stages: list, move_to: { [site.code]: 'new' } });
    expect(out.stages.find((s: any) => s.code === 'new').lead_count).toBeGreaterThanOrEqual(1);
    const moved = (await admin.query(`SELECT status FROM leads WHERE name = 'In site visit'`)).rows[0];
    expect(moved.status).toBe('new');
    const log = (await admin.query(`SELECT body FROM lead_activities a JOIN leads l ON l.id = a.lead_id WHERE l.name = 'In site visit' AND a.activity_type = 'status_change'`)).rows[0];
    expect(log.body).toBe('Stage was removed');
    // The database itself refuses a stage code the company does not have.
    await expect(admin.query(`INSERT INTO leads (tenant_id, name, status) VALUES ($1, 'Ghost', 'nope')`, [tenantA])).rejects.toThrow(/leads_stage_fk/);
  });

  it('keeps one company’s stages away from another', async () => {
    expect(await codes(tenantB)).toEqual(['new', 'contacted', 'qualified', 'unqualified', 'converted']);
    expect((await stages.list(tenantB)).stages.find((s: any) => s.code === 'new').name).toBe('New');
    // Another company cannot read or change ours; its stage list is its own.
    expect((await stages.list(tenantA)).stages.find((s: any) => s.code === 'new').name).toBe('Enquiry');
    await expect(
      db.query(`UPDATE lead_stages SET name = 'Hacked' WHERE code = 'new'`, [], { tenantId: tenantB }).then((r) => (r.rowCount === 1 ? 'only-own' : 'none'))
    ).resolves.toBe('only-own');
    expect((await stages.list(tenantA)).stages.find((s: any) => s.code === 'new').name).toBe('Enquiry');
    await expect(
      db.query(`INSERT INTO lead_stages (tenant_id, code, name, position, semantic) VALUES ($1, 'x', 'X', 9, 'open')`, [tenantA], { tenantId: tenantB })
    ).rejects.toThrow(/row-level security/);
  });
});
