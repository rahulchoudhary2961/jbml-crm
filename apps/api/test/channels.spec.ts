import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { AssignmentRulesService } from '../src/assignment-rules/assignment-rules.service.js';
import { ExceptionsService } from '../src/exceptions/exceptions.service.js';
import { ChannelAdapters, CHANNEL_KINDS, type MessageChannel } from '../src/channels/adapters.js';
import { ChannelEvents, type ChannelEvent } from '../src/channels/channel-events.js';
import { RecordRouter } from '../src/channels/record-router.js';
import { ChannelsService } from '../src/channels/channels.service.js';
import { InboxService } from '../src/channels/inbox.service.js';
import { CallsService } from '../src/channels/calls.service.js';
import { PublicChatService } from '../src/channels/public-chat.service.js';
import { resetRateLimit } from '../src/web-forms/rate-limit.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Channels (phase 9: CRM-13 inbox, CRM-14 website chat, CRM-15 telephony) on the real database, with the test providers. Ann owns
 * company A; Raj is an Employee there (his own records only). Company B (Bob) must never see A's conversations, calls or widgets.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Channels', () => {
  let admin: Pool;
  let db: DatabaseService;
  let channels: ChannelsService, inbox: InboxService, calls: CallsService, chat: PublicChatService, events: ChannelEvents, adapters: ChannelAdapters;
  let exceptions: ExceptionsService;
  let tenant: string, other: string, ann: string, raj: string, bob: string, pipeline: string;
  const stamp = Date.now();
  const A = (userId: string) => ({ tenantId: tenant, userId });
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const named = (n: ChannelEvent['name']) => events.recent.filter((e) => e.name === n && e.tenantId === tenant);
  const phone = (n: number) => `98${String(stamp).slice(-6)}${String(n).padStart(2, '0')}`;
  const one = async (sql: string, params: unknown[]) => (await admin.query(sql, params)).rows[0];

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Chan A'), ('Chan B') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, bob] = (await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann Owner'), ($2, 'x', 'Raj Rep'), ($3, 'x', 'Bob B') RETURNING id`, ['ann', 'raj', 'bob'].map((n) => `${n}.chan${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'member'), ($4, $5, 'owner')`, [ann, raj, tenant, bob, other]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]')`, [pipeline]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    const notifications = new NotificationsService(db);
    const leads = new LeadsService(db, new AssignmentRulesService(db, notifications), notifications, new LeadStagesService(db), cf);
    const deals = new DealsService(db, notifications, cf);
    exceptions = new ExceptionsService(db);
    adapters = new ChannelAdapters(db);
    events = new ChannelEvents();
    const router = new RecordRouter(db, leads, new ContactsService(db, cf), deals, new AssignmentRulesService(db, notifications), exceptions, notifications);
    channels = new ChannelsService(db, adapters);
    inbox = new InboxService(db, adapters, router, events, notifications);
    calls = new CallsService(db, adapters, router, events);
    chat = new PublicChatService(db, inbox);
    resetRateLimit();
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, bob]);
    await admin.end();
    await db.onModuleDestroy();
  });

  describe('settings and adapters', () => {
    it('every channel starts off; only the test provider exists, and the CRM settings right switches channels on', async () => {
      const l = await as(ann, () => channels.list(A(ann)));
      expect(l.channels.map((c) => c.kind)).toEqual([...CHANNEL_KINDS]);
      expect(l.channels.every((c) => !c.enabled)).toBe(true);
      expect(l.channels.find((c) => c.kind === 'whatsapp')?.providers).toEqual([{ id: 'test', label: 'Test (no real sending)' }]);
      await expect(as(raj, () => channels.update(A(raj), 'whatsapp', { enabled: true, provider: 'test' }))).rejects.toThrow(/permission/);
      await expect(as(ann, () => channels.update(A(ann), 'whatsapp', { enabled: true }))).rejects.toThrow(/Choose a provider/);
      await expect(as(ann, () => channels.update(A(ann), 'whatsapp', { enabled: true, provider: 'gupshup' }))).rejects.toThrow(/not available/);
      for (const k of ['email', 'whatsapp', 'sms', 'instagram', 'facebook', 'telephony']) await as(ann, () => channels.update(A(ann), k, { enabled: true, provider: 'test' }));
    });

    it('each message adapter’s test provider records what it would send and sends nothing', async () => {
      for (const kind of ['email', 'whatsapp', 'sms', 'instagram', 'facebook', 'website_chat'] as MessageChannel[]) {
        const a = adapters.message(kind, 'test')!;
        expect(a.kind).toBe(kind);
        const r = await a.send(tenant, { conversationId: '00000000-0000-0000-0000-000000000000', to: `to-${kind}`, text: `hello ${kind}` });
        expect(r.externalId).toMatch(/^test-/);
        expect(await one(`SELECT channel, body, provider FROM channel_outbox WHERE external_id = $1`, [r.externalId])).toEqual({ channel: kind, body: `hello ${kind}`, provider: 'test' });
      }
      const t = adapters.phone('test')!;
      const placed = await t.placeCall(tenant, { userId: ann, to: '+919876543210' });
      expect(await one(`SELECT channel, to_address FROM channel_outbox WHERE external_id = $1`, [placed.externalId])).toEqual({ channel: 'telephony', to_address: '+919876543210' });
      // No real provider: none to pick, and "not set up" sends nothing.
      expect(adapters.message('whatsapp', null)).toBeNull();
      expect(adapters.message('whatsapp', 'twilio')).toBeNull();
      expect(adapters.phone(null)).toBeNull();
    });
  });

  describe('incoming messages', () => {
    let convId: string, leadId: string;

    it('a WhatsApp message from an unknown number makes a lead with an incoming item that counts', async () => {
      const r = await inbox.receive(tenant, 'whatsapp', { threadKey: `+91${phone(1)}`, name: 'Kavya Nair', phone: phone(1), text: 'Do you ship to Kochi?' });
      expect(r).toMatchObject({ created: true, outcome: 'new_lead' });
      convId = r.conversationId;
      leadId = r.record!.id;
      const lead = await one(`SELECT name, source, incoming_count, phone FROM leads WHERE id = $1`, [leadId]);
      expect(lead).toMatchObject({ name: 'Kavya Nair', source: 'WhatsApp', incoming_count: 1 });
      const item = await one(`SELECT kind, incoming_kind, responsible_id, completed_at FROM crm_activities WHERE lead_id = $1`, [leadId]);
      expect(item).toMatchObject({ kind: 'incoming', incoming_kind: 'chat', responsible_id: ann, completed_at: null });
      expect(named('customer.initial_message').map((e) => (e as any).conversationId)).toContain(convId);
      // A second message on the same thread is logged, with no second item while the first is open.
      const again = await inbox.receive(tenant, 'whatsapp', { threadKey: `+91${phone(1)}`, text: 'And to Thrissur?' });
      expect(again).toMatchObject({ conversationId: convId, created: false, outcome: 'existing' });
      expect((await one(`SELECT incoming_count FROM leads WHERE id = $1`, [leadId])).incoming_count).toBe(1);
      expect((await one(`SELECT unread FROM conversations WHERE id = $1`, [convId])).unread).toBe(2);
    });

    it('a reply goes out through the test provider, accepts the chat and records the response time', async () => {
      await admin.query(`UPDATE conversation_messages SET created_at = now() - interval '90 seconds' WHERE conversation_id = $1 AND direction = 'in'`, [convId]);
      const v = await as(ann, () => inbox.reply(A(ann), convId, { text: 'Yes, we do. Delivery takes 3 days.' }));
      expect(v.messages.at(-1)).toMatchObject({ direction: 'out', status: 'sent', author_id: ann });
      expect(v.conversation).toMatchObject({ accepted_by: ann, assigned_to: ann, waiting_since: null, unread: 0 });
      expect(v.conversation.response_seconds).toBeGreaterThanOrEqual(89);
      const sent = await one(`SELECT channel, to_address, body FROM channel_outbox WHERE tenant_id = $1 AND body LIKE 'Yes, we do%'`, [tenant]);
      expect(sent).toEqual({ channel: 'whatsapp', to_address: `+91${phone(1)}`, body: 'Yes, we do. Delivery takes 3 days.' });
      const accepted = named('chat.accepted').find((e) => (e as any).conversationId === convId) as any;
      expect(accepted.secondsToAccept).toBeGreaterThanOrEqual(89);
      expect(named('message.outgoing').some((e) => (e as any).conversationId === convId)).toBe(true);
    });

    it('closing completes the incoming item; a new message reopens the thread with a new item', async () => {
      await as(ann, () => inbox.close(A(ann), convId));
      expect((await one(`SELECT incoming_count FROM leads WHERE id = $1`, [leadId])).incoming_count).toBe(0);
      const r = await inbox.receive(tenant, 'whatsapp', { threadKey: `+91${phone(1)}`, text: 'One more question' });
      expect(r.outcome).toBe('reopened');
      expect((await one(`SELECT status FROM conversations WHERE id = $1`, [convId])).status).toBe('open');
      expect((await one(`SELECT incoming_count FROM leads WHERE id = $1`, [leadId])).incoming_count).toBe(1);
    });

    it('a known contact’s message goes to their open deal', async () => {
      const contact = (await admin.query(`INSERT INTO contacts (tenant_id, first_name, phones, owner_id) VALUES ($1, 'Meera', $2, $3) RETURNING id`, [tenant, JSON.stringify([{ value: phone(2), type: 'mobile' }]), ann])).rows[0].id;
      const deal = (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, name, contact_id, owner_id, status) VALUES ($1, $2, 'Meera order', $3, $4, 'open') RETURNING id`, [tenant, pipeline, contact, ann])).rows[0].id;
      const r = await inbox.receive(tenant, 'sms', { threadKey: `+91${phone(2)}`, phone: `+91 ${phone(2)}`, text: 'Is my order ready?' });
      expect(r).toMatchObject({ outcome: 'known_deal', record: { type: 'deal', id: deal } });
      expect((await one(`SELECT incoming_count FROM deals WHERE id = $1`, [deal])).incoming_count).toBe(1);
      expect((await one(`SELECT contact_id FROM conversations WHERE id = $1`, [r.conversationId])).contact_id).toBe(contact);
    });

    it('a known contact with nothing open gets a repeat lead linked to them', async () => {
      const contact = (await admin.query(`INSERT INTO contacts (tenant_id, first_name, emails, owner_id) VALUES ($1, 'Old client', $2, $3) RETURNING id`, [tenant, JSON.stringify([{ value: `old${stamp}@example.in`, type: 'work' }]), ann])).rows[0].id;
      const r = await inbox.receive(tenant, 'email', { threadKey: `old${stamp}@example.in`, email: `Old${stamp}@Example.in`, subject: 'New order', text: 'We need 50 more.' });
      expect(r.outcome).toBe('repeat_lead');
      expect((await one(`SELECT contact_id FROM leads WHERE id = $1`, [r.record!.id])).contact_id).toBe(contact);
      expect(named('email.incoming').some((e) => (e as any).conversationId === r.conversationId)).toBe(true);
      expect((await one(`SELECT incoming_kind FROM crm_activities WHERE lead_id = $1`, [r.record!.id])).incoming_kind).toBe('email');
    });

    it('without leads (CRM-38), a stranger becomes a contact and a deal, and no lead', async () => {
      await admin.query(`INSERT INTO crm_settings (tenant_id, crm_mode) VALUES ($1, 'simple') ON CONFLICT (tenant_id) DO UPDATE SET crm_mode = 'simple'`, [tenant]);
      try {
        const before = Number((await one(`SELECT count(*) FROM leads WHERE tenant_id = $1`, [tenant])).count);
        const r = await inbox.receive(tenant, 'instagram', { threadKey: `ig-${stamp}`, name: 'Insta Shopper', text: 'Price of the blue kurta?' });
        expect(r).toMatchObject({ outcome: 'new_deal', record: { type: 'deal' } });
        const deal = await one(`SELECT name, contact_id, source, incoming_count FROM deals WHERE id = $1`, [r.record!.id]);
        expect(deal).toMatchObject({ name: 'Enquiry from Insta Shopper', source: 'Instagram', incoming_count: 1 });
        expect((await one(`SELECT first_name, last_name FROM contacts WHERE id = $1`, [deal.contact_id]))).toEqual({ first_name: 'Insta', last_name: 'Shopper' });
        expect(Number((await one(`SELECT count(*) FROM leads WHERE tenant_id = $1`, [tenant])).count)).toBe(before);
      } finally {
        await admin.query(`UPDATE crm_settings SET crm_mode = 'classic' WHERE tenant_id = $1`, [tenant]);
      }
    });

    it('the exceptions list blocks a new record from email and SMS, but a chat is not blocked, and a reply on a thread is still logged', async () => {
      const listed = `spam${stamp}@example.in`;
      // A thread that started before the address was listed.
      const first = await inbox.receive(tenant, 'email', { threadKey: `vendor${stamp}@example.in`, email: `vendor${stamp}@example.in`, text: 'Our catalogue' });
      await as(ann, () => exceptions.add(A(ann), { text: `${listed}\nvendor${stamp}@example.in\n${phone(3)}` }));
      const blocked = await inbox.receive(tenant, 'email', { threadKey: listed, email: listed, text: 'Buy followers' });
      expect(blocked).toMatchObject({ created: true, outcome: 'blocked', record: null });
      expect(await one(`SELECT blocked, lead_id, deal_id FROM conversations WHERE id = $1`, [blocked.conversationId])).toEqual({ blocked: true, lead_id: null, deal_id: null });
      expect(Number((await one(`SELECT count(*) FROM leads WHERE tenant_id = $1 AND email = $2`, [tenant, listed])).count)).toBe(0);
      const sms = await inbox.receive(tenant, 'sms', { threadKey: `+91${phone(3)}`, phone: phone(3), text: 'Loan offer' });
      expect(sms.outcome).toBe('blocked');
      // WhatsApp is a chat: not blocked (CRM-35).
      const wa = await inbox.receive(tenant, 'whatsapp', { threadKey: `+91${phone(3)}`, phone: phone(3), text: 'Hi, I want to order' });
      expect(wa.outcome).toBe('new_lead');
      // The vendor's earlier thread keeps working: the reply is logged on it.
      const reply = await inbox.receive(tenant, 'email', { threadKey: `vendor${stamp}@example.in`, email: `vendor${stamp}@example.in`, text: 'Following up' });
      expect(reply).toMatchObject({ conversationId: first.conversationId, created: false });
      expect(Number((await one(`SELECT count(*) FROM conversation_messages WHERE conversation_id = $1`, [first.conversationId])).count)).toBe(2);
      // A blocked thread is seen by people with the CRM settings right, and cannot be replied to.
      await expect(as(ann, () => inbox.reply(A(ann), blocked.conversationId, { text: 'x' }))).rejects.toThrow(/exceptions list/);
    });

    it('the same provider message delivered twice is stored once', async () => {
      const m = { threadKey: `+91${phone(4)}`, phone: phone(4), text: 'Hello', externalId: `wamid-${stamp}` };
      const a = await inbox.receive(tenant, 'whatsapp', m);
      const b = await inbox.receive(tenant, 'whatsapp', m);
      expect(b).toMatchObject({ duplicate: true, messageId: a.messageId });
    });

    it('a reply on a channel that is switched off is refused', async () => {
      await as(ann, () => channels.update(A(ann), 'sms', { enabled: false }));
      const conv = (await one(`SELECT id FROM conversations WHERE tenant_id = $1 AND channel = 'sms' AND NOT blocked LIMIT 1`, [tenant])).id;
      await expect(as(ann, () => inbox.reply(A(ann), conv, { text: 'Ready tomorrow' }))).rejects.toThrow(/not set up/);
      await as(ann, () => channels.update(A(ann), 'sms', { enabled: true }));
    });
  });

  describe('who sees which conversations', () => {
    it("an Employee sees threads on their own records and threads given to them, not others'", async () => {
      const mine = await inbox.receive(tenant, 'whatsapp', { threadKey: `+91${phone(10)}`, phone: phone(10), name: 'Raj client', text: 'Hi Raj' });
      await admin.query(`UPDATE leads SET owner_id = $2 WHERE id = $1`, [mine.record!.id, raj]);
      const annsOnly = await inbox.receive(tenant, 'whatsapp', { threadKey: `+91${phone(11)}`, phone: phone(11), name: 'Ann client', text: 'Hi Ann' });
      await admin.query(`UPDATE leads SET owner_id = $2 WHERE id = $1`, [annsOnly.record!.id, ann]);
      const seen = async () => (await as(raj, () => inbox.list(A(raj), { status: 'all', take: '200' }))).conversations.map((c: any) => c.id);
      expect(await seen()).toContain(mine.conversationId);
      expect(await seen()).not.toContain(annsOnly.conversationId);
      await expect(as(raj, () => inbox.get(A(raj), annsOnly.conversationId))).rejects.toThrow(/not found/);
      await expect(as(raj, () => inbox.reply(A(raj), annsOnly.conversationId, { text: 'x' }))).rejects.toThrow(/not found/);
      // Blocked threads (no record) are for the CRM settings right.
      expect((await as(raj, () => inbox.list(A(raj), { status: 'all', take: '200' }))).conversations.some((c: any) => c.blocked)).toBe(false);
      // Given to Raj, he sees and answers it even though the lead stays out of his reach.
      await as(ann, () => inbox.assign(A(ann), annsOnly.conversationId, raj));
      expect(await seen()).toContain(annsOnly.conversationId);
      const v = await as(raj, () => inbox.get(A(raj), annsOnly.conversationId));
      expect(v.record).toEqual({ type: 'lead', id: annsOnly.record!.id, name: null });
      await as(raj, () => inbox.reply(A(raj), annsOnly.conversationId, { text: 'Hello from Raj' }));
      // Raj cannot simulate messages or change channels.
      await expect(as(raj, () => inbox.simulate(A(raj), { channel: 'whatsapp', phone: phone(12), text: 'x' }))).rejects.toThrow(/permission/);
    });

    it('the owner sees every conversation, and the counts match the list', async () => {
      const l = await as(ann, () => inbox.list(A(ann), { status: 'open', take: '200' }));
      expect(l.total).toBe(l.counts.open);
      const mine = await as(ann, () => inbox.list(A(ann), { status: 'open', who: 'mine', take: '200' }));
      expect(mine.total).toBe(l.counts.mine);
    });

    it('only people with the CRM settings right read the test outbox', async () => {
      await expect(as(raj, () => channels.outbox({ tenantId: tenant, userId: raj }))).rejects.toThrow(/see what the test provider recorded/);
    });

    it('another company sees none of it', async () => {
      const B = { tenantId: other, userId: bob };
      const l = await as(bob, () => inbox.list(B, { status: 'all' }), other);
      expect(l.total).toBe(0);
      const anyConv = (await one(`SELECT id FROM conversations WHERE tenant_id = $1 LIMIT 1`, [tenant])).id;
      await expect(as(bob, () => inbox.get(B, anyConv), other)).rejects.toThrow(/not found/);
      expect((await as(bob, () => calls.list(B, {}), other)).calls).toHaveLength(0);
      expect((await as(bob, () => channels.widgets(B), other)).widgets).toHaveLength(0);
      expect((await as(bob, () => channels.outbox(B), other)).messages).toHaveLength(0);
    });
  });

  describe('website chat, end to end', () => {
    let key: string;
    let token: string;

    it('a widget switches the chat on; a visitor starts a chat that lands in the inbox with a lead', async () => {
      const w = await as(ann, () => channels.createWidget(A(ann), { name: 'Main site', greeting: 'Namaste! Ask us anything.' }));
      key = w.widgets[0].key;
      expect((await chat.info(key))).toMatchObject({ company: 'Chan A', greeting: 'Namaste! Ask us anything.', online: true });
      await expect(chat.start(key, { text: 'Hi', name: 'Asha' }, '1.1.1.1')).rejects.toThrow(/mobile number or an email/);
      const s = await chat.start(key, { text: 'Do you have size M?', name: 'Asha Rao', phone: phone(20) }, '1.1.1.1');
      token = s.token;
      expect(s.messages).toHaveLength(1);
      const conv = await one(`SELECT id, channel, lead_id, visitor_token_hash FROM conversations WHERE tenant_id = $1 AND channel = 'website_chat'`, [tenant]);
      expect(conv.lead_id).toBeTruthy();
      expect(conv.visitor_token_hash).not.toContain(token);
      expect((await one(`SELECT source FROM leads WHERE id = $1`, [conv.lead_id])).source).toBe('Website chat');
      const l = await as(ann, () => inbox.list(A(ann), { channel: 'website_chat' }));
      expect(l.conversations.map((c: any) => c.id)).toContain(conv.id);
    });

    it('the agent’s reply reaches the visitor; only the visitor’s token reads the thread', async () => {
      const conv = (await one(`SELECT id FROM conversations WHERE tenant_id = $1 AND channel = 'website_chat'`, [tenant])).id;
      await as(ann, () => inbox.reply(A(ann), conv, { text: 'Yes, size M is in stock.' }));
      const r = await chat.messages(key, token, undefined, '1.1.1.1');
      expect(r.messages.map((m: any) => [m.direction, m.body, m.agent])).toEqual([['in', 'Do you have size M?', null], ['out', 'Yes, size M is in stock.', 'Ann']]);
      const after = await chat.messages(key, token, r.messages[0].id, '1.1.1.1');
      expect(after.messages).toHaveLength(1);
      await chat.send(key, { token, text: 'Great, thanks!' }, '1.1.1.1');
      expect((await one(`SELECT count(*) FROM conversation_messages WHERE conversation_id = $1`, [conv])).count).toBe(3);
      await expect(chat.messages(key, 'x'.repeat(43), undefined, '1.1.1.1')).rejects.toThrow(/not found/);
      // Another company's widget key with this token finds nothing.
      const bw = await as(bob, () => channels.createWidget({ tenantId: other, userId: bob }, { name: 'B site' }), other);
      await expect(chat.messages(bw.widgets[0].key, token, undefined, '1.1.1.1')).rejects.toThrow(/not found/);
    });

    it('a bot filling the hidden field gets nothing stored; a switched-off chat takes no messages', async () => {
      const before = (await one(`SELECT count(*) FROM conversations WHERE tenant_id = $1`, [tenant])).count;
      await chat.start(key, { text: 'spam', phone: phone(21), website: 'http://spam' }, '2.2.2.2');
      expect((await one(`SELECT count(*) FROM conversations WHERE tenant_id = $1`, [tenant])).count).toBe(before);
      await as(ann, () => channels.update(A(ann), 'website_chat', { enabled: false }));
      await expect(chat.start(key, { text: 'Hello?', phone: phone(22) }, '2.2.2.2')).rejects.toThrow(/switched off/);
      await as(ann, () => channels.update(A(ann), 'website_chat', { enabled: true }));
      await expect(chat.info('not-a-real-key-000000000')).rejects.toThrow(/not available/);
    });
  });

  describe('telephony', () => {
    it('a missed call from a stranger makes a lead with a missed-call item that counts', async () => {
      const r = await calls.receive(tenant, { direction: 'inbound', status: 'missed', from: phone(30), to: '+918000000000' });
      expect(r.outcome).toBe('new_lead');
      const lead = await one(`SELECT source, incoming_count FROM leads WHERE id = $1`, [r.record!.id]);
      expect(lead).toEqual({ source: 'Phone call', incoming_count: 1 });
      expect((await one(`SELECT incoming_kind FROM crm_activities WHERE lead_id = $1`, [r.record!.id])).incoming_kind).toBe('missed_call');
      expect(named('call.missed').some((e) => (e as any).callId === r.callId)).toBe(true);
    });

    it('an answered call is logged on the known record with its duration and recording', async () => {
      const r1 = await calls.receive(tenant, { direction: 'inbound', status: 'missed', from: phone(30), to: 'office' });
      const r = await calls.receive(tenant, { direction: 'inbound', status: 'answered', from: `+91 ${phone(30)}`, to: 'office', durationSeconds: 125, recordingUrl: 'https://rec.example/1.mp3', externalId: `call-${stamp}` });
      expect(r.record).toEqual(r1.record);
      const call = await one(`SELECT status, duration_seconds, recording_url FROM calls WHERE id = $1`, [r.callId]);
      expect(call).toEqual({ status: 'answered', duration_seconds: 125, recording_url: 'https://rec.example/1.mp3' });
      const act = await one(`SELECT kind, completed_at IS NOT NULL AS done, description FROM crm_activities WHERE id = (SELECT activity_id FROM calls WHERE id = $1)`, [r.callId]);
      expect(act).toMatchObject({ kind: 'call', done: true, description: 'Answered · 2:05\nRecording: https://rec.example/1.mp3' });
      expect(await calls.receive(tenant, { direction: 'inbound', status: 'answered', from: phone(30), to: 'office', externalId: `call-${stamp}` })).toMatchObject({ callId: r.callId, duplicate: true });
      const log = await as(ann, () => calls.list(A(ann), { type: 'lead', id: r.record!.id }));
      expect(log.calls.map((c: any) => c.status)).toEqual(['answered', 'missed', 'missed']);
    });

    it('a call from a number on the exceptions list is logged with no record', async () => {
      const r = await calls.receive(tenant, { direction: 'inbound', status: 'missed', from: phone(3), to: 'office' });
      // phone(3) already has a lead from WhatsApp, so it is known: the list only stops NEW records.
      expect(r.outcome).toBe('known_lead');
      await as(ann, () => exceptions.add(A(ann), { text: phone(31) }));
      const b = await calls.receive(tenant, { direction: 'inbound', status: 'missed', from: phone(31), to: 'office' });
      expect(b).toMatchObject({ outcome: 'blocked', record: null });
      expect((await one(`SELECT blocked FROM calls WHERE id = $1`, [b.callId])).blocked).toBe(true);
    });

    it('click to call goes through the provider, is logged on the record, and needs the record to be visible', async () => {
      const lead = (await admin.query(`INSERT INTO leads (tenant_id, name, phone, owner_id) VALUES ($1, 'Call me', $2, $3) RETURNING id`, [tenant, phone(40), ann])).rows[0].id;
      const r = await as(ann, () => calls.place(A(ann), { type: 'lead', id: lead }));
      expect(r.call).toMatchObject({ direction: 'outbound', status: 'dialled', to_number: `+91${phone(40)}`, user_id: ann });
      expect(await one(`SELECT channel, to_address FROM channel_outbox WHERE external_id = $1`, [r.call.external_id])).toEqual({ channel: 'telephony', to_address: `+91${phone(40)}` });
      expect(named('call.outbound').some((e) => (e as any).callId === r.call.id)).toBe(true);
      await expect(as(raj, () => calls.place(A(raj), { type: 'lead', id: lead }))).rejects.toThrow(/not found/);
      expect((await as(raj, () => calls.list(A(raj), { type: 'lead', id: lead }))).calls).toHaveLength(0);
      await as(ann, () => channels.update(A(ann), 'telephony', { enabled: false }));
      await expect(as(ann, () => calls.place(A(ann), { type: 'lead', id: lead }))).rejects.toThrow(/not set up/);
    });
  });
});
