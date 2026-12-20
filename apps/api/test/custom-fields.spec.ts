import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { lastValueFrom, of } from 'rxjs';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService, requiredLabels } from '../src/custom-fields/custom-fields.service.js';
import { CustomVisibilityInterceptor } from '../src/custom-fields/custom-visibility.interceptor.js';

/** Custom fields (ADM-13): defining, checking values for each type, required, restricted and isolated per company. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Custom fields', () => {
  let admin: Pool;
  let db: DatabaseService;
  let cf: CustomFieldsService;
  let tenantA: string, tenantB: string, ann: string, ajay: string, bea: string, contactB: string, contactA: string;
  const stamp = Date.now();
  const A = (userId = ann) => ({ tenantId: tenantA, userId });
  const make = (body: Record<string, unknown>) => cf.create(A(), { entity: 'lead', ...body });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Field A'), ('Field B') RETURNING id`)).rows.map((r) => r.id);
    [ann, ajay, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, [`ann.f${stamp}@example.com`, `ajay.f${stamp}@example.com`, `bea.f${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, ajay, bea, tenantA, tenantB]);
    contactA = (await admin.query(`INSERT INTO contacts (tenant_id, first_name) VALUES ($1, 'Ravi') RETURNING id`, [tenantA])).rows[0].id;
    contactB = (await admin.query(`INSERT INTO contacts (tenant_id, first_name) VALUES ($1, 'Outsider') RETURNING id`, [tenantB])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    cf = new CustomFieldsService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, ajay, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('defines fields of every type with stable codes, in order, one name per kind of record', async () => {
    const budget = await make({ label: 'Budget', type: 'money' });
    expect(budget).toMatchObject({ label: 'Budget', type: 'money', position: 1, entity: 'lead' });
    expect(budget.code).toMatch(/^cf_[0-9a-f]{10}$/);
    const grade = await make({ label: 'Grade', type: 'list', options: ['Hot', 'Warm', 'Cold'] });
    expect(grade.options.map((o) => o.label)).toEqual(['Hot', 'Warm', 'Cold']);
    expect(grade.options[0].code).toMatch(/^o_/);
    await expect(make({ label: 'budget', type: 'text' })).rejects.toThrow(/already exists/);
    // The same name is fine on another kind of record.
    await expect(cf.create(A(), { entity: 'deal', label: 'Budget', type: 'money' })).resolves.toBeTruthy();
    await expect(make({ label: '', type: 'text' })).rejects.toThrow(/needs a name/);
    await expect(make({ label: 'X', type: 'colour' })).rejects.toThrow(/field type/);
    await expect(make({ label: 'X', type: 'list', options: [] })).rejects.toThrow(/at least one choice/);
    await expect(make({ label: 'X', type: 'list', options: ['a', 'A'] })).rejects.toThrow(/twice/);
    await expect(make({ label: 'X', type: 'record' })).rejects.toThrow(/kind of record/);
    await expect(cf.create(A(), { entity: 'nope', label: 'X', type: 'text' })).rejects.toThrow(/kind of record/);
    await expect(make({ label: 'T', type: 'text', tooltip: 'x'.repeat(251) })).rejects.toThrow(/too long/);
    await expect(make({ label: 'Q', type: 'text', required_stages: ['no_such_stage'] })).rejects.toThrow(/no longer exists/);
    await expect(cf.create(A(), { entity: 'contact', label: 'Q', type: 'text', required_stages: ['new'] })).rejects.toThrow(/only leads and deals have stages/i);
    await expect(make({ label: 'V', type: 'text', visible_to: [bea] })).rejects.toThrow(/active member of this company/);
    const order = (await cf.list(A(), 'lead', true)).fields.map((f) => f.label);
    expect(order).toEqual(['Budget', 'Grade']);
  });

  it('checks every type, and clears a field when its value is emptied', async () => {
    const mk = async (label: string, type: string, extra: Record<string, unknown> = {}) => (await make({ label, type, ...extra })).code;
    const c = {
      text: await mk('T1', 'text'), num: await mk('N1', 'number'), money: await mk('M1', 'money'), date: await mk('D1', 'date'), dt: await mk('DT1', 'datetime'),
      bool: await mk('B1', 'boolean'), list: await mk('L1', 'list', { options: ['One', 'Two'] }), multi: await mk('ML1', 'multilist', { options: ['Red', 'Green', 'Blue'] }),
      person: await mk('P1', 'person'), rec: await mk('R1', 'record', { config: { target: 'contact' } }), addr: await mk('A1', 'address'), url: await mk('U1', 'url'),
    };
    const list = (await cf.defs(tenantA, 'lead')).find((d) => d.code === c.list)!;
    const multi = (await cf.defs(tenantA, 'lead')).find((d) => d.code === c.multi)!;
    const ok = await cf.clean(A(), 'lead', {
      [c.text]: ' hello ', [c.num]: 12.5, [c.money]: 150000, [c.date]: '2026-12-31', [c.dt]: '2026-12-31T10:00:00+05:30', [c.bool]: false,
      [c.list]: list.options[1].code, [c.multi]: [multi.options[0].code, multi.options[2].code, multi.options[0].code], [c.person]: ajay, [c.rec]: contactA, [c.addr]: '1 MG Road', [c.url]: 'example.in/page',
    });
    expect(ok.custom).toMatchObject({ [c.text]: 'hello', [c.num]: 12.5, [c.money]: 150000, [c.date]: '2026-12-31', [c.dt]: '2026-12-31T04:30:00.000Z', [c.bool]: false, [c.list]: list.options[1].code, [c.person]: ajay, [c.rec]: contactA });
    expect(ok.custom[c.multi]).toEqual([multi.options[0].code, multi.options[2].code]);
    expect(ok.changed.length).toBe(12);

    const bad = (patch: Record<string, unknown>) => cf.clean(A(), 'lead', patch);
    await expect(bad({ [c.num]: 'abc' })).rejects.toThrow(/enter a number/);
    await expect(bad({ [c.money]: -5 })).rejects.toThrow(/amount in rupees/);
    await expect(bad({ [c.date]: '2026-02-30' })).rejects.toThrow(/date like/);
    await expect(bad({ [c.date]: '31-12-2026' })).rejects.toThrow(/date like/);
    await expect(bad({ [c.dt]: 'not a time' })).rejects.toThrow(/date and time/);
    await expect(bad({ [c.bool]: 'yes' })).rejects.toThrow(/yes or no/);
    await expect(bad({ [c.list]: 'o_deadbeef' })).rejects.toThrow(/listed choices/);
    await expect(bad({ [c.multi]: ['o_deadbeef'] })).rejects.toThrow(/listed choices/);
    await expect(bad({ [c.person]: bea })).rejects.toThrow(/person from this company/);
    await expect(bad({ [c.rec]: contactB })).rejects.toThrow(/contact does not exist/);
    await expect(bad({ [c.rec]: 'not-an-id' })).rejects.toThrow(/choose a record/);
    await expect(bad({ [c.url]: 'not a url' })).rejects.toThrow(/web address/);
    await expect(bad({ [c.text]: 'x'.repeat(501) })).rejects.toThrow(/too long/);
    await expect(bad({ cf_0000000000: 'x' })).rejects.toThrow(/Unknown custom field/);
    await expect(cf.clean(A(), 'lead', [1] as any)).rejects.toThrow(/object of field codes/);

    // Emptying a value removes it; untouched fields stay.
    const cleared = await cf.clean(A(), 'lead', { [c.text]: '', [c.multi]: [] }, { existing: ok.custom });
    expect(cleared.custom[c.text]).toBeUndefined();
    expect(cleared.custom[c.multi]).toBeUndefined();
    expect(cleared.custom[c.num]).toBe(12.5);
    expect(cleared.changed.sort()).toEqual(['ML1', 'T1']);
    // Nothing sent leaves the values alone.
    expect((await cf.clean(A(), 'lead', undefined, { existing: ok.custom })).custom).toEqual(ok.custom);
  });

  it('takes what an Excel import has: labels, rupees, day-first dates, yes and no', async () => {
    const defs = await cf.defs(tenantA, 'lead');
    const code = (label: string) => defs.find((d) => d.label === label)!.code;
    const r = await cf.clean(
      A(),
      'lead',
      { [code('L1')]: 'two', [code('M1')]: '₹1,50,000', [code('D1')]: '31/12/2026', [code('B1')]: 'Yes', [code('ML1')]: 'red; Blue', [code('P1')]: `ajay.f${stamp}@example.com`, [code('N1')]: '1,234.5' },
      { lenient: true }
    );
    const list = defs.find((d) => d.label === 'L1')!;
    expect(r.custom).toMatchObject({ [code('L1')]: list.options[1].code, [code('M1')]: 15000000, [code('D1')]: '2026-12-31', [code('B1')]: true, [code('P1')]: ajay, [code('N1')]: 1234.5 });
    expect(r.custom[code('ML1')]).toHaveLength(2);
    await expect(cf.clean(A(), 'lead', { [code('R1')]: contactA }, { lenient: true })).rejects.toThrow(/cannot be imported/);
    await expect(cf.clean(A(), 'lead', { [code('M1')]: '₹1,50,000' })).resolves.toBeTruthy(); // typed text in a form is rupees too
  });

  it('asks for required fields on every save or at chosen stages, and skips fields the person cannot see', async () => {
    const always = await make({ label: 'Needs always', type: 'text', required_stages: ['*'] });
    const atQualified = await make({ label: 'Needs at qualified', type: 'text', required_stages: ['qualified'] });
    const defs = await cf.defs(tenantA, 'lead');
    expect(requiredLabels(defs, {}, 'new', ann)).toEqual(['Needs always']);
    expect(requiredLabels(defs, {}, 'qualified', ann).sort()).toEqual(['Needs always', 'Needs at qualified']);
    expect(requiredLabels(defs, { [always.code]: 'x', [atQualified.code]: 'y' }, 'qualified', ann)).toEqual([]);
    await expect(cf.clean(A(), 'lead', { [always.code]: '' }, { enforce: true, stageKey: 'new' })).rejects.toThrow(/Fill in the Needs always first/);
    await expect(cf.clean(A(), 'lead', { [always.code]: 'ok' }, { enforce: true, stageKey: 'qualified' })).rejects.toThrow(/Needs at qualified/);
    await expect(cf.clean(A(), 'lead', { [always.code]: 'ok', [atQualified.code]: 'ok' }, { enforce: true, stageKey: 'qualified' })).resolves.toBeTruthy();
    // A field only some people see is not asked of the rest.
    const secret = await make({ label: 'Margin', type: 'text', required_stages: ['*'], visible_to: [ann] });
    const all = await cf.defs(tenantA, 'lead');
    expect(requiredLabels(all, {}, 'new', ajay)).not.toContain('Margin');
    expect(requiredLabels(all, {}, 'new', ann)).toContain('Margin');
    await cf.remove(A(), secret.id);
    await cf.remove(A(), always.id);
    await cf.remove(A(), atQualified.id);
  });

  it('hides a restricted field from everyone else in every reply, and refuses their edits', async () => {
    const margin = await make({ label: 'Secret margin', type: 'text', visible_to: [ann] });
    expect((await cf.list(A(ajay), 'lead')).fields.map((f) => f.label)).not.toContain('Secret margin');
    expect((await cf.list(A(ann), 'lead')).fields.map((f) => f.label)).toContain('Secret margin');
    // Admin management lists everything, including fields the admin cannot see.
    expect((await cf.list(A(ajay), 'lead', true)).fields.map((f) => f.label)).toContain('Secret margin');
    await expect(cf.clean(A(ajay), 'lead', { [margin.code]: 'x' })).rejects.toThrow(/cannot change/);
    await expect(cf.clean(A(ann), 'lead', { [margin.code]: '40%' })).resolves.toBeTruthy();

    const interceptor = new CustomVisibilityInterceptor(cf);
    const reply = () => ({ leads: [{ id: 1, custom: { [margin.code]: '40%', other: 1 } }, { id: 2, deal: { custom: { [margin.code]: '30%' } } }], total: 2 });
    const through = (userId: string) => lastValueFrom(interceptor.intercept({ switchToHttp: () => ({ getRequest: () => ({ tenantId: tenantA, userId }) }) } as any, { handle: () => of(reply()) }));
    const forAjay: any = await through(ajay);
    expect(forAjay.leads[0].custom).toEqual({ other: 1 });
    expect(forAjay.leads[1].deal.custom).toEqual({});
    const forAnn: any = await through(ann);
    expect(forAnn.leads[0].custom[margin.code]).toBe('40%');
    // A reply with no custom values is returned as it is.
    const plain = { ok: true };
    expect(await lastValueFrom(interceptor.intercept({ switchToHttp: () => ({ getRequest: () => ({ tenantId: tenantA, userId: ajay }) }) } as any, { handle: () => of(plain) }))).toBe(plain);
    await cf.remove(A(), margin.id);
  });

  it('renames choices without losing values, drops removed choices from records, and deleting a field clears its values', async () => {
    const f = await make({ label: 'Tier', type: 'list', options: ['Gold', 'Silver', 'Bronze'] });
    const multi = await make({ label: 'Tags', type: 'multilist', options: ['a', 'b', 'c'] });
    const [gold, silver] = f.options;
    const [ta, tb, tc] = multi.options;
    const l1 = (await admin.query(`INSERT INTO leads (tenant_id, name, custom) VALUES ($1, 'Tier One', $2) RETURNING id`, [tenantA, { [f.code]: gold.code, [multi.code]: [ta.code, tb.code] }])).rows[0].id;
    const l2 = (await admin.query(`INSERT INTO leads (tenant_id, name, custom) VALUES ($1, 'Tier Two', $2) RETURNING id`, [tenantA, { [f.code]: silver.code, [multi.code]: [tc.code] }])).rows[0].id;
    // Rename Gold to Platinum (same code), remove Silver and the "c" tag.
    const u = await cf.update(A(), f.id, { options: [{ code: gold.code, label: 'Platinum' }, { code: f.options[2].code, label: 'Bronze' }] });
    expect(u.options[0]).toEqual({ code: gold.code, label: 'Platinum' });
    await cf.update(A(), multi.id, { options: [ta, tb] });
    const rows = (await admin.query(`SELECT id, custom FROM leads WHERE id = ANY($1)`, [[l1, l2]])).rows;
    const by = (id: string) => rows.find((r) => r.id === id).custom;
    expect(by(l1)[f.code]).toBe(gold.code); // renamed choice keeps its records
    expect(by(l2)[f.code]).toBeUndefined(); // removed choice is gone from the record
    expect(by(l1)[multi.code]).toEqual([ta.code, tb.code]);
    expect(by(l2)[multi.code]).toBeUndefined();
    expect(await cf.usage(tenantA, f.id)).toEqual({ label: 'Tier', records: 1 });
    await expect(cf.update(A(), f.id, { type: 'text' })).rejects.toThrow(/type cannot change/);
    await expect(cf.update(A(), f.id, { label: 'Budget' })).rejects.toThrow(/already exists/);
    const gone = await cf.remove(A(), f.id);
    expect(gone).toEqual({ deleted: true, label: 'Tier', records_cleared: 1 });
    expect((await admin.query(`SELECT custom FROM leads WHERE id = $1`, [l1])).rows[0].custom[f.code]).toBeUndefined();
    expect((await admin.query(`SELECT custom FROM leads WHERE id = $1`, [l1])).rows[0].custom[multi.code]).toEqual([ta.code, tb.code]);
    await cf.remove(A(), multi.id);
  });

  it('reorders fields, names linked records, and stops at the limit of 50', async () => {
    const defs = await cf.defs(tenantA, 'deal');
    const ids = defs.map((d) => d.id).reverse();
    const out = await cf.reorder(A(), 'deal', ids);
    expect(out.fields.map((f) => f.id)).toEqual(ids);
    await expect(cf.reorder(A(), 'deal', ids.slice(1))).rejects.toThrow(/changed/);
    expect(await cf.recordNames(tenantA, 'contact', [contactA])).toEqual({ [contactA]: 'Ravi' });
    expect(await cf.recordNames(tenantA, 'contact', [contactB])).toEqual({});
    // Searching for a record to link: matches by text, treats % as text, and never finds another company's.
    expect((await cf.recordSearch(tenantA, 'contact', 'rav')).results.map((r: { id: string }) => r.id)).toEqual([contactA]);
    expect((await cf.recordSearch(tenantA, 'contact', '')).results.map((r: { id: string }) => r.id)).toEqual([contactA]);
    expect((await cf.recordSearch(tenantA, 'contact', '%')).results).toEqual([]);
    expect((await cf.recordSearch(tenantA, 'contact', 'outsider')).results).toEqual([]);
    await expect(cf.recordSearch(tenantA, 'invoice', 'x')).rejects.toThrow(/Unknown kind/);
    const have = (await cf.defs(tenantA, 'invoice')).length;
    for (let i = have; i < 50; i++) await cf.create(A(), { entity: 'invoice', label: `Field ${i}`, type: 'text' });
    await expect(cf.create(A(), { entity: 'invoice', label: 'One too many', type: 'text' })).rejects.toThrow(/at most 50/);
  });

  it('keeps one company’s fields and values out of another’s', async () => {
    const theirs = await cf.create({ tenantId: tenantB, userId: bea }, { entity: 'lead', label: 'Budget', type: 'text' });
    expect((await cf.list({ tenantId: tenantB, userId: bea }, 'lead')).fields.map((f) => f.id)).toEqual([theirs.id]);
    await expect(cf.update(A(), theirs.id, { label: 'Hijack' })).rejects.toThrow(/not found/);
    await expect(cf.remove(A(), theirs.id)).rejects.toThrow(/not found/);
    await expect(cf.clean(A(), 'lead', { [theirs.code]: 'x' })).rejects.toThrow(/Unknown custom field/);
    await expect(db.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, position) VALUES ($1, 'lead', 'cf_aaaaaaaaaa', 'Sneaky', 'text', 1)`, [tenantA], { tenantId: tenantB })).rejects.toThrow(/row-level security/);
  });
});
