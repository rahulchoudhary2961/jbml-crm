import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { SavedViewsService } from '../src/views/saved-views.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { TasksService } from '../src/tasks/tasks.service.js';
import { PeopleService } from '../src/tasks/people.service.js';
import { RecordTasksService } from '../src/tasks/record-tasks.service.js';

/**
 * CRM-03 (saved views per person, bulk actions on 500 records in under 10 seconds) and
 * CRM-06 (stage required fields, also on convert). Runs as crm_app so RLS applies.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Saved views and bulk actions', () => {
  let admin: Pool;
  let db: DatabaseService;
  let views: SavedViewsService;
  let deals: DealsService;
  let leads: LeadsService;
  let conversion: LeadConversionService;
  let contacts: ContactsService;
  let recordTasks: RecordTasksService;
  let tenantA: string, tenantB: string, ann: string, ajay: string, bea: string;
  let pipeline: string, stageNew: string, stageProposal: string, otherPipelineStage: string;
  const stamp = Date.now();
  const A = () => ({ tenantId: tenantA, userId: ann });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Views A'), ('Views B') RETURNING id`)).rows.map((r) => r.id);
    [ann, ajay, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, [
        `ann.${stamp}@example.com`, `ajay.${stamp}@example.com`, `bea.${stamp}@example.com`,
      ])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, ajay, bea, tenantA, tenantB]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenantA])).rows[0].id;
    [stageNew, stageProposal] = (
      await admin.query(
        `INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields)
         VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Proposal', 2, 50, '["value","expected_close_date"]') RETURNING id`,
        [pipeline]
      )
    ).rows.map((r) => r.id);
    const other = (await admin.query(`INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'Other') RETURNING id`, [tenantA])).rows[0].id;
    otherPipelineStage = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'Start', 1) RETURNING id`, [other])).rows[0].id;

    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = { notify: vi.fn() } as any;
    views = new SavedViewsService(db);
    deals = new DealsService(db, notifications);
    leads = new LeadsService(db, { assignLead: vi.fn(), assignUnowned: vi.fn() } as any, notifications, new LeadStagesService(db));
    conversion = new LeadConversionService(db, notifications);
    contacts = new ContactsService(db);
    recordTasks = new RecordTasksService(db, new TasksService(db, new PeopleService(db), notifications));
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, ajay, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('keeps each person’s views to themselves', async () => {
    const v = await views.create(A(), {
      entity: 'leads', name: 'Hot Mumbai', layout: 'board', is_default: true,
      filters: { status: 'qualified', search: 'mumbai', evil: 'x', owner: 42 as unknown as string },
      columns: ['phone', 'status', 'password_hash'],
    }).catch((e) => e);
    // A number in a filter is rejected outright.
    expect(v.getStatus?.()).toBe(400);

    const ok = await views.create(A(), {
      entity: 'leads', name: 'Hot Mumbai', layout: 'board', is_default: true,
      filters: { status: 'qualified', search: 'mumbai', evil: 'x' }, columns: ['phone', 'status', 'password_hash'],
    });
    expect(ok.filters).toEqual({ status: 'qualified', search: 'mumbai' });
    expect(ok.columns).toEqual(['phone', 'status']);
    expect(ok.layout).toBe('board');

    // Same name twice is a clear conflict, not a 500.
    await expect(views.create(A(), { entity: 'leads', name: 'Hot Mumbai' })).rejects.toThrow(/already have/);

    // Only one default per list.
    const second = await views.create(A(), { entity: 'leads', name: 'Mine', is_default: true });
    const mine = await views.list(A(), 'leads');
    expect(mine.filter((x) => x.is_default).map((x) => x.id)).toEqual([second.id]);

    // A colleague in the same company and another company see nothing, and cannot change or delete it.
    expect(await views.list({ tenantId: tenantA, userId: ajay }, 'leads')).toHaveLength(0);
    expect(await views.list({ tenantId: tenantB, userId: bea }, 'leads')).toHaveLength(0);
    await expect(views.update({ tenantId: tenantA, userId: ajay }, ok.id, { name: 'Taken' })).rejects.toThrow(/not found/i);
    await expect(views.remove({ tenantId: tenantB, userId: bea }, ok.id)).rejects.toThrow(/not found/i);
    // Forging the owner on insert is refused by RLS.
    await expect(
      db.query(`INSERT INTO saved_views (tenant_id, user_id, entity, name) VALUES ($1, $2, 'leads', 'Forged')`, [tenantA, ann], { tenantId: tenantA, userId: ajay })
    ).rejects.toThrow(/row-level security/);

    await views.remove(A(), ok.id);
    expect((await views.list(A(), 'leads')).map((x) => x.name)).toEqual(['Mine']);
  });

  it('bulk-assigns 500 deals in under 10 seconds and logs each one', async () => {
    await admin.query(
      `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, value, status)
       SELECT $1, $2, $3, 'Bulk ' || g, 100000, 'open' FROM generate_series(1, 500) g`,
      [tenantA, pipeline, stageNew]
    );
    const ids = (await admin.query(`SELECT id FROM deals WHERE tenant_id = $1 AND name LIKE 'Bulk %'`, [tenantA])).rows.map((r) => r.id);
    const t0 = Date.now();
    const r = await deals.bulk(A(), { ids, action: 'assign', owner_id: ajay });
    expect(Date.now() - t0).toBeLessThan(10000);
    expect(r.updated).toBe(500);
    const logged = (await admin.query(`SELECT count(*)::int AS n FROM deal_activities WHERE tenant_id = $1 AND activity_type = 'owner_change' AND new_value = $2`, [tenantA, ajay])).rows[0].n;
    expect(logged).toBe(500);
  });

  it('moves only deals that meet the stage’s required fields, and names the rest', async () => {
    const [full, empty] = (
      await admin.query(
        `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, value, expected_close_date, status)
         VALUES ($1, $2, $3, 'Ready', 500000, '2027-01-31', 'open'), ($1, $2, $3, 'Missing date', 0, NULL, 'open') RETURNING id`,
        [tenantA, pipeline, stageNew]
      )
    ).rows.map((x) => x.id);
    const r = await deals.bulk(A(), { ids: [full, empty], action: 'stage', stage_id: stageProposal });
    expect(r.updated).toBe(1);
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0]).toMatchObject({ id: empty, name: 'Missing date' });
    expect(r.skipped[0].reason).toMatch(/deal value and expected close date/);
    const moved = (await admin.query(`SELECT stage_id, win_probability FROM deals WHERE id = $1`, [full])).rows[0];
    expect(moved).toEqual({ stage_id: stageProposal, win_probability: 50 });

    // A stage from another pipeline moves nothing.
    const wrong = await deals.bulk(A(), { ids: [full], action: 'stage', stage_id: otherPipelineStage });
    expect(wrong.updated).toBe(0);
    expect(wrong.skipped[0].reason).toMatch(/another pipeline/);

    // Lost with a reason, then reopened: probability follows.
    await deals.bulk(A(), { ids: [full], action: 'status', status: 'lost', lost_reason: 'Price' });
    expect((await admin.query(`SELECT status, lost_reason, win_probability FROM deals WHERE id = $1`, [full])).rows[0]).toEqual({ status: 'lost', lost_reason: 'Price', win_probability: 0 });
    await deals.bulk(A(), { ids: [full], action: 'status', status: 'open' });
    expect((await admin.query(`SELECT status, lost_reason, win_probability FROM deals WHERE id = $1`, [full])).rows[0]).toEqual({ status: 'open', lost_reason: null, win_probability: 50 });
  });

  it('bulk-updates 500 leads in under 10 seconds', async () => {
    await admin.query(`INSERT INTO leads (tenant_id, name) SELECT $1, 'Lead ' || g FROM generate_series(1, 500) g`, [tenantA]);
    const ids = (await admin.query(`SELECT id FROM leads WHERE tenant_id = $1`, [tenantA])).rows.map((r) => r.id);
    const t0 = Date.now();
    const r = await leads.bulk(tenantA, { ids, action: 'assign', owner_id: ajay }, ann);
    expect(Date.now() - t0).toBeLessThan(10000);
    expect(r.updated).toBe(500);
  });

  it('makes records visible to everyone or not, only those the person may change, and never another company’s', async () => {
    // Ajay may read and edit what is "shared": his own, and anything visible to everyone.
    const role = (await admin.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Sharer') RETURNING id`, [tenantA])).rows[0].id;
    await admin.query(
      `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level)
       SELECT $1, $2, e, a, 'shared' FROM unnest(ARRAY['lead', 'contact']) e, unnest(ARRAY['read', 'edit']) a`,
      [role, tenantA]
    );
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenantA, role, ajay]);
    const lead = (await admin.query(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'Seen by all', $2) RETURNING id`, [tenantA, ann])).rows[0].id;
    const contact = (await admin.query(`INSERT INTO contacts (tenant_id, first_name, owner_id) VALUES ($1, 'Shared person', $2) RETURNING id`, [tenantA, ann])).rows[0].id;
    const visible = async (table: 'leads' | 'contacts', id: string) => (await admin.query(`SELECT visible_to_all FROM ${table} WHERE id = $1`, [id])).rows[0].visible_to_all;
    const asAjay = { tenantId: tenantA, userId: ajay };

    // Another company changes nothing.
    expect((await leads.bulk(tenantB, { ids: [lead], action: 'visibility', visible_to_all: false }, bea)).updated).toBe(0);
    expect((await contacts.bulk({ tenantId: tenantB, userId: bea }, { ids: [contact], action: 'visibility', visible_to_all: false })).updated).toBe(0);
    expect(await visible('leads', lead)).toBe(true);
    expect(await visible('contacts', contact)).toBe(true);
    await expect(leads.bulk(tenantA, { ids: [lead], action: 'visibility' }, ann)).rejects.toThrow(/yes or no/);

    // Hiding takes them out of Ajay's own reach, which is allowed; after that he cannot bring them back.
    expect((await leads.bulk(tenantA, { ids: [lead], action: 'visibility', visible_to_all: false }, ajay)).updated).toBe(1);
    expect((await contacts.bulk(asAjay, { ids: [contact], action: 'visibility', visible_to_all: false })).updated).toBe(1);
    expect(await visible('leads', lead)).toBe(false);
    expect((await leads.bulk(tenantA, { ids: [lead], action: 'visibility', visible_to_all: true }, ajay)).updated).toBe(0);
    expect((await contacts.bulk(asAjay, { ids: [contact], action: 'visibility', visible_to_all: true })).updated).toBe(0);
    expect((await leads.bulk(tenantA, { ids: [lead], action: 'visibility', visible_to_all: true }, ann)).updated).toBe(1);

    const deal = (await admin.query(`SELECT id FROM deals WHERE tenant_id = $1 LIMIT 1`, [tenantA])).rows[0].id;
    expect((await deals.bulk(A(), { ids: [deal], action: 'visibility', visible_to_all: false })).updated).toBe(1);
    expect((await deals.bulk({ tenantId: tenantB, userId: bea }, { ids: [deal], action: 'visibility', visible_to_all: true })).updated).toBe(0);
  });

  it('creates one task per selected deal or contact, and none for another company’s', async () => {
    const ids = (await admin.query(`SELECT id FROM deals WHERE tenant_id = $1 ORDER BY name LIMIT 2`, [tenantA])).rows.map((r) => r.id);
    const r = await recordTasks.create(A(), 'deal', ids, { title: 'Send brochure' });
    expect(r.created).toBe(2);
    const made = (await admin.query(`SELECT related_type, title, responsible_id FROM tasks WHERE tenant_id = $1 AND related_id = ANY($2::uuid[])`, [tenantA, ids])).rows;
    expect(made).toHaveLength(2);
    expect(made[0].title).toMatch(/^Send brochure: /);
    expect((await recordTasks.create({ tenantId: tenantB, userId: bea }, 'deal', ids, { title: 'Peek' })).created).toBe(0);
    await expect(recordTasks.create(A(), 'deal', ids, { title: '  ' })).rejects.toThrow(/title/);
  });

  it('another company cannot act on these deals in bulk', async () => {
    const ids = (await admin.query(`SELECT id FROM deals WHERE tenant_id = $1 LIMIT 20`, [tenantA])).rows.map((r) => r.id);
    expect((await deals.bulk({ tenantId: tenantB, userId: bea }, { ids, action: 'delete' })).updated).toBe(0);
    expect((await deals.bulk({ tenantId: tenantB, userId: bea }, { ids, action: 'status', status: 'won' })).updated).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM deals WHERE id = ANY($1::uuid[])`, [ids])).rows[0].n).toBe(20);
  });

  it('applies the first stage’s required fields when converting a lead', async () => {
    await admin.query(`UPDATE pipeline_stages SET required_fields = '["expected_close_date"]' WHERE id = $1`, [stageNew]);
    const lead = (await admin.query(`INSERT INTO leads (tenant_id, name, expected_value) VALUES ($1, 'Needs Date', 2500000) RETURNING id`, [tenantA])).rows[0].id;

    const preview = await conversion.preview(tenantA, lead);
    expect(preview.pipelines.find((p: any) => p.id === pipeline).first_stage_required).toEqual(['expected_close_date']);

    await expect(conversion.convertLead(A(), lead, { pipeline_id: pipeline, skip_duplicate_check: true })).rejects.toThrow(/expected close date/);
    // Nothing was created by the failed attempt.
    expect((await admin.query(`SELECT status FROM leads WHERE id = $1`, [lead])).rows[0].status).not.toBe('converted');
    expect((await admin.query(`SELECT count(*)::int AS n FROM contacts WHERE tenant_id = $1 AND first_name = 'Needs'`, [tenantA])).rows[0].n).toBe(0);

    await expect(conversion.convertLead(A(), lead, { pipeline_id: pipeline, skip_duplicate_check: true, expected_close_date: '31-01-2027' })).rejects.toThrow(/2026-12-31/);
    const r = await conversion.convertLead(A(), lead, { pipeline_id: pipeline, skip_duplicate_check: true, expected_close_date: '2027-01-31' });
    const deal = (await admin.query(`SELECT to_char(expected_close_date, 'YYYY-MM-DD') AS close, owner_id, value FROM deals WHERE id = $1`, [r.deal!.id])).rows[0];
    // Lead had no owner, so the person converting owns the deal.
    expect({ ...deal, value: Number(deal.value) }).toEqual({ close: '2027-01-31', owner_id: ann, value: 2500000 });
    await admin.query(`UPDATE pipeline_stages SET required_fields = '[]' WHERE id = $1`, [stageNew]);
  });
});
