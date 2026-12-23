import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { AutomationService } from '../src/automation/automation.service.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { WorkflowEngine } from '../src/workflows/engine.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';
import { CustomFieldsService, type FieldDef } from '../src/custom-fields/custom-fields.service.js';
import { RecordTypesService } from '../src/record-types/record-types.service.js';
import { ItemsService } from '../src/record-types/items.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Custom fields in workflow conditions (CRM-46) and in the rules on a record type's items (CRM-44, CRM-47), on the real database. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Custom fields in workflows and item rules', () => {
  let admin: Pool, db: DatabaseService, engine: AutomationEngine, wf: WorkflowsService, rules: AutomationService, cf: CustomFieldsService, items: ItemsService;
  let tenant: string, ann: string, mia: string, pipeline: string, stage: string;
  let region: FieldDef, budget: FieldDef, secret: FieldDef;
  let type: any, tier: FieldDef, fee: FieldDef;
  const stamp = Date.now();
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const sweep = () => engine.sweep(new Date(), [tenant]);
  const code = (f: FieldDef, label: string) => f.options.find((o) => o.label === label)!.code;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('CF Auto') RETURNING id`)).rows[0].id;
    [ann, mia] = (await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Mia') RETURNING id`, ['ann', 'mia'].map((n) => `${n}.cfa${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'admin')`, [ann, mia, tenant]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    stage = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    engine = new AutomationEngine(db, new PgJobQueue(db));
    wf = new WorkflowsService(db, new WorkflowEngine(db, engine, new PgJobQueue(db)));
    rules = new AutomationService(db, engine);
    cf = new CustomFieldsService(db);
    const types = new RecordTypesService(db);
    items = new ItemsService(db, cf, types);
    const field = (body: Record<string, unknown>) => as(ann, () => cf.create(ctx(ann), body));
    region = await field({ entity: 'deal', label: 'Region', type: 'list', options: ['West', 'East'] });
    budget = await field({ entity: 'deal', label: 'Budget', type: 'money' });
    secret = await field({ entity: 'deal', label: 'Margin', type: 'number', visible_to: [ann] });
    type = await as(ann, () => types.create(ctx(ann), { name: 'Site visits', stages: [{ name: 'Planned', semantic: 'open' }, { name: 'Done', semantic: 'won' }] }));
    tier = await field({ entity: `type:${type.id}`, label: 'Tier', type: 'list', options: ['Gold', 'Silver'] });
    fee = await field({ entity: `type:${type.id}`, label: 'Fee', type: 'money' });
  });
  afterEach(async () => {
    await admin.query('DELETE FROM workflow_definitions WHERE tenant_id = $1', [tenant]);
    await admin.query('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [ann, mia]);
    await admin.end();
    await db.onModuleDestroy();
  });

  const deal = async (custom: Record<string, unknown> = {}) =>
    (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, status, custom) VALUES ($1, $2, $3, 'D', $4, 'open', $5) RETURNING id`, [tenant, pipeline, stage, ann, JSON.stringify(custom)])).rows[0].id as string;
  const setCustom = (id: string, custom: Record<string, unknown>) => admin.query(`UPDATE deals SET custom = custom || $2::jsonb WHERE id = $1`, [id, JSON.stringify(custom)]);
  const runs = async (id: string) => (await admin.query(`SELECT status, stop_reason FROM workflow_runs WHERE record_id = $1 ORDER BY started_at`, [id])).rows;
  const note = { type: 'notification', name: 'Tell', settings: { to: ['owner'], text: 'Hello' } };
  const west = () => [[{ field: `custom.${region.code}`, op: 'eq', value: code(region, 'West') }]];

  it('a workflow starts only when its custom field condition is met, and only when that field changes', async () => {
    await as(ann, () => wf.create(ctx(ann), { entity: 'deal', name: 'West deals', start_mode: 'change', start_fields: [`custom.${region.code}`], start_conditions: west(), steps: [note] }));
    const d = await deal();
    await setCustom(d, { [budget.code]: 500000 });
    await sweep();
    expect(await runs(d)).toHaveLength(0);
    await setCustom(d, { [region.code]: code(region, 'East') });
    await sweep();
    expect(await runs(d)).toHaveLength(0);
    await setCustom(d, { [region.code]: code(region, 'West') });
    await sweep();
    expect(await runs(d)).toEqual([{ status: 'done', stop_reason: null }]);
    // Region is still West: a change to another field does not start it again.
    await setCustom(d, { [budget.code]: 900000 });
    await sweep();
    expect(await runs(d)).toHaveLength(1);
  });

  it('a condition block compares a custom amount, and a set field block changes custom fields', async () => {
    const w = await as(ann, () => wf.create(ctx(ann), { entity: 'deal', name: 'Big budget', start_mode: 'manual', steps: [
      { type: 'condition', name: 'Big?', settings: { conditions: [[{ field: `custom.${budget.code}`, op: 'gte', value: 1000000 }]] } },
      { type: 'set_field', name: 'Mark', settings: { fields: { [`custom.${region.code}`]: code(region, 'East') } } },
      { type: 'task', name: 'Write', settings: { title: `${'{{record.custom.'}${budget.code}}} in {{record.custom.${region.code}}}` } },
    ] }));
    const [small, big] = [await deal({ [budget.code]: 999999 }), await deal({ [budget.code]: 1000000 })];
    for (const d of [small, big]) await as(ann, () => wf.start(ctx(ann), w.id, d));
    await sweep();
    const region_ = async (id: string) => (await admin.query('SELECT custom FROM deals WHERE id = $1', [id])).rows[0].custom[region.code];
    expect(await region_(small)).toBeUndefined();
    expect(await region_(big)).toBe(code(region, 'East'));
    // Inside text a value reads as people write it, not as paise or a choice code.
    expect((await admin.query('SELECT title FROM tasks WHERE related_id = $1', [big])).rows.map((t) => t.title)).toEqual(['₹10,000 in East']);
  });

  it('lists custom fields with their choices, hides private ones, and refuses a field that does not exist', async () => {
    const seen = async (u: string) => (await as(u, () => wf.catalogue(ctx(u)))).fields.deal;
    expect((await seen(ann)).find((f) => f.key === `custom.${region.code}`)).toMatchObject({ label: 'Region', type: 'select', options: [{ name: 'West' }, { name: 'East' }] });
    expect((await seen(ann)).find((f) => f.key === 'stage_id')?.options).toEqual([{ id: stage, name: 'New' }]);
    expect((await seen(ann)).some((f) => f.key === `custom.${secret.code}`)).toBe(true);
    expect((await seen(mia)).some((f) => f.key === `custom.${secret.code}`)).toBe(false);
    const bad = { entity: 'deal', name: 'Bad', start_mode: 'create', start_conditions: [[{ field: 'custom.cf_0000000000', op: 'eq', value: 'x' }]], steps: [note] };
    await expect(as(ann, () => wf.create(ctx(ann), bad))).rejects.toMatchObject({ status: 400 });
  });

  const rule = (stageId: string, ruleType: string, settings: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ stage: stageId, kind: 'rule', type: ruleType, name: ruleType, settings, timing: { kind: 'now' }, conditions: [], ...more });

  it('a rule on a record type’s items reads and changes that type’s own custom fields', async () => {
    const [planned, done] = type.stages.map((s: any) => s.id as string);
    const cat = await as(ann, () => rules.catalogue(ctx(ann)));
    expect(cat.fields[`type:${type.id}`].map((f: any) => f.label)).toEqual(expect.arrayContaining(['Title', 'Tier', 'Fee']));
    const gold = [[{ field: `custom.${tier.code}`, op: 'eq', value: code(tier, 'Gold') }]];
    const b = await as(ann, () => rules.save(ctx(ann), { entity: 'item', pipeline_id: type.id, items: [rule(done, 'modify_item', { fields: { [`custom.${fee.code}`]: 250000 } }, { conditions: gold })] }));
    expect(b.items[0].conditions_text).toBe('tier equals Gold');
    // Another kind of record's custom field is refused here.
    await expect(as(ann, () => rules.save(ctx(ann), { entity: 'item', pipeline_id: type.id, items: [rule(done, 'modify_item', { fields: { title: 'x' } }, { conditions: west() })] }))).rejects.toThrow(/no field/);
    const make = async (t: string) => (await as(ann, () => items.create(ctx(ann), type.id, { title: t, stage_id: planned, custom: { [tier.code]: code(tier, t) } }))).id as string;
    const [g, s] = [await make('Gold'), await make('Silver')];
    for (const id of [g, s]) await as(ann, () => items.changeStage(ctx(ann), id, done));
    await sweep();
    const custom = async (id: string) => (await admin.query('SELECT custom FROM crm_items WHERE id = $1', [id])).rows[0].custom;
    expect(await custom(g)).toMatchObject({ [fee.code]: 250000 });
    expect((await custom(s))[fee.code]).toBeUndefined();
  });

  it('a deal rule creates an item with custom fields, and a later rule finds it by one', async () => {
    const save = await as(ann, () => rules.save(ctx(ann), { entity: 'deal', pipeline_id: pipeline, items: [
      rule(stage, 'spa_create', { record_type: type.id, name: 'Visit', fields: { [`custom.${tier.code}`]: code(tier, 'Silver'), [`custom.${fee.code}`]: 10000 } }),
      rule(stage, 'spa_get', { record_type: type.id, field: `custom.${fee.code}`, value: '10000' }),
    ] }));
    expect(save.items).toHaveLength(2);
    const d = await deal();
    await sweep();
    const made = (await admin.query(`SELECT id, custom FROM crm_items WHERE tenant_id = $1 AND title = 'Visit'`, [tenant])).rows;
    expect(made).toHaveLength(1);
    expect(made[0].custom).toMatchObject({ [tier.code]: code(tier, 'Silver'), [fee.code]: 10000 });
    const steps = (await admin.query(`SELECT s.status, s.result FROM automation_steps s JOIN automation_runs r ON r.id = s.run_id WHERE r.record_id = $1 ORDER BY s.position`, [d])).rows;
    expect(steps[1]).toMatchObject({ status: 'done', result: { id: made[0].id } });
  });
});
