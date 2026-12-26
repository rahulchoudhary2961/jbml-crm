import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { AutomationService, STAGE_LIMIT } from '../src/automation/automation.service.js';
import { AutomationTestLogsService } from '../src/automation/test-logs.service.js';
import { TunnelsService } from '../src/automation/tunnels.service.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * The tools around the rules (CRM-44, CRM-36): saved test logs, tunnels between pipelines, copying rules between kinds of record, and
 * "Restart automation rules" for chosen records.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Automation tools', () => {
  let admin: Pool;
  let db: DatabaseService;
  let engine: AutomationEngine;
  let svc: AutomationService;
  let logs: AutomationTestLogsService;
  let tunnels: TunnelsService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, zed: string;
  let p1: string, s1: string, s2: string, p2: string, t1: string, t2: string, q1: string, type: string, i1: string, i2: string;
  const stamp = Date.now();
  const ctx = (user: string, t = tenant) => ({ tenantId: t, userId: user });
  const as = <T>(user: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId: user }, fn);
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];
  const sweep = (at = new Date()) => engine.sweep(at, [tenant]);
  const item = (more: Record<string, unknown> = {}) => ({ stage: s1, kind: 'rule', type: 'comment', name: 'Say hello', settings: { text: 'Hello' }, timing: { kind: 'now' }, conditions: [], ...more });
  const board = (items: Record<string, unknown>[], more: Record<string, unknown> = {}) => as(ann, () => svc.save(ctx(ann), { entity: 'deal', pipeline_id: p1, items, ...more }));
  const deal = async (owner = mia, stage = s1) =>
    (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, visible_to_all) VALUES ($1, 'Sample', $2, $3, $4, 'open', false) RETURNING id`, [tenant, p1, stage, owner])).id as string;
  const runs = (id: string) => q(`SELECT r.status, r.stop_reason, (SELECT array_agg(s.status ORDER BY s.position) FROM automation_steps s WHERE s.run_id = r.id) AS steps FROM automation_runs r WHERE r.record_id = $1 ORDER BY r.created_at`, [id]);
  const tunnel = (more: Record<string, unknown> = {}) => ({ name: 'To service', from_pipeline_id: p1, from_stage: s2, to_pipeline_id: p2, to_stage: t2, mode: 'copy', ...more });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    tenant = (await one(`INSERT INTO tenants (name) VALUES ('Tools Co') RETURNING id`)).id;
    other = (await one(`INSERT INTO tenants (name) VALUES ('Tools Other') RETURNING id`)).id;
    [ann, mia, raj, zed] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Mia'), ($3, 'x', 'Raj'), ($4, 'x', 'Zed') RETURNING id`, ['ann', 'mia', 'raj', 'zed'].map((x) => `${x}.tls${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [ann, mia, raj, zed, tenant, other]);
    p1 = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    [s1, s2] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Next', 2, 30, '[]') RETURNING id`, [p1])).map((r) => r.id);
    p2 = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Service', false) RETURNING id`, [tenant])).id;
    [t1, t2] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Intake', 1, 10, '[]'), ($1, 'Work', 2, 30, '[]') RETURNING id`, [p2])).map((r) => r.id);
    const po = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Theirs', true) RETURNING id`, [other])).id;
    q1 = po;
    await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [po]);
    db = new DatabaseService();
    await db.onModuleInit();
    engine = new AutomationEngine(db, new PgJobQueue(db));
    svc = new AutomationService(db, engine);
    logs = new AutomationTestLogsService(db);
    tunnels = new TunnelsService(db, svc);
    const made: any = await as(ann, () => engine.exec.recordTypes.create(ctx(ann), { name: 'Repairs' } as any));
    type = made.id;
    const stages = (await q(`SELECT id FROM crm_record_type_stages WHERE record_type_id = $1 ORDER BY position`, [type])).map((r) => r.id);
    [i1, i2] = stages;
  });
  afterEach(async () => {
    await q('DELETE FROM automation_rules WHERE tenant_id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM automation_test_logs WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  describe('test logs', () => {
    it('each test run is kept with every step and error, can be renamed and deleted', async () => {
      await board([item({ name: 'Fine' }), item({ name: 'Broken', type: 'change_stage', settings: { stage: t1 } })]);
      const d = await deal();
      const out = await as(ann, () => svc.test(ctx(ann), { deal_id: d }));
      const list = await logs.list(ctx(ann));
      expect(list.items).toHaveLength(1);
      expect(list.items[0]).toMatchObject({ id: out.log_id, errors: 1, deal_name: 'Sample', pipeline_name: 'Sales', created_by_name: 'Ann', seen: true });
      expect((await logs.get(ctx(ann), out.log_id)).steps).toEqual(out.steps);
      expect(await logs.rename(ctx(ann), out.log_id, '  Before the launch ')).toMatchObject({ name: 'Before the launch' });
      await expect(logs.rename(ctx(ann), out.log_id, ' ')).rejects.toThrow(/1 to 200/);
      await logs.remove(ctx(ann), out.log_id);
      expect((await logs.list(ctx(ann))).items).toEqual([]);
    });

    it('needs the CRM settings right, stays in its company, and hides the words of a deal the reader cannot see', async () => {
      await board([item()]);
      const d = await deal(mia);
      const { log_id } = await as(ann, () => svc.test(ctx(ann), { deal_id: d }));
      await expect(logs.list(ctx(mia))).rejects.toMatchObject({ status: 403 });
      expect((await db.query(`SELECT 1 FROM automation_test_logs`, [], ctx(mia))).rows).toHaveLength(0);
      await expect(logs.get(ctx(zed, other), log_id)).rejects.toMatchObject({ status: 404 });
      // Raj may use test mode, but sees only his own deals.
      const role = (await one(`INSERT INTO crm_roles (tenant_id, name, rights) VALUES ($1, 'Setup', '{"crm_settings": true}') RETURNING id`, [tenant])).id;
      await q(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'deal', 'read', 'own')`, [role, tenant]);
      await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, raj]);
      expect(await logs.get(ctx(raj), log_id)).toMatchObject({ seen: false, deal_name: null, steps: [] });
      expect((await logs.list(ctx(raj))).items[0]).toMatchObject({ seen: false, deal_name: null });
      // Whoever ran the test left: the others still read it when they see the deal.
      await q(`UPDATE automation_test_logs SET created_by = NULL WHERE id = $1`, [log_id]);
      expect(await logs.get(ctx(raj), log_id)).toMatchObject({ seen: false });
      expect(await logs.get(ctx(ann), log_id)).toMatchObject({ seen: true, deal_name: 'Sample' });
    });
  });

  describe('tunnels', () => {
    it('is the same thing as the rule on the board: made, changed and deleted in either place', async () => {
      await board([item({ stage: s2, name: 'First' })]);
      const made = await as(ann, () => tunnels.create(ctx(ann), tunnel()));
      expect(made.tunnels).toMatchObject([{ id: made.id, from_stage: s2, to_pipeline_id: p2, to_stage: t2, mode: 'copy', problem: null }]);
      const b = await as(ann, () => svc.board(ctx(ann), 'deal', p1));
      expect(b.items.map((i: any) => [i.name, i.type, i.position])).toEqual([['First', 'comment', 0], ['To service', 'tunnel', 1]]);
      // On the board it gets a condition and a delay; a change on the tunnels page keeps both.
      await board(b.items.map((i: any) => (i.type === 'tunnel' ? { ...i, conditions: [[{ field: 'name', op: 'eq', value: 'Sample' }]], timing: { kind: 'delay', amount: 1, unit: 'hours' } } : i)));
      const changed = await as(ann, () => tunnels.update(ctx(ann), made.id, { mode: 'move', to_stage: null, from_stage: 'won' }));
      expect(changed.tunnels[0]).toMatchObject({ mode: 'move', to_stage: null, from_stage: 'won', conditional: true });
      expect(await one(`SELECT timing->>'kind' AS t, stage FROM automation_rules WHERE id = $1`, [made.id])).toEqual({ t: 'delay', stage: 'won' });
      expect((await as(ann, () => tunnels.remove(ctx(ann), made.id))).tunnels).toEqual([]);
      expect((await as(ann, () => svc.board(ctx(ann), 'deal', p1))).items).toHaveLength(1);
    });

    it('a board opened before does not delete a new tunnel, nor bring back a deleted one', async () => {
      const b = await board([item({ name: 'One' }), item({ name: 'Two' })]);
      const loaded = b.items.map((i: any) => i.id);
      await as(ann, () => tunnels.create(ctx(ann), tunnel()));
      await q(`DELETE FROM automation_rules WHERE id = $1`, [loaded[1]]);
      const after = await board(b.items, { loaded });
      expect(after.items.map((i: any) => i.name).sort()).toEqual(['One', 'To service']);
      // Two more rules on the tunnel's stage from a board that has not seen it: the tunnel runs after them.
      const again = await board([...after.items.filter((i: any) => i.type !== 'tunnel'), item({ stage: s2, name: 'A' }), item({ stage: s2, name: 'B' })], { loaded: after.items.filter((i: any) => i.type !== 'tunnel').map((i: any) => i.id) });
      expect(again.items.filter((i: any) => i.stage === s2).map((i: any) => [i.name, i.position])).toEqual([['A', 0], ['B', 1], ['To service', 2]]);
      after.items = again.items;
      // Taken off the board by the person: deleted.
      expect((await board([], { loaded: after.items.map((i: any) => i.id) })).items).toEqual([]);
    });

    it('copies the deal with its own name and owner, or with the chosen ones', async () => {
      await as(ann, () => tunnels.create(ctx(ann), tunnel()));
      await as(ann, () => tunnels.create(ctx(ann), tunnel({ name: 'Named', deal_name: 'Service for {{record.name}}', owner: ann, to_stage: null })));
      const d = await deal(mia, s2);
      await sweep();
      expect(await q(`SELECT name, owner_id, stage_id FROM deals WHERE tenant_id = $1 AND pipeline_id = $2 ORDER BY created_at`, [tenant, p2])).toEqual([
        { name: 'Sample', owner_id: mia, stage_id: t2 },
        { name: 'Service for Sample', owner_id: ann, stage_id: t1 },
      ]);
      expect((await runs(d))[0].steps).toEqual(['done', 'done']);
    });

    it('refuses what cannot work, and shows one whose stage was deleted since', async () => {
      const add = (more: Record<string, unknown>) => as(ann, () => tunnels.create(ctx(ann), tunnel(more)));
      await expect(add({ to_pipeline_id: p1, to_stage: s1 })).rejects.toThrow(/another pipeline/);
      await expect(add({ to_stage: s1 })).rejects.toThrow(/stage of the pipeline it leads to/);
      await expect(add({ to_stage: 'won' })).rejects.toThrow(/stage of the pipeline it leads to/);
      await expect(add({ from_stage: t1 })).rejects.toThrow(/stage no longer exists/);
      await expect(add({ to_pipeline_id: q1, to_stage: null })).rejects.toThrow(/Choose the pipeline/);
      const gone = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Gone', 3, 10, '[]') RETURNING id`, [p2])).id;
      await add({ to_stage: gone });
      await q(`DELETE FROM pipeline_stages WHERE id = $1`, [gone]);
      expect((await tunnels.list(ctx(ann))).tunnels[0].problem).toBe('The stage it leads to was deleted');
      await q(`INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name) SELECT $1, 'deal', $2, $3, 'rule', 'comment', 'R' || n FROM generate_series(1, ${STAGE_LIMIT}) n`, [tenant, p1, s1]);
      await expect(add({ from_stage: s1 })).rejects.toMatchObject({ status: 402 });
    });

    it('people without the right only look; other companies see nothing', async () => {
      const made = await as(ann, () => tunnels.create(ctx(ann), tunnel()));
      expect((await as(mia, () => tunnels.list(ctx(mia)))).can_edit).toBe(false);
      await expect(as(mia, () => tunnels.create(ctx(mia), tunnel()))).rejects.toMatchObject({ status: 403 });
      await expect(as(mia, () => tunnels.update(ctx(mia), made.id, { mode: 'move' }))).rejects.toMatchObject({ status: 403 });
      await expect(as(mia, () => tunnels.remove(ctx(mia), made.id))).rejects.toMatchObject({ status: 403 });
      expect((await as(zed, () => tunnels.list(ctx(zed, other)), other)).tunnels).toEqual([]);
      await expect(as(zed, () => tunnels.remove(ctx(zed, other), made.id), other)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('moving and copying between kinds of record', () => {
    it('takes what fits, names what does not, and undo brings it back', async () => {
      const b = await board([
        item({ name: 'Fits', settings: { text: 'About {{record.name}}' } }),
        item({ name: 'Stage', type: 'change_stage', settings: { stage: s2 } }),
        item({ name: 'Tunnel', type: 'tunnel', settings: { pipeline_id: p2 } }),
        item({ name: 'Field', conditions: [[{ field: 'expected_close_date', op: 'not_empty' }]] }),
        item({ name: 'Deadline', type: 'create_task', settings: { title: 'Call', due_in: { amount: 1, unit: 'days', from: 'expected_close_date' } } }),
      ]);
      const ids = b.items.map((i: any) => i.id);
      const to = (await one(`SELECT code FROM lead_stages WHERE tenant_id = $1 ORDER BY position LIMIT 1`, [tenant])).code;
      const r: any = await as(ann, () => svc.transfer(ctx(ann), { entity: 'deal', to_entity: 'lead', ids, mode: 'move', to_stage: to }));
      expect(r.moved).toBe(1);
      expect(r.skipped.map((s: any) => s.name)).toEqual(['Stage', 'Tunnel', 'Field', 'Deadline']);
      expect(r.skipped[3].reason).toMatch(/counts from a date that is not there/);
      expect(r.skipped[0].reason).toMatch(/names stages/);
      expect(r.skipped[1].reason).toMatch(/not available for leads/);
      expect((await as(ann, () => svc.board(ctx(ann), 'lead'))).items.map((i: any) => i.name)).toEqual(['Fits']);
      await as(ann, () => svc.undoTransfer(ctx(ann), { undo: r.undo }));
      expect((await as(ann, () => svc.board(ctx(ann), 'lead'))).items).toEqual([]);
      expect((await as(ann, () => svc.board(ctx(ann), 'deal', p1))).items.map((i: any) => i.name)).toEqual(['Fits', 'Stage', 'Tunnel', 'Field', 'Deadline']);
      await expect(as(ann, () => svc.transfer(ctx(ann), { entity: 'deal', to_entity: 'lead', ids: [ids[1]], mode: 'copy', to_stage: to }))).rejects.toThrow(/“Stage” cannot go there/);
    });

    it('copies to a record type, where the rule runs on its items; undo deletes the copy', async () => {
      const b = await board([item({ name: 'Tell', type: 'notify', settings: { to: [ann], text: 'Item came' } })]);
      const r: any = await as(ann, () => svc.transfer(ctx(ann), { entity: 'deal', to_entity: 'item', ids: b.items.map((i: any) => i.id), mode: 'copy', to_pipeline_id: type, to_stage: i1 }));
      await q(`INSERT INTO crm_items (tenant_id, record_type_id, title, stage_id, owner_id) VALUES ($1, $2, 'Fix it', $3, $4)`, [tenant, type, i1, ann]);
      await sweep();
      expect(await q(`SELECT title FROM notifications WHERE tenant_id = $1 AND title LIKE '%Item came%'`, [tenant])).toHaveLength(1);
      await as(ann, () => svc.undoTransfer(ctx(ann), { undo: r.undo }));
      expect((await as(ann, () => svc.board(ctx(ann), 'item', type))).items).toEqual([]);
    });

    it('checks both ends, and what undo sends', async () => {
      const b = await board([item()]);
      const ids = b.items.map((i: any) => i.id);
      const to = (await one(`SELECT code FROM lead_stages WHERE tenant_id = $1 ORDER BY position LIMIT 1`, [tenant])).code;
      await expect(as(mia, () => svc.transfer(ctx(mia), { entity: 'deal', to_entity: 'lead', ids, mode: 'copy', to_stage: to }))).rejects.toMatchObject({ status: 403 });
      const undo = { mode: 'move', before: [{ id: ids[0], entity: 'lead', pipeline_id: null, stage: 'no such stage', position: 0 }] };
      await expect(as(ann, () => svc.undoTransfer(ctx(ann), { undo }))).rejects.toThrow(/no longer there/);
      await expect(as(mia, () => svc.undoTransfer(ctx(mia), { undo }))).rejects.toMatchObject({ status: 403 });
    });

    it('Change stage works on an item of a record type', async () => {
      await as(ann, () => svc.save(ctx(ann), { entity: 'item', pipeline_id: type, items: [item({ stage: i1, name: 'On', type: 'change_stage', settings: { stage: i2 } })] }));
      const it1 = (await one(`INSERT INTO crm_items (tenant_id, record_type_id, title, stage_id, owner_id) VALUES ($1, $2, 'Go on', $3, $4) RETURNING id`, [tenant, type, i1, ann])).id;
      await sweep();
      expect((await one(`SELECT stage_id FROM crm_items WHERE id = $1`, [it1])).stage_id).toBe(i2);
    });
  });

  describe('restart', () => {
    it("runs the stage's rules again from the first, and stops what was waiting", async () => {
      await board([item({ name: 'Note' }), item({ name: 'Later', timing: { kind: 'delay', amount: 2, unit: 'hours' } })]);
      const d = await deal();
      await sweep();
      expect(await runs(d)).toMatchObject([{ status: 'active', steps: ['done', 'waiting'] }]);
      const out = await as(mia, () => svc.restart(ctx(mia), { entity: 'deal', ids: [d] }));
      expect(out).toEqual({ done: 1, skipped: [] });
      // Pressed twice before it starts: once.
      await as(mia, () => svc.restart(ctx(mia), { entity: 'deal', ids: [d] }));
      await sweep();
      expect(await runs(d)).toMatchObject([
        { status: 'stopped', stop_reason: 'Restarted by Mia', steps: ['done', 'stopped'] },
        { status: 'active', steps: ['done', 'waiting'] },
      ]);
      // The old waiting rule does not come back: the later one runs once.
      await sweep(new Date(Date.now() + 3 * 3600_000));
      expect((await runs(d)).map((r) => r.steps)).toEqual([['done', 'stopped'], ['done', 'done']]);
      expect(await q(`SELECT 1 FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).toHaveLength(3);
    });

    it('leaves alone, with the reason, what the person cannot change or see and stages without rules', async () => {
      await board([item({ name: 'Note' })]);
      const [mine, anns, quiet] = [await deal(mia), await deal(ann), await deal(mia, s2)];
      await sweep();
      const out = await as(mia, () => svc.restart(ctx(mia), { entity: 'deal', ids: [mine, anns, quiet] }));
      expect(out.done).toBe(1);
      expect(out.skipped).toEqual([
        { id: anns, name: 'A record you cannot see', reason: 'It is gone, or you do not have access to it' },
        { id: quiet, name: 'Sample', reason: 'Its stage has no rules' },
      ]);
      const outside = await as(zed, () => svc.restart(ctx(zed, other), { entity: 'deal', ids: [mine] }), other);
      expect(outside).toMatchObject({ done: 0, skipped: [{ id: mine }] });
      await sweep();
      expect([(await runs(mine)).length, (await runs(anns)).length]).toEqual([2, 1]);
    });

    it('takes everything a filter matches, on deals, leads, quotes and items', async () => {
      const d = await deal(mia);
      const all = await as(ann, () => svc.restartIds(ctx(ann), { entity: 'deal', filter: { pipeline_id: p1 } }));
      expect(all).toContain(d);
      const it1 = (await one(`INSERT INTO crm_items (tenant_id, record_type_id, title, stage_id, owner_id) VALUES ($1, $2, 'One', $3, $4) RETURNING id`, [tenant, type, i1, ann])).id;
      expect(await as(ann, () => svc.restartIds(ctx(ann), { entity: 'item', record_type_id: type, filter: {} }))).toContain(it1);
      await as(ann, () => svc.save(ctx(ann), { entity: 'item', pipeline_id: type, items: [item({ stage: i1, name: 'Tell', type: 'notify', settings: { to: [ann], text: 'x' } })] }));
      expect(await as(ann, () => svc.restart(ctx(ann), { entity: 'item', record_type_id: type, ids: [it1] }))).toEqual({ done: 1, skipped: [] });
      const lead = (await one(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'Lead one', $2) RETURNING id`, [tenant, ann])).id;
      expect(await as(ann, () => svc.restart(ctx(ann), { entity: 'lead', filter: {} }))).toMatchObject({ done: 0, skipped: [{ id: lead, name: 'Lead one', reason: 'Its stage has no rules' }] });
      // An invoice's id sent as a quote's is not restarted.
      const inv = (await one(`INSERT INTO invoices (tenant_id, invoice_number, invoice_type, financial_year, owner_id) VALUES ($1, 'INV-1', 'invoice', '2026-27', $2) RETURNING id`, [tenant, ann])).id;
      expect((await as(ann, () => svc.restart(ctx(ann), { entity: 'quote', ids: [inv] }))).done).toBe(0);
      expect((await as(ann, () => svc.restart(ctx(ann), { entity: 'invoice', filter: {} }))).skipped[0]).toMatchObject({ name: 'INV-1' });
      await expect(svc.restart(ctx(ann), { entity: 'deal', ids: [] })).rejects.toThrow(/at least one/);
    });
  });
});
