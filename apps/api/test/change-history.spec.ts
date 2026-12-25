import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { ChangeHistoryService } from '../src/history/change-history.service.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Settings, Change history (ADM-05), on the real database: only with the right, only about records the person may see, newest first,
 * fifty a page, by person, kind and day (in India). Mia has the right and reads only her own records; Raj has no right.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Change history', () => {
  let admin: Pool, db: DatabaseService, svc: ChangeHistoryService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, zed: string;
  const id: Record<string, string> = {};
  const stamp = Date.now();
  const list = (u: string, f: Record<string, unknown> = {}, t = tenant) => requestWho.run({ tenantId: t, userId: u }, () => svc.list({ tenantId: t, userId: u }, f));
  const one = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows[0];
  const show = (r: Awaited<ReturnType<typeof list>>) => r.lines.map((l: any) => `${l.type}:${l.kind}:${l.record}`);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, plan) VALUES ('Changes A', 'standard'), ('Changes B', 'standard') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash, full_name) SELECT x || '.chg' || $1 || '@example.com', 'x', initcap(x) FROM unnest(ARRAY['ann','mia','raj','zed']) x RETURNING id`, [String(stamp)])).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $6, 'owner')`, [ann, mia, raj, zed, tenant, other]);
    const role = (await one(`INSERT INTO crm_roles (tenant_id, name, rights) VALUES ($1, 'Auditor', '{"history": true}') RETURNING id`, [tenant])).id;
    await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) SELECT $1, $2, e, 'read', 'own' FROM unnest(ARRAY['lead','deal','contact','company','quote','invoice']) e`, [role, tenant]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, mia]);
    const p = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    const [s1, s2] = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Offer', 2, 40, '[]') RETURNING id`, [p])).rows.map((r) => r.id);
    id.mine = (await one(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'Mia lead', $2) RETURNING id`, [tenant, mia])).id;
    id.hers = (await one(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'Raj lead', $2) RETURNING id`, [tenant, raj])).id;
    id.gone = (await one(`INSERT INTO leads (tenant_id, name, owner_id, deleted_at, deleted_by) VALUES ($1, 'Binned', $2, '2026-03-20T10:00:00+05:30', $3) RETURNING id`, [tenant, mia, raj])).id;
    id.deal = (await one(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id) VALUES ($1, $2, $3, 'Raj deal', $4) RETURNING id`, [tenant, p, s2, raj])).id;
    id.contact = (await one(`INSERT INTO contacts (tenant_id, first_name, last_name, owner_id) VALUES ($1, 'Cora', 'Das', $2) RETURNING id`, [tenant, mia])).id;
    id.quote = (await one(`INSERT INTO invoices (tenant_id, invoice_type, invoice_number, financial_year, owner_id) VALUES ($1, 'quote', 'QT-1', '26-27', $2) RETURNING id`, [tenant, raj])).id;
    // Only the lines written here, at times known exactly.
    for (const t of ['lead_activities', 'deal_activities', 'crm_history']) await admin.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [tenant]);
    const L = `INSERT INTO lead_activities (tenant_id, lead_id, activity_type, old_value, new_value, body, user_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;
    await admin.query(L, [tenant, id.mine, 'status_change', 'new', 'contacted', null, mia, '2026-03-10T23:59:00+05:30']);
    await admin.query(L, [tenant, id.mine, 'note', null, null, 'a private thought', mia, '2026-03-10T12:00:00+05:30']);
    await admin.query(L, [tenant, id.hers, 'owner_change', null, raj, null, ann, '2026-03-11T00:01:00+05:30']);
    await admin.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, user_id, created_at) VALUES ($1, $2, 'stage_change', $3, $4, $5, '2026-03-12T10:00:00+05:30')`, [tenant, id.deal, s1, s2, raj]);
    await admin.query(`INSERT INTO crm_history (tenant_id, contact_id, kind, field, old_value, new_value, user_id, created_at) VALUES ($1, $2, 'field', 'City', 'Pune', 'Delhi', $3, '2026-03-13T10:00:00+05:30')`, [tenant, id.contact, mia]);
    await admin.query(`INSERT INTO crm_history (tenant_id, invoice_id, kind, field, old_value, new_value, created_at) VALUES ($1, $2, 'status_change', 'Status', 'draft', 'sent', '2026-03-14T10:00:00+05:30')`, [tenant, id.quote]);
    db = new DatabaseService();
    await db.onModuleInit();
    svc = new ChangeHistoryService(db);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ann, mia, raj, zed]]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('shows the owner every change in words, newest first, with who deleted what, and no notes', async () => {
    const r = await list(ann);
    expect(show(r)).toEqual(['lead:deleted:Binned', 'quote:status_change:QT-1', 'contact:field:Cora Das', 'deal:stage_change:Raj deal', 'lead:owner_change:Raj lead', 'lead:status_change:Mia lead']);
    expect(r.lines[0]).toMatchObject({ user_name: 'Raj', in_bin: true, record_id: id.gone });
    expect(r.lines[1]).toMatchObject({ user_id: null, user_name: null });
    expect(r.lines[2]).toMatchObject({ field: 'City', old_value: 'Pune', new_value: 'Delhi', user_name: 'Mia' });
    expect(r.lines[3]).toMatchObject({ old_value: 'New', new_value: 'Offer', currency: 'INR' });
    expect(r.lines[4]).toMatchObject({ new_owner: 'Raj', old_owner: null, user_name: 'Ann' });
    expect(r.lines[5]).toMatchObject({ old_value: 'New', new_value: 'Contacted' });
    expect(r.next).toBeNull();
    expect(JSON.stringify(r)).not.toContain('private thought');
  });

  it('needs the right, shows only records the person may see, and nothing of another company', async () => {
    await expect(list(raj)).rejects.toThrow(/permission/);
    expect(show(await list(mia))).toEqual(['lead:deleted:Binned', 'contact:field:Cora Das', 'lead:status_change:Mia lead']);
    expect((await list(zed, {}, other)).lines).toEqual([]);
  });

  it('filters by person, kind and days in India, and refuses what makes no sense', async () => {
    expect(show(await list(ann, { person: raj }))).toEqual(['lead:deleted:Binned', 'deal:stage_change:Raj deal']);
    expect(show(await list(ann, { person: 'system' }))).toEqual(['quote:status_change:QT-1']);
    expect(show(await list(ann, { kind: 'quote' }))).toEqual(['quote:status_change:QT-1']);
    expect(show(await list(ann, { kind: 'invoice' }))).toEqual([]);
    expect(show(await list(ann, { kind: 'contact' }))).toEqual(['contact:field:Cora Das']);
    expect(show(await list(ann, { kind: 'lead', to: '2026-03-10' }))).toEqual(['lead:status_change:Mia lead']);
    expect(show(await list(ann, { from: '2026-03-11', to: '2026-03-12' }))).toEqual(['deal:stage_change:Raj deal', 'lead:owner_change:Raj lead']);
    for (const bad of [{ kind: 'task' }, { person: 'x' }, { from: '2026-02-30' }, { from: '2026-03-02', to: '2026-03-01' }, { cursor: 'x' }]) await expect(list(ann, bad)).rejects.toMatchObject({ status: 400 });
  });

  it('pages fifty at a time without losing or repeating a line, also when many have the same time', async () => {
    await admin.query(`INSERT INTO lead_activities (tenant_id, lead_id, activity_type, body, user_id, created_at) SELECT $1, $2, 'updated', 'Bulk ' || g, $3, '2026-04-01T10:00:00Z' FROM generate_series(1, 70) g`, [tenant, id.mine, mia]);
    await admin.query(`INSERT INTO crm_history (tenant_id, contact_id, kind, field, new_value, user_id, created_at) SELECT $1, $2, 'field', 'City', 'Bulk c' || g, $3, '2026-04-01T10:00:00Z' FROM generate_series(1, 40) g`, [tenant, id.contact, mia]);
    const seen: string[] = [], sizes: number[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const r: Awaited<ReturnType<typeof list>> = await list(mia, { cursor });
      sizes.push(r.lines.length);
      seen.push(...r.lines.map((l: any) => l.id));
      cursor = r.next;
    }
    expect(sizes).toEqual([50, 50, 13]);
    expect(new Set(seen).size).toBe(113);
  });

  it('names a private custom field that changed, and never its values, to someone the field is not for', async () => {
    const type = (await one(`INSERT INTO crm_record_types (tenant_id, name) VALUES ($1, 'Contracts') RETURNING id`, [tenant])).id;
    const stage = (await one(`INSERT INTO crm_record_type_stages (tenant_id, record_type_id, name, position) VALUES ($1, $2, 'Open', 1) RETURNING id`, [tenant, type])).id;
    await admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, visible_to) VALUES ($1, $2, 'cf_0a1b2c3d4e', 'Margin note', 'text', ARRAY[$3]::uuid[])`, [tenant, `type:${type}`, ann]);
    const item = (await one(`INSERT INTO crm_items (tenant_id, record_type_id, stage_id, title, owner_id) VALUES ($1, $2, $3, 'Secret contract', $4) RETURNING id`, [tenant, type, stage, mia])).id;
    await admin.query(`UPDATE crm_items SET custom = '{"cf_0a1b2c3d4e": "eighty percent"}' WHERE id = $1`, [item]);
    for (const who of [ann, mia]) {
      const lines = (await list(who, { kind: 'item' })).lines;
      expect(JSON.stringify(lines)).not.toContain('eighty percent');
    }
    expect((await list(ann, { kind: 'item' })).lines.some((l: any) => l.field === 'Margin note')).toBe(true);
  });
});
