import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { WorkflowEngine } from '../src/workflows/engine.js';

/** The rest of CRM-46's blocks: condition, set_variable feeding a later block, wait, approval (all and any), a 'rule'
 * block reusing the phase 7 catalogue, and that a workflow's writes stay inside its own tenant. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Workflow engine blocks (CRM-46)', () => {
  let admin: Pool;
  let db: DatabaseService;
  let automation: AutomationEngine;
  let engine: WorkflowEngine;
  let tenant: string, other: string, owner: string, approverA: string, approverB: string;
  let pipeline: string, sNew: string, otherPipeline: string, otherStage: string;
  const stamp = Date.now();
  const sweep = (at: Date | string = new Date(), t = tenant) => engine.sweep(typeof at === 'string' ? new Date(at) : at, [t]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Workflow Blocks A') RETURNING id`)).rows[0].id;
    other = (await admin.query(`INSERT INTO tenants (name) VALUES ('Workflow Blocks B') RETURNING id`)).rows[0].id;
    [owner, approverA, approverB] = (await admin.query(
      `INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Owner'), ($2, 'x', 'A'), ($3, 'x', 'B') RETURNING id`,
      ['owner', 'a', 'b'].map((x) => `${x}.wfb${stamp}@example.com`)
    )).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'admin'), ($2, $4, 'admin'), ($3, $4, 'admin')`, [owner, approverA, approverB, tenant]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    sNew = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).rows[0].id;
    otherPipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [other])).rows[0].id;
    otherStage = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [otherPipeline])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    automation = new AutomationEngine(db, new PgJobQueue(db));
    engine = new WorkflowEngine(db, automation, new PgJobQueue(db));
  });
  afterEach(async () => {
    await admin.query('DELETE FROM workflow_definitions WHERE tenant_id IN ($1, $2)', [tenant, other]);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [owner, approverA, approverB]);
    await admin.end();
    await db.onModuleDestroy();
  });

  const deal = async (extra: Record<string, unknown> = {}, t = tenant) =>
    (await admin.query(
      `INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, value) VALUES ($1, $2, $3, $4, $5, 'open', $6) RETURNING id`,
      [t, extra.name ?? 'Deal', t === tenant ? pipeline : otherPipeline, t === tenant ? sNew : otherStage, owner, extra.value ?? 1000]
    )).rows[0].id as string;

  const def = async (steps: unknown[], t = tenant, startMode = 'manual') =>
    (await admin.query(
      `INSERT INTO workflow_definitions (tenant_id, entity, name, start_mode, steps, enabled) VALUES ($1, 'deal', 'W', $2, $3, true) RETURNING id`,
      [t, startMode, JSON.stringify(steps)]
    )).rows[0].id as string;

  it('a condition block stops the run when it is not met', async () => {
    const d = await deal({ value: 100 });
    const w = await def([
      { id: 's0', type: 'condition', name: 'Big deal?', settings: { conditions: [[{ field: 'value', op: 'gt', value: 100000 }]] } },
      { id: 's1', type: 'notification', name: 'Tell owner', settings: { to: ['owner'], text: 'Hello' } },
    ]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    const run = (await admin.query(`SELECT status, cursor FROM workflow_runs WHERE id = $1`, [id])).rows[0];
    expect(run).toMatchObject({ status: 'done', cursor: 0 });
    const notes = (await admin.query(`SELECT 1 FROM notifications WHERE user_id = $1`, [owner])).rows;
    expect(notes).toHaveLength(0);
  });

  it('a set_variable block feeds a later task block', async () => {
    const d = await deal({ name: 'Acme Ltd' });
    const w = await def([
      { id: 's0', type: 'set_variable', name: 'Save name', settings: { key: 'who', value: '{{record.name}}' } },
      { id: 's1', type: 'task', name: 'Follow up', settings: { title: 'Call {{var.who}}', responsible: ['owner'], due_in: { amount: 1, unit: 'days' } } },
    ]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    const task = (await admin.query(`SELECT title FROM tasks WHERE related_id = $1`, [d])).rows[0];
    expect(task.title).toBe('Call Acme Ltd');
    expect((await admin.query(`SELECT variables FROM workflow_runs WHERE id = $1`, [id])).rows[0].variables).toEqual({ who: 'Acme Ltd' });
  });

  it('a wait block delays the next step by the clock, not by calling it', async () => {
    const d = await deal();
    const w = await def([
      { id: 's0', type: 'wait', name: 'Wait a day', settings: { amount: 1, unit: 'days' } },
      { id: 's1', type: 'notification', name: 'Tell owner', settings: { to: ['owner'], text: 'A day has passed' } },
    ]);
    const t0 = new Date('2031-02-01T00:00:00Z');
    const id = await engine.start(tenant, w, 'deal', d, owner, t0);
    await sweep(t0);
    expect((await admin.query(`SELECT status FROM workflow_runs WHERE id = $1`, [id])).rows[0].status).toBe('active');
    await sweep(new Date('2031-02-01T12:00:00Z'));
    expect((await admin.query(`SELECT 1 FROM notifications WHERE user_id = $1`, [owner])).rows).toHaveLength(0);
    await sweep(new Date('2031-02-02T00:00:01Z'));
    expect((await admin.query(`SELECT 1 FROM notifications WHERE user_id = $1`, [owner])).rows).toHaveLength(1);
  });

  const runRow = async (id: string) => (await admin.query('SELECT status, stop_reason FROM workflow_runs WHERE id = $1', [id])).rows[0];

  it('a loop only matches on a real field of the record, never on SQL written into the setting', async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'loop', name: 'Each', settings: { source_entity: 'deal', field: 'name = name OR name', value: 'x', steps: [] } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    expect(await runRow(id)).toMatchObject({ status: 'failed', stop_reason: 'Choose a field to match' });
  });

  it('a loop says how many records it did, which could not be done and why, and when there were too many', async () => {
    const d = await deal();
    const many = (source: string, n: number, who: string | null) =>
      admin.query(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, source) SELECT $1, 'Looped ' || i, $2, $3, $4, 'open', $5 FROM generate_series(1, $6::int) i`, [tenant, pipeline, sNew, who, source, n]);
    const loop = async (source: string) => {
      const w = await def([{ id: 's0', type: 'loop', name: 'Each', settings: { source_entity: 'deal', field: 'source', value: source, steps: [{ id: 'i0', type: 'notification', name: 'Tell', settings: { to: ['owner'], text: 'About {{record.name}}' } }] } }]);
      const id = await engine.start(tenant, w, 'deal', d, owner);
      await sweep();
      const step = (await admin.query('SELECT status, message, error FROM workflow_run_steps WHERE run_id = $1', [id])).rows[0];
      return { ...step, run: (await runRow(id)).status };
    };
    await many('few', 2, owner);
    await many('few', 1, null);
    expect(await loop('few')).toMatchObject({ status: 'done', message: 'Ran it on 2 records; 1 could not be done (Choose who to tell)', run: 'done' });
    await many('none', 2, null);
    expect(await loop('none')).toMatchObject({ status: 'failed', error: 'None of the 2 records could be done: Choose who to tell', run: 'failed' });
    await many('lots', 101, owner);
    expect(await loop('lots')).toMatchObject({ status: 'done', message: 'Ran it on 100 records; more than 100 matched, so the rest were left out' });
    expect(await loop('nobody has this')).toMatchObject({ status: 'done', message: 'Ran it on 0 records' });
    await admin.query('DELETE FROM notifications WHERE tenant_id = $1', [tenant]);
  });

  describe('the blocks inside a loop', () => {
    type Kind = 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice';
    const TABLE: Record<Kind, string> = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', quote: 'invoices', invoice: 'invoices' };
    const row = async (sql: string, params: unknown[]) => (await admin.query(sql, params)).rows[0];
    let number = 0;
    /** A record of any kind, with whatever else it needs to exist. */
    const make = async (kind: Kind, values: Record<string, unknown>) => {
      const base: Record<string, unknown> =
        kind === 'deal' ? { name: 'D', pipeline_id: pipeline, stage_id: sNew, status: 'open' }
        : kind === 'contact' ? { first_name: 'C' }
        : kind === 'quote' || kind === 'invoice' ? { invoice_type: kind, invoice_number: `${kind.slice(0, 2)}${String(stamp).slice(-6)}${++number}`, financial_year: '2030-31', status: 'draft' }
        : { name: 'N' };
      const v = { tenant_id: tenant, owner_id: owner, ...base, ...values };
      const keys = Object.keys(v);
      return (await row(`INSERT INTO ${TABLE[kind]} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(v))).id as string;
    };
    /** Runs a workflow on a record (a new deal unless told) and returns how its first step ended. */
    const go = async (steps: unknown[], o: { on?: string; kind?: Kind; by?: string; at?: Date } = {}) => {
      const w = (await row(`INSERT INTO workflow_definitions (tenant_id, entity, name, start_mode, steps, enabled) VALUES ($1, $2, 'W', 'manual', $3, true) RETURNING id`, [tenant, o.kind ?? 'deal', JSON.stringify(steps)])).id;
      const run = await engine.start(tenant, w, o.kind ?? 'deal', o.on ?? (await deal()), o.by ?? owner, o.at);
      await sweep(o.at);
      const step = (await admin.query('SELECT id, status, message, error, result FROM workflow_run_steps WHERE run_id = $1 ORDER BY step_index', [run])).rows;
      return { ...step[0], steps: step, id: run, run: (await runRow(run)).status as string };
    };
    const each = (settings: Record<string, unknown>, steps: unknown[]) => [{ id: 's0', type: 'loop', name: 'Each', settings: { ...settings, steps } }];
    const tellOwner = { id: 'i0', type: 'notification', name: 'Tell', settings: { to: ['owner'], text: 'About {{record.name}}' } };
    const titles = async (who: string) => (await admin.query('SELECT title, link FROM notifications WHERE tenant_id = $1 AND user_id = $2 ORDER BY title', [tenant, who])).rows;
    const blocksOf = (step: any) => step.result.rounds.map((r: any) => r.blocks.map((b: any) => `${b.name} ${b.status}: ${b.said}`));

    afterEach(async () => {
      await admin.query('DELETE FROM notifications WHERE tenant_id = $1', [tenant]);
      await admin.query('DELETE FROM tasks WHERE tenant_id = $1', [tenant]);
      for (const t of ['invoices', 'deals', 'leads', 'contacts', 'companies']) await admin.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [tenant]);
      await admin.query('DELETE FROM custom_fields WHERE tenant_id = $1', [tenant]);
      await admin.query('DELETE FROM crm_jobs WHERE tenant_id = $1', [tenant]);
    });

    it('run in order on each record, with that record’s own name, amount and owner, and see what the block before changed', async () => {
      const from = await deal({ name: 'The first one', value: 999 });
      const a = await make('deal', { name: 'Acme', source: 'fair', value: 250000, owner_id: approverA });
      const b = await make('deal', { name: 'Beta', source: 'fair', value: 1050050, owner_id: approverB });
      const at = new Date('2031-05-01T04:00:00Z');
      const run = await go([
        { id: 's0', type: 'set_variable', name: 'Keep', settings: { key: 'from', value: '{{record.name}}' } },
        ...each({ source_entity: 'deal', field: 'source', value: 'fair' }, [
          { id: 'i0', type: 'set_field', name: 'Describe', settings: { fields: { description: '{{record.name}} of {{owner.name}}, from {{var.from}}' } } },
          { id: 'i1', type: 'task', name: 'Call', settings: { title: 'Call {{record.name}} about {{record.value}}', responsible: ['owner'], observers: [owner], due_in: { amount: 3, unit: 'days' } } },
          { id: 'i2', type: 'notification', name: 'Tell', settings: { to: ['owner'], text: '{{record.description}} ({{record.value}})' } },
        ]),
      ], { on: from, at });
      expect(run.run).toBe('done');
      expect(run.steps[1]).toMatchObject({ status: 'done', message: 'Ran it on 2 records', result: { entity: 'deal' } });
      expect(run.steps[1].result.rounds.map((r: any) => r.id)).toEqual([a, b]);
      expect(blocksOf(run.steps[1])).toEqual([
        ['Describe done: Changed Description', 'Call done: Created the task “Call Acme about ₹2,500”', 'Tell done: Told 1 person'],
        ['Describe done: Changed Description', 'Call done: Created the task “Call Beta about ₹10,500.50”', 'Tell done: Told 1 person'],
      ]);
      const about = async (id: string) => (await row('SELECT description FROM deals WHERE id = $1', [id])).description;
      expect([await about(a), await about(b), await about(from)]).toEqual(['Acme of A, from The first one', 'Beta of B, from The first one', null]);
      // Only this run's tasks: an earlier test leaves its own task in the company.
      const tasks = (await admin.query(`SELECT title, responsible_id, deadline, related_type, related_id FROM tasks WHERE tenant_id = $1 AND related_id = ANY($2::uuid[]) ORDER BY title`, [tenant, [a, b]])).rows;
      const deadline = new Date('2031-05-04T04:00:00Z');
      expect(tasks).toEqual([
        { title: 'Call Acme about ₹2,500', responsible_id: approverA, deadline, related_type: 'deal', related_id: a },
        { title: 'Call Beta about ₹10,500.50', responsible_id: approverB, deadline, related_type: 'deal', related_id: b },
      ]);
      expect(await titles(approverA)).toEqual([{ title: 'Acme of A, from The first one (₹2,500)', link: `/deals/${a}` }]);
      expect(await titles(approverB)).toEqual([{ title: 'Beta of B, from The first one (₹10,500.50)', link: `/deals/${b}` }]);
    });

    const KINDS: { kind: Kind; match: string; name: string; set: [string, unknown, string]; link: (id: string) => string }[] = [
      { kind: 'lead', match: 'city', name: 'name', set: ['title', 'Buyer', 'Designation'], link: (id) => `/leads?open=${id}` },
      { kind: 'deal', match: 'deal_type', name: 'name', set: ['win_probability', 80, 'Win probability'], link: (id) => `/deals/${id}` },
      { kind: 'contact', match: 'department', name: 'first_name', set: ['title', 'Buyer', 'Designation'], link: (id) => `/contacts?open=${id}` },
      { kind: 'company', match: 'industry', name: 'name', set: ['employee_count', 12, 'Employees'], link: (id) => `/contacts?company=${id}` },
      { kind: 'quote', match: 'terms_conditions', name: 'invoice_number', set: ['notes', 'Checked', 'Notes'], link: (id) => `/invoices?open=${id}` },
      { kind: 'invoice', match: 'terms_conditions', name: 'invoice_number', set: ['notes', 'Checked', 'Notes'], link: (id) => `/invoices?open=${id}` },
    ];
    for (const { kind, match, name, set, link } of KINDS) {
      it(`all work on ${kind === 'company' ? 'companies' : `${kind}s`}, from a workflow on a deal, and leave out what is in the recycle bin`, async () => {
        // A quote or invoice number has 16 characters at most.
        const tag = kind === 'quote' || kind === 'invoice' ? String(stamp).slice(-6) : String(stamp);
        const one = await make(kind, { [match]: 'Steel', [name]: `One ${tag}`, owner_id: approverA });
        const two = await make(kind, { [match]: 'Steel', [name]: `Two ${tag}`, owner_id: approverB });
        const other = await make(kind, { [match]: 'Paper' });
        const binned = await make(kind, { [match]: 'Steel', deleted_at: new Date() });
        // A quote is not an invoice, though both are kept in one table.
        const twin = kind === 'quote' || kind === 'invoice' ? await make(kind === 'quote' ? 'invoice' : 'quote', { [match]: 'Steel' }) : null;
        const r = await go(each({ source_entity: kind, field: match, value: 'Steel' }, [
          { id: 'i0', type: 'set_field', name: 'Set', settings: { fields: { [set[0]]: set[1] } } },
          { id: 'i1', type: 'task', name: 'Task', settings: { title: `Look at {{record.${name}}}`, responsible: ['owner'] } },
          { id: 'i2', type: 'notification', name: 'Tell', settings: { to: ['owner'], text: `See {{record.${name}}}` } },
        ]));
        expect(r).toMatchObject({ status: 'done', message: 'Ran it on 2 records', error: null, run: 'done' });
        expect(r.result.rounds.map((x: any) => x.id)).toEqual([one, two]);
        expect(r.result.rounds[0].blocks[0]).toEqual({ type: 'set_field', name: 'Set', status: 'done', said: `Changed ${set[2]}` });
        const now = async (id: string | null) => id && (await row(`SELECT ${set[0]} AS v FROM ${TABLE[kind]} WHERE id = $1`, [id])).v;
        expect([await now(one), await now(two)]).toEqual([set[1], set[1]]);
        for (const id of [other, binned, twin]) expect(await now(id)).not.toEqual(set[1]);
        const tasks = (await admin.query('SELECT title, related_type, related_id, responsible_id FROM tasks WHERE tenant_id = $1 ORDER BY title', [tenant])).rows;
        const type = kind === 'quote' ? 'invoice' : kind;
        expect(tasks).toEqual([
          { title: `Look at One ${tag}`, related_type: type, related_id: one, responsible_id: approverA },
          { title: `Look at Two ${tag}`, related_type: type, related_id: two, responsible_id: approverB },
        ]);
        expect(await titles(approverA)).toEqual([{ title: `See One ${tag}`, link: link(one) }]);
        expect(await titles(approverB)).toEqual([{ title: `See Two ${tag}`, link: link(two) }]);
      });
    }

    it('one that cannot run holds up neither the blocks after it nor the other records, and the history says so', async () => {
      const a = await make('deal', { name: 'Acme', source: 'mixed' });
      const b = await make('deal', { name: 'Nobody’s', source: 'mixed', owner_id: null });
      const note = { id: 'i1', type: 'set_field', name: 'Note', settings: { fields: { description: 'Seen' } } };
      const some = await go(each({ source_entity: 'deal', field: 'source', value: 'mixed' }, [tellOwner, note]));
      expect(some).toMatchObject({ status: 'done', message: 'Ran it on 2 records, 1 of them only partly (Choose who to tell)', run: 'done' });
      expect(some.result.rounds.map((r: any) => r.id)).toEqual([a, b]);
      expect(blocksOf(some)).toEqual([['Tell done: Told 1 person', 'Note done: Changed Description'], ['Tell failed: Choose who to tell', 'Note done: Changed Description']]);
      expect((await row('SELECT description FROM deals WHERE id = $1', [b])).description).toBe('Seen');

      await make('deal', { name: 'Alone', source: 'alone', owner_id: null });
      expect(await go(each({ source_entity: 'deal', field: 'source', value: 'alone' }, [tellOwner, note]))).toMatchObject({ status: 'done', message: 'Ran it on 1 record, only partly (Choose who to tell)' });
      // Nothing at all could be done: the workflow stops there, and the history keeps what each record got.
      const none = await go(each({ source_entity: 'deal', field: 'source', value: 'alone' }, [tellOwner]));
      expect(none).toMatchObject({ status: 'failed', error: 'None of the 1 record could be done: Choose who to tell', run: 'failed' });
      expect(blocksOf(none)).toEqual([['Tell failed: Choose who to tell']]);
    });

    it('a block that cannot run inside a loop is said, not left out quietly', async () => {
      await make('deal', { name: 'Acme', source: 'odd' });
      const r = await go(each({ source_entity: 'deal', field: 'source', value: 'odd' }, [{ id: 'c', type: 'condition', name: 'Big?', settings: { conditions: [[{ field: 'value', op: 'gt', value: 1 }]] } }, tellOwner]));
      expect(r).toMatchObject({ status: 'done', message: 'Ran it on 1 record, only partly (“Big?” cannot run inside a loop)' });
      expect(await titles(owner)).toHaveLength(1);
    });

    it('someone who left is not counted as told, and does not stop the rest of the workflow', async () => {
      await make('deal', { name: 'Acme', source: 'left' });
      await make('deal', { name: 'Beta', source: 'left' });
      const to = (...who: string[]) => ({ id: 'i', type: 'notification', name: 'Tell', settings: { to: who, text: 'Hi' } });
      await admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [approverB, tenant]);
      try {
        const loop = (steps: unknown[]) => each({ source_entity: 'deal', field: 'source', value: 'left' }, steps);
        const some = await go(loop([to(approverA, approverB)]));
        expect(some).toMatchObject({ status: 'done', message: 'Ran it on 2 records' });
        expect(blocksOf(some)[0]).toEqual(['Tell done: Told 1 person; B is no longer an active member of this company']);
        const none = await go([...loop([to(approverB)]), { id: 's1', type: 'notification', name: 'After', settings: { to: ['actor'], text: 'After the loop' } }]);
        expect(none).toMatchObject({ status: 'skipped', message: 'Nothing was done on the 2 records: Nobody was told: B is no longer an active member of this company', run: 'done' });
        expect((await titles(owner)).map((n) => n.title)).toEqual(['After the loop']);
        // The same block on its own.
        expect(await go([to(approverB)])).toMatchObject({ status: 'skipped', message: 'Nobody was told: B is no longer an active member of this company', run: 'done' });
        // A task cannot be given to them at all.
        expect(await go(loop([{ id: 't', type: 'task', name: 'Task', settings: { title: 'Call', responsible: [approverB] } }]))).toMatchObject({ status: 'failed', run: 'failed' });
        expect((await admin.query('SELECT 1 FROM tasks WHERE tenant_id = $1', [tenant])).rows).toHaveLength(0);
      } finally {
        await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [approverB, tenant]);
      }
    });

    it('records are matched by an amount, a number, a date, a person, a company’s own field, or a value of the workflow’s record', async () => {
      const field = (code: string, label: string, type: string, options = '[]') =>
        admin.query('INSERT INTO custom_fields (tenant_id, entity, code, label, type, options) VALUES ($1, $2, $3, $4, $5, $6)', [tenant, 'deal', code, label, type, options]);
      await field('cf_00000000a1', 'Tier', 'list', '[{"code":"gold","label":"Gold"}]');
      await field('cf_00000000a2', 'Rush', 'boolean');
      await field('cf_00000000a3', 'Seats', 'number');
      await field('cf_00000000a4', 'Keeper', 'person');
      const custom = { cf_00000000a1: 'gold', cf_00000000a2: true, cf_00000000a3: 5, cf_00000000a4: approverA };
      const it = await make('deal', { name: 'It', source: 'Trade Fair', value: 4242, win_probability: 35, expected_close_date: '2031-03-01', owner_id: approverA, custom: JSON.stringify(custom) });
      const on = await deal({ name: 'It' });
      await admin.query(`UPDATE deals SET source = '  trade fair ' WHERE id = $1`, [on]);
      const matched = async (f: string, value: unknown) => ((await go(each({ source_entity: 'deal', field: f, value }, [{ ...tellOwner, settings: { to: ['actor'], text: 'x' } }]), { on })).result?.rounds ?? []).map((r: any) => r.id);
      for (const [f, value] of [['value', 4242], ['win_probability', 35], ['expected_close_date', '2031-03-01'], ['owner_id', approverA], ['custom.cf_00000000a1', 'gold'], ['custom.cf_00000000a2', true], ['custom.cf_00000000a3', 5], ['custom.cf_00000000a4', approverA]] as const) {
        expect(await matched(f, value), f).toEqual([it]);
      }
      // Capitals and spaces around it make no difference, as in a condition; "{{record.…}}" is the record the workflow runs on.
      expect((await matched('source', '{{record.source}}')).sort()).toEqual([it, on].sort());
      expect((await matched('name', '{{record.name}}')).sort()).toEqual([it, on].sort());
      expect(await matched('custom.cf_00000000a1', 'Gold plated')).toEqual([]);
    });

    it('nothing to match with, or nothing inside the loop, is said in words', async () => {
      await make('deal', { name: 'No source', source: null });
      const blank = await go(each({ source_entity: 'deal', field: 'source', value: '{{record.source}}' }, [tellOwner]));
      expect(blank).toMatchObject({ status: 'done', message: 'Ran it on 0 records: there was nothing to match, the value is empty on this record', run: 'done' });
      expect(await go(each({ source_entity: 'deal', field: 'status', value: 'open' }, []))).toMatchObject({ status: 'done', message: 'There is no block inside the loop, so nothing was done' });
      expect(await titles(owner)).toHaveLength(0);
    });

    it('a contact is changed as the person the block acts as: their role decides, and the history names them', async () => {
      const lim = (await row(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Lim') RETURNING id`, [`lim.wfb${stamp}@example.com`])).id;
      try {
        await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'member')`, [lim, tenant]);
        const role = (await row(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Own contacts') RETURNING id`, [tenant])).id;
        await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'contact', 'read', 'all'), ($1, $2, 'contact', 'edit', 'own'), ($1, $2, 'company', 'read', 'all')`, [role, tenant]);
        await admin.query('INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)', [tenant, role, lim]);
        const own = await make('contact', { first_name: 'Own', department: 'Buying', owner_id: lim });
        const free = await make('contact', { first_name: 'Free', department: 'Buying', owner_id: null });
        const r = await go(each({ source_entity: 'contact', field: 'department', value: 'Buying' }, [{ id: 'i', type: 'set_field', name: 'Set', settings: { fields: { title: 'Head' } } }]), { by: lim });
        expect(r).toMatchObject({ status: 'done', message: 'Ran it on 1 record; 1 could not be done (Acting as Lim: You can see this contact but your role does not let you change it.)' });
        expect((await admin.query('SELECT first_name, title FROM contacts WHERE id = ANY($1::uuid[]) ORDER BY 1', [[own, free]])).rows).toEqual([{ first_name: 'Free', title: null }, { first_name: 'Own', title: 'Head' }]);
        expect((await admin.query(`SELECT new_value, user_id FROM crm_history WHERE contact_id = $1 AND kind = 'field'`, [own])).rows).toEqual([{ new_value: 'Head', user_id: lim }]);
        // Companies go the same way.
        await make('company', { name: 'Free Ltd', industry: 'Steel', owner_id: null });
        const co = await go(each({ source_entity: 'company', field: 'industry', value: 'Steel' }, [{ id: 'i', type: 'set_field', name: 'Set', settings: { fields: { website: 'x.example' } } }]), { by: lim });
        expect(co.error).toBe('None of the 1 record could be done: Acting as Lim: You can see this company but your role does not let you change it.');
      } finally {
        await admin.query('DELETE FROM crm_history WHERE tenant_id = $1', [tenant]);
        await admin.query('DELETE FROM workflow_runs WHERE tenant_id = $1', [tenant]);
        await admin.query('DELETE FROM users WHERE id = $1', [lim]);
      }
    });

    it('a workflow on a contact or a company knows its owner, and does not start on one in the recycle bin', async () => {
      const firm = await make('company', { name: 'Steel Co', owner_id: approverB });
      const c = await make('contact', { first_name: 'Asha', company_id: firm, owner_id: approverA });
      const tell = (text: string) => [{ id: 's0', type: 'notification', name: 'Tell', settings: { to: ['owner'], text } }];
      expect(await go(tell('{{record.first_name}} of {{company.name}} is {{owner.name}}’s'), { kind: 'contact', on: c })).toMatchObject({ status: 'done', message: 'Told 1 person' });
      expect(await titles(approverA)).toEqual([{ title: 'Asha of Steel Co is A’s', link: `/contacts?open=${c}` }]);
      expect(await go(tell('{{record.name}} is {{owner.name}}’s'), { kind: 'company', on: firm })).toMatchObject({ status: 'done' });
      expect((await titles(approverB)).map((n) => n.title)).toEqual(['Steel Co is B’s']);
      // Moving to the bin is checked by the database guard; this step is the system's, as a bin move by a job is.
      await admin.query(`BEGIN; SELECT set_config('app.system', 'on', true); UPDATE contacts SET deleted_at = now() WHERE id = '${c}'; COMMIT`);
      await expect(go(tell('x'), { kind: 'contact', on: c })).rejects.toThrow('That record was not found');
    });

    it('stopping the run ends the loop between two records, and what was done stays in the history', async () => {
      for (const name of ['a', 'b', 'c']) await make('deal', { name, source: 'long' });
      const on = await deal();
      const real = (engine as any).runAction;
      const inner = vi.spyOn(engine as any, 'runAction').mockImplementation(async (...args: any[]) => {
        const out = await real.apply(engine, args);
        await engine.stopRecord(tenant, on, 'Stopped by Owner', new Date());
        return out;
      });
      try {
        const r = await go(each({ source_entity: 'deal', field: 'source', value: 'long' }, [tellOwner]), { on });
        expect(r).toMatchObject({ status: 'stopped', message: 'Ran it on 1 record; stopped before the other 2', run: 'stopped' });
        expect(r.result.rounds).toHaveLength(1);
        expect(await titles(owner)).toHaveLength(1);
      } finally {
        inner.mockRestore();
      }
    });

    it('a loop that takes too long says how many it left, and one cut off by a restart keeps what it did', async () => {
      for (const name of ['a', 'b', 'c']) await make('deal', { name, source: 'slow' });
      const limit = (engine as any).loopMs;
      (engine as any).loopMs = -1;
      try {
        expect(await go(each({ source_entity: 'deal', field: 'source', value: 'slow' }, [tellOwner]))).toMatchObject({ status: 'done', message: 'Ran it on 0 records; there was no time for the other 3' });
      } finally {
        (engine as any).loopMs = limit;
      }
      // The server stopped after the second record: the job is claimed again and finds its step at work.
      const w = await def(each({ source_entity: 'deal', field: 'source', value: 'slow' }, [tellOwner]));
      const run = await engine.start(tenant, w, 'deal', await deal(), owner);
      const rounds = [{ id: owner, blocks: [{ type: 'notification', name: 'Tell', status: 'done', said: 'Told 1 person' }] }];
      await admin.query(`UPDATE workflow_run_steps SET status = 'running', result = $2 WHERE run_id = $1`, [run, JSON.stringify({ entity: 'deal', rounds })]);
      await sweep();
      const step = (await admin.query('SELECT status, error, result FROM workflow_run_steps WHERE run_id = $1', [run])).rows[0];
      expect(step).toMatchObject({ status: 'failed', error: expect.stringMatching(/Stopped part-way/), result: { rounds } });
      expect(await titles(owner)).toHaveLength(0);
    });
  });

  it('{{today}} is the date in India, not in London', async () => {
    const w = await def([{ id: 's0', type: 'set_variable', name: 'Day', settings: { key: 'day', value: '{{today}}' } }]);
    // 01:30 at night on 2 February in India.
    const id = await engine.start(tenant, w, 'deal', await deal(), owner, new Date('2031-02-01T20:00:00Z'));
    expect((await admin.query('SELECT variables FROM workflow_runs WHERE id = $1', [id])).rows[0].variables).toEqual({ day: '2031-02-02' });
  });

  it('a block that was running when the server stopped ends the run instead of leaving it waiting for ever', async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'notification', name: 'Tell', settings: { to: ['owner'], text: 'Hi' } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await admin.query(`UPDATE workflow_run_steps SET status = 'running' WHERE run_id = $1`, [id]);
    await sweep();
    expect(await runRow(id)).toMatchObject({ status: 'failed' });
  });

  it('an approval with nobody to approve ends the run', async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'approval', name: 'Sign off', settings: { approvers: [] } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    expect(await runRow(id)).toMatchObject({ status: 'failed', stop_reason: 'Nobody was chosen to approve' });
  });

  it('an "all" approval needs every approver, and a rejection stops the run', async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'approval', name: 'Sign off', settings: { approvers: [approverA, approverB], mode: 'all' } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    const approvals = (await admin.query(`SELECT a.id, a.approver_id FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id WHERE s.run_id = $1`, [id])).rows;
    expect(approvals).toHaveLength(2);
    const mine = (a: string) => approvals.find((x) => x.approver_id === a)!.id as string;
    await engine.decide(tenant, mine(approverA), approverA, true, null);
    expect((await admin.query(`SELECT status FROM workflow_runs WHERE id = $1`, [id])).rows[0].status).toBe('active');
    await engine.decide(tenant, mine(approverB), approverB, false, 'No');
    expect((await admin.query(`SELECT status, stop_reason FROM workflow_runs WHERE id = $1`, [id])).rows[0]).toMatchObject({ status: 'stopped', stop_reason: 'Rejected' });
  });

  const approvalsOf = async (run: string) =>
    (await admin.query(`SELECT a.id, a.approver_id, a.status, t.status AS task FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id LEFT JOIN tasks t ON t.id = a.task_id WHERE s.run_id = $1 ORDER BY a.sequence`, [run])).rows;
  const signOff = (mode: string, approvers = [approverA, approverB]) => def([{ id: 's0', type: 'approval', name: 'Sign off', settings: { approvers, mode } }]);

  it('an approval "in turn" asks the next person only after the one before says yes', async () => {
    const run = await engine.start(tenant, await signOff('turn'), 'deal', await deal(), owner);
    let [a, b] = await approvalsOf(run);
    expect([a.approver_id, b.approver_id]).toEqual([approverA, approverB]);
    expect([a.task, b.task]).toEqual(['new', null]);
    await expect(engine.decide(tenant, b.id, approverB, true, null)).rejects.toThrow(/not your turn/);
    await engine.decide(tenant, a.id, approverA, true, null);
    [a, b] = await approvalsOf(run);
    expect([a.task, b.task]).toEqual(['done', 'new']);
    expect(await runRow(run)).toMatchObject({ status: 'active' });
    await engine.decide(tenant, b.id, approverB, true, null);
    expect(await runRow(run)).toMatchObject({ status: 'done' });
  });

  it('a rejection "in turn" stops the run without asking the next person', async () => {
    const run = await engine.start(tenant, await signOff('turn'), 'deal', await deal(), owner);
    const [a, b] = await approvalsOf(run);
    await engine.decide(tenant, a.id, approverA, false, 'No');
    expect(await runRow(run)).toMatchObject({ status: 'stopped', stop_reason: 'Rejected' });
    expect((await approvalsOf(run))[1].task).toBeNull();
    await expect(engine.decide(tenant, b.id, approverB, true, null)).rejects.toThrow(/nothing of yours/);
  });

  it('"in turn" ends with a reason when the next approver has left the company', async () => {
    const run = await engine.start(tenant, await signOff('turn'), 'deal', await deal(), owner);
    const [a] = await approvalsOf(run);
    await admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [approverB, tenant]);
    try {
      await engine.decide(tenant, a.id, approverA, true, null);
      expect(await runRow(run)).toMatchObject({ status: 'failed', stop_reason: expect.stringMatching(/no longer an active member/) });
      // "Any one" goes on without them.
      const any = await engine.start(tenant, await signOff('any'), 'deal', await deal(), owner);
      expect((await approvalsOf(any)).map((x) => x.approver_id)).toEqual([approverA]);
    } finally {
      await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [approverB, tenant]);
    }
  });

  it('closes everyone else’s task once one "any" approver decides', async () => {
    const run = await engine.start(tenant, await signOff('any'), 'deal', await deal(), owner);
    const [a] = await approvalsOf(run);
    await engine.decide(tenant, a.id, approverA, true, null);
    expect((await approvalsOf(run)).map((x) => x.task)).toEqual(['done', 'done']);
  });

  it('an "any" approval finishes as soon as one approver says yes', async () => {
    const d = await deal();
    const w = await def([
      { id: 's0', type: 'approval', name: 'Sign off', settings: { approvers: [approverA, approverB], mode: 'any' } },
      { id: 's1', type: 'notification', name: 'Tell owner', settings: { to: ['owner'], text: 'Approved' } },
    ]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    const approvals = (await admin.query(`SELECT a.id, a.approver_id FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id WHERE s.run_id = $1`, [id])).rows;
    await engine.decide(tenant, approvals.find((x) => x.approver_id === approverA)!.id, approverA, true, null);
    await sweep();
    expect((await admin.query(`SELECT status FROM workflow_runs WHERE id = $1`, [id])).rows[0].status).toBe('done');
  });

  it("a 'rule' block runs a phase 7 automation rule (notify) by type", async () => {
    const d = await deal();
    const w = await def([{ id: 's0', type: 'rule', name: 'Notify', settings: { rule_type: 'notify', settings: { to: ['owner'], text: 'From the catalogue' } } }]);
    const id = await engine.start(tenant, w, 'deal', d, owner);
    await sweep();
    expect((await admin.query(`SELECT status FROM workflow_run_steps WHERE run_id = $1`, [id])).rows[0].status).toBe('done');
    expect((await admin.query(`SELECT title FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [owner])).rows[0].title).toBe('From the catalogue');
  });

  it('stays inside its own tenant: a definition and a run in one company are invisible from another, under RLS', async () => {
    const d = await deal({}, other);
    const w = await def([{ id: 's0', type: 'notification', name: 'x', settings: { to: ['owner'], text: 'hi' } }], other);
    const runId = await engine.start(other, w, 'deal', d, owner);
    // owner is a member of `tenant` only (not `other`): a plain session scoped to `tenant` must see neither row.
    const defSeen = await db.query(`SELECT 1 FROM workflow_definitions WHERE id = $1`, [w], { tenantId: tenant, userId: owner });
    const runSeen = await db.query(`SELECT 1 FROM workflow_runs WHERE id = $1`, [runId], { tenantId: tenant, userId: owner });
    expect(defSeen.rows).toHaveLength(0);
    expect(runSeen.rows).toHaveLength(0);
    // The same queries, scoped to `other`, do see them.
    expect((await db.query(`SELECT 1 FROM workflow_definitions WHERE id = $1`, [w], { tenantId: other, userId: owner })).rows).toHaveLength(1);
  });
});
