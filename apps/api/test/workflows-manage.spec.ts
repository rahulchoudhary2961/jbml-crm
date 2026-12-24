import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { WorkflowEngine } from '../src/workflows/engine.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';

/** Managing workflows (CRM-46): building, listing, importing/exporting and running them, under the same "Manage
 * automation rules" right as the phase 7 boards, and staying inside their own tenant. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Managing workflows (CRM-46)', () => {
  let admin: Pool;
  let db: DatabaseService;
  let svc: WorkflowsService;
  let engine: WorkflowEngine;
  let tenant: string, other: string, boss: string, member: string, otherBoss: string;
  let pipeline: string, sNew: string;
  const stamp = Date.now();
  const ctx = (userId: string, tenantId = tenant) => ({ tenantId, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];

  const baseBody = (overrides: Record<string, unknown> = {}) => ({
    entity: 'deal',
    name: 'Deal won',
    start_mode: 'change',
    start_fields: ['status'],
    start_conditions: [[{ field: 'status', op: 'eq', value: 'won' }]],
    steps: [{ id: 's0', type: 'notification', name: 'Tell owner', settings: { to: ['owner'], text: 'Won!' } }],
    ...overrides,
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    tenant = (await one(`INSERT INTO tenants (name) VALUES ('Manage Workflows A') RETURNING id`)).id;
    other = (await one(`INSERT INTO tenants (name) VALUES ('Manage Workflows B') RETURNING id`)).id;
    [boss, member, otherBoss] = (await q(
      `INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Boss'), ($2, 'x', 'Member'), ($3, 'x', 'OtherBoss') RETURNING id`,
      ['boss', 'member', 'otherboss'].map((x) => `${x}.mwf${stamp}@example.com`)
    )).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [boss, member, otherBoss, tenant, other]);
    pipeline = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    sNew = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).id;
    db = new DatabaseService();
    await db.onModuleInit();
    const automation = new AutomationEngine(db, new PgJobQueue(db));
    engine = new WorkflowEngine(db, automation, new PgJobQueue(db));
    svc = new WorkflowsService(db, engine);
  });
  afterEach(async () => {
    await q('DELETE FROM workflow_definitions WHERE tenant_id IN ($1, $2)', [tenant, other]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [boss, member, otherBoss]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a plain member cannot build a workflow ("no access"), but an owner can', async () => {
    await expect(svc.create(ctx(member), baseBody())).rejects.toThrow();
    const d = await svc.create(ctx(boss), baseBody());
    expect(d).toMatchObject({ name: 'Deal won', start_mode: 'change', enabled: true });
  });

  it('updates a workflow and lists it back, scoped to its entity', async () => {
    const d = await svc.create(ctx(boss), baseBody());
    const updated = await svc.update(ctx(boss), d.id, baseBody({ name: 'Deal won (v2)', enabled: false }));
    expect(updated).toMatchObject({ name: 'Deal won (v2)', enabled: false });
    expect((await svc.list(ctx(boss), 'deal')).map((w: any) => w.id)).toContain(d.id);
    expect((await svc.list(ctx(boss), 'lead')).map((w: any) => w.id)).not.toContain(d.id);
  });

  it('rejects a condition on a field the entity does not have', async () => {
    await expect(svc.create(ctx(boss), baseBody({ start_conditions: [[{ field: 'no_such_field', op: 'eq', value: 'x' }]] }))).rejects.toThrow();
  });

  it('exports a workflow as a file, and imports it disabled with people cleared', async () => {
    const d = await svc.create(ctx(boss), baseBody({ steps: [{ id: 's0', type: 'task', name: 'Follow up', settings: { title: 'Call', responsible: [member], observers: [boss] } }] }));
    const file = await svc.export(ctx(boss), d.id);
    expect(file).toMatchObject({ format: 'crm-workflow', entity: 'deal' });

    const imported = await svc.import(ctx(otherBoss, other), file);
    expect(imported).toMatchObject({ name: 'Deal won (imported)', enabled: false, tenant_id: other });
    const step = (imported.steps as any[])[0];
    expect(step.settings.responsible).toEqual([]); // the other company's member id meant nothing here, so it was cleared
    expect(step.settings.title).toBe('Call'); // plain text survives
  });

  it('stays inside its own tenant: one company never lists or imports into another', async () => {
    const d = await svc.create(ctx(boss), baseBody());
    expect(await svc.list(ctx(otherBoss, other))).toHaveLength(0);
    await expect(svc.get(ctx(otherBoss, other), d.id)).rejects.toThrow();
  });

  it('runs a manual workflow on a record and lists the run', async () => {
    const manual = await svc.create(ctx(boss), baseBody({ start_mode: 'manual', start_fields: [], start_conditions: [] }));
    const deal = (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status) VALUES ($1, 'D', $2, $3, $4, 'open') RETURNING id`, [tenant, pipeline, sNew, boss])).id;
    const { run_id } = await svc.start(ctx(boss), manual.id, deal);
    expect(run_id).toBeTruthy();
    const runsForRecord = await svc.runsFor(ctx(boss), 'deal', deal);
    expect(runsForRecord[0]).toMatchObject({ id: run_id, workflow_name: 'Deal won' });
    const allRuns = await svc.runs(ctx(boss));
    expect(allRuns.map((r: any) => r.id)).toContain(run_id);
  });

  const dealOf = async (owner: string, visible = true) =>
    (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, visible_to_all) VALUES ($1, 'Acme renewal', $2, $3, $4, 'open', $5) RETURNING id`, [tenant, pipeline, sNew, owner, visible])).id as string;
  const byHand = (steps: unknown[], more: Record<string, unknown> = {}) => svc.create(ctx(boss), baseBody({ start_mode: 'manual', start_fields: [], start_conditions: [], steps, ...more }));

  it('one run at a time: a workflow already running on a record cannot be started there again', async () => {
    const w = await byHand([{ type: 'wait', name: 'Wait', settings: { amount: 2, unit: 'days' } }]);
    const d = await dealOf(boss);
    // Two people press Run at the same moment.
    const both = await Promise.allSettled([svc.start(ctx(boss), w.id, d), svc.start(ctx(boss), w.id, d)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(svc.start(ctx(boss), w.id, d)).rejects.toMatchObject({ status: 400, message: '“Deal won” is already running on this record' });
    // On another record, or once it has ended, it may.
    await svc.start(ctx(boss), w.id, await dealOf(boss));
    const [run] = await svc.runsFor(ctx(boss), 'deal', d);
    await svc.stopRun(ctx(boss), run.id);
    await svc.start(ctx(boss), w.id, d);
    expect(await svc.runsFor(ctx(boss), 'deal', d)).toHaveLength(2);
  });

  it('refuses a variable name that {{var.name}} could never read', async () => {
    const named = (key: string) => byHand([{ type: 'set_variable', name: 'Keep the budget', settings: { key, value: '1' } }]);
    for (const bad of ['first name', 'बजट', 'a.b', 'x'.repeat(41)]) await expect(named(bad)).rejects.toThrow('“Keep the budget”: a variable\'s name can have English letters, numbers, - and _, for example budget_ok');
    expect((await named('budget_ok-2')).id).toBeTruthy();
  });

  it('lists only the approvals whose turn it is, with the name of the record', async () => {
    const w = await byHand([{ type: 'approval', name: 'Sign off', settings: { approvers: [member, boss], mode: 'turn' } }]);
    const d = await dealOf(boss);
    await svc.start(ctx(boss), w.id, d);
    const mine = async (u: string) => (await svc.myApprovals(ctx(u))).filter((x: any) => x.record_id === d);
    expect(await mine(boss)).toHaveLength(0);
    const [first] = await mine(member);
    expect(first).toMatchObject({ workflow_name: 'Deal won', step_name: 'Sign off', record_name: 'Acme renewal' });
    await svc.decide(ctx(member), first.id, true);
    expect(await mine(member)).toHaveLength(0);
    expect(await mine(boss)).toHaveLength(1);
  });

  it('shows a record its runs and the workflows to start by hand, and stops a run', async () => {
    const w = await byHand([{ type: 'wait', name: 'Wait', settings: { amount: 2, unit: 'days' } }]);
    const off = await byHand([{ type: 'wait', name: 'Wait', settings: {} }], { name: 'Off' });
    await svc.update(ctx(boss), off.id, { ...baseBody({ start_mode: 'manual', name: 'Off' }), enabled: false });
    const d = await dealOf(boss);
    expect(await svc.forRecord(ctx(boss), 'deal', d)).toMatchObject({ runs: [], can_run: true, manual: [{ id: w.id }] });
    await expect(svc.start(ctx(boss), off.id, d)).rejects.toThrow(/turned off/);
    const { run_id } = await svc.start(ctx(boss), w.id, d);
    const after = await svc.stopRun(ctx(boss), run_id);
    expect(after.runs[0]).toMatchObject({ id: run_id, status: 'stopped', stop_reason: 'Stopped by Boss' });
    expect(after.runs[0].steps[0].status).toBe('stopped');
  });

  it('a person cannot run, see or stop workflows on a record outside their role', async () => {
    const w = await byHand([{ type: 'wait', name: 'Wait', settings: { amount: 2, unit: 'days' } }]);
    const hidden = await dealOf(boss, false);
    await expect(svc.start(ctx(member), w.id, hidden)).rejects.toThrow(/not found|does not let you/);
    await expect(svc.forRecord(ctx(member), 'deal', hidden)).rejects.toThrow(/not found/);
    const { run_id } = await svc.start(ctx(boss), w.id, hidden);
    await expect(svc.stopRun(ctx(member), run_id)).rejects.toThrow(/not found|does not let you/);
    expect((await svc.start(ctx(member), w.id, await dealOf(member))).run_id).toBeTruthy();
  });

  // ---- checks before it runs: what is missing, wrong fields, people who left -------------------------------------------------

  const block = (type: string, name: string, settings: Record<string, unknown> = {}) => ({ id: name, type, name, settings });
  const tell = (to: string[] = ['owner'], name = 'Tell') => block('notification', name, { to, text: 'Hi' });
  /** A loop over contacts, in a workflow on deals. */
  const loop = (steps: unknown[], more: Record<string, unknown> = {}) => block('loop', 'Each', { source_entity: 'contact', field: 'department', value: 'Buying', steps, ...more });
  const hand = (steps: unknown[], more: Record<string, unknown> = {}) => baseBody({ start_mode: 'manual', start_fields: [], start_conditions: [], steps, ...more });
  const OFF = 'Or turn the workflow off to save it unfinished.';
  const customField = (entity: string, code: string, label: string, type: string) =>
    q('INSERT INTO custom_fields (tenant_id, entity, code, label, type) VALUES ($1, $2, $3, $4, $5)', [tenant, entity, code, label, type]);

  it('looks inside a loop too, at what the looped record has, whenever the workflow is to run', async () => {
    const set = (fields: Record<string, unknown>) => block('set_field', 'Set', { fields });
    const big = block('condition', 'Big?', { conditions: [[{ field: 'value', op: 'gt', value: 1 }]] });
    const cases: [unknown, string][] = [
      [loop([]), '“Each”: add a block to run on each record'],
      [loop([tell(), block('notification', 'Second', { to: ['owner'] })]), '“Each”: “Second”: write the message'],
      [loop([block('notification', '', { text: 'Hi' })]), '“Each”: “Notification”: choose who to tell'],
      [loop([block('task', 'Call')]), '“Each”: “Call”: give the task a title'],
      [loop([set({})]), '“Each”: “Set”: choose a field to change'],
      // The workflow runs on deals, the loop on contacts: a deal's value is not theirs, though it is fine on the deal itself.
      [loop([set({ title: 'Head', value: 5 })]), '“Each”: “Set”: there is no field “value” to change'],
      [set({ department: 'x' }), '“Set”: there is no field “department” to change'],
      [set({ stage_id: 'x' }), '“Set”: “Stage” cannot be changed by this block: take it out'],
      [loop([set({ 'custom.cf_0000000000': 'x' })]), '“Each”: “Set”: a field it changes is no longer there: take it out'],
      [loop([tell()], { field: 'value' }), '“Each”: the field it matches on is no longer there: choose another'],
      [loop([tell()], { source_entity: 'lead', field: 'phones' }), '“Each”: it cannot match on “Phone numbers”: choose another field'],
      [loop([tell()], { source_entity: 'planet' }), '“Each”: choose which records to go through'],
      [loop([tell()], { field: '' }), '“Each”: choose the field to match'],
      [loop([tell()], { value: '' }), '“Each”: say what the field must equal'],
      [loop([tell(), big]), '“Each”: “Big?”: this kind of block cannot run inside a loop: remove it'],
      [loop([loop([tell()])]), '“Each”: “Each”: this kind of block cannot run inside a loop: remove it'],
      [loop([{ type: 'teleport', settings: { to: 'Pune' } }]), '“Each”: “teleport”: this kind of block cannot run inside a loop: remove it'],
      [loop(Array.from({ length: 21 }, (_, i) => tell(['owner'], `T${i}`))), '“Each”: a loop can hold 20 blocks, and this one has 21'],
    ];
    for (const [step, said] of cases) {
      await expect(svc.create(ctx(boss), hand([step])), said).rejects.toMatchObject({ status: 400, message: `${said}. ${OFF}` });
      // Off, it is kept as it is. Turning it on is refused for the same reason, and so is an import of it later.
      const kept = await svc.create(ctx(boss), hand([step], { enabled: false }));
      await expect(svc.update(ctx(boss), kept.id, hand(kept.steps)), said).rejects.toThrow(said);
      expect((await svc.update(ctx(boss), kept.id, hand(kept.steps, { enabled: false }))).steps).toEqual(kept.steps);
    }
    const ok = await svc.create(ctx(boss), hand([loop([tell(), set({ title: 'Head' }), block('task', 'Call', { title: 'Call' })])]));
    expect(ok).toMatchObject({ enabled: true });
    // No kind chosen: the workflow's own, written down so that every screen shows the same.
    const own = await svc.create(ctx(boss), hand([block('loop', 'Each', { field: 'source', value: 'x', steps: [tell()] })]));
    expect(own.steps[0].settings.source_entity).toBe('deal');
  });

  it('refuses people who left, by name, wherever a block or a button names them', async () => {
    const asha = (await one(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Asha') RETURNING id`, [`asha.mwf${stamp}@example.com`])).id;
    try {
      await q(`INSERT INTO memberships (user_id, tenant_id, role, status) VALUES ($1, $2, 'member', 'deactivated')`, [asha, tenant]);
      await customField('deal', 'cf_00000000b1', 'Keeper', 'person');
      const left = 'Asha is no longer an active member of this company: choose someone else';
      const cases: [unknown, string][] = [
        [tell([boss, asha]), `“Tell”: ${left}`],
        [block('task', 'Call', { title: 'Call', responsible: [asha] }), `“Call”: ${left}`],
        [block('task', 'Call', { title: 'Call', responsible: [boss], observers: ['owner', asha] }), `“Call”: ${left}`],
        [block('approval', 'Sign', { approvers: [boss, asha], mode: 'any' }), `“Sign”: ${left}`],
        [block('set_field', 'Set', { fields: { 'custom.cf_00000000b1': asha } }), `“Set”: “Keeper”: ${left}`],
        [block('rule', 'Rule', { rule_type: 'notify', settings: { to: [asha], text: 'x' } }), `“Rule”: “To”: ${left}`],
        [loop([tell(), tell([asha], 'Tell her')]), `“Each”: “Tell her”: ${left}`],
        [loop([block('task', 'Call', { title: 'Call', observers: [asha] })]), `“Each”: “Call”: ${left}`],
        [loop([tell([otherBoss])]), '“Each”: “Tell”: someone chosen there is not in this company: choose again'],
      ];
      for (const [step, said] of cases) {
        await expect(svc.create(ctx(boss), hand([step])), said).rejects.toMatchObject({ status: 400, message: `${said}. ${OFF}` });
        expect((await svc.create(ctx(boss), hand([step], { enabled: false }))).enabled).toBe(false);
      }
      // A rule goes on with whoever is left, so that is no reason to refuse it.
      expect((await svc.create(ctx(boss), hand([block('rule', 'Rule', { rule_type: 'notify', settings: { to: [asha, boss], text: 'x' } })]))).enabled).toBe(true);
      const states = (who: string[]) => ({ ...hand([]), kind: 'states', states: [
        { id: 'a', name: 'Review', steps: [loop([tell([boss])])], buttons: [{ id: 'b', label: 'Go', to: 'z', who }] }, { id: 'z', name: 'End', final: true, steps: [] },
      ] });
      await expect(svc.create(ctx(boss), states([asha]))).rejects.toThrow(`“Review”, the button “Go”: ${left}. ${OFF}`);
      expect((await svc.create(ctx(boss), states([boss]))).states[0].steps[0].settings.steps).toHaveLength(1);
      await expect(svc.create(ctx(boss), hand([tell()], { run_as: asha }))).rejects.toThrow(`The person it acts as: ${left}`);
      // Someone leaves later: the workflow can still be turned off as it is.
      await q(`UPDATE memberships SET status = 'active' WHERE user_id = $1`, [asha]);
      const w = await svc.create(ctx(boss), hand([loop([tell([asha])])]));
      await q(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1`, [asha]);
      await expect(svc.update(ctx(boss), w.id, hand(w.steps))).rejects.toThrow(left);
      expect(await svc.update(ctx(boss), w.id, hand(w.steps, { enabled: false }))).toMatchObject({ enabled: false, steps: w.steps });
    } finally {
      await q('DELETE FROM custom_fields WHERE tenant_id = $1', [tenant]);
      await q('DELETE FROM users WHERE id = $1', [asha]);
    }
  });

  it('a file keeps every block of its loop: imported, opened and saved, only its people are to be chosen again', async () => {
    await customField('contact', 'cf_00000000c1', 'Keeper', 'person');
    try {
      const inner = [
        { id: 'a', type: 'task', name: 'Call them', settings: { title: 'Call {{record.first_name}}', responsible: [member], observers: ['owner', boss], due_in: { amount: 2, unit: 'days' } } },
        // The same id twice, and none: the designer needs one for each.
        { id: 'a', type: 'set_field', name: 'Set', settings: { fields: { title: 'Head', 'custom.cf_00000000c1': member } } },
        { type: 'notification', name: 'Tell', settings: { to: [member], text: 'Hi' } },
        // What a loop cannot run, and a block this version has never heard of.
        { id: 'd', type: 'condition', name: 'Mine?', settings: { conditions: [[{ field: 'owner_id', op: 'eq', value: boss }]] }, note: 'kept' },
        { id: 'e', type: 'teleport', name: 'New kind', settings: { where: 'Pune' } },
      ];
      const w = await svc.create(ctx(boss), hand([loop(inner), loop([tell()], { source_entity: 'deal', field: 'owner_id', value: member }), block('rule', 'Rule', { rule_type: 'modify_item', settings: { fields: { source: 'Fair', 'custom.cf_00000000c1': member }, mode: 'replace' } })], { enabled: false }));
      const file = JSON.parse(JSON.stringify(await svc.export(ctx(boss), w.id)));
      const copy = await svc.import(ctx(boss), file);
      expect(copy).toMatchObject({ enabled: false, name: 'Deal won (imported)' });
      expect(copy.steps[0]).toMatchObject({ name: 'Each', settings: { source_entity: 'contact', field: 'department', value: 'Buying' } });
      expect(copy.steps[0].settings.steps).toEqual([
        { ...inner[0], settings: { ...inner[0].settings, responsible: [], observers: ['owner'] } },
        { ...inner[1], id: 'a_1' },
        { ...inner[2], id: 's2', settings: { to: [], text: 'Hi' } },
        inner[3],
        inner[4],
      ]);
      // A person to match on is a person too. What a rule writes into a field stays, as it does in a "Set field" block.
      expect(copy.steps[1].settings.value).toBeNull();
      expect(copy.steps[2].settings.settings).toEqual({ fields: { source: 'Fair', 'custom.cf_00000000c1': member }, mode: 'replace' });
      // Opened in the designer and saved as it is.
      expect((await svc.update(ctx(boss), copy.id, hand(copy.steps, { enabled: false }))).steps).toEqual(copy.steps);
      await expect(svc.update(ctx(boss), copy.id, hand([copy.steps[0]]))).rejects.toThrow('“Each”: “Tell”: choose who to tell');
      // In a company without that field it is still imported whole, and refused only when it is turned on.
      const there = await svc.import(ctx(otherBoss, other), file);
      expect(there.steps[0].settings.steps[1].settings.fields).toEqual({ title: 'Head', 'custom.cf_00000000c1': member });
      await expect(svc.update(ctx(otherBoss, other), there.id, hand([{ ...there.steps[0], settings: { ...there.steps[0].settings, steps: [there.steps[0].settings.steps[1]] } }]))).rejects.toThrow('a field it changes is no longer there');
    } finally {
      await q('DELETE FROM custom_fields WHERE tenant_id = $1', [tenant]);
    }
    // A broken file is refused in words, never with a server error.
    const broken = (steps: unknown) => svc.import(ctx(boss), { format: 'crm-workflow', entity: 'deal', name: 'X', start_mode: 'manual', steps });
    await expect(broken([null])).rejects.toMatchObject({ status: 400, message: 'Step 1: choose a block type' });
    expect((await broken([{ type: 'loop', settings: { steps: 'x' } }])).steps[0].settings).toEqual({ source_entity: 'deal', steps: [] });
  });

  it('a workflow that checks a removed field can be turned off and imported, but not turned on', async () => {
    await customField('deal', 'cf_00000000d1', 'Region', 'text');
    const on = { field: 'custom.cf_00000000d1', op: 'eq', value: 'West' };
    const body = baseBody({ start_fields: ['custom.cf_00000000d1'], start_conditions: [[on]], steps: [block('condition', 'West?', { conditions: [[on]] }), tell()] });
    const w = await svc.create(ctx(boss), body);
    await q('DELETE FROM custom_fields WHERE tenant_id = $1', [tenant]);
    await expect(svc.update(ctx(boss), w.id, body)).rejects.toThrow('The field that starts it is no longer there. Choose again what starts it.');
    await expect(svc.update(ctx(boss), w.id, { ...body, start_fields: [] })).rejects.toThrow('Starts only if: a field it checks is no longer there.');
    await expect(svc.update(ctx(boss), w.id, { ...body, start_fields: [], start_conditions: [] })).rejects.toThrow('“West?”: a field it checks is no longer there.');
    const off = await svc.update(ctx(boss), w.id, { ...body, enabled: false });
    expect(off).toMatchObject({ enabled: false, start_fields: ['custom.cf_00000000d1'], start_conditions: [[on]], steps: [{ settings: { conditions: [[on]] } }, {}] });
    expect(await svc.import(ctx(otherBoss, other), JSON.parse(JSON.stringify(await svc.export(ctx(boss), w.id))))).toMatchObject({ start_conditions: [[on]], start_fields: ['custom.cf_00000000d1'] });
    // A field that never was one is refused either way.
    await expect(svc.update(ctx(boss), w.id, { ...body, start_conditions: [[{ ...on, field: 'no_such_field' }]], enabled: false })).rejects.toThrow('There is no field “no_such_field” to check');
  });

  // ---- what a run did -----------------------------------------------------------------------------------------------------------

  /** Someone in a role of their own. */
  const inRole = async (name: string, rights: Record<string, boolean>, levels: [string, string, string][]) => {
    const id = (await one(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', $2) RETURNING id`, [`${name}.mwf${stamp}@example.com`, name])).id as string;
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'member')`, [id, tenant]);
    const role = (await one('INSERT INTO crm_roles (tenant_id, name, rights) VALUES ($1, $2, $3) RETURNING id', [tenant, name, JSON.stringify(rights)])).id;
    for (const [entity, action, level] of levels) await q('INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, $3, $4, $5)', [role, tenant, entity, action, level]);
    await q('INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)', [tenant, role, id]);
    return id;
  };

  it('the history tells what a loop did with each record, but names only the records a person may see', async () => {
    const contact = async (first: string, owner: string, visible: boolean) =>
      (await one(`INSERT INTO contacts (tenant_id, first_name, last_name, department, owner_id, visible_to_all) VALUES ($1, $2, 'Rao', 'Buying', $3, $4) RETURNING id`, [tenant, first, owner, visible])).id as string;
    const seller = await inRole('seller', {}, [['deal', 'read', 'own'], ['deal', 'edit', 'own'], ['contact', 'read', 'own'], ['contact', 'edit', 'own']]);
    const builder = await inRole('builder', { automation: true }, [['deal', 'read', 'own'], ['contact', 'read', 'all']]);
    const stranger = await inRole('stranger', {}, [['deal', 'read', 'own'], ['contact', 'read', 'all']]);
    try {
      const mine = await contact('Mine', seller, false);
      const hidden = await contact('Hidden', boss, false);
      const binned = await contact('Binned', boss, true);
      const w = await svc.create(ctx(boss), hand([loop([block('set_field', 'Set', { fields: { title: 'Head' } }), block('task', 'Call', { title: 'Call {{record.first_name}}' })]), block('wait', 'Pause', { amount: 1, unit: 'days' })]));
      const d = await dealOf(seller, false);
      const { run_id } = await svc.start(ctx(seller), w.id, d);
      await engine.sweep(new Date(), [tenant]);
      // Moving to the bin is checked by the database guard; this step is the system's, as a bin move by a job is.
      await admin.query(`BEGIN; SELECT set_config('app.system', 'on', true); UPDATE contacts SET deleted_at = now() WHERE id = '${binned}'; COMMIT`);

      const [run] = await svc.runsFor(ctx(seller), 'deal', d);
      expect(run.steps.map((s: any) => [s.step_name, s.status, s.rounds])).toEqual([['Each', 'done', 3], ['Pause', 'waiting', null]]);
      const step = run.steps[0].id as string;
      const blocks = (first: string) => [
        { type: 'set_field', name: 'Set', status: 'done', said: 'Changed Designation' },
        { type: 'task', name: 'Call', status: 'done', said: `Created the task “Call ${first}”` },
      ];
      const nameless = { id: null, name: null, blocks: blocks('').map((b) => ({ ...b, said: '' })) };
      const story = async (who: string) => {
        const r = await svc.rounds(ctx(who), run_id, step);
        expect(r.entity).toBe('contact');
        return r.rounds.sort((x: any, y: any) => String(x.name).localeCompare(String(y.name)));
      };
      expect(await story(seller)).toEqual([{ id: mine, name: 'Mine Rao', blocks: blocks('Mine') }, nameless, nameless]);
      expect(await story(boss)).toEqual([{ id: hidden, name: 'Hidden Rao', blocks: blocks('Hidden') }, { id: mine, name: 'Mine Rao', blocks: blocks('Mine') }, nameless]);

      // The Runs tab: what it waits for, and the run block by block.
      expect((await svc.runs(ctx(boss))).find((r: any) => r.id === run_id)).toMatchObject({ status: 'active', waiting_on: 'Pause' });
      const whole = await svc.run(ctx(boss), run_id);
      expect(whole).toMatchObject({ id: run_id, workflow_name: 'Deal won', seen: true });
      expect(whole.steps.map((s: any) => s.message)).toEqual(['Ran it on 3 records', null]);
      // Whoever builds workflows but may not see this deal learns how it went, not what was said about the deal.
      const partly = await svc.run(ctx(builder), run_id);
      expect(partly).toMatchObject({ seen: false });
      expect(partly.steps.map((s: any) => [s.status, s.message, s.error])).toEqual([['done', null, null], ['waiting', null, null]]);
      expect((await svc.rounds(ctx(builder), run_id, step)).rounds).toHaveLength(3);

      // Not theirs to see: another role, another company, a run or a block that is not there.
      await expect(svc.run(ctx(seller), run_id)).rejects.toMatchObject({ status: 403 });
      await expect(svc.rounds(ctx(stranger), run_id, step)).rejects.toMatchObject({ status: 404 });
      await expect(svc.rounds(ctx(otherBoss, other), run_id, step)).rejects.toMatchObject({ status: 404 });
      await expect(svc.run(ctx(otherBoss, other), run_id)).rejects.toMatchObject({ status: 404 });
      for (const [r, s] of [[run_id, run.steps[1].id], [run_id, 'x'], ['x', step], [step, step]]) await expect(svc.rounds(ctx(boss), r, s)).rejects.toMatchObject({ status: 404 });
      await svc.stopRun(ctx(boss), run_id);
      expect((await svc.runs(ctx(boss))).find((r: any) => r.id === run_id)).toMatchObject({ status: 'stopped', waiting_on: null });
    } finally {
      await q('DELETE FROM tasks WHERE tenant_id = $1', [tenant]);
      await q('DELETE FROM workflow_runs WHERE tenant_id = $1', [tenant]);
      await q('DELETE FROM deals WHERE tenant_id = $1', [tenant]);
      await q('DELETE FROM contacts WHERE tenant_id = $1', [tenant]);
      await q('DELETE FROM users WHERE id = ANY($1::uuid[])', [[seller, builder, stranger]]);
    }
  });

  it('a loop goes only through records its builder may see', async () => {
    const builder = await inRole('dealer', { automation: true }, [['deal', 'read', 'all']]);
    try {
      await expect(svc.create(ctx(builder), hand([loop([tell()])]))).rejects.toMatchObject({ status: 403, message: '“Each” goes through contacts, which you do not have access to' });
      expect((await svc.create(ctx(builder), hand([loop([tell()], { source_entity: 'deal', field: 'source' })]))).enabled).toBe(true);
    } finally {
      await q('DELETE FROM workflow_definitions WHERE tenant_id = $1', [tenant]);
      await q('DELETE FROM users WHERE id = $1', [builder]);
    }
  });

  it('tells the designer which blocks a loop can hold', async () => {
    const c = await svc.catalogue(ctx(boss));
    expect(c.step_types.filter((t: any) => t.in_loop).map((t: any) => t.type).sort()).toEqual(['notification', 'set_field', 'task']);
    expect(c.loop_blocks_max).toBe(20);
  });

  it('an approver decides their own approval through the service', async () => {
    const d = await svc.create(ctx(boss), baseBody({ start_mode: 'manual', start_fields: [], start_conditions: [], steps: [{ id: 's0', type: 'approval', name: 'Sign off', settings: { approvers: [member], mode: 'all' } }] }));
    const deal = (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status) VALUES ($1, 'D', $2, $3, $4, 'open') RETURNING id`, [tenant, pipeline, sNew, boss])).id;
    const { run_id } = await svc.start(ctx(boss), d.id, deal);
    const mine = await svc.myApprovals(ctx(member));
    const approval = mine.find((a: any) => a.record_id === deal);
    expect(approval).toBeTruthy();
    await svc.decide(ctx(member), approval.id, true, 'Looks fine');
    expect((await one(`SELECT status FROM workflow_runs WHERE id = $1`, [run_id])).status).toBe('done');
  });
});
