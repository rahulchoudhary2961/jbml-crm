import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { RULES } from '../src/automation/catalogue.js';
import { CurrenciesService } from '../src/currencies/currencies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { RecordProductsService } from '../src/record-products/record-products.service.js';
import { DocumentsService } from '../src/documents/documents.service.js';
import { PostgresFileStorage } from '../src/documents/storage.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Every rule that needs no provider (CRM-44, CRM-36 tunnels), run by the engine on a real record under row-level security. The records
 * belong to Mia, an Employee who reads and edits only her own records; each rule acts as her unless it says otherwise.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Automation rules on real records', () => {
  let admin: Pool;
  let db: DatabaseService;
  let engine: AutomationEngine;
  let tenant: string, ann: string, mia: string, raj: string;
  let p1: string, s1: string, s2: string, p2: string, t1: string, t2: string, product: string, contact: string, company: string;
  const stamp = Date.now();
  const tested = new Set<string>();
  let n = 0;

  const sweep = (at: Date = new Date()) => engine.sweep(at, [tenant]);
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];
  const stageOf = { lead: 'new', deal: () => s1, quote: async () => (await one(`SELECT id FROM document_stages WHERE tenant_id = $1 AND kind = 'quote' AND code = 'draft'`, [tenant])).id, invoice: async () => (await one(`SELECT id FROM document_stages WHERE tenant_id = $1 AND kind = 'invoice' AND code = 'draft'`, [tenant])).id };
  const stageFor = async (entity: string) => (entity === 'lead' ? 'new' : entity === 'deal' ? s1 : (stageOf as any)[entity]());

  /** Puts a rule on the first stage of a kind of record. */
  const rule = async (entity: string, type: string, settings: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => {
    tested.add(type);
    return (await one(
      `INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, position, with_previous, settings, timing, run_as)
       VALUES ($1, $2, $3, $4, 'rule', $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [tenant, entity, entity === 'deal' ? (more.pipeline_id ?? p1) : null, more.stage ?? (await stageFor(entity)), type, more.name ?? type, more.position ?? 0, more.with_previous ?? false,
       JSON.stringify(settings), JSON.stringify(more.timing ?? { kind: 'now' }), more.run_as ?? null]
    )).id as string;
  };
  const lead = async (extra: Record<string, unknown> = {}) =>
    (await one(`INSERT INTO leads (tenant_id, name, status, owner_id, phone, email, contact_id, company_id, visible_to_all) VALUES ($1, $2, 'new', $3, $4, $5, $6, $7, false) RETURNING id`,
      [tenant, extra.name ?? `Lead ${++n}`, extra.owner_id ?? mia, extra.phone ?? null, extra.email ?? null, extra.contact_id ?? null, extra.company_id ?? null])).id as string;
  const deal = async (extra: Record<string, unknown> = {}) =>
    (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, contact_id, company_id, value, status, visible_to_all) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open', false) RETURNING id`,
      [tenant, extra.name ?? `Deal ${++n}`, p1, extra.stage_id ?? s1, extra.owner_id ?? mia, extra.contact_id ?? null, extra.company_id ?? null, extra.value ?? 100000])).id as string;
  const doc = async (type: 'quote' | 'invoice', dealId?: string) => {
    const d = dealId ?? (await deal());
    const inv = new InvoicesService(db);
    return (await requestWho.run({ tenantId: tenant, userId: mia }, () => inv.createInvoice(tenant, { invoice_type: type, deal_id: d }, mia))).id as string;
  };
  const steps = async (recordId: string) => q(`SELECT rule_type, status, message, error, result, run_as FROM automation_steps WHERE record_id = $1 ORDER BY created_at, position`, [recordId]);
  /** Runs everything due, and expects every step on the record to be done. */
  const ran = async (recordId: string, at?: Date) => {
    await sweep(at);
    const s = await steps(recordId);
    expect(s.length).toBeGreaterThan(0);
    for (const x of s) expect(x, `${x.rule_type}: ${x.error ?? x.message}`).toMatchObject({ status: 'done' });
    return s;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    tenant = (await one(`INSERT INTO tenants (name) VALUES ('Rules Co') RETURNING id`)).id;
    [ann, mia, raj] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann Owner'), ($2, 'x', 'Mia Sales'), ($3, 'x', 'Raj Sales') RETURNING id`, ['ann', 'mia', 'raj'].map((x) => `${x}.rules${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $4, 'member')`, [ann, mia, raj, tenant]);
    p1 = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    [s1, s2] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Next', 2, 30, '[]') RETURNING id`, [p1])).map((r) => r.id);
    p2 = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Service', false) RETURNING id`, [tenant])).id;
    [t1, t2] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Intake', 1, 10, '[]'), ($1, 'Fixing', 2, 30, '[]') RETURNING id`, [p2])).map((r) => r.id);
    product = (await one(`INSERT INTO products (tenant_id, name, sku, price_in_paise, gst_rate) VALUES ($1, 'Saree box', 'SB-1', 50000, 18) RETURNING id`, [tenant])).id;
    company = (await one(`INSERT INTO companies (tenant_id, name, owner_id, visible_to_all) VALUES ($1, 'Sharma Textiles', $2, false) RETURNING id`, [tenant, mia])).id;
    contact = (await one(`INSERT INTO contacts (tenant_id, first_name, last_name, email, phone, company_id, owner_id, visible_to_all) VALUES ($1, 'Asha', 'Rao', $2, '+919800000001', $3, $4, false) RETURNING id`, [tenant, `asha.${stamp}@example.com`, company, mia])).id;
    db = new DatabaseService();
    await db.onModuleInit();
    engine = new AutomationEngine(db, new PgJobQueue(db));
  });
  afterEach(async () => {
    await q('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id = $1', [tenant]);
    await q('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, mia, raj]);
    await admin.end();
    await db.onModuleDestroy();
  });

  // ---- Employee alerts ----

  it('Add notification', async () => {
    await rule('deal', 'notify', { to: ['owner', raj], text: 'Look at {{record.name}}' });
    const d = await deal({ name: 'Silk order' });
    await ran(d);
    const got = await q(`SELECT user_id, title, link FROM notifications WHERE tenant_id = $1 AND type = 'automation' ORDER BY user_id`, [tenant]);
    expect(got.map((r) => r.user_id).sort()).toEqual([mia, raj].sort());
    expect(got[0]).toMatchObject({ title: 'Look at Silk order', link: `/deals/${d}` });
  });

  it('Add comment to item (as the person the rule acts as)', async () => {
    await rule('lead', 'comment', { text: 'Called {{record.name}}' });
    const l = await lead({ name: 'Kiran' });
    await ran(l);
    expect(await q(`SELECT body, user_id FROM lead_activities WHERE lead_id = $1 AND activity_type = 'note'`, [l])).toEqual([{ body: 'Called Kiran', user_id: mia }]);
  });

  it('Create group chat, Add members to group chat, Send message to group chat (values from earlier rules)', async () => {
    const make = await rule('deal', 'group_chat_create', { name: 'Team {{record.name}}', members: [ann] }, { position: 0 });
    await rule('deal', 'group_chat_add', { chat_id: `{{result.${make}.chat_id}}`, members: [raj] }, { position: 1 });
    await rule('deal', 'group_chat_send', { chat_id: `{{result.${make}.chat_id}}`, text: 'Deal is in' }, { position: 2 });
    const d = await deal({ name: 'Wedding' });
    const s = await ran(d);
    const chat = s[0].result.chat_id;
    expect(await one(`SELECT name, kind, created_by FROM chats WHERE id = $1`, [chat])).toEqual({ name: 'Team Wedding', kind: 'group', created_by: mia });
    expect((await q(`SELECT user_id FROM chat_members WHERE chat_id = $1`, [chat])).map((r) => r.user_id).sort()).toEqual([ann, mia, raj].sort());
    expect(await q(`SELECT body, author_id FROM messages WHERE chat_id = $1`, [chat])).toEqual([{ body: 'Deal is in', author_id: mia }]);
  });

  it('Send message to direct chat', async () => {
    await rule('deal', 'direct_message', { to: raj, text: 'Please help on {{record.name}}' });
    const d = await deal({ name: 'Bulk cotton' });
    const s = await ran(d);
    expect(await q(`SELECT body, author_id FROM messages WHERE chat_id = $1`, [s[0].result.chat_id])).toEqual([{ body: 'Please help on Bulk cotton', author_id: mia }]);
  });

  // ---- Repeat sales ----

  it('Create repeat lead (needs a client)', async () => {
    await rule('deal', 'repeat_lead', { name: 'Again: {{record.name}}' });
    const d = await deal({ name: 'Diwali', contact_id: contact });
    const s = await ran(d);
    expect(await one(`SELECT name, contact_id, owner_id, created_by FROM leads WHERE id = $1`, [s[0].result.lead_id])).toEqual({ name: 'Again: Diwali', contact_id: contact, owner_id: mia, created_by: mia });
    const bare = await deal();
    await sweep();
    expect((await steps(bare))[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/needs a client/) });
  });

  it('Copy deal (to another pipeline, with the timeline)', async () => {
    await rule('deal', 'copy_deal', { pipeline_id: p2, copy_timeline: true });
    const d = await deal({ name: 'Annual' });
    await q(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, body, user_id) VALUES ($1, $2, 'note', 'Old note', $3)`, [tenant, d, mia]);
    const s = await ran(d);
    const copy = await one(`SELECT name, pipeline_id, stage_id, owner_id FROM deals WHERE id = $1`, [s[0].result.deal_id]);
    expect(copy).toEqual({ name: 'Annual (Copy)', pipeline_id: p2, stage_id: t1, owner_id: mia });
    expect((await q(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [s[0].result.deal_id])).map((r) => r.body)).toContain('Old note');
  });

  it('A copied deal has the products, currency, amount and visibility of its original, a link back to it, and was "created", never "changed"', async () => {
    const asPerson = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
    const rp = new RecordProductsService(db);
    const lines = (id: string) => q(
      `SELECT product_id, name, description, unit, hsn_sac_code, quantity, unit_price_in_paise, discount_percent, tax_rate, discount_in_paise, line_total_in_paise, tax_in_paise, purchase_price_in_paise
         FROM record_products WHERE deal_id = $1 ORDER BY position, created_at, id`, [id]);
    const money = (id: string) => one(`SELECT value, currency, value_manual, products_count, products_total_in_paise, visible_to_all, owner_id FROM deals WHERE id = $1`, [id]);
    await asPerson(ann, () => new CurrenciesService(db).create({ tenantId: tenant, userId: ann }, { code: 'AED', rate: '25', rate_date: '2026-01-01' }));
    await q('UPDATE products SET purchase_price_in_paise = 27000 WHERE id = $1', [product]);
    /** A deal of Mia's in dirhams with two products, and either their total as its amount or an amount typed over it. */
    const source = async (name: string, stage: string, typed?: number) => {
      const id = (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, currency, visible_to_all) VALUES ($1, $2, $3, $4, $5, 'AED', false) RETURNING id`, [tenant, name, p1, stage, mia])).id as string;
      await asPerson(mia, () => rp.addLine({ tenantId: tenant, userId: mia }, 'deals', id, { product_id: product, quantity: 2, discount_percent: 5 }));
      const r = await asPerson(mia, () => rp.addLine({ tenantId: tenant, userId: mia }, 'deals', id, { name: 'Courier', unit_price_in_paise: 1999, tax_rate: 18 }));
      await asPerson(mia, () => rp.reorder({ tenantId: tenant, userId: mia }, 'deals', id, r.lines.map((l: { id: string }) => l.id).reverse()));
      if (typed !== undefined) await q('UPDATE deals SET value = $2 WHERE id = $1', [id, typed]);
      return { id, total: r.totals.total };
    };
    // A workflow and a trigger wait for changes of deals: the copies must not set them off.
    await q(`INSERT INTO workflow_definitions (tenant_id, entity, name, start_mode) VALUES ($1, 'deal', 'On change', 'change')`, [tenant]);
    await q(`INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name) VALUES ($1, 'deal', $2, $3, 'trigger', 'field_changed', 'T')`, [tenant, p2, t2]);
    const said = async (id: string) => (await q(`SELECT DISTINCT payload->>'event' AS event FROM crm_jobs WHERE payload->>'record_id' = $1 ORDER BY 1`, [id])).map((r) => r.event);
    const link = (id: string) => q(`SELECT old_value, new_value, body, user_id FROM deal_activities WHERE deal_id = $1 AND activity_type = 'copied'`, [id]);

    // The rule, giving the copy to a colleague: Mia, who sees only her own deals, still gives it all its products.
    await rule('deal', 'copy_deal', { pipeline_id: p2, owner: raj, copy_timeline: true });
    const a = await source('Export order', s1);
    await q(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, body, user_id) VALUES ($1, $2, 'note', 'Call them back', $3)`, [tenant, a.id, ann]);
    const c1 = (await ran(a.id))[0].result.deal_id as string;
    expect(await money(c1)).toEqual({ value: a.total, currency: 'AED', value_manual: false, products_count: 2, products_total_in_paise: a.total, visible_to_all: false, owner_id: raj });
    expect(await lines(c1)).toEqual(await lines(a.id));
    expect((await lines(c1)).map((l) => [l.name, l.quantity])).toEqual([['Courier', '1.00'], ['Saree box', '2.00']]);
    expect(await said(c1)).toEqual(['entered']);
    expect(await link(c1)).toEqual([{ old_value: a.id, new_value: 'Export order', body: 'Copied by automation from “Export order”', user_id: mia }]);
    // The old note came along; it does not make the copy ask for attention.
    expect((await one('SELECT attention_at FROM deals WHERE id = $1', [c1])).attention_at).toBeNull();
    // The link back is for those who may open the original. Raj sees his copy, not Mia's deal.
    const timeline = (userId: string, id: string) => asPerson(userId, () => engine.exec.deals.getTimeline(tenant, id));
    expect((await timeline(raj, c1)).copied_from).toBeNull();
    expect((await timeline(ann, c1)).copied_from).toEqual({ id: a.id, name: 'Export order' });
    expect((await timeline(ann, c1)).activities.map((x: { activity_type: string }) => x.activity_type).slice(0, 2)).toEqual(['copied', 'created']);
    expect((await timeline(ann, a.id)).copied_from).toBeNull();
    // A copy of the copy, with its timeline, links to the deal it was made from and to nothing else.
    await q('UPDATE deals SET pipeline_id = $2, stage_id = $3 WHERE id = $1', [c1, p1, s1]);
    const c2 = (await ran(c1)).find((x) => x.rule_type === 'copy_deal')!.result.deal_id as string;
    expect((await link(c2)).map((x) => x.old_value)).toEqual([c1]);
    expect(await lines(c2)).toEqual(await lines(a.id));

    // The tunnel, with an amount typed by hand, in a currency that is switched off for new deals by now.
    await q('DELETE FROM automation_rules WHERE tenant_id = $1 AND kind = $2', [tenant, 'rule']);
    await q('UPDATE crm_currencies SET is_active = false WHERE tenant_id = $1 AND code = $2', [tenant, 'AED']);
    await rule('deal', 'tunnel', { pipeline_id: p2, mode: 'copy' }, { stage: s2 });
    const b = await source('Hand priced', s2, 77700);
    const c3 = (await ran(b.id))[0].result.deal_id as string;
    expect(await money(c3)).toEqual({ value: 77700, currency: 'AED', value_manual: true, products_count: 2, products_total_in_paise: b.total, visible_to_all: false, owner_id: mia });
    expect(await lines(c3)).toEqual(await lines(b.id));
    expect(await said(c3)).toEqual(['entered']);
    expect((await timeline(mia, c3)).copied_from).toEqual({ id: b.id, name: 'Hand priced' });

    // A deal with neither products nor an amount stays that way.
    const bare = (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id) VALUES ($1, 'Bare', $2, $3, $4) RETURNING id`, [tenant, p1, s2, mia])).id as string;
    const c4 = (await ran(bare))[0].result.deal_id as string;
    expect(await money(c4)).toEqual({ value: null, currency: 'INR', value_manual: false, products_count: 0, products_total_in_paise: 0, visible_to_all: true, owner_id: mia });
    await q('DELETE FROM workflow_definitions WHERE tenant_id = $1', [tenant]);
  });

  it('Plan activity, Schedule a call, Schedule a meeting', async () => {
    await rule('deal', 'plan_activity', { kind: 'todo', subject: 'Send samples', due_in: { amount: 2, unit: 'days' } });
    await rule('lead', 'schedule_call', { subject: 'First call' });
    await rule('quote', 'schedule_meeting', { subject: 'Walk through the quote', responsible: raj });
    const d = await deal();
    const l = await lead();
    const qt = await doc('quote', d);
    await ran(d);
    await ran(l);
    await ran(qt);
    expect(await one(`SELECT kind, subject, responsible_id, auto_complete FROM crm_activities WHERE deal_id = $1`, [d])).toEqual({ kind: 'todo', subject: 'Send samples', responsible_id: mia, auto_complete: true });
    expect(await one(`SELECT kind, subject FROM crm_activities WHERE lead_id = $1`, [l])).toEqual({ kind: 'call', subject: 'First call' });
    expect(await one(`SELECT kind, subject, responsible_id, add_to_calendar FROM crm_activities WHERE invoice_id = $1`, [qt])).toEqual({ kind: 'meeting', subject: 'Walk through the quote', responsible_id: raj, add_to_calendar: true });
  });

  // ---- Manage items ----

  it('Modify item: replace fields, and append to fields with many values', async () => {
    await rule('lead', 'modify_item', { fields: { city: 'Pune', phones: ['+919811111111'] }, mode: 'append' });
    await rule('deal', 'modify_item', { fields: { value: 250000, source: 'Referral' } });
    await rule('invoice', 'modify_item', { fields: { notes: 'Thank you' } });
    const l = await lead({ phone: '+919800000009' });
    await q(`UPDATE leads SET phones = '[{"value":"+919800000009","type":"work"}]' WHERE id = $1`, [l]);
    const d = await deal();
    const inv = await doc('invoice');
    await ran(l);
    await ran(d);
    await ran(inv);
    const lr = await one(`SELECT city, phones FROM leads WHERE id = $1`, [l]);
    expect(lr.city).toBe('Pune');
    expect(lr.phones.map((p: any) => p.value)).toEqual(['+919800000009', '+919811111111']);
    expect(await one(`SELECT value, source FROM deals WHERE id = $1`, [d])).toEqual({ value: 250000, source: 'Referral' });
    expect((await one(`SELECT notes FROM invoices WHERE id = $1`, [inv])).notes).toBe('Thank you');
    expect((await one(`SELECT user_id FROM deal_activities WHERE deal_id = $1 AND activity_type = 'value_change'`, [d])).user_id).toBe(mia);
  });

  it('Create using source: a lead that lacks what a new contact must have is not converted, and its Automation tab says why (CRM-05)', async () => {
    await q(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, required_stages) VALUES ($1, 'contact', 'cf_00000000c1', 'Birthday month', 'text', '[]', '{*}')`, [tenant]);
    try {
      await rule('lead', 'create_from_source', { make: 'convert', pipeline_id: p1 });
      const l = await lead({ name: 'Lacks Field' });
      const before = (await one(`SELECT count(*)::int n FROM contacts WHERE tenant_id = $1`, [tenant])).n;
      await sweep();
      expect((await steps(l))[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('Birthday month') });
      expect((await one(`SELECT status FROM leads WHERE id = $1`, [l])).status).toBe('new');
      expect((await one(`SELECT count(*)::int n FROM contacts WHERE tenant_id = $1`, [tenant])).n).toBe(before);
    } finally {
      await q(`DELETE FROM custom_fields WHERE tenant_id = $1 AND code = 'cf_00000000c1'`, [tenant]);
    }
  });

  it('Change observers', async () => {
    await rule('lead', 'change_observers', { action: 'add', people: [raj] });
    const l = await lead();
    await ran(l);
    expect((await q(`SELECT user_id FROM lead_observers WHERE lead_id = $1`, [l])).map((r) => r.user_id)).toEqual([raj]);
  });

  it('Change responsible person: in order, and if everyone is skipped the owner stays and an admin is told', async () => {
    await rule('deal', 'change_responsible', { people: [raj, ann], mode: 'in_order' });
    const a = await deal();
    const b = await deal();
    await ran(a);
    await ran(b);
    const owners = [(await one(`SELECT owner_id FROM deals WHERE id = $1`, [a])).owner_id, (await one(`SELECT owner_id FROM deals WHERE id = $1`, [b])).owner_id];
    expect(owners.sort()).toEqual([ann, raj].sort());
    await q(`DELETE FROM automation_rules WHERE tenant_id = $1`, [tenant]);
    await q(`INSERT INTO member_away (tenant_id, user_id, away_until) VALUES ($1, $2, '2099-01-01'), ($1, $3, '2099-01-01')`, [tenant, raj, ann]);
    try {
      await rule('deal', 'change_responsible', { people: [raj, ann], mode: 'first_available', skip_absent: true });
      const c = await deal({ name: 'Nobody free' });
      await sweep();
      expect((await steps(c))[0]).toMatchObject({ status: 'skipped', message: expect.stringMatching(/owner stays and the admins were told/) });
      expect((await one(`SELECT owner_id FROM deals WHERE id = $1`, [c])).owner_id).toBe(mia);
      expect(await q(`SELECT title FROM notifications WHERE user_id = $1 AND title LIKE 'Nobody was free%'`, [ann])).toHaveLength(1);
    } finally {
      await q(`DELETE FROM member_away WHERE tenant_id = $1`, [tenant]);
    }
  });

  it('Change stage (quotes and invoices too)', async () => {
    const sent = (await one(`SELECT id FROM document_stages WHERE tenant_id = $1 AND kind = 'invoice' AND code = 'sent'`, [tenant])).id;
    await rule('invoice', 'change_stage', { stage: sent });
    const inv = await doc('invoice');
    await ran(inv);
    expect(await one(`SELECT stage_id, status FROM invoices WHERE id = $1`, [inv])).toEqual({ stage_id: sent, status: 'sent' });
  });

  it('Change pipeline (deals), and a tunnel that copies or moves to another pipeline', async () => {
    await rule('deal', 'change_pipeline', { pipeline_id: p2, stage: t2 });
    const d = await deal();
    await ran(d);
    expect(await one(`SELECT pipeline_id, stage_id FROM deals WHERE id = $1`, [d])).toEqual({ pipeline_id: p2, stage_id: t2 });
    await q('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
    await rule('deal', 'tunnel', { pipeline_id: p2, mode: 'copy' }, { stage: s2 });
    const e = await deal({ stage_id: s2, name: 'Tunnelled' });
    const s = await ran(e);
    expect(await one(`SELECT name, pipeline_id, stage_id FROM deals WHERE id = $1`, [s[0].result.deal_id])).toEqual({ name: 'Tunnelled', pipeline_id: p2, stage_id: t1 });
    expect((await one(`SELECT pipeline_id FROM deals WHERE id = $1`, [e])).pipeline_id).toBe(p1);
    await q('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
    await rule('deal', 'tunnel', { pipeline_id: p2, stage: t2, mode: 'move' }, { stage: s2 });
    const f = await deal({ stage_id: s2 });
    await ran(f);
    expect(await one(`SELECT pipeline_id, stage_id FROM deals WHERE id = $1`, [f])).toEqual({ pipeline_id: p2, stage_id: t2 });
  });

  it('Delete item (goes to the recycle bin)', async () => {
    await rule('lead', 'delete_item');
    const l = await lead();
    await ran(l);
    expect((await one(`SELECT deleted_at, deleted_by FROM leads WHERE id = $1`, [l])).deleted_by).toBe(mia);
  });

  it('Create CRM item', async () => {
    await rule('deal', 'create_item', { entity: 'contact', name: 'Meena Iyer' });
    const d = await deal();
    const s = await ran(d);
    expect(await one(`SELECT first_name, last_name, owner_id FROM contacts WHERE id = $1`, [s[0].result.id])).toEqual({ first_name: 'Meena', last_name: 'Iyer', owner_id: mia });
  });

  it('Create using source: convert a lead; a quote from a deal', async () => {
    await rule('lead', 'create_from_source', { make: 'convert', pipeline_id: p1 });
    await rule('deal', 'create_from_source', { make: 'quote' });
    const l = await lead({ name: 'Convert me', phone: '+919822222222' });
    const ls = await ran(l);
    expect((await one(`SELECT status FROM leads WHERE id = $1`, [l])).status).toBe('converted');
    expect((await one(`SELECT pipeline_id FROM deals WHERE id = $1`, [ls[0].result.deal_id])).pipeline_id).toBe(p1);
    const d = await deal();
    const ds = await ran(d);
    expect(await one(`SELECT invoice_type, deal_id FROM invoices WHERE id = $1`, [ds[0].result.quote_id])).toEqual({ invoice_type: 'quote', deal_id: d });
  });

  it('Create using source makes a quote or invoice of the company of ours it names (CRM-11)', async () => {
    const own = (await one("INSERT INTO own_companies (tenant_id, name, prefix) SELECT tenant_id, 'Rule Traders', 'RT' FROM pipelines WHERE id = $1 RETURNING id", [p1])).id;
    await rule('deal', 'create_from_source', { make: 'invoice', seller: own });
    const d = await deal();
    const s = await ran(d);
    expect((await one('SELECT own_company_id, invoice_number FROM invoices WHERE id = $1', [s[0].result.invoice_id]))).toMatchObject({ own_company_id: own, invoice_number: expect.stringMatching(/^RT\//) });
  });

  it('Add CRM event (a phone call on the timeline)', async () => {
    await rule('deal', 'add_event', { type: 'call', text: 'Spoke to {{contact.first_name}}' });
    const d = await deal({ contact_id: contact });
    await ran(d);
    expect(await q(`SELECT body, user_id FROM deal_activities WHERE deal_id = $1 AND activity_type = 'call'`, [d])).toEqual([{ body: 'Spoke to Asha', user_id: mia }]);
  });

  it('Create contact for lead', async () => {
    await rule('lead', 'create_contact_for_lead');
    const l = await lead({ name: 'Ravi Kumar', email: `ravi.${stamp}@example.com` });
    const s = await ran(l);
    expect(await one(`SELECT first_name, last_name, email FROM contacts WHERE id = $1`, [s[0].result.contact_id])).toEqual({ first_name: 'Ravi', last_name: 'Kumar', email: `ravi.${stamp}@example.com` });
    expect((await one(`SELECT contact_id FROM leads WHERE id = $1`, [l])).contact_id).toBe(s[0].result.contact_id);
  });

  it('Create task, and End tasks created in chosen stages', async () => {
    await rule('deal', 'create_task', { title: 'Prepare samples for {{record.name}}', responsible: raj }, { position: 0 });
    await rule('deal', 'change_stage', { stage: s2 }, { position: 1 });
    await rule('deal', 'end_tasks', { stages: [s1] }, { stage: s2 });
    const d = await deal({ name: 'Linen' });
    await sweep();
    const task = (await steps(d)).find((x) => x.rule_type === 'create_task')!.result.task_id;
    expect(await one(`SELECT title, responsible_id, related_type, related_id, status FROM tasks WHERE id = $1`, [task])).toEqual({ title: 'Prepare samples for Linen', responsible_id: raj, related_type: 'deal', related_id: d, status: 'done' });
    expect((await steps(d)).find((x) => x.rule_type === 'end_tasks')).toMatchObject({ status: 'done', message: 'Ended 1 task' });
  });

  // ---- Customer information ----

  it('Modify contact, Modify company, Modify details, Get details values', async () => {
    const r1 = await rule('deal', 'modify_contact', { fields: { title: 'Buyer' } }, { position: 0 });
    await rule('deal', 'modify_company', { fields: { industry: 'Textiles' } }, { position: 1 });
    await rule('deal', 'modify_details', { fields: { gstin: '27AAPFU0939F1ZV' } }, { position: 2 });
    const get = await rule('deal', 'get_details', {}, { position: 3 });
    await rule('deal', 'comment', { text: 'GSTIN {{result.' + get + '.gstin}}' }, { position: 4 });
    void r1;
    const d = await deal({ contact_id: contact, company_id: company });
    await ran(d);
    expect((await one(`SELECT title FROM contacts WHERE id = $1`, [contact])).title).toBe('Buyer');
    expect(await one(`SELECT industry, gstin FROM companies WHERE id = $1`, [company])).toEqual({ industry: 'Textiles', gstin: '27AAPFU0939F1ZV' });
    expect((await one(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).body).toBe('GSTIN 27AAPFU0939F1ZV');
  });

  it('Add customer to exceptions: keeps the record, and needs the exceptions right', async () => {
    await rule('lead', 'add_to_exceptions', {}, { run_as: ann });
    const l = await lead({ phone: '+919833333333' });
    await ran(l);
    expect((await one(`SELECT deleted_at FROM leads WHERE id = $1`, [l])).deleted_at).toBeNull();
    expect(await q(`SELECT kind, key FROM crm_exceptions WHERE tenant_id = $1 AND key = '+919833333333'`, [tenant])).toEqual([{ kind: 'phone', key: '+919833333333' }]);
    // As Mia (an Employee without the right) it fails, with the reason on the record.
    await q('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
    await rule('lead', 'add_to_exceptions');
    const m = await lead({ phone: '+919844444444' });
    await sweep();
    expect((await steps(m))[0]).toMatchObject({ status: 'failed', error: 'You do not have permission to manage the exceptions list' });
  });

  // ---- Products ----

  it('Add a product item, Get product item information, Copy or move product items, Delete product items', async () => {
    const add = await rule('deal', 'add_product', { product_id: product, quantity: 3 }, { position: 0 });
    const info = await rule('deal', 'get_product_info', {}, { position: 1 });
    await rule('deal', 'comment', { text: '{{result.' + info + '.count}} lines: {{result.' + info + '.names}}' }, { position: 2 });
    void add;
    const d = await deal();
    await ran(d);
    expect(await q(`SELECT name, quantity::float AS quantity, unit_price_in_paise FROM record_products WHERE deal_id = $1`, [d])).toEqual([{ name: 'Saree box', quantity: 3, unit_price_in_paise: 50000 }]);
    expect((await one(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).body).toBe('1 lines: Saree box');
    // A quote's lines move to its deal; then the deal's lines are deleted.
    await q('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
    await rule('quote', 'copy_products', { to: 'deal', mode: 'move' });
    const qt = await doc('quote', d);
    await requestWho.run({ tenantId: tenant, userId: mia }, () => new InvoicesService(db).addLineItem(tenant, qt, { product_id: product, quantity: 2 }));
    await ran(qt);
    expect(await q(`SELECT 1 FROM invoice_line_items WHERE invoice_id = $1`, [qt])).toHaveLength(0);
    expect((await q(`SELECT name FROM record_products WHERE deal_id = $1`, [d])).length).toBeGreaterThanOrEqual(2);
    await rule('deal', 'delete_products', {}, { stage: s2 });
    await q(`UPDATE deals SET stage_id = $2 WHERE id = $1`, [d, s2]);
    await sweep();
    expect(await q(`SELECT 1 FROM record_products WHERE deal_id = $1`, [d])).toHaveLength(0);
  });

  // ---- Paperwork ----

  it('Create document (the PDF is made, with a public link)', async () => {
    await rule('quote', 'create_document', { template_key: 'builtin:quotation', public_link: true });
    const qt = await doc('quote');
    const s = await ran(qt);
    const d = await one(`SELECT template_key, created_by, pdf_file_id, public_token FROM documents WHERE id = $1`, [s[0].result.document_id]);
    expect(d).toMatchObject({ template_key: 'builtin:quotation', created_by: mia });
    expect(d.pdf_file_id).toBeTruthy();
    // The link goes into messages to the client, so it is the page's whole address, and the page opens.
    expect(s[0].result.public_link).toMatch(new RegExp(`^https?://[^/]+/d/${d.public_token}$`));
    expect(await new DocumentsService(db, new PostgresFileStorage(db)).publicPage(d.public_token)).toMatchObject({ has_logo: false });
  });

  // ---- Custom record types (CRM-47) ----

  it('Create SPA item, Edit SPA item, Get SPA item information, Delete SPA item', async () => {
    const typeId = (await one(`INSERT INTO crm_record_types (tenant_id, name) VALUES ($1, 'Contracts') RETURNING id`, [tenant])).id as string;
    const stageId = (await one(`INSERT INTO crm_record_type_stages (tenant_id, record_type_id, name, position) VALUES ($1, $2, 'Draft', 1) RETURNING id`, [tenant, typeId])).id as string;
    // Every step here acts as the deal's owner (mia), so one person's own-record access covers the whole chain.
    const create = await rule('deal', 'spa_create', { record_type: typeId, name: 'Contract for {{record.name}}' }, { position: 0 });
    await rule('deal', 'spa_edit', { item_id: `{{result.${create}.id}}`, fields: { title: 'Signed contract' } }, { position: 1 });
    const get = await rule('deal', 'spa_get', { record_type: typeId, field: 'title', value: 'Signed contract' }, { position: 2 });
    await rule('deal', 'comment', { text: `Found {{result.${get}.name}}` }, { position: 3 });
    await rule('deal', 'spa_delete', { item_id: `{{result.${create}.id}}` }, { position: 4 });
    const d = await deal({ name: 'Order', owner_id: mia });
    const s = await ran(d);
    const itemId = s[0].result.id as string;
    const row = await one(`SELECT title, owner_id, stage_id, deleted_at FROM crm_items WHERE id = $1`, [itemId]);
    expect(row).toMatchObject({ title: 'Signed contract', owner_id: mia, stage_id: stageId });
    expect(row.deleted_at).not.toBeNull();
    expect((await one(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).body).toBe('Found Signed contract');
  });

  // ---- Flow and data ----

  it('Pause: the rules after it wait for it', async () => {
    await rule('deal', 'pause', {}, { position: 0, timing: { kind: 'delay', amount: 1, unit: 'hours' } });
    await rule('deal', 'comment', { text: 'After the pause' }, { position: 1 });
    const d = await deal();
    await sweep();
    expect(await q(`SELECT 1 FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).toHaveLength(0);
    await ran(d, new Date(Date.now() + 3600_000 + 5000));
    expect(await q(`SELECT 1 FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).toHaveLength(1);
  });

  it('Wait for lead stage', async () => {
    await rule('lead', 'wait_lead_stage', { stages: ['qualified'] }, { position: 0 });
    await rule('lead', 'comment', { text: 'Qualified now' }, { position: 1 });
    const l = await lead();
    await sweep();
    expect((await steps(l))[0].status).toBe('waiting');
    await q(`UPDATE leads SET status = 'qualified' WHERE id = $1`, [l]);
    await ran(l);
    expect(await q(`SELECT body FROM lead_activities WHERE lead_id = $1 AND activity_type = 'note'`, [l])).toEqual([{ body: 'Qualified now' }]);
  });

  it('Wait for deal stage (any final stage)', async () => {
    await rule('deal', 'wait_deal_stage', { any_final: true }, { position: 0 });
    await rule('deal', 'comment', { text: 'Closed' }, { position: 1 });
    const d = await deal();
    await sweep();
    await q(`UPDATE deals SET status = 'won' WHERE id = $1`, [d]);
    await sweep();
    expect(await q(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).toEqual([{ body: 'Closed' }]);
  });

  it('Get CRM data, Get CRM item information (as the person: only what they may see)', async () => {
    const data = await rule('deal', 'get_crm_data', { entity: 'deal', field: 'owner_id', value: '{{record.owner_id}}' }, { position: 0 });
    const item = await rule('deal', 'get_item_info', { entity: 'contact', field: 'email', value: `asha.${stamp}@example.com` }, { position: 1 });
    await rule('deal', 'comment', { text: `{{result.${data}.count}} / {{result.${item}.name}}` }, { position: 2 });
    const d = await deal();
    await ran(d);
    const count = (await one(`SELECT count(*)::int AS n FROM deals WHERE tenant_id = $1 AND owner_id = $2 AND deleted_at IS NULL`, [tenant, mia])).n;
    expect((await one(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).body).toBe(`${count} / Asha Rao`);
  });

  it('Get payment, task and employee information, and Generate code (CRM-44)', async () => {
    const d = await deal();
    const inv = await doc('invoice', d);
    const gone = await doc('invoice', d);
    await q(`UPDATE invoices SET total_in_paise = 500000, paid_amount_in_paise = 200000 WHERE id = $1`, [inv]);
    await q(`UPDATE invoices SET total_in_paise = 900000, status = 'cancelled' WHERE id = $1`, [gone]);
    await q(`INSERT INTO invoice_payments (invoice_id, amount_in_paise, payment_method, paid_at) VALUES ($1, 200000, 'upi', '2026-12-01T20:00:00Z')`, [inv]);
    const task = await rule('deal', 'create_task', { title: 'Call the mill', due_in: { amount: 1, unit: 'days' } }, { position: 0, stage: s2 });
    const pay = await rule('deal', 'get_payment_info', {}, { position: 1, stage: s2 });
    const t = await rule('deal', 'get_task_info', { which: 'last' }, { position: 2, stage: s2 });
    const who = await rule('deal', 'get_employee_info', {}, { position: 3, stage: s2 });
    const code = await rule('deal', 'generate_code', { length: 8, signs: 'mixed' }, { position: 4, stage: s2 });
    await rule('deal', 'comment', { text: `{{result.${pay}.amount_paid}} of {{result.${pay}.amount_total}}, {{result.${pay}.amount_left}} left, {{result.${pay}.last_method}} on {{result.${pay}.last_paid_on}}; {{result.${t}.title}}; {{result.${who}.email}}; {{result.${code}.code}}` }, { position: 5, stage: s2 });
    const e = await deal({ stage_id: s2 });
    await q('UPDATE invoices SET deal_id = $1 WHERE deal_id = $2', [e, d]);
    const s = await ran(e);
    expect(s.length).toBe(6);
    const said = (await one(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [e])).body as string;
    // 1 December 20:00 in London is the 2nd in India; the cancelled invoice is not counted.
    expect(said).toMatch(/^₹2,000 of ₹5,000, ₹3,000 left, upi on 02 Dec 2026; Call the mill; \S+@example\.com; [2-9A-HJ-NP-Z]{8}$/);
    expect(task).toBeTruthy();
  });

  it('Get CRM data adds up different currencies in rupees, closed deals at the rate of the day they closed (CRM-42)', async () => {
    // USD is worth ₹80 from January and ₹90 from June 2026.
    const currencies = new CurrenciesService(db);
    const a = { tenantId: tenant, userId: ann };
    await currencies.create(a, { code: 'USD', rate: '80', rate_date: '2026-01-01' });
    await currencies.setRate(a, 'USD', { rate: '90', rate_date: '2026-06-01' });
    const add = (owner: string, value: number, currency: string, status: string, closed: string | null) =>
      q(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, value, currency, status, status_updated_at, visible_to_all) VALUES ($1, 'Add me up', $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now()), false)`, [tenant, p1, s2, owner, value, currency, status, closed]);
    await add(mia, 1_00_050, 'INR', 'open', null); // ₹1,000.50
    await add(mia, 100_00, 'USD', 'open', null); // $100 at 90: ₹9,000
    await add(mia, 100_00, 'USD', 'won', '2026-02-01T10:00:00+05:30'); // $100 at 80: ₹8,000
    await add(raj, 500_00, 'USD', 'open', null); // not Mia's to see, so not in her total
    await q(`INSERT INTO leads (tenant_id, name, owner_id, expected_value, currency, visible_to_all) VALUES ($1, 'Add me up', $2, 5000, 'USD', false), ($1, 'Add me up', $2, 25000, 'INR', false)`, [tenant, mia]);

    const deals = await rule('deal', 'get_crm_data', { entity: 'deal', field: 'name', value: 'Add me up' }, { position: 0 });
    const leads = await rule('deal', 'get_crm_data', { entity: 'lead', field: 'name', value: 'Add me up' }, { position: 1 });
    await rule('deal', 'comment', { text: `{{result.${deals}.count}} deals, {{result.${deals}.total_value}}; {{result.${leads}.count}} leads, {{result.${leads}.total_value}}` }, { position: 2 });
    const d = await deal();
    const s = await ran(d);
    expect(s[0].result).toMatchObject({ count: 3, total_value: 18_00_050 });
    expect((await one(`SELECT body FROM deal_activities WHERE deal_id = $1 AND activity_type = 'note'`, [d])).body).toBe('3 deals, ₹18,000.50; 2 leads, ₹4,750');
  });

  it('a rule that needs a provider fails with that reason if it was ever stored', async () => {
    await rule('deal', 'send_email', {});
    const d = await deal();
    await sweep();
    expect((await steps(d))[0]).toMatchObject({ status: 'failed', error: 'Needs a provider' });
  });

  it('under RLS: a rule acting as someone who cannot see the record fails, and says so', async () => {
    await rule('deal', 'comment', { text: 'x' }, { run_as: raj });
    const d = await deal();
    await sweep();
    expect((await steps(d))[0]).toMatchObject({ status: 'failed', error: 'Deal not found', run_as: raj });
  });

  it('Edit variable and Math operations change a company variable (more in automation-values.spec.ts)', async () => {
    const id = (await one(`INSERT INTO automation_values (tenant_id, kind, name, type, value, visibility) VALUES ($1, 'variable', 'Count', 'number', '1', 'deal') RETURNING id`, [tenant])).id;
    await rule('deal', 'edit_variable', { variable_id: id, value: 4 });
    await rule('deal', 'math', { variable_id: id, op: 'multiply', first: `{{variable.${id}}}`, second: 2.5 });
    const d = await deal();
    await sweep();
    expect((await steps(d)).map((s: any) => s.message)).toEqual(['Set “Count” to 4', 'Set “Count” to 10 (4 × 2.5)']);
    expect((await one(`SELECT value FROM automation_values WHERE id = $1`, [id])).value).toBe(10);
  });

  it('every provider-free rule has a test here', () => {
    const ready = RULES.filter((r) => r.status === 'ready').map((r) => r.type);
    expect(ready.filter((t) => !tested.has(t))).toEqual([]);
  });
});
