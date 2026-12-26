import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { requestWho } from '../src/common/request-context.js';
import { DatabaseService } from '../src/database/database.service.js';
import { DuplicateScanService, groupMatches } from '../src/merge/duplicate-scan.service.js';
import { MergeService } from '../src/merge/merge.service.js';
import { RecycleBinService } from '../src/recycle-bin/recycle-bin.service.js';

/** Merging contacts, companies and deals, and the search for duplicates (CRM-01, CRM-22), on the real database. Raj's one role is what the tests change; Zed owns another company. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const point = (value: string) => ({ value, type: 'work' });

describe('Merging contacts, companies and deals (CRM-01, CRM-22)', () => {
  let admin: Pool, db: DatabaseService, merges: MergeService, dupes: DuplicateScanService;
  let tenant: string, other: string, ann: string, raj: string, zed: string, role: string, pipeline: string, s1: string, s2: string;
  const stamp = Date.now();
  let n = 0;
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];
  const insert = async (table: string, values: Record<string, unknown>, t = tenant): Promise<string> => {
    const all = { tenant_id: t, ...values };
    const keys = Object.keys(all);
    return (await one(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(all).map((v) => (v && typeof v === 'object' && !Array.isArray(v) || (Array.isArray(v) && v.some((x) => typeof x === 'object')) ? JSON.stringify(v) : v)))).id;
  };
  const contact = (v: Record<string, unknown> = {}, t = tenant) => insert('contacts', { first_name: 'Asha', last_name: `Verma${++n}`, owner_id: t === tenant ? ann : zed, ...v }, t);
  const company = (v: Record<string, unknown> = {}) => insert('companies', { name: `Firm ${++n}`, owner_id: ann, ...v });
  const deal = (v: Record<string, unknown> = {}) => insert('deals', { name: `Deal ${++n}`, pipeline_id: pipeline, stage_id: s1, owner_id: ann, ...v });
  const get = (table: string, id: string) => one(`SELECT * FROM ${table} WHERE id = $1`, [id]);
  const merge = (kind: string, keep: string, others: string[], extra: Record<string, unknown> = {}, user = ann) => as(user, () => merges.merge(ctx(user), kind, { keep_id: keep, ids: [keep, ...others], ...extra }));
  const scan = (kind: string, body: Record<string, unknown> = {}, user = ann) => as(user, () => dupes.scan(ctx(user), kind, body));
  const level = (entity: string, action: string, l: string) => q(
    `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (role_id, entity, action) DO UPDATE SET level = EXCLUDED.level`, [role, tenant, entity, action, l]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name, plan) VALUES ('Merge A', 'standard'), ('Merge B', 'free') RETURNING id`)).map((r) => r.id);
    [ann, raj, zed] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann Rao'), ($2, 'x', 'Raj Nair'), ($3, 'x', 'Zed') RETURNING id`, ['ann', 'raj', 'zed'].map((x) => `${x}.mrg${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    role = await insert('crm_roles', { name: 'Seller' });
    await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, raj]);
    pipeline = await insert('pipelines', { name: 'Sales', is_default: true });
    [s1, s2] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability) VALUES ($1, 'New', 1, 10), ($1, 'Offer', 2, 50) RETURNING id`, [pipeline])).map((r) => r.id);
    await q(`INSERT INTO crm_currencies (tenant_id, code, name, symbol, decimals) VALUES ($1, 'USD', 'US dollar', '$', 2)`, [tenant]);
    await q(`INSERT INTO crm_settings (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING`, [tenant]);
    db = new DatabaseService();
    await db.onModuleInit();
    merges = new MergeService(db);
    dupes = new DuplicateScanService(db, merges);
  });
  beforeEach(async () => {
    for (const e of ['deal', 'contact', 'company']) for (const a of ['read', 'add', 'edit', 'delete']) await level(e, a, 'all');
    await q('UPDATE crm_settings SET auto_merge_duplicates = false WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('knows every column that refers to a contact, a company or a deal', async () => {
    const source = (await one(`SELECT pg_get_functiondef('crm_merge_links(text, uuid, uuid[])'::regprocedure) AS f`)).f as string;
    const keys = await q(`SELECT conrelid::regclass::text AS t, a.attname AS c, confrelid::regclass::text AS target FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
      WHERE contype = 'f' AND confrelid IN ('contacts'::regclass, 'companies'::regclass, 'deals'::regclass) AND a.attname <> 'tenant_id'`);
    // Match keys go with the person's phones and emails; product lines are the person's choice, moved by MergeService.
    const elsewhere = ['contact_point_keys.contact_id', 'company_point_keys.company_id', 'record_products.deal_id'];
    const missing = keys.filter((k) => !elsewhere.includes(`${k.t}.${k.c}`) && !new RegExp(`UPDATE ${k.t}\\b[^;]*\\b${k.c} = [^;]*p_keep`).test(source));
    expect(keys.length).toBeGreaterThan(25);
    expect(missing.map((k) => `${k.t}.${k.c} → ${k.target}`)).toEqual([]);
  });

  it('moves everything linked to a contact to the kept one, also what is in the bin or beyond the role', async () => {
    const [a, b] = [await contact({ phones: [point('9811100001')] }), await contact({ phones: [point('9811100002')], emails: [point('b@x.in')], title: 'Buyer' })];
    const d = await deal({ contact_id: b });
    const quote = await insert('invoices', { contact_id: b, invoice_type: 'quote', invoice_number: `Q-${n}`, financial_year: '2026-27', bill_to_name: 'As printed', deleted_at: new Date() });
    const invoice = await insert('invoices', { contact_id: b, invoice_type: 'invoice', invoice_number: `I-${n}`, financial_year: '2026-27', bill_to_name: 'As printed', total_in_paise: 1000 });
    const lead = await insert('leads', { name: 'L', contact_id: b, converted_contact_id: b });
    const act = await insert('crm_activities', { kind: 'todo', subject: 'Ring', contact_id: b, responsible_id: ann, customer_ids: [b, a], deadline: new Date() });
    const task = await insert('tasks', { number: 90001, title: 'T', responsible_id: ann, created_by: ann, related_type: 'contact', related_id: b });
    await insert('crm_history', { contact_id: b, kind: 'note', user_id: ann, body: 'An old note' });
    const type = await insert('crm_record_types', { name: `Sites${n}` });
    const stage = await insert('crm_record_type_stages', { record_type_id: type, name: 'Draft', position: 1 });
    const item = await insert('crm_items', { record_type_id: type, title: 'Pune site', stage_id: stage, owner_id: ann });
    for (const x of [a, b]) await insert('crm_item_links', { item_id: item, contact_id: x });
    await q(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, config) VALUES ($1, 'deal', 'cf_aaaaaaaaaa', 'Referrer', 'record', '{"target":"contact"}')`, [tenant]);
    await q(`UPDATE deals SET custom = jsonb_build_object('cf_aaaaaaaaaa', $2::text) WHERE id = $1`, [d, b]);

    const r = await merge('contact', a, [b]);
    expect(r).toMatchObject({ kept: a, merged: 1, left_out: [] });
    const kept = await get('contacts', a);
    expect(kept.phones.map((p: any) => p.value)).toEqual(['9811100001', '9811100002']);
    expect(kept.emails.map((p: any) => p.value)).toEqual(['b@x.in']);
    expect(kept).toMatchObject({ title: 'Buyer', deleted_at: null });
    expect(await get('deals', d)).toMatchObject({ contact_id: a, custom: { cf_aaaaaaaaaa: a } });
    for (const i of [quote, invoice]) expect(await get('invoices', i)).toMatchObject({ contact_id: a, bill_to_name: 'As printed' });
    expect(await get('leads', lead)).toMatchObject({ contact_id: a, converted_contact_id: a });
    expect(await get('crm_activities', act)).toMatchObject({ contact_id: a, customer_ids: [a] });
    expect((await get('tasks', task)).related_id).toBe(a);
    expect((await q('SELECT contact_id FROM crm_item_links WHERE item_id = $1', [item])).map((x) => x.contact_id)).toEqual([a]);
    const lines = (await q(`SELECT kind, body, user_id FROM crm_history WHERE contact_id = $1 ORDER BY created_at`, [a])).filter((x) => x.kind !== 'created');
    expect(lines.map((x) => x.body)).toContain('An old note');
    expect(lines.filter((x) => x.body?.startsWith('Merged'))).toEqual([{ kind: 'activity', user_id: ann, body: expect.stringContaining('Taken over: Job title.') }]);
    expect(lines.filter((x) => x.kind === 'field')).toEqual([]);
    expect(await get('contacts', b)).toMatchObject({ deleted_by: ann });
    expect((await q(`SELECT kind, field, body FROM crm_history WHERE contact_id = $1`, [b])).filter((x) => x.kind !== 'deleted')).toEqual([{ kind: 'activity', field: null, body: expect.stringContaining('Merged into') }]);
    await q('DELETE FROM crm_items WHERE id = $1', [item]);
    await q('DELETE FROM crm_record_types WHERE id = $1', [type]);
    await q(`DELETE FROM custom_fields WHERE tenant_id = $1`, [tenant]);

    // Destroyed after 30 days, it takes nothing along.
    await q(`UPDATE contacts SET deleted_at = now() - interval '40 days' WHERE id = $1`, [b]);
    await q('SELECT crm_purge_recycle_bin()');
    expect(await get('contacts', b)).toBeUndefined();
    expect((await get('invoices', invoice)).contact_id).toBe(a);
    expect((await get('deals', d)).contact_id).toBe(a);
  });

  const people = async (id: string) => (await q('SELECT contact_id FROM deal_contacts WHERE deal_id = $1 ORDER BY position', [id])).map((r) => r.contact_id);
  const further = (id: string, person: string, position: number) => q('INSERT INTO deal_contacts (tenant_id, deal_id, contact_id, position) VALUES ($1, $2, $3, $4)', [tenant, id, person, position]);
  const watch = (kind: string, id: string, user: string) => q('INSERT INTO crm_observers (tenant_id, record_type, record_id, user_id) VALUES ($1, $2, $3, $4)', [tenant, kind, id, user]);
  const chat = (kind: string, id: string, at: string) => insert('chats', { kind: 'group', name: `${kind} chat`, created_by: ann, record_type: kind, record_id: id, last_message_at: at });
  const watchers = async (id: string) => (await q('SELECT user_id FROM crm_observers WHERE record_id = $1', [id])).map((r) => r.user_id).sort();

  it('merged contacts: observers, the chat, further contacts of deals and repeating deals, and personal form links follow, each once', async () => {
    const [a, b, c] = [await contact(), await contact(), await contact()];
    const main = await deal({ contact_id: b }), extra = await deal({ contact_id: c });
    for (const [d, x, position] of [[main, a, 1], [main, c, 2], [extra, a, 1], [extra, b, 2]] as const) await further(d, x, position);
    const repeat = (await one(`INSERT INTO deal_recurring (tenant_id, name, pipeline_id, contact_id, extra_contact_ids, every, unit, start_date) VALUES ($1, 'Rent', $2, $3, $4, 1, 'months', '2030-01-01') RETURNING id`, [tenant, pipeline, c, [b, a]])).id;
    const form = await insert('lead_forms', { name: 'Ask', key: `mrg${stamp}`, created_by: ann });
    const link = await insert('form_personal_links', { form_id: form, contact_id: b, token_hash: stamp.toString(16).padStart(64, '0') });
    await watch('contact', a, ann); await watch('contact', b, ann); await watch('contact', b, raj);
    const old = await chat('contact', c, '2026-01-01'), late = await chat('contact', b, '2026-02-01');

    await merge('contact', a, [b]);
    expect((await get('deals', main)).contact_id).toBe(a);
    expect(await people(main)).toEqual([c]);
    expect(await people(extra)).toEqual([a]);
    expect((await get('deal_recurring', repeat)).extra_contact_ids).toEqual([a]);
    expect((await get('form_personal_links', link)).contact_id).toBe(a);
    expect(await watchers(a)).toEqual([ann, raj].sort());
    expect(await watchers(b)).toEqual([]);
    expect(await get('chats', late)).toMatchObject({ record_type: 'contact', record_id: a });

    // The kept one has a chat by now, so the next one's chat stays, as an ordinary group.
    await merge('contact', a, [c]);
    expect(await get('chats', late)).toMatchObject({ record_id: a });
    expect(await get('chats', old)).toMatchObject({ record_type: null, record_id: null, kind: 'group' });
    expect(await people(main)).toEqual([]);
    expect((await get('deals', extra)).contact_id).toBe(a);
    expect(await people(extra)).toEqual([]);
    expect((await get('deal_recurring', repeat)).extra_contact_ids).toEqual([]);
  });

  it('merged deals: everyone on them is on the kept one, once, and the chat last written in is its chat', async () => {
    const [x, y, z] = [await contact(), await contact(), await contact()];
    const [a, b, c] = [await deal({ contact_id: x }), await deal({ contact_id: y }), await deal({ contact_id: x })];
    await further(b, x, 1);
    await further(c, z, 1);
    await further(c, y, 2);
    const first = await chat('deal', b, '2026-01-01'), last = await chat('deal', c, '2026-02-01');
    await watch('deal', c, raj);
    await merge('deal', a, [b, c]);
    expect((await get('deals', a)).contact_id).toBe(x);
    expect((await people(a)).sort()).toEqual([y, z].sort());
    expect(await get('chats', last)).toMatchObject({ record_type: 'deal', record_id: a });
    expect((await get('chats', first)).record_id).toBeNull();
    expect(await watchers(a)).toEqual([raj]);
  });

  it('takes the values the person chose, and tells which phones did not fit', async () => {
    const phones = (from: number) => Array.from({ length: 7 }, (_, i) => point(`98222000${from + i}`));
    const [a, b, c] = [await contact({ title: 'Owner', phones: phones(10) }), await contact({ title: 'Partner', owner_id: raj, phones: phones(16) }), await contact({ title: 'Clerk', include_in_export: false })];
    const p = await as(ann, () => merges.preview(ctx(ann), 'contact', { ids: [a, b, c] }));
    expect(p.fields.map((f) => f.key)).toEqual(['name', 'title', 'owner_id']);
    expect(p.fields[2].values).toEqual({ [a]: 'Ann Rao', [b]: 'Raj Nair', [c]: 'Ann Rao' });
    expect(p.left_out).toHaveLength(3);
    const r = await merge('contact', a, [b, c], { fields: { title: c, owner_id: b } });
    expect(r.left_out).toEqual(p.left_out);
    expect(await get('contacts', a)).toMatchObject({ title: 'Clerk', owner_id: raj, include_in_export: false });
    expect((await get('contacts', a)).phones).toHaveLength(10);
    expect((await one(`SELECT body FROM crm_history WHERE contact_id = $1 AND body LIKE 'Merged%'`, [a])).body).toContain(r.left_out[0]);
    await expect(merge('contact', a, [await contact()], { fields: { deleted_at: a } })).rejects.toThrow('cannot be chosen');
    await expect(merge('contact', a, [await contact()], { fields: { title: b } })).rejects.toThrow('cannot be chosen');
  });

  it('merges companies: people and deals follow, and the state and PAN are those of the GSTIN', async () => {
    const [a, b] = [await company({ state_code: '29', phones: [point('08041234567')] }), await company({ gstin: '27AAPFU0939F1ZV', state_code: '27', pan: 'AAPFU0939F' })];
    const [person, d, lead] = [await contact({ company_id: b }), await deal({ company_id: b }), await insert('leads', { name: 'L', company_id: b })];
    await merge('company', a, [b]);
    expect(await get('companies', a)).toMatchObject({ gstin: '27AAPFU0939F1ZV', state_code: '27', pan: 'AAPFU0939F' });
    // The state is that of the kept GSTIN, whatever was chosen for it.
    const c = await company({ state_code: '29', pan: 'ZZZZZ9999Z' });
    await merge('company', a, [c], { fields: { state_code: c, pan: c } });
    expect(await get('companies', a)).toMatchObject({ gstin: '27AAPFU0939F1ZV', state_code: '27', pan: 'AAPFU0939F' });
    for (const [t, id] of [['contacts', person], ['deals', d], ['leads', lead]]) expect((await get(t, id)).company_id).toBe(a);
    expect((await get('companies', b)).deleted_at).not.toBeNull();
  });

  const line = (id: string, price: number) => insert('record_products', { deal_id: id, name: 'Loom', quantity: 1, unit_price_in_paise: price, line_total_in_paise: price });
  it('merges deals: the kept one stays in its stage, and products come along only when asked for', async () => {
    const mk = async () => {
      const [a, b] = [await deal({ stage_id: s2, value: 10000, products_count: 1, products_total_in_paise: 10000 }), await deal({ value: 25000, products_count: 1, products_total_in_paise: 25000, source: 'Fair' })];
      await line(a, 10000); await line(b, 25000);
      await q('UPDATE deals SET value_manual = false WHERE id = ANY($1::uuid[])', [[a, b]]);
      return [a, b];
    };
    let [a, b] = await mk();
    const quote = await insert('invoices', { deal_id: b, invoice_type: 'quote', invoice_number: `Q-${n}`, financial_year: '2026-27' });
    await insert('deal_activities', { deal_id: b, activity_type: 'stage_change', user_id: ann, new_value: s2 });
    await merge('deal', a, [b]);
    expect(await get('deals', a)).toMatchObject({ stage_id: s2, value: 10000, products_count: 1, source: 'Fair' });
    expect((await get('invoices', quote)).deal_id).toBe(a);
    const acts = await q(`SELECT activity_type, merged_from, body FROM deal_activities WHERE deal_id = $1`, [a]);
    expect(acts).toContainEqual({ activity_type: 'stage_change', merged_from: b, body: null });
    expect(acts.filter((x) => x.body?.startsWith('Merged'))).toHaveLength(1);
    expect(await q(`SELECT id FROM record_products WHERE deal_id = $1`, [b])).toHaveLength(1);

    [a, b] = await mk();
    await merge('deal', a, [b], { products: 'all' });
    expect(await get('deals', a)).toMatchObject({ value: 35000, products_count: 2, products_total_in_paise: 35000 });
    expect((await q(`SELECT unit_price_in_paise::int AS p FROM record_products WHERE deal_id = $1 ORDER BY position`, [a])).map((x) => x.p)).toEqual([10000, 25000]);
    expect((await get('deals', b)).products_count).toBe(0);
  });

  it('does not add up amounts of two currencies', async () => {
    const [a, b] = [await deal({ value: 10000 }), await deal({ value: 500, currency: 'USD', products_count: 1, products_total_in_paise: 500 })];
    await line(b, 500);
    await expect(merge('deal', a, [b], { products: 'all' })).rejects.toThrow('different currencies');
    expect((await get('deals', b)).deleted_at).toBeNull();
    await merge('deal', a, [b], { fields: { value: b } });
    expect(await get('deals', a)).toMatchObject({ value: 500, currency: 'USD' });
    // An empty deal takes the amount of the other with its currency.
    const [c, d] = [await deal(), await deal({ value: 700, currency: 'USD' })];
    await merge('deal', c, [d]);
    expect(await get('deals', c)).toMatchObject({ value: 700, currency: 'USD' });
  });

  it('starts no rules or workflows for records that only move, and counts the to-dos of the kept deal', async () => {
    const [a, b] = [await contact(), await contact()];
    const d = await deal({ contact_id: b });
    await q(`INSERT INTO automation_rules (tenant_id, entity, kind, type, name, enabled, pipeline_id, stage) VALUES ($1, 'deal', 'trigger', 'field_changed', 'On change', true, $2, $3)`, [tenant, pipeline, s1]);
    await q(`INSERT INTO workflow_definitions (tenant_id, name, entity, start_mode, enabled) VALUES ($1, 'On change', 'deal', 'change', true)`, [tenant]);
    const jobs = async (id: string) => (await q(`SELECT payload->>'event' AS e FROM crm_jobs WHERE tenant_id = $1 AND payload->>'record_id' = $2`, [tenant, id])).map((x) => x.e).sort();
    await merge('contact', a, [b]);
    expect((await get('deals', d)).contact_id).toBe(a);
    expect(await jobs(d)).toEqual([]);
    // The kept deal itself did change, and is told as any other change.
    const other2 = await deal({ source: 'Fair' });
    await insert('crm_activities', { kind: 'todo', subject: 'Ring', deal_id: other2, responsible_id: ann, deadline: new Date() });
    await insert('crm_activities', { kind: 'incoming', incoming_kind: 'missed_call', deal_id: other2, responsible_id: ann });
    await merge('deal', d, [other2]);
    expect(await jobs(d)).toEqual(['change', 'field_changed']);
    const kept = await get('deals', d);
    expect([kept.todo_deadlines.length, kept.incoming_count]).toEqual([1, 1]);
    await q('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
    await q('DELETE FROM workflow_definitions WHERE tenant_id = $1', [tenant]);
  });

  it('leaves the kept deal one repeating template', async () => {
    const [a, b, c] = [await deal(), await deal(), await deal()];
    const rec = (id: string) => insert('deal_recurring', { source_deal_id: id, name: 'R', pipeline_id: pipeline, stage_id: s1, every: 1, unit: 'months', start_date: '2027-01-01', owner_id: ann });
    const [r1, r2] = [await rec(b), await rec(c)];
    await merge('deal', a, [b, c]);
    expect((await get('deal_recurring', r1)).source_deal_id).toBe(a);
    expect((await get('deal_recurring', r2)).source_deal_id).toBeNull();
  });

  it('restores a merged contact from the recycle bin with its own fields', async () => {
    const [a, b] = [await contact(), await contact({ title: 'Buyer', phones: [point('9833300001')] })];
    await merge('contact', a, [b]);
    await as(ann, () => new RecycleBinService(db).restore(ctx(ann), true, [{ type: 'contact', id: b }]));
    expect(await get('contacts', b)).toMatchObject({ title: 'Buyer', deleted_at: null });
    expect((await get('contacts', b)).phones[0].value).toBe('9833300001');
  });

  it('takes the right to edit and to delete every one of them', async () => {
    const [a, b, mine] = [await contact(), await contact(), await contact({ owner_id: raj })];
    await level('contact', 'delete', 'none');
    await expect(merge('contact', a, [b], {}, raj)).rejects.toThrow('permission to merge');
    await expect(as(raj, () => merges.preview(ctx(raj), 'contact', { ids: [a, b] }))).rejects.toThrow('permission to merge');
    await level('contact', 'delete', 'own');
    await expect(merge('contact', a, [b], {}, raj)).rejects.toThrow(/permission|does not let you delete/);
    await expect(merge('contact', a, [mine], {}, raj)).resolves.toMatchObject({ merged: 1 });
    const mine2 = await contact({ owner_id: raj });
    await level('contact', 'delete', 'all');
    await level('contact', 'edit', 'own');
    await expect(merge('contact', mine2, [b], {}, raj)).rejects.toThrow('not found');
    await level('contact', 'edit', 'none');
    await expect(merge('contact', mine2, [b], {}, raj)).rejects.toThrow('permission to merge');
    expect(await get('contacts', b)).toMatchObject({ deleted_at: null });
  });

  it('never reaches records of another company, nor quotes, and wants 2 to 20 records', async () => {
    const [a, theirs] = [await contact(), await contact({}, other)];
    await expect(merge('contact', a, [theirs])).rejects.toThrow('not found');
    await expect(as(zed, () => merges.merge(ctx(zed, other), 'contact', { keep_id: theirs, ids: [theirs, a] }), other)).rejects.toThrow('not found');
    await expect(as(ann, () => dupes.notDuplicates(ctx(ann), 'contact', { ids: [a, theirs] }))).rejects.toThrow('not found');
    await expect(as(ann, () => db.query(`SELECT crm_merge_links('contact', $1, ARRAY[$2]::uuid[])`, [a, theirs], ctx(ann)))).rejects.toThrow('not of this company');
    for (const kind of ['quote', 'invoice', 'lead']) await expect(merge(kind, a, [await contact()])).rejects.toThrow('Not found');
    await expect(merge('contact', a, [])).rejects.toThrow('at least two');
    await expect(merge('contact', a, Array.from({ length: 20 }, () => crypto.randomUUID()))).rejects.toThrow('at most 20');
    await expect(as(ann, () => merges.merge(ctx(ann), 'contact', { keep_id: crypto.randomUUID(), ids: [a, theirs] }))).rejects.toThrow('which of the records to keep');
  });

  it('hides the values of fields kept from the person', async () => {
    await q(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, visible_to) VALUES ($1, 'contact', 'cf_bbbbbbbbbb', 'Secret', 'text', $2)`, [tenant, [ann]]);
    const [a, b] = [await contact({ custom: { cf_bbbbbbbbbb: 'one' } }), await contact({ custom: { cf_bbbbbbbbbb: 'two' } })];
    expect(JSON.stringify(await as(raj, () => merges.preview(ctx(raj), 'contact', { ids: [a, b] })))).not.toMatch(/cf_bbbbbbbbbb|two/i);
    await expect(merge('contact', a, [b], { fields: { cf_bbbbbbbbbb: b } }, raj)).rejects.toThrow('cannot be chosen');
    await merge('contact', a, [b], {}, raj);
    expect((await get('contacts', a)).custom).toEqual({ cf_bbbbbbbbbb: 'one' });
    await q('DELETE FROM custom_fields WHERE tenant_id = $1', [tenant]);
  });

  it('finds contacts and companies that look the same, and not again once somebody said they are not', async () => {
    const [a, b, c, d] = [await contact({ first_name: 'Dup', last_name: 'One', phones: [point('98444 00001')] }), await contact({ first_name: 'Dup', last_name: 'Two', phones: [point('+91 9844400001')], emails: [point('dup@x.in')] }),
      await contact({ first_name: 'Dup', last_name: 'Three', emails: [point('DUP@x.in')] }), await contact({ first_name: ' dup', last_name: 'ONE' })];
    const group = async (user = ann, body = {}) => (await scan('contact', body, user)).groups.find((g) => g.records.some((r) => [a, b, c, d].includes(r.id as string)));
    expect(await group()).toMatchObject({ why: ['phone', 'email', 'name'], count: 4 });
    expect((await group(ann, { by: ['phone'] }))?.records.map((r) => r.id).sort()).toEqual([a, b].sort());
    // Only what the person may see is compared.
    await level('contact', 'read', 'own');
    await q('UPDATE contacts SET owner_id = $2 WHERE id = $1', [a, raj]);
    expect(await group(raj)).toBeUndefined();
    await level('contact', 'read', 'none');
    await expect(group(raj)).rejects.toThrow();
    await as(ann, () => dupes.notDuplicates(ctx(ann), 'contact', { ids: [a, b, c, d] }));
    expect(await group()).toBeUndefined();
    // Said of a merged record, it holds for the kept one.
    const e = await contact({ first_name: 'Dup', last_name: 'One' });
    await merge('contact', e, [a]);
    expect((await group())?.records.map((r) => r.id)).toBeUndefined();

    const [x, y] = [await company({ gstin: '29AAGCB7383J1Z4' }), await company({ gstin: '29AAGCB7383J1Z4' })];
    expect((await scan('company')).groups.find((g) => g.why[0] === 'gstin')?.records.map((r) => r.id).sort()).toEqual([x, y].sort());
    await expect(scan('deal')).rejects.toThrow('Not found');
  });

  it('merges by itself only when switched on, and only what is exactly the same with the same owner', async () => {
    const same = { first_name: 'Exact', last_name: 'Match', phones: [point('9855500001')] };
    const [a, b] = [await contact({ ...same, created_at: '2026-01-01' }), await contact(same)];
    const rest = [
      await contact({ first_name: 'Not', last_name: 'Same', phones: [point('9855500002')], title: 'X' }), await contact({ first_name: 'Not', last_name: 'Same', phones: [point('9855500002')], title: 'Y' }),
      await contact({ first_name: 'Other', last_name: 'Owner', phones: [point('9855500003')] }), await contact({ first_name: 'Other', last_name: 'Owner', phones: [point('9855500003')], owner_id: raj }),
      await contact({ first_name: 'Only', last_name: 'Name' }), await contact({ first_name: 'Only', last_name: 'Name' }),
    ];
    // Two that were said to be different, with a third that looks like both; and one more with another phone.
    const trio = [await contact({ first_name: 'Tri', last_name: 'O', phones: [point('9855500007')] }), await contact({ first_name: 'Tri', last_name: 'O', phones: [point('9855500007')] }), await contact({ first_name: 'Tri', last_name: 'O', phones: [point('9855500007')] })];
    await as(ann, () => dupes.notDuplicates(ctx(ann), 'contact', { ids: trio.slice(0, 2) }));
    rest.push(...trio, await contact({ first_name: 'Two', last_name: 'Phones', emails: [point('two@x.in')], phones: [point('9855500008')] }), await contact({ first_name: 'Two', last_name: 'Phones', emails: [point('two@x.in')], phones: [point('9855500009')] }));
    expect((await scan('contact')).merged).toBe(0);
    expect((await get('contacts', b)).deleted_at).toBeNull();
    await q('UPDATE crm_settings SET auto_merge_duplicates = true WHERE tenant_id = $1', [tenant]);
    await level('contact', 'delete', 'none');
    expect((await scan('contact', {}, raj)).merged).toBe(0);
    expect((await scan('contact')).merged).toBe(1);
    expect((await get('contacts', a)).deleted_at).toBeNull();
    expect((await get('contacts', b)).deleted_at).not.toBeNull();
    expect((await one(`SELECT body FROM crm_history WHERE contact_id = $1 AND body LIKE 'Merged%'`, [a])).body).toContain('automatically');
    for (const id of rest) expect((await get('contacts', id)).deleted_at).toBeNull();
  });

  it('groups what hangs together and leaves out excluded pairs', () => {
    const m = (key: string, ids: string[], why: 'phone' | 'name' = 'phone') => ({ why, key, ids });
    expect(groupMatches([m('1', ['a', 'b']), m('2', ['b', 'c'], 'name'), m('3', ['x', 'y'])], new Set(['x|y']))).toEqual([{ ids: ['a', 'b', 'c'], why: ['phone', 'name'] }]);
  });
});
