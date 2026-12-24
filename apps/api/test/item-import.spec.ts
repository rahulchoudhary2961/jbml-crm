import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService, writtenDate, type FieldDef } from '../src/custom-fields/custom-fields.service.js';
import { RecordTypesService } from '../src/record-types/record-types.service.js';
import { ItemsService } from '../src/record-types/items.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Importing items of a company's own record type from a sheet (CRM-47), on the real database. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Import of record type items', () => {
  let admin: Pool, db: DatabaseService, cf: CustomFieldsService, items: ItemsService;
  let tenant: string, ann: string, raj: string, type: any;
  let tier: FieldDef, fee: FieldDef, on: FieldDef, at: FieldDef, tags: FieldDef, guide: FieldDef, ref: FieldDef;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const add = (who: string, rows: unknown[], more = {}) => as(who, () => items.importRows(ctx(who), type.id, { rows, ...more }));
  const byTitle = async (title: string) => (await admin.query(`SELECT i.*, s.name AS stage FROM crm_items i JOIN crm_record_type_stages s ON s.id = i.stage_id WHERE i.tenant_id = $1 AND i.title = $2`, [tenant, title])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Item import') RETURNING id`)).rows[0].id;
    const people = (await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Raj Shah'), ($3, 'x', 'Two Same'), ($4, 'x', 'Two Same') RETURNING id`, ['ann', 'raj', 's1', 's2'].map((n) => `${n}.imp${stamp}@example.com`))).rows.map((r) => r.id);
    [ann, raj] = people;
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) SELECT u, $1, CASE WHEN u = $2 THEN 'owner' ELSE 'member' END FROM unnest($3::uuid[]) u`, [tenant, ann, people]);
    db = new DatabaseService();
    await db.onModuleInit();
    cf = new CustomFieldsService(db);
    const types = new RecordTypesService(db);
    items = new ItemsService(db, cf, types);
    type = await as(ann, () => types.create(ctx(ann), { name: 'Site visits', stages: [{ name: 'Planned', semantic: 'open' }, { name: 'Done', semantic: 'won' }] }));
    const field = (body: Record<string, unknown>) => as(ann, () => cf.create(ctx(ann), { entity: `type:${type.id}`, ...body }));
    tier = await field({ label: 'Tier', type: 'list', options: ['Gold', 'Silver'] });
    tags = await field({ label: 'Tags', type: 'multilist', options: ['Roof', 'Wall'] });
    fee = await field({ label: 'Fee', type: 'money' });
    on = await field({ label: 'Visit on', type: 'date' });
    at = await field({ label: 'Meet at', type: 'datetime' });
    guide = await field({ label: 'Guide', type: 'person' });
    ref = await field({ label: 'Reference', type: 'text', required_stages: [type.stages[1].id] });
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query(`DELETE FROM users WHERE email LIKE $1`, [`%.imp${stamp}@example.com`]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('adds rows with the stage and owner by name, rupees, and custom fields as people write them', async () => {
    const r = await add(ann, [
      { title: ' Plot 7 ', stage: 'done', owner: 'raj shah', amount: '₹1,50,000.50', custom: { [tier.code]: 'gold', [tags.code]: 'Roof, wall', [fee.code]: '2,500', [on.code]: '31-Dec-26', [at.code]: '31 Dec 2026 10:30', [guide.code]: 'Ann', [ref.code]: 'R-1' } },
      { title: 'Plot 8' },
    ]);
    expect(r).toEqual({ created: 2, skipped: [], errors: [] });
    const [p7] = await byTitle('Plot 7');
    expect(p7).toMatchObject({ stage: 'Done', owner_id: raj, created_by: ann, amount_in_paise: 15000050, amount_manual: true });
    expect(p7.custom).toEqual({
      [tier.code]: tier.options[0].code, [tags.code]: tags.options.map((o) => o.code), [fee.code]: 250000, [on.code]: '2026-12-31', [at.code]: '2026-12-31T05:00:00.000Z', [guide.code]: ann, [ref.code]: 'R-1',
    });
    // Nothing said: the first stage, and whoever brought the sheet in.
    expect((await byTitle('Plot 8'))[0]).toMatchObject({ stage: 'Planned', owner_id: ann, amount_in_paise: null });
  });

  it('names each row that cannot go in, and adds the rest', async () => {
    const r = await add(ann, [
      { title: '' },
      { title: 'A', stage: 'Lost' },
      { title: 'B', owner: 'Nobody' },
      { title: 'C', owner: 'Two Same' },
      { title: 'D', amount: 'about 5' },
      { title: 'E', custom: { [tier.code]: 'Bronze' } },
      { title: 'F', custom: { [on.code]: '31-02-2026' } },
      { title: 'G', stage: 'Done' },
      { title: 'Good one' },
    ]);
    expect(r.created).toBe(1);
    expect(r.errors.map((e) => e.row)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    const said = r.errors.map((e) => e.message);
    for (const [i, m] of [/title/, /no stage called “Lost”/, /nobody active/, /2 people are called/, /rupees/, /Tier/, /Visit on/, /Reference/].entries()) expect(said[i]).toMatch(m);
    expect(await byTitle('A')).toHaveLength(0);
  });

  it('leaves out titles already here unless asked, so the same sheet can be brought in twice', async () => {
    const rows = [{ title: 'plot 8' }, { title: 'New' }, { title: 'New' }];
    expect(await add(ann, rows)).toMatchObject({ created: 2, skipped: [{ row: 2, title: 'plot 8' }] });
    expect(await add(ann, rows, { skip_existing: false })).toMatchObject({ created: 3, skipped: [] });
  });

  it('brings an exported file back in with the same values', async () => {
    const csv = (await as(ann, () => items.exportFile(ctx(ann), type.id, { search: 'Plot 7' }))).csv!;
    const [head, line] = csv.replace('\uFEFF', '').trim().split('\r\n').map((l) => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1].replace(/^"|"$/g, '')));
    const at_ = (h: string) => line[head.indexOf(h)];
    const custom = Object.fromEntries([tier, tags, fee, on, at, guide, ref].map((f) => [f.code, at_(f.label)]));
    expect(await add(ann, [{ title: 'Plot 7 again', stage: at_('Stage'), owner: at_('Owner'), amount: at_('Amount (₹)'), custom }])).toMatchObject({ created: 1, errors: [] });
    const [[a], [b]] = [await byTitle('Plot 7'), await byTitle('Plot 7 again')];
    expect([b.custom, b.amount_in_paise, b.owner_id, b.stage_id]).toEqual([a.custom, a.amount_in_paise, a.owner_id, a.stage_id]);
  });

  it('needs the import right, refuses an empty or too long file, and never reaches another company', async () => {
    await expect(add(raj, [{ title: 'X' }])).rejects.toThrow(/permission to import/);
    await expect(add(ann, [])).rejects.toThrow(/no rows/);
    await expect(add(ann, Array.from({ length: 5001 }, () => ({ title: 'X' })))).rejects.toThrow(/5,000/);
    const other = (await admin.query(`INSERT INTO tenants (name) VALUES ('Item import B') RETURNING id`)).rows[0].id;
    try {
      await expect(requestWho.run({ tenantId: other, userId: ann }, () => items.importRows({ tenantId: other, userId: ann }, type.id, { rows: [{ title: 'X' }] }))).rejects.toThrow(/not found/);
    } finally {
      await admin.query('DELETE FROM tenants WHERE id = $1', [other]);
    }
  });

  it('adds 5,000 rows well inside a minute', async () => {
    const start = Date.now();
    const r = await add(ann, Array.from({ length: 5000 }, (_, i) => ({ title: `Bulk ${i}`, owner: 'Raj Shah', custom: { [tier.code]: 'Silver', [guide.code]: 'Ann' } })));
    expect(r).toEqual({ created: 5000, skipped: [], errors: [] });
    expect(Date.now() - start).toBeLessThan(60_000);
  }, 90_000);

  it('reads dates the way sheets write them', () => {
    expect(writtenDate('1/2/2026')).toEqual({ date: '2026-02-01', time: null });
    expect(writtenDate('5 March 26')).toEqual({ date: '2026-03-05', time: null });
    expect(writtenDate('31-12-2026 9:05')).toEqual({ date: '2026-12-31', time: '09:05' });
    expect(writtenDate('30 Feb 2026')).toBeNull();
    expect(writtenDate('soon')).toBeNull();
  });
});
