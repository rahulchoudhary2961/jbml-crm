import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { CrmSettingsController } from '../src/crm-lists/crm-settings.controller.js';
import { requestWho } from '../src/common/request-context.js';

/** The two CRM settings for a deal's expected close date, on the real database. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Deal close dates', () => {
  let admin: Pool;
  let db: DatabaseService;
  let deals: DealsService, conversion: LeadConversionService, settings: CrmSettingsController;
  let tenant: string, owner: string, pipeline: string, first: string, second: string;
  const stamp = Date.now();
  const as = <T>(fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId: owner }, fn);
  const req = () => ({ tenantId: tenant, userId: owner, role: 'owner' });
  const ctx = () => ({ tenantId: tenant, userId: owner });
  const day = async (plus: number) => (await admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date + $1::int, 'YYYY-MM-DD') AS d`, [plus])).rows[0].d as string;
  const make = (data: Record<string, unknown> = {}) => as(() => deals.createDeal(ctx(), { name: 'Deal', pipeline_id: pipeline, ...data }));
  const closeOf = async (id: string) => (await admin.query(`SELECT to_char(expected_close_date, 'YYYY-MM-DD') AS d FROM deals WHERE id = $1`, [id])).rows[0].d as string | null;
  const set = (body: Record<string, unknown>) => as(() => settings.save(req(), body));

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Close dates') RETURNING id`)).rows[0].id;
    owner = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`close${stamp}@example.com`])).rows[0].id;
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner')`, [owner, tenant]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    [first, second] = (
      await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Quoted', 2, 50, '["expected_close_date"]') RETURNING id`, [pipeline])
    ).rows.map((r) => r.id);
    db = new DatabaseService();
    await db.onModuleInit();
    const notifications = { notify: vi.fn().mockResolvedValue(undefined) } as any;
    deals = new DealsService(db, notifications, new CustomFieldsService(db));
    conversion = new LeadConversionService(db, notifications);
    settings = new CrmSettingsController(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id = $1', [owner]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('leaves the date alone while both settings are off', async () => {
    const d = await make();
    expect(await closeOf(d.id)).toBeNull();
    await as(() => deals.updateDeal(ctx(), d.id, { status: 'won' }));
    expect(await closeOf(d.id)).toBeNull();
  });

  it('refuses a length that is not 1 to 730 days, and a switch that is not yes or no', async () => {
    await expect(set({ deal_cycle_days: 0 })).rejects.toThrow('deal_cycle_days');
    await expect(set({ deal_cycle_days: 731 })).rejects.toThrow('deal_cycle_days');
    await expect(set({ close_date_on_finish: 'yes' })).rejects.toThrow('close_date_on_finish');
  });

  it('dates a new deal by the usual length, keeps a date that was chosen, and satisfies a stage that requires one', async () => {
    expect(await set({ deal_cycle_days: 30 })).toMatchObject({ deal_cycle_days: 30, close_date_on_finish: false });
    expect(await closeOf((await make()).id)).toBe(await day(30));
    expect(await closeOf((await make({ expected_close_date: '2031-03-01' })).id)).toBe('2031-03-01');
    expect(await closeOf((await make({ stage_id: second })).id)).toBe(await day(30));
    // An edit that clears the date keeps it cleared.
    const d = await make({ stage_id: first });
    await as(() => deals.updateDeal(ctx(), d.id, { expected_close_date: null as never }));
    expect(await closeOf(d.id)).toBeNull();
    // Saving another setting leaves this one; null switches it off.
    expect(await set({ repeat_sales: true })).toMatchObject({ deal_cycle_days: 30 });
    expect(await set({ deal_cycle_days: null })).toMatchObject({ deal_cycle_days: null });
    await set({ deal_cycle_days: 30 });
  });

  it('dates a deal made from a lead', async () => {
    const lead = (await admin.query(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'Meena Iyer', $2) RETURNING id`, [tenant, owner])).rows[0].id;
    const r = (await as(() => conversion.convertLead(ctx(), lead, {}))) as any;
    expect(await closeOf(r.deal.id)).toBe(await day(30));
  });

  it('dates a deal the day it is won or lost, unless that save chose another date', async () => {
    await set({ close_date_on_finish: true });
    const won = await make();
    await as(() => deals.updateDeal(ctx(), won.id, { status: 'won' }));
    expect(await closeOf(won.id)).toBe(await day(0));
    const history = (await admin.query(`SELECT new_value FROM deal_activities WHERE deal_id = $1 AND activity_type = 'close_date_change'`, [won.id])).rows;
    expect(history).toHaveLength(1);
    // The edit form sends the old date back unchanged: that is not a choice.
    const lost = await make({ expected_close_date: '2031-03-01' });
    await as(() => deals.updateDeal(ctx(), lost.id, { status: 'lost', expected_close_date: '2031-03-01' }));
    expect(await closeOf(lost.id)).toBe(await day(0));
    const chosen = await make();
    await as(() => deals.updateDeal(ctx(), chosen.id, { status: 'won', expected_close_date: '2031-04-02' }));
    expect(await closeOf(chosen.id)).toBe('2031-04-02');
  });

  it('dates deals closed together from the list, and not ones reopened', async () => {
    const ids = [(await make({ expected_close_date: '2031-03-01' })).id, (await make()).id];
    await as(() => deals.bulk(ctx(), { ids, action: 'status', status: 'lost' }));
    for (const id of ids) expect(await closeOf(id)).toBe(await day(0));
    await admin.query(`UPDATE deals SET expected_close_date = '2031-05-05' WHERE id = $1`, [ids[0]]);
    await as(() => deals.bulk(ctx(), { ids, action: 'status', status: 'open' }));
    expect(await closeOf(ids[0])).toBe('2031-05-05');
  });
});
