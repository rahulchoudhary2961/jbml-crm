import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { PgJobQueue } from '../src/automation/queue.js';
import { TRIGGERS } from '../src/automation/catalogue.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { DocumentsService } from '../src/documents/documents.service.js';
import { PostgresFileStorage } from '../src/documents/storage.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Every provider-free trigger (CRM-45) on a real record under row-level security: the event happens, and the record moves to the
 * trigger's stage as its owner (an Employee who sees only her own records), or as the trigger's chosen person.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Automation triggers on real records', () => {
  let admin: Pool;
  let db: DatabaseService;
  let engine: AutomationEngine;
  let tenant: string, ann: string, mia: string;
  let pipeline: string, s1: string, s2: string, s3: string, form: string;
  const stamp = Date.now();
  const tested = new Set<string>();
  let n = 0;

  const sweep = () => engine.sweep(new Date(), [tenant]);
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];
  const as = <T>(fn: () => Promise<T>, user = mia) => requestWho.run({ tenantId: tenant, userId: user }, fn);
  const trigger = async (entity: string, type: string, stage: string, settings: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => {
    tested.add(type);
    return (await one(
      `INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, settings, conditions, run_as) VALUES ($1, $2, $3, $4, 'trigger', $5, $6, $7, $8, $9) RETURNING id`,
      [tenant, entity, entity === 'deal' ? pipeline : null, stage, type, more.name ?? type, JSON.stringify(settings), JSON.stringify(more.conditions ?? []), more.run_as ?? null]
    )).id as string;
  };
  const deal = async (stage = s1, extra: Record<string, unknown> = {}) =>
    (await one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, value, status, visible_to_all) VALUES ($1, $2, $3, $4, $5, $6, 'open', false) RETURNING id`,
      [tenant, `Deal ${++n}`, pipeline, stage, mia, extra.value ?? 100000])).id as string;
  const lead = async (status = 'new') => (await one(`INSERT INTO leads (tenant_id, name, status, owner_id, visible_to_all) VALUES ($1, $2, $3, $4, false) RETURNING id`, [tenant, `Lead ${++n}`, status, mia])).id as string;
  const dealStage = async (id: string) => (await one(`SELECT stage_id FROM deals WHERE id = $1`, [id])).stage_id;
  const leadStage = async (id: string) => (await one(`SELECT status FROM leads WHERE id = $1`, [id])).status;
  const lastStep = async (id: string) => one(`SELECT rule_type, status, message, error, run_as FROM automation_steps WHERE record_id = $1 ORDER BY created_at DESC LIMIT 1`, [id]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    tenant = (await one(`INSERT INTO tenants (name) VALUES ('Triggers Co') RETURNING id`)).id;
    [ann, mia] = (await q(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Mia') RETURNING id`, ['ann', 'mia'].map((x) => `${x}.trig${stamp}@example.com`))).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member')`, [ann, mia, tenant]);
    pipeline = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    [s1, s2, s3] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Engaged', 2, 30, '[]'), ($1, 'Closing', 3, 60, '[]') RETURNING id`, [pipeline])).map((r) => r.id);
    form = (await one(`INSERT INTO lead_forms (tenant_id, name, key, created_by) VALUES ($1, 'Contact us', $2, $3) RETURNING id`, [tenant, `k7form${stamp}`, ann])).id;
    db = new DatabaseService();
    await db.onModuleInit();
    engine = new AutomationEngine(db, new PgJobQueue(db));
  });
  afterEach(async () => {
    await q('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id = $1', [tenant]);
    await q('DELETE FROM users WHERE id IN ($1, $2)', [ann, mia]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('Track field value change (a chosen field, with a condition), as the owner', async () => {
    await trigger('deal', 'field_changed', s2, { fields: ['value'] }, { conditions: [[{ field: 'value', op: 'gte', value: 500000 }]] });
    const d = await deal();
    const deals = new DealsService(db, new NotificationsService(db));
    await as(() => deals.updateDeal({ tenantId: tenant, userId: mia }, d, { source: 'Web' }));
    await sweep();
    expect(await dealStage(d)).toBe(s1);
    await as(() => deals.updateDeal({ tenantId: tenant, userId: mia }, d, { value: 200000 }));
    await sweep();
    expect(await dealStage(d)).toBe(s1);
    await as(() => deals.updateDeal({ tenantId: tenant, userId: mia }, d, { value: 900000 }));
    await sweep();
    expect(await dealStage(d)).toBe(s2);
    expect(await lastStep(d)).toMatchObject({ rule_type: 'field_changed', status: 'done', message: 'Moved it to “Engaged”', run_as: mia });
    expect(await q(`SELECT user_id FROM deal_activities WHERE deal_id = $1 AND activity_type = 'stage_change'`, [d])).toEqual([{ user_id: mia }]);
  });

  it('Track responsible person change, as a chosen person', async () => {
    await trigger('lead', 'owner_changed', 'contacted', {}, { run_as: ann });
    const l = await lead();
    await q(`UPDATE leads SET owner_id = $2 WHERE id = $1`, [l, ann]);
    await sweep();
    expect(await leadStage(l)).toBe('contacted');
    expect(await lastStep(l)).toMatchObject({ status: 'done', run_as: ann });
  });

  it('does not move a record back unless the trigger allows it', async () => {
    await trigger('deal', 'owner_changed', s1);
    const d = await deal(s3);
    await q(`UPDATE deals SET owner_id = $2 WHERE id = $1`, [d, ann]);
    await sweep();
    expect(await dealStage(d)).toBe(s3);
    await q('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
    await trigger('deal', 'owner_changed', s1, { allow_back: true }, { run_as: ann });
    await q(`UPDATE deals SET owner_id = $2 WHERE id = $1`, [d, mia]);
    await sweep();
    expect(await dealStage(d)).toBe(s1);
  });

  it('with several matching triggers, the furthest stage wins', async () => {
    await trigger('deal', 'owner_changed', s2, {}, { run_as: ann });
    await trigger('deal', 'owner_changed', s3, {}, { run_as: ann });
    const d = await deal();
    await q(`UPDATE deals SET owner_id = $2 WHERE id = $1`, [d, ann]);
    await sweep();
    expect(await dealStage(d)).toBe(s3);
  });

  it('Track new entity (a document made from a chosen template)', async () => {
    await trigger('deal', 'document_created', s2, { template_key: 'builtin:proposal' });
    const d = await deal();
    const docs = new DocumentsService(db, new PostgresFileStorage(db));
    await as(() => docs.save({ tenantId: tenant, userId: mia }, { record_type: 'deal', record_id: d, template_key: 'builtin:proforma' }));
    await sweep();
    expect(await dealStage(d)).toBe(s1);
    await as(() => docs.save({ tenantId: tenant, userId: mia }, { record_type: 'deal', record_id: d, template_key: 'builtin:proposal' }));
    await sweep();
    expect(await dealStage(d)).toBe(s2);
  });

  it('Track entity view (the client opened the document link)', async () => {
    await trigger('deal', 'document_viewed', s3);
    const d = await deal();
    const docs = new DocumentsService(db, new PostgresFileStorage(db));
    const saved = await as(() => docs.save({ tenantId: tenant, userId: mia }, { record_type: 'deal', record_id: d, template_key: 'builtin:proposal' }));
    const link = await as(() => docs.setLink({ tenantId: tenant, userId: mia }, saved.id, true));
    await docs.publicPdf(link.link_token!);
    await sweep();
    expect(await dealStage(d)).toBe(s3);
    // The same from the document's own page, where the PDF shown on it is not a second view.
    const e = await deal();
    const other = await as(() => docs.save({ tenantId: tenant, userId: mia }, { record_type: 'deal', record_id: e, template_key: 'builtin:proposal' }));
    const token = (await as(() => docs.setLink({ tenantId: tenant, userId: mia }, other.id, true))).link_token!;
    await docs.publicPdf(token, true);
    await sweep();
    expect(await dealStage(e)).toBe(s1);
    await docs.publicPage(token);
    await sweep();
    expect(await dealStage(e)).toBe(s3);
  });

  it('Track feedback form submit (a chosen form)', async () => {
    await trigger('lead', 'form_submitted', 'qualified', { form_id: form });
    const l = await lead();
    await q(`INSERT INTO form_submissions (tenant_id, form_id, form_name, record_type, record_id, outcome) VALUES ($1, $2, 'Contact us', 'lead', $3, 'updated')`, [tenant, form, l]);
    await sweep();
    expect(await leadStage(l)).toBe('qualified');
  });

  it('website chat: initial message, chat accepted, accepted time, an exact phrase (from the chat’s event hook)', async () => {
    await trigger('lead', 'chat_first_message', 'contacted');
    const a = await lead();
    expect(await engine.emit({ tenantId: tenant }, 'lead', a, 'chat_first_message', {})).toBe(true);
    await sweep();
    expect(await leadStage(a)).toBe('contacted');

    await trigger('deal', 'chat_accepted', s2);
    const b = await deal();
    await engine.emit({ tenantId: tenant }, 'deal', b, 'chat_accepted', {});
    await sweep();
    expect(await dealStage(b)).toBe(s2);

    await trigger('deal', 'chat_accepted_time', s3, { seconds: 60 });
    const c = await deal();
    await engine.emit({ tenantId: tenant }, 'deal', c, 'chat_accepted_time', { seconds: 30 });
    await sweep();
    expect(await dealStage(c)).toBe(s1);
    await engine.emit({ tenantId: tenant }, 'deal', c, 'chat_accepted_time', { seconds: 95 });
    await sweep();
    expect(await dealStage(c)).toBe(s3);

    await trigger('lead', 'chat_message', 'qualified', { phrase: 'send the price list' });
    const e = await lead();
    await engine.emit({ tenantId: tenant }, 'lead', e, 'chat_message', { text: 'Hello' });
    await sweep();
    expect(await leadStage(e)).toBe('new');
    await engine.emit({ tenantId: tenant }, 'lead', e, 'chat_message', { text: 'Please SEND THE PRICE LIST today' });
    await sweep();
    expect(await leadStage(e)).toBe('qualified');
    // The hook refuses a record of another company, and an unknown event.
    expect(await engine.emit({ tenantId: tenant }, 'lead', '00000000-0000-0000-0000-000000000000', 'chat_message', {})).toBe(false);
    await expect(engine.emit({ tenantId: tenant }, 'lead', e, 'nope' as any)).rejects.toThrow('Unknown automation event');
  });

  it('channels: incoming email, inbound/missed/outbound calls (CRM-13/14/15 — our own channel is the provider now)', async () => {
    await trigger('lead', 'email_incoming', 'contacted');
    const a = await lead();
    expect(await engine.emit({ tenantId: tenant }, 'lead', a, 'email_incoming', { from: 'x@example.com' })).toBe(true);
    await sweep();
    expect(await leadStage(a)).toBe('contacted');

    await trigger('deal', 'call_inbound', s2);
    const b = await deal();
    await engine.emit({ tenantId: tenant }, 'deal', b, 'call_inbound', { durationSeconds: 42 });
    await sweep();
    expect(await dealStage(b)).toBe(s2);

    await trigger('deal', 'call_missed', s3);
    const c = await deal();
    await engine.emit({ tenantId: tenant }, 'deal', c, 'call_missed', {});
    await sweep();
    expect(await dealStage(c)).toBe(s3);

    await trigger('lead', 'call_outbound', 'qualified');
    const e = await lead();
    await engine.emit({ tenantId: tenant }, 'lead', e, 'call_outbound', {});
    await sweep();
    expect(await leadStage(e)).toBe('qualified');
  });

  it('Invoice paid (an invoice of the deal is paid in full)', async () => {
    await trigger('deal', 'invoice_paid', s3);
    const d = await deal();
    const inv = new InvoicesService(db);
    const created = await as(() => inv.createInvoice(tenant, { invoice_type: 'invoice', deal_id: d }, mia));
    const total = Number((await one(`SELECT total_in_paise FROM invoices WHERE id = $1`, [created.id])).total_in_paise);
    await as(() => inv.recordPayment(tenant, created.id, { amount_in_paise: total - 100 }));
    await sweep();
    expect(await dealStage(d)).toBe(s1);
    await as(() => inv.recordPayment(tenant, created.id, { amount_in_paise: 100 }));
    await sweep();
    expect(await dealStage(d)).toBe(s3);
  });

  it('a trigger whose person may not change the record fails, with the reason on the record', async () => {
    const raj = (await one(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`raj.trig${stamp}@example.com`])).id;
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'member')`, [raj, tenant]);
    try {
      await trigger('deal', 'owner_changed', s2, {}, { run_as: raj });
      const d = await deal();
      await q(`UPDATE deals SET owner_id = $2 WHERE id = $1`, [d, mia]);
      await q(`UPDATE deals SET owner_id = $2 WHERE id = $1`, [d, ann]);
      await q(`UPDATE deals SET owner_id = $2 WHERE id = $1`, [d, mia]);
      await sweep();
      expect(await dealStage(d)).toBe(s1);
      expect(await lastStep(d)).toMatchObject({ status: 'failed', error: expect.stringMatching(/not found|role/) });
    } finally {
      await q(`DELETE FROM automation_rules WHERE tenant_id = $1`, [tenant]);
      await q(`DELETE FROM users WHERE id = $1`, [raj]);
    }
  });

  it('every provider-free trigger has a test here', () => {
    expect(TRIGGERS.filter((t) => t.status === 'ready').map((t) => t.type).filter((t) => !tested.has(t))).toEqual([]);
  });
});
