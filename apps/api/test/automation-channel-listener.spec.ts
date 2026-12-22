import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { AutomationEngine } from '../src/automation/engine.js';
import { AutomationChannelListener } from '../src/automation/channel-listener.js';
import { PgJobQueue } from '../src/automation/queue.js';

/**
 * Part A: channel events (CRM-13/14/15) wired into automation (CRM-44/45/36) through AutomationChannelListener, the listener
 * ChannelsModule registers under CHANNEL_EVENT_LISTENERS. This is the translation itself, not the channel services that raise the
 * events (channels.spec.ts) or the engine's trigger matching (automation-triggers.spec.ts, which goes through engine.emit directly).
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('AutomationChannelListener', () => {
  let admin: Pool;
  let db: DatabaseService;
  let engine: AutomationEngine;
  let listener: AutomationChannelListener;
  let tenant: string, mia: string, pipeline: string, s1: string, s2: string, s3: string;
  const stamp = Date.now();
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];
  const sweep = () => engine.sweep(new Date(), [tenant]);
  const trigger = (entity: string, type: string, stage: string, settings: Record<string, unknown> = {}) =>
    one(`INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, settings) VALUES ($1, $2, $3, $4, 'trigger', $5, $5, $6) RETURNING id`,
      [tenant, entity, entity === 'deal' ? pipeline : null, stage, type, JSON.stringify(settings)]);
  const lead = () => one(`INSERT INTO leads (tenant_id, name, status, owner_id, visible_to_all) VALUES ($1, 'Kiran', 'new', $2, false) RETURNING id`, [tenant, mia]).then((r) => r.id as string);
  const deal = () => one(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, status, visible_to_all) VALUES ($1, 'Order', $2, $3, $4, 'open', false) RETURNING id`, [tenant, pipeline, s1, mia]).then((r) => r.id as string);
  const leadStage = (id: string) => one(`SELECT status FROM leads WHERE id = $1`, [id]).then((r) => r.status as string);
  const dealStage = (id: string) => one(`SELECT stage_id FROM deals WHERE id = $1`, [id]).then((r) => r.stage_id as string);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 3 });
    tenant = (await one(`INSERT INTO tenants (name) VALUES ('Chan Listener Co') RETURNING id`)).id;
    mia = (await one(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Mia') RETURNING id`, [`mia.cl${stamp}@example.com`])).id;
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner')`, [mia, tenant]);
    pipeline = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    [s1, s2, s3] = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Engaged', 2, 30, '[]'), ($1, 'Closing', 3, 60, '[]') RETURNING id`, [pipeline])).map((r) => r.id);
    db = new DatabaseService();
    await db.onModuleInit();
    engine = new AutomationEngine(db, new PgJobQueue(db));
    listener = new AutomationChannelListener(engine);
  });
  afterEach(async () => {
    await q('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id = $1', [tenant]);
    await q('DELETE FROM users WHERE id = $1', [mia]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a customer\'s first message fires "Track customer\'s initial message"', async () => {
    await trigger('lead', 'chat_first_message', 'contacted');
    const l = await lead();
    await listener.handle({ name: 'customer.initial_message', tenantId: tenant, conversationId: 'c1', channel: 'whatsapp', messageId: 'm1', text: 'Hi there', record: { type: 'lead', id: l } });
    await sweep();
    expect(await leadStage(l)).toBe('contacted');
  });

  it('a customer message fires "Track customer messages" (the exact phrase)', async () => {
    await trigger('lead', 'chat_message', 'qualified', { phrase: 'price list' });
    const l = await lead();
    await listener.handle({ name: 'customer.message', tenantId: tenant, conversationId: 'c2', channel: 'whatsapp', messageId: 'm2', text: 'hello', first: true, record: { type: 'lead', id: l } });
    await sweep();
    expect(await leadStage(l)).toBe('new');
    await listener.handle({ name: 'customer.message', tenantId: tenant, conversationId: 'c2', channel: 'whatsapp', messageId: 'm3', text: 'send me the price list please', first: false, record: { type: 'lead', id: l } });
    await sweep();
    expect(await leadStage(l)).toBe('qualified');
  });

  it('chat accepted fires both "Track chat accepted event" and "Track chat accepted time"', async () => {
    await trigger('deal', 'chat_accepted_time', s3, { seconds: 10 });
    const d = await deal();
    await listener.handle({ name: 'chat.accepted', tenantId: tenant, conversationId: 'c3', channel: 'whatsapp', userId: mia, secondsToAccept: 42, record: { type: 'deal', id: d } });
    await sweep();
    expect(await dealStage(d)).toBe(s3);
  });

  it('an incoming email fires "Track incoming email" (no provider needed: our inbox is the provider)', async () => {
    await trigger('lead', 'email_incoming', 'contacted');
    const l = await lead();
    await listener.handle({ name: 'email.incoming', tenantId: tenant, conversationId: 'c4', messageId: 'm4', from: 'customer@example.com', subject: 'Hi', text: 'Hello', record: { type: 'lead', id: l } });
    await sweep();
    expect(await leadStage(l)).toBe('contacted');
  });

  it('an answered inbound call fires "Track inbound call"; a missed one fires "Track missed call" instead', async () => {
    await trigger('deal', 'call_inbound', s2);
    const answered = await deal();
    await listener.handle({ name: 'call.inbound', tenantId: tenant, callId: 'k1', from: '+919800000001', to: 'office', status: 'answered', durationSeconds: 30, record: { type: 'deal', id: answered } });
    await sweep();
    expect(await dealStage(answered)).toBe(s2);

    await trigger('deal', 'call_missed', s3);
    const missed = await deal();
    await listener.handle({ name: 'call.inbound', tenantId: tenant, callId: 'k2', from: '+919800000002', to: 'office', status: 'missed', durationSeconds: 0, record: { type: 'deal', id: missed } });
    await listener.handle({ name: 'call.missed', tenantId: tenant, callId: 'k2', from: '+919800000002', to: 'office', record: { type: 'deal', id: missed } });
    await sweep();
    expect(await dealStage(missed)).toBe(s3);
    // The "missed" call never also fires "inbound" (the listener only emits call_inbound for answered calls).
    expect(await q(`SELECT 1 FROM automation_runs WHERE record_id = $1 AND stage = $2`, [missed, s2])).toHaveLength(0);
  });

  it('an outbound call fires "Track outbound call"', async () => {
    await trigger('lead', 'call_outbound', 'qualified');
    const l = await lead();
    await listener.handle({ name: 'call.outbound', tenantId: tenant, callId: 'k3', to: '+919800000003', userId: mia, record: { type: 'lead', id: l } });
    await sweep();
    expect(await leadStage(l)).toBe('qualified');
  });

  it('an event with no linked record, and message.outgoing, are ignored rather than failing', async () => {
    await trigger('lead', 'chat_first_message', 'contacted');
    await expect(listener.handle({ name: 'customer.initial_message', tenantId: tenant, conversationId: 'c5', channel: 'whatsapp', messageId: 'm5', text: 'hi', record: null })).resolves.toBeUndefined();
    const l = await lead();
    await expect(listener.handle({ name: 'message.outgoing', tenantId: tenant, conversationId: 'c6', channel: 'whatsapp', messageId: 'm6', userId: mia, text: 'sure', record: { type: 'lead', id: l } })).resolves.toBeUndefined();
  });
});
