import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { defOf } from '../src/automation/catalogue.js';
import { requestWho } from '../src/common/request-context.js';
import { moveToBin } from '../src/common/recycle.js';

/**
 * The automation engine (CRM-44): when rules run (IST), in what order, what stops them, and that each runs once, as its person.
 * Sweeps take "now" and the company, so the tests move the clock and a running API's own sweep never touches these companies' jobs.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Automation engine', () => {
  let admin: Pool;
  let db: DatabaseService;
  let engine: AutomationEngine;
  let tenant: string, other: string, ann: string, raj: string, zed: string;
  let pipeline: string, sNew: string, sTalk: string, sNurture: string, otherPipeline: string, otherStage: string;
  const stamp = Date.now();
  const sweep = (at: Date | string = new Date(), t = [tenant]) => engine.sweep(typeof at === 'string' ? new Date(at) : at, t);
  let n = 0;

  const deal = async (extra: Record<string, unknown> = {}, t = tenant) => {
    const row = { name: `Deal ${++n}`, pipeline_id: t === tenant ? pipeline : otherPipeline, stage_id: t === tenant ? sNew : otherStage, owner_id: t === tenant ? ann : zed, expected_close_date: null, ...extra };
    return (await admin.query(
      `INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, expected_close_date, status) VALUES ($1, $2, $3, $4, $5, $6, 'open') RETURNING id`,
      [t, row.name, row.pipeline_id, row.stage_id, row.owner_id, row.expected_close_date]
    )).rows[0].id as string;
  };
  const rule = async (r: Record<string, unknown>, t = tenant) =>
    (await admin.query(
      `INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, position, with_previous, settings, timing, conditions, run_as)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [t, r.entity ?? 'deal', r.entity === 'lead' ? null : (r.pipeline_id ?? (t === tenant ? pipeline : otherPipeline)), r.stage ?? sNew, r.kind ?? 'rule', r.type ?? 'comment', r.name ?? 'Rule',
       r.position ?? 0, r.with_previous ?? false, JSON.stringify(r.settings ?? { text: 'Hello' }), JSON.stringify(r.timing ?? { kind: 'now' }), JSON.stringify(r.conditions ?? []), r.run_as ?? null]
    )).rows[0].id as string;
  const notes = async (dealId: string) => (await admin.query(`SELECT body, user_id FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note' ORDER BY created_at`, [dealId])).rows;
  const steps = async (recordId: string) =>
    (await admin.query(`SELECT s.rule_name, s.status, s.run_at, s.error, s.message, s.run_as FROM automation_steps s WHERE s.record_id = $1 ORDER BY s.created_at, s.position`, [recordId])).rows;
  const later = (ms: number) => new Date(Date.now() + ms);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Automation A') RETURNING id`)).rows[0].id;
    other = (await admin.query(`INSERT INTO tenants (name) VALUES ('Automation B') RETURNING id`)).rows[0].id;
    [ann, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Raj'), ($3, 'x', 'Zed') RETURNING id`, ['ann', 'raj', 'zed'].map((x) => `${x}.auto${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'admin'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    [sNew, sTalk, sNurture] = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Talking', 2, 30, '[]'), ($1, 'Nurture', 3, 20, '[]') RETURNING id`, [pipeline])).rows.map((r) => r.id);
    otherPipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Other', true) RETURNING id`, [other])).rows[0].id;
    otherStage = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [otherPipeline])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    engine = new AutomationEngine(db, new PgJobQueue(db));
  });
  afterEach(async () => {
    await admin.query('DELETE FROM automation_rules WHERE tenant_id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM crm_work_schedule WHERE tenant_id = $1', [tenant]);
    await admin.query('DELETE FROM crm_days_off WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a rule set for 1 day before the close date at 10:00 fires once, at 10:00 IST', async () => {
    await rule({ name: 'Day before', settings: { text: 'Closing tomorrow' }, timing: { kind: 'date', field: 'expected_close_date', amount: 1, unit: 'days', direction: 'before', at: '10:00' } });
    const d = await deal({ expected_close_date: '2030-03-15' });
    await sweep();
    // 14 Mar 2030 10:00 IST is 04:30 UTC.
    expect((await steps(d))[0]).toMatchObject({ status: 'waiting', run_at: new Date('2030-03-14T04:30:00Z') });
    await sweep('2030-03-14T04:29:59Z');
    expect(await notes(d)).toHaveLength(0);
    await sweep('2030-03-14T04:30:00Z');
    expect(await notes(d)).toEqual([{ body: 'Closing tomorrow', user_id: ann }]);
    await sweep('2030-03-14T04:31:00Z');
    await sweep('2030-03-20T00:00:00Z');
    expect(await notes(d)).toHaveLength(1);
    expect((await steps(d))[0]).toMatchObject({ status: 'done', run_as: ann });
  });

  it('a delay of at least 10 minutes counts from entering the stage', async () => {
    await rule({ timing: { kind: 'delay', amount: 10, unit: 'minutes' } });
    const d = await deal();
    await sweep(later(9 * 60_000));
    expect(await notes(d)).toHaveLength(0);
    await sweep(later(10 * 60_000 + 2000));
    expect(await notes(d)).toHaveLength(1);
  });

  it('a record that reaches the stage after the rule time has passed runs the rule at once', async () => {
    await rule({ timing: { kind: 'date', field: 'expected_close_date', amount: 1, unit: 'days', direction: 'before', at: '10:00' } });
    const d = await deal({ expected_close_date: '2020-01-10' });
    await sweep();
    expect(await notes(d)).toHaveLength(1);
  });

  it('an exact time, kept to working hours and moved off days off', async () => {
    await admin.query(`INSERT INTO crm_work_schedule (tenant_id, days, start_time, end_time) VALUES ($1, '{1,2,3,4,5}', '09:30', '18:00')`, [tenant]);
    // Monday 18 Mar 2030 is a holiday; Sunday 17 Mar is not a working day.
    await admin.query(`INSERT INTO crm_days_off (tenant_id, day, name) VALUES ($1, '2030-03-18', 'Holi')`, [tenant]);
    await rule({ timing: { kind: 'exact', exact: '2030-03-17T08:00', work_hours: true } });
    const d = await deal();
    await sweep();
    // Tuesday 19 Mar 09:30 IST = 04:00 UTC.
    expect((await steps(d))[0].run_at).toEqual(new Date('2030-03-19T04:00:00Z'));
  });

  it("waits for the owner's working day when the owner is away", async () => {
    await admin.query(`INSERT INTO member_away (tenant_id, user_id, away_until) VALUES ($1, $2, '2030-04-03') ON CONFLICT (tenant_id, user_id) DO UPDATE SET away_until = EXCLUDED.away_until`, [tenant, ann]);
    try {
      await rule({ timing: { kind: 'exact', exact: '2030-04-01T11:00', owner_day: true } });
      const d = await deal();
      await sweep();
      // Away until Wednesday 3 Apr: Thursday 4 Apr at the start of the day, 10:00 IST.
      expect((await steps(d))[0].run_at).toEqual(new Date('2030-04-04T04:30:00Z'));
    } finally {
      await admin.query(`DELETE FROM member_away WHERE tenant_id = $1`, [tenant]);
    }
  });

  it('runs rules in order: after the previous one, or alongside it', async () => {
    await rule({ name: 'A', position: 0, settings: { text: 'A' } });
    await rule({ name: 'B', position: 1, settings: { text: 'B' }, timing: { kind: 'delay', amount: 10, unit: 'minutes' } });
    await rule({ name: 'C', position: 2, with_previous: true, settings: { text: 'C' } });
    await rule({ name: 'D', position: 3, settings: { text: 'D' } });
    const d = await deal();
    const t0 = new Date();
    await sweep(t0);
    // A ran; B and C started together when A finished: C at once, B ten minutes later. D waits for both.
    expect((await notes(d)).map((x) => x.body)).toEqual(['A', 'C']);
    const s = await steps(d);
    expect(s.map((x) => x.status)).toEqual(['done', 'waiting', 'done', 'pending']);
    await sweep(new Date(t0.getTime() + 11 * 60_000));
    expect((await notes(d)).map((x) => x.body)).toEqual(['A', 'C', 'B', 'D']);
  });

  it('a Change stage rule stops the remaining rules, and the next stage’s rules start', async () => {
    await rule({ name: 'Move', position: 0, type: 'change_stage', settings: { stage: sTalk } });
    await rule({ name: 'Never', position: 1, with_previous: true, settings: { text: 'Never' }, timing: { kind: 'delay', amount: 1, unit: 'days' } });
    await rule({ name: 'In talking', stage: sTalk, settings: { text: 'Talking now' } });
    const d = await deal();
    await sweep();
    expect((await admin.query(`SELECT stage_id FROM deals WHERE id = $1`, [d])).rows[0].stage_id).toBe(sTalk);
    await sweep(later(2 * 86400_000));
    expect((await notes(d)).map((x) => x.body)).toEqual(['Talking now']);
    const s = await steps(d);
    expect(s.find((x) => x.rule_name === 'Never')).toMatchObject({ status: 'stopped' });
    expect(s.find((x) => x.rule_name === 'Move')).toMatchObject({ status: 'done', message: 'Moved it to “Talking”' });
    // The move is in the deal's history as the owner.
    const moves = (await admin.query(`SELECT user_id FROM deal_activities WHERE deal_id = $1 AND activity_type = 'stage_change'`, [d])).rows;
    expect(moves).toEqual([{ user_id: ann }]);
  });

  it('moving the record by hand stops the rules still waiting in the stage it left', async () => {
    await rule({ timing: { kind: 'delay', amount: 2, unit: 'hours' } });
    const d = await deal();
    await sweep();
    await admin.query(`UPDATE deals SET stage_id = $2 WHERE id = $1`, [d, sTalk]);
    await sweep(later(3 * 3600_000));
    expect(await notes(d)).toHaveLength(0);
    expect((await steps(d))[0]).toMatchObject({ status: 'stopped', message: 'Moved to “Talking”' });
  });

  it('"change on behalf of": the rule acts as that person, and the history shows them', async () => {
    await rule({ run_as: raj, settings: { text: 'From Raj' } });
    const d = await deal();
    await sweep();
    expect((await steps(d))[0]).toMatchObject({ status: 'done', run_as: raj });
    expect(await notes(d)).toEqual([{ body: 'From Raj', user_id: raj }]);
  });

  it('a failure is recorded with its reason, and does not hold up the next rule', async () => {
    await rule({ name: 'Bad move', position: 0, type: 'change_stage', settings: { stage: '00000000-0000-0000-0000-000000000000' } });
    await rule({ name: 'Then', position: 1, settings: { text: 'After the failure' } });
    const d = await deal();
    await sweep();
    const s = await steps(d);
    expect(s[0]).toMatchObject({ status: 'failed', error: 'That stage no longer exists' });
    expect(s[1]).toMatchObject({ status: 'done' });
  });

  it('a rule with no one to act as fails with a reason, never running as the system', async () => {
    await rule({ settings: { text: 'x' } });
    const d = await deal({ owner_id: null });
    await sweep();
    expect((await steps(d))[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/Nobody to act as/) });
    expect(await notes(d)).toHaveLength(0);
  });

  it('conditions are checked when the rule runs', async () => {
    await rule({ name: 'Big', settings: { text: 'Big deal' }, conditions: [[{ field: 'value', op: 'gte', value: 100000 }]] });
    const small = await deal();
    await admin.query(`UPDATE deals SET value = 500000 WHERE id = $1`, [await deal()]);
    await sweep();
    expect((await steps(small))[0]).toMatchObject({ status: 'skipped', message: 'Its conditions were not met' });
  });

  it('two sweeps at the same time run each step once', async () => {
    await rule({ timing: { kind: 'delay', amount: 30, unit: 'minutes' } });
    const d = await deal();
    await sweep();
    const at = later(31 * 60_000);
    await Promise.all([sweep(at), sweep(at), sweep(at)]);
    expect(await notes(d)).toHaveLength(1);
  });

  it('a step found running when its job is claimed again is failed, not repeated', async () => {
    await rule({ timing: { kind: 'delay', amount: 30, unit: 'minutes' } });
    const d = await deal();
    await sweep();
    // As if the server stopped mid-step: the step is running and its job's lease has run out.
    await admin.query(`UPDATE automation_steps SET status = 'running' WHERE record_id = $1`, [d]);
    await admin.query(`UPDATE crm_jobs SET status = 'running', locked_until = now() WHERE payload->>'step_id' IN (SELECT id::text FROM automation_steps WHERE record_id = $1)`, [d]);
    await sweep(later(31 * 60_000));
    expect(await notes(d)).toHaveLength(0);
    expect((await steps(d))[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/Not repeated/) });
  });

  it('"Wait for deal stage" keeps one waiting copy per record and refuses a second', async () => {
    await rule({ name: 'Wait 1', position: 0, type: 'wait_deal_stage', settings: { stages: [sNurture] } });
    await rule({ name: 'Wait 2', position: 1, with_previous: true, type: 'wait_deal_stage', settings: { stages: [sNurture] } });
    await rule({ name: 'After', position: 2, settings: { text: 'Reached nurture' } });
    const d = await deal();
    await sweep();
    let s = await steps(d);
    expect(s.find((x) => x.rule_name === 'Wait 1')?.status).toBe('waiting');
    expect(s.find((x) => x.rule_name === 'Wait 2')).toMatchObject({ status: 'skipped', message: expect.stringMatching(/second waiting copy is refused/) });
    await admin.query(`UPDATE deals SET stage_id = $2 WHERE id = $1`, [d, sNurture]);
    await sweep();
    s = await steps(d);
    expect(s.find((x) => x.rule_name === 'Wait 1')?.status).toBe('done');
    expect((await notes(d)).map((x) => x.body)).toEqual(['Reached nurture']);
  });

  it('a record moved to the recycle bin stops its rules', async () => {
    await rule({ timing: { kind: 'delay', amount: 1, unit: 'hours' } });
    const d = await deal();
    await sweep();
    await db.transaction((c) => moveToBin(c, "deals", [d], ann), { tenantId: tenant, userId: ann });
    await sweep(later(2 * 3600_000));
    expect((await steps(d))[0]).toMatchObject({ status: 'stopped', message: 'The record went to the recycle bin' });
    await admin.query(`UPDATE deals SET deleted_at = NULL WHERE id = $1`, [d]);
  });

  it('keeps companies apart: rules, runs and jobs', async () => {
    await rule({ settings: { text: 'A only' } });
    const theirs = await deal({}, other);
    await sweep(new Date(), [tenant, other]);
    expect(await notes(theirs)).toHaveLength(0);
    const mine = await deal();
    await sweep();
    // Zed (company B) sees none of company A's runs, steps or jobs.
    const seen = await requestWho.run({ tenantId: other, userId: zed }, () =>
      db.query(`SELECT (SELECT count(*)::int FROM automation_runs WHERE record_id = $1) AS runs, (SELECT count(*)::int FROM crm_jobs WHERE tenant_id = $2) AS jobs, (SELECT count(*)::int FROM automation_rules WHERE tenant_id = $2) AS rules`, [mine, tenant], { tenantId: other, userId: zed })
    );
    expect(seen.rows[0]).toEqual({ runs: 0, jobs: 0, rules: 0 });
    // A sweep for company B never runs company A's jobs.
    const before = (await admin.query(`SELECT count(*)::int AS n FROM crm_jobs WHERE tenant_id = $1 AND status = 'queued'`, [tenant])).rows[0].n;
    await rule({ timing: { kind: 'delay', amount: 10, unit: 'minutes' } });
    await deal();
    await sweep(new Date(), [other]);
    expect((await admin.query(`SELECT count(*)::int AS n FROM crm_jobs WHERE tenant_id = $1 AND status = 'queued'`, [tenant])).rows[0].n).toBeGreaterThan(before);
  });

  it('the izaaptech example: a call task on day 1, and on day 7 the lead moves to “Nurture” (the emails need a provider)', async () => {
    await admin.query(`INSERT INTO lead_stages (tenant_id, code, name, position, semantic, is_system) VALUES ($1, 'new', 'New', 1, 'open', true), ($1, 'nurture', 'Nurture', 2, 'open', false), ($1, 'converted', 'Converted', 3, 'won', true) ON CONFLICT DO NOTHING`, [tenant]);
    expect(defOf('rule', 'send_email')).toMatchObject({ status: 'provider', note: 'Needs a provider' });
    await rule({ entity: 'lead', stage: 'new', name: 'Call on day 1', position: 0, type: 'plan_activity', settings: { kind: 'call', subject: 'Call the lead', due_in: { amount: 2, unit: 'hours' } }, timing: { kind: 'delay', amount: 1, unit: 'days' } });
    await rule({ entity: 'lead', stage: 'new', name: 'Nurture on day 7', position: 1, with_previous: true, type: 'change_stage', settings: { stage: 'nurture' }, timing: { kind: 'delay', amount: 7, unit: 'days' } });
    const lead = (await admin.query(`INSERT INTO leads (tenant_id, name, status, owner_id) VALUES ($1, 'Asha from izaap', 'new', $2) RETURNING id`, [tenant, ann])).rows[0].id;
    const t0 = new Date();
    await sweep(t0);
    const day = (n: number) => new Date(t0.getTime() + n * 86400_000 + 60_000);
    await sweep(day(1));
    const calls = (await admin.query(`SELECT kind, subject, responsible_id, created_by FROM crm_activities WHERE lead_id = $1`, [lead])).rows;
    expect(calls).toEqual([{ kind: 'call', subject: 'Call the lead', responsible_id: ann, created_by: ann }]);
    await sweep(day(6));
    expect((await admin.query(`SELECT status FROM leads WHERE id = $1`, [lead])).rows[0].status).toBe('new');
    await sweep(day(7));
    expect((await admin.query(`SELECT status FROM leads WHERE id = $1`, [lead])).rows[0].status).toBe('nurture');
    const line = (await admin.query(`SELECT user_id, old_value, new_value FROM lead_activities WHERE lead_id = $1 AND activity_type = 'status_change'`, [lead])).rows;
    expect(line).toEqual([{ user_id: ann, old_value: 'new', new_value: 'nurture' }]);
  });
});
