import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { ExceptionsService } from '../src/exceptions/exceptions.service.js';
import { requestWho } from '../src/common/request-context.js';

/** The exceptions list (CRM-35), on the real database with CRM roles on: ann owns the company, mia is a Sales manager, raj an Employee. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Exceptions list', () => {
  let admin: Pool;
  let db: DatabaseService;
  let leads: LeadsService, ex: ExceptionsService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, zed: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const keys = async (t = tenant) => (await admin.query(`SELECT kind, key, lead_id FROM crm_exceptions WHERE tenant_id = $1 ORDER BY kind, key`, [t])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Exceptions A'), ('Exceptions B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['ann', 'mia', 'raj', 'zed'].map((n) => `${n}.exc${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [ann, mia, raj, zed, tenant, other]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    ex = new ExceptionsService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('takes a comment after ";" as well as "|", whichever comes first, and filters by type', async () => {
    const r = await as(ann, () => ex.add(ctx(ann), { text: '98765 11111; Night calls | again\nsemi@example.in | Mail; daily' }));
    expect(r).toMatchObject({ added: 2, rejected: [] });
    const phones = await as(ann, () => ex.list(ctx(ann), { kind: 'phone' }));
    expect(phones.entries.map((e: any) => [e.value, e.comment])).toEqual([['98765 11111', 'Night calls | again']]);
    expect(phones).toMatchObject({ total: 1, all_count: 2 });
    const emails = await as(ann, () => ex.list(ctx(ann), { kind: 'email', search: 'daily' }));
    expect(emails.entries.map((e: any) => [e.value, e.comment])).toEqual([['semi@example.in', 'Mail; daily']]);
    await as(ann, () => ex.remove(ctx(ann), [phones.entries[0].id, emails.entries[0].id]));
  });

  it('adds the numbers and emails of a deal and keeps the deal', async () => {
    const q = (s: string, p: unknown[]) => admin.query(s, p).then((r) => r.rows[0]);
    await q(`SELECT create_default_pipeline($1)`, [tenant]);
    const stage = await q(`SELECT s.id, s.pipeline_id FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE p.tenant_id = $1 ORDER BY s.position LIMIT 1`, [tenant]);
    const contact = (await q(`INSERT INTO contacts (tenant_id, first_name, phone, email, phones, owner_id) VALUES ($1, 'Deal Person', '9876522222', 'person@example.in', '[{"value":"9876522222","type":"mobile"},{"value":"9876533333","type":"work"}]', $2) RETURNING id`, [tenant, ann])).id;
    const company = (await q(`INSERT INTO companies (tenant_id, name, phone, owner_id) VALUES ($1, 'Deal Firm', '02212345', $2) RETURNING id`, [tenant, ann])).id;
    const deal = (await q(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, contact_id, company_id, owner_id, value) VALUES ($1, 'Unwanted', $2, $3, $4, $5, $6, 0) RETURNING id`, [tenant, stage.pipeline_id, stage.id, contact, company, ann])).id;
    const bare = (await q(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, value) VALUES ($1, 'Nobody', $2, $3, $4, 0) RETURNING id`, [tenant, stage.pipeline_id, stage.id, ann])).id;
    const r = await as(ann, () => ex.addFromDeal(ctx(ann), deal));
    expect(r).toMatchObject({ added: 3, already_listed: 0 });
    expect(r.rejected.map((x: any) => x.line)).toEqual(['02212345']);
    const list = await as(ann, () => ex.list(ctx(ann), { search: 'Unwanted' }));
    expect(list.entries.map((e: any) => e.value).sort()).toEqual(['9876522222', '9876533333', 'person@example.in']);
    expect(await q(`SELECT deleted_at, status FROM deals WHERE id = $1`, [deal])).toEqual({ deleted_at: null, status: 'open' });
    expect(await as(ann, () => ex.addFromDeal(ctx(ann), deal))).toMatchObject({ added: 0, already_listed: 3 });
    await expect(as(ann, () => ex.addFromDeal(ctx(ann), bare))).rejects.toThrow(/no phone number or email/);
    // Without the right, or from another company, nothing happens.
    await expect(as(raj, () => ex.addFromDeal(ctx(raj), deal))).rejects.toThrow(/permission/);
    await expect(as(zed, () => ex.addFromDeal(ctx(zed, other), deal), other)).rejects.toThrow(/Deal not found/);
    expect(await keys(other)).toEqual([]);
    await as(ann, () => ex.remove(ctx(ann), list.entries.map((e: any) => e.id)));
  });

  it('adds phones and emails one per line, in any format, and says what it could not use', async () => {
    const r = await as(ann, () => ex.add(ctx(ann), { text: '98765 43210 | Spam caller\n+91 98765-43211\nSpam@Example.IN\nnot a number\nbad@\n09876543210', comment: 'Added in bulk' }));
    // 09876543210 is the same number as 98765 43210, so it is listed once.
    expect(r).toMatchObject({ added: 3, already_listed: 0 });
    expect(r.rejected.map((x: { line: string }) => x.line)).toEqual(['not a number', 'bad@']);
    expect(r.rejected[0].reason).toMatch(/10-digit/);
    expect(await keys()).toEqual([
      { kind: 'email', key: 'spam@example.in', lead_id: null },
      { kind: 'phone', key: '+919876543210', lead_id: null },
      { kind: 'phone', key: '+919876543211', lead_id: null },
    ]);
    // The comment after the bar wins over the shared one.
    const listed = await as(ann, () => ex.list(ctx(ann), {}));
    expect(listed.entries.find((e: { value: string }) => e.value === '98765 43210')?.comment).toBe('Spam caller');
    expect(listed.entries.find((e: { value: string }) => e.value === 'Spam@Example.IN')?.comment).toBe('Added in bulk');
    // Adding again changes nothing, and is said so.
    expect(await as(ann, () => ex.add(ctx(ann), { text: 'spam@example.in\n9876543210' }))).toMatchObject({ added: 0, already_listed: 2 });
    await expect(as(ann, () => ex.add(ctx(ann), { text: '   \n' }))).rejects.toThrow(/at least one/);
  });

  it('answers for the channels that would open a new lead: a listed phone or email is blocked, in any format', async () => {
    expect(await ex.isBlocked(tenant, { phone: '098765 43211' })).toBe(true);
    expect(await ex.isBlocked(tenant, { email: ' SPAM@example.in ' })).toBe(true);
    expect(await ex.isBlocked(tenant, { phone: '9000000000', email: 'fine@example.in' })).toBe(false);
    expect(await ex.isBlocked(tenant, {})).toBe(false);
    // Another company's list is its own.
    expect(await ex.isBlocked(other, { phone: '9876543211', email: 'spam@example.in' })).toBe(false);
  });

  it('searches, comments and removes entries', async () => {
    const found = await as(ann, () => ex.list(ctx(ann), { search: '43211' }));
    expect(found.entries.map((e: { value: string }) => e.value)).toEqual(['+91 98765-43211']);
    expect(found.total).toBe(1);
    expect(found.all_count).toBe(3);
    expect((await as(ann, () => ex.list(ctx(ann), { search: 'spam' }))).total).toBe(2);
    await as(ann, () => ex.setComment(ctx(ann), found.entries[0].id, 'Called twice'));
    expect((await as(ann, () => ex.list(ctx(ann), { search: '43211' }))).entries[0].comment).toBe('Called twice');
    expect(await as(ann, () => ex.remove(ctx(ann), [found.entries[0].id, 'not-an-id']))).toEqual({ removed: 1 });
    expect(await ex.isBlocked(tenant, { phone: '9876543211' })).toBe(false);
    await expect(as(ann, () => ex.remove(ctx(ann), []))).rejects.toThrow(/at least one/);
  });

  it('is for people with the right only, and each company has its own list', async () => {
    // A Sales manager has no exceptions right by default; an Employee neither.
    await expect(as(mia, () => ex.list(ctx(mia), {}))).rejects.toThrow(/permission/);
    await expect(as(raj, () => ex.add(ctx(raj), { text: '9111111111' }))).rejects.toThrow(/permission/);
    await expect(as(raj, () => ex.remove(ctx(raj), ['00000000-0000-0000-0000-000000000000']))).rejects.toThrow(/permission/);
    expect((await keys()).some((k) => k.key === '+919111111111')).toBe(false);
    // Giving the right to a role takes effect at once.
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`UPDATE crm_roles SET rights = rights || '{"exceptions": true}'::jsonb WHERE id = $1`, [manager]);
    expect((await as(mia, () => ex.list(ctx(mia), {}))).all_count).toBe(2);
    // Another company's owner sees only that company's entries.
    await as(zed, () => ex.add(ctx(zed, other), { text: 'zed.spam@example.in' }), other);
    expect((await as(zed, () => ex.list(ctx(zed, other), {}), other)).entries.map((e: { value: string }) => e.value)).toEqual(['zed.spam@example.in']);
    expect((await as(ann, () => ex.list(ctx(ann), {}))).entries.map((e: { value: string }) => e.value)).not.toContain('zed.spam@example.in');
  });

  it('puts a lead that asked not to be contacted on the list, and takes it off when contact is allowed again', async () => {
    const lead = await as(mia, () =>
      leads.createLead(tenant, { name: 'Not again', phone: '98111 22233', email: 'Not.Again@Example.in', phones: [{ value: '98111 22233', type: 'mobile' }, { value: '9822233344', type: 'work' }] as any, owner_id: mia }, mia)
    );
    expect(await ex.isBlocked(tenant, { phone: '9811122233' })).toBe(false);
    await as(mia, () => leads.bulk(tenant, { ids: [lead.id], action: 'exclude' }, mia));
    const rows = await keys();
    expect(rows.filter((r) => r.lead_id === lead.id).map((r) => r.key).sort()).toEqual(['+919811122233', '+919822233344', 'not.again@example.in']);
    expect(await ex.isBlocked(tenant, { phone: '9811122233' })).toBe(true);
    expect(await ex.isBlocked(tenant, { email: 'NOT.again@example.in' })).toBe(true);
    // A number a person had already listed by hand stays when the lead is allowed again; the lead's own entries go.
    await admin.query(`INSERT INTO crm_exceptions (tenant_id, kind, value, key, comment) VALUES ($1, 'phone', '9822233344', '+919822233344', 'Listed by hand') ON CONFLICT DO NOTHING`, [tenant]);
    await as(mia, () => leads.bulk(tenant, { ids: [lead.id], action: 'include' }, mia));
    expect(await ex.isBlocked(tenant, { phone: '9811122233' })).toBe(false);
    expect(await ex.isBlocked(tenant, { email: 'not.again@example.in' })).toBe(false);
  });
});
