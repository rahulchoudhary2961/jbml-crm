import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { stageOf, stagesOf } from '../src/automation/records.js';
import { requestWho } from '../src/common/request-context.js';

/** Named final stages, several lost ones, the order of pipelines, what a copy brings and what keeps a pipeline (CRM-06, CRM-36). */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Final stages and pipelines', () => {
  let admin: Pool, db: DatabaseService, deals: DealsService;
  let tenant: string, ann: string, sales: string, other: string, price: string, timing: string;
  const as = <T>(fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId: ann }, fn);
  const ctx = () => ({ tenantId: tenant, userId: ann });
  const pipe = (id = sales) => as(() => deals.getPipelineWithStages(tenant, id)) as Promise<any>;
  const make = (name: string, pipeline = sales) => as(() => deals.createDeal(ctx(), { name, pipeline_id: pipeline, value: 100000 })) as Promise<any>;
  const put = (id: string, body: object) => as(() => deals.updateDeal(ctx(), id, body as any)) as Promise<any>;
  const bulk = (body: object) => as(() => deals.bulk(ctx(), body as any)) as Promise<any>;
  const stagesBody = async (extra: object) => ({ stages: (await pipe()).stages, ...extra });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name, plan) VALUES ('Final Stages', 'standard') RETURNING id`)).rows[0].id;
    ann = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`ann.fs${Date.now()}@example.com`])).rows[0].id;
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner')`, [ann, tenant]);
    db = new DatabaseService();
    await db.onModuleInit();
    deals = new DealsService(db, { notify: vi.fn() } as any, new CustomFieldsService(db));
    sales = ((await as(() => deals.createPipeline(ctx(), { name: 'Sales' }))) as any).id;
    other = ((await as(() => deals.createPipeline(ctx(), { name: 'Exports' }))) as any).id;
    await admin.query('UPDATE pipelines SET is_default = true WHERE id = $1', [sales]);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id = $1', [ann]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a new pipeline has a won and a lost stage, which can be renamed, and further lost stages can be added', async () => {
    expect(await pipe()).toMatchObject({ won: { name: 'Deal won', color: null }, lost: { name: 'Deal lost' }, lost_stages: [] });
    const p = (await as(async () => deals.saveStages(ctx(), sales, (await stagesBody({ won: { name: 'Paid', color: 'success' }, lost_stages: [{ name: 'Price too high' }, { name: 'Wrong time', color: 'amber' }] })) as any))) as any;
    expect(p).toMatchObject({ won: { name: 'Paid', color: 'success' }, lost: { name: 'Deal lost' } });
    expect(p.lost_stages.map((s: any) => s.name)).toEqual(['Price too high', 'Wrong time']);
    [price, timing] = p.lost_stages.map((s: any) => s.id);
    // Saving only the working stages leaves the final ones alone.
    expect(((await as(async () => deals.saveStages(ctx(), sales, (await stagesBody({})) as any))) as any).lost_stages).toHaveLength(2);
    await expect(as(async () => deals.saveStages(ctx(), sales, (await stagesBody({ lost_stages: [{ name: ' ' }] })) as any))).rejects.toThrow('Stage name is required');
  });

  it('moving a deal to a final stage wins or loses it, and out of it reopens it', async () => {
    const d = await make('Silk');
    let x = await put(d.id, { stage_id: price, lost_reason: 'Too dear' });
    expect(x).toMatchObject({ status: 'lost', lost_stage_id: price, lost_stage_name: 'Price too high', lost_reason: 'Too dear', win_probability: 0, stage_id: d.stage_id });
    const lostOn = x.status_updated_at;
    x = await put(d.id, { stage_id: timing });
    expect(x).toMatchObject({ status: 'lost', lost_stage_id: timing, lost_reason: 'Too dear' });
    expect(x.status_updated_at).toEqual(lostOn);
    expect(await put(d.id, { stage_id: 'lost' })).toMatchObject({ status: 'lost', lost_stage_id: null });
    await put(d.id, { stage_id: price });
    expect(await put(d.id, { stage_id: 'won' })).toMatchObject({ status: 'won', lost_stage_id: null, win_probability: 100, lost_reason: null });
    const second = (await pipe()).stages[1].id;
    expect(await put(d.id, { stage_id: second })).toMatchObject({ status: 'open', stage_id: second });
    const log = (await admin.query(`SELECT activity_type, new_value, body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'lost_stage' ORDER BY created_at`, [d.id])).rows;
    expect(log.map((r) => r.body)).toEqual(['Price too high', 'Wrong time', 'Price too high']);
  });

  it('a lost stage of another pipeline is refused', async () => {
    const d = await make('Export', other);
    await expect(put(d.id, { stage_id: price })).rejects.toThrow('That stage is not in this pipeline');
    await admin.query(`UPDATE deals SET status = 'lost', lost_stage_id = $2 WHERE id = $1`, [d.id, price]);
    expect((await admin.query('SELECT lost_stage_id FROM deals WHERE id = $1', [d.id])).rows[0].lost_stage_id).toBeNull();
  });

  it('bulk: into a lost stage, out of it, and to another pipeline', async () => {
    const [a, b] = [await make('Bulk A'), await make('Bulk B')];
    const c = await make('Bulk C', other);
    const r = await bulk({ ids: [a.id, b.id, c.id], action: 'stage', stage_id: price });
    expect(r).toMatchObject({ updated: 2, skipped: [{ id: c.id, reason: 'It is in another pipeline' }] });
    const listed = (await as(() => deals.list(ctx(), { pipeline_id: sales, status: 'lost', stage: price }))).deals.map((d: any) => d.name).sort();
    expect(listed).toEqual(['Bulk A', 'Bulk B']);
    expect(await bulk({ ids: [a.id], action: 'stage', stage_id: 'lost' })).toMatchObject({ updated: 1 });
    expect(await bulk({ ids: [a.id, b.id, c.id], action: 'pipeline', pipeline_id: other })).toMatchObject({ updated: 2, skipped: [{ id: c.id, reason: 'It is already in that pipeline' }] });
    const first = (await pipe(other)).stages[0].id;
    expect((await admin.query('SELECT status, pipeline_id, stage_id, lost_stage_id FROM deals WHERE id = ANY($1::uuid[])', [[a.id, b.id]])).rows).toEqual(Array(2).fill({ status: 'open', pipeline_id: other, stage_id: first, lost_stage_id: null }));
    await expect(bulk({ ids: [a.id], action: 'pipeline' })).rejects.toThrow('Choose a pipeline');
  });

  it('automation sees each lost stage as a stage of its own', async () => {
    const d = await make('Auto');
    const x = await put(d.id, { stage_id: timing });
    expect(stageOf('deal', x)).toBe(timing);
    const keys = await stagesOf(admin, 'deal', sales);
    expect(keys.slice(-4)).toMatchObject([{ key: 'won', name: 'Paid', semantic: 'won' }, { key: 'lost', semantic: 'lost' }, { key: price, semantic: 'lost' }, { key: timing, semantic: 'lost' }]);
  });

  it('removing a lost stage keeps its deals lost, in the main lost stage', async () => {
    const d = await make('Kept lost');
    await put(d.id, { stage_id: timing });
    await as(async () => deals.saveStages(ctx(), sales, (await stagesBody({ lost_stages: [{ id: price, name: 'Price' }] })) as any));
    expect(await as(() => deals.getDeal(tenant, d.id))).toMatchObject({ status: 'lost', lost_stage_id: null });
  });

  it('a copy brings the stages with the final ones, unless told not to', async () => {
    const full = (await as(() => deals.copyPipeline(ctx(), sales, { name: 'Full' }))) as any;
    expect(full).toMatchObject({ won: { name: 'Paid' }, lost_stages: [{ name: 'Price' }] });
    const bare = (await as(() => deals.copyPipeline(ctx(), sales, { name: 'Bare', stages: false }))) as any;
    expect(bare).toMatchObject({ won: { name: 'Deal won' }, lost_stages: [] });
    expect(bare.stages.map((s: any) => s.name)).toEqual(['New', 'Qualified', 'Proposal sent', 'Negotiation']);
  });

  it('pipelines keep the order they are given, and a new one goes last', async () => {
    const ids = (await as(() => deals.getPipelines(tenant))).map((p: any) => p.id as string);
    const turned = [...ids].reverse();
    expect((await as(() => deals.orderPipelines(ctx(), turned))).map((p: any) => p.id)).toEqual(turned);
    await expect(as(() => deals.orderPipelines(ctx(), turned.slice(1)))).rejects.toThrow('changed meanwhile');
    const last = (await as(() => deals.createPipeline(ctx(), { name: 'Aaa' }))) as any;
    expect((await as(() => deals.getPipelines(tenant))).at(-1)!.id).toBe(last.id);
  });

  it('a pipeline that a recurring deal uses cannot be deleted', async () => {
    const p = (await as(() => deals.createPipeline(ctx(), { name: 'Rent' }))) as any;
    const t = (await admin.query(`INSERT INTO deal_recurring (tenant_id, name, pipeline_id, owner_id, every, unit, start_date) VALUES ($1, 'Monthly rent', $2, $3, 1, 'months', '2027-01-01') RETURNING id`, [tenant, p.id, ann])).rows[0].id;
    await expect(as(() => deals.deletePipeline(ctx(), p.id))).rejects.toThrow('A recurring deal makes deals in this pipeline (“Monthly rent”)');
    await admin.query('UPDATE deal_recurring SET deleted_at = now() WHERE id = $1', [t]);
    expect(await as(() => deals.deletePipeline(ctx(), p.id))).toEqual({ deleted: true });
  });
});
