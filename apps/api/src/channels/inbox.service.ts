import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { hasRight, withCompanyWide } from '../common/access.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { BLOCKABLE, CHANNEL_KINDS, CHANNEL_LABEL, ChannelAdapters, type ChannelKind, type IncomingMessage, type MessageChannel } from './adapters.js';
import { ChannelEvents, type EventRecord } from './channel-events.js';
import { cleanCustomer, RecordRouter } from './record-router.js';

type Ctx = { tenantId: string; userId: string };
const sys = (tenantId: string) => ({ tenantId, system: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MESSAGE_CHANNELS = CHANNEL_KINDS.filter((k) => k !== 'telephony') as MessageChannel[];
const PAGE = 50;
const MAX_TEXT = 4000;

const recordOf = (c: { lead_id: string | null; deal_id: string | null }): EventRecord => (c.lead_id ? { type: 'lead', id: c.lead_id } : c.deal_id ? { type: 'deal', id: c.deal_id } : null);
const preview = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 140);
function cleanText(v: unknown, what = 'Message'): string {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t) throw new BadRequestException(`${what} is empty`);
  if (t.length > MAX_TEXT) throw new BadRequestException(`${what} can be at most ${MAX_TEXT} characters`);
  return t;
}
export function cleanChannel(v: unknown): MessageChannel {
  if (typeof v !== 'string' || !(MESSAGE_CHANNELS as string[]).includes(v)) throw new BadRequestException('Unknown channel');
  return v as MessageChannel;
}

/** What receive() did with a message, for providers' webhooks, the public chat and tests. */
export type Received = { conversationId: string; messageId: string; created: boolean; outcome: string; record: EventRecord; duplicate?: boolean };

/**
 * The unified inbox (CRM-13, CRM-14): conversations from every message channel, with the lead or deal each belongs to, who handles
 * it, open or closed, unread counts and response times. A person sees a conversation when it is theirs, when they can see its record,
 * or when they have the "CRM settings" right (row-level security, migration 102).
 */
@Injectable()
export class InboxService {
  constructor(
    private db: DatabaseService,
    private adapters: ChannelAdapters,
    private router: RecordRouter,
    private events: ChannelEvents,
    private notifications: NotificationsService
  ) {}

  /** The channel's switch and provider. */
  async setting(tenantId: string, kind: ChannelKind): Promise<{ enabled: boolean; provider: string | null }> {
    const r = (await this.db.query(`SELECT enabled, provider FROM channel_settings WHERE kind = $1`, [kind], sys(tenantId))).rows[0];
    return { enabled: r?.enabled === true, provider: r?.provider ?? null };
  }

  // ---- Incoming: from a provider's webhook, our website chat, or (in development) the simulate button ----

  /**
   * A customer's message. On a thread that exists it is always logged (and reopens it); a new thread goes to the customer's lead or
   * deal, or makes one (RecordRouter), unless email or SMS comes from an address on the exceptions list, which is kept with no record.
   */
  async receive(tenantId: string, channel: MessageChannel, m: IncomingMessage, extra: { widgetId?: string; visitorTokenHash?: string } = {}): Promise<Received> {
    const text = cleanText(m.text);
    const threadKey = String(m.threadKey ?? '').trim().slice(0, 300);
    if (!threadKey) throw new BadRequestException('A message needs the customer’s address');
    const c = cleanCustomer(m);
    // A provider may deliver a message twice: the same id is stored once.
    if (m.externalId) {
      const dup = (await this.db.query(
        `SELECT m.id, m.conversation_id, c.lead_id, c.deal_id FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE c.channel = $1 AND m.external_id = $2 AND m.direction = 'in' LIMIT 1`, [channel, m.externalId], sys(tenantId))).rows[0];
      if (dup) return { conversationId: dup.conversation_id, messageId: dup.id, created: false, outcome: 'duplicate', record: recordOf(dup), duplicate: true };
    }
    const existing = (await this.db.query(`SELECT * FROM conversations WHERE channel = $1 AND external_id = $2`, [channel, threadKey], sys(tenantId))).rows[0];
    let conv = existing;
    let outcome = 'existing';
    let created = false;
    if (!conv || (!conv.lead_id && !conv.deal_id && !conv.blocked)) {
      // A new thread (or one whose record has gone): find or make its record.
      const routed = await this.router.route(tenantId, c, {
        source: CHANNEL_LABEL[channel], blockable: !conv && BLOCKABLE.has(channel), fallbackName: c.name ?? c.email ?? c.phone ?? `${CHANNEL_LABEL[channel]} visitor`,
      });
      outcome = routed.outcome;
      const owner = routed.lead_id || routed.deal_id || routed.outcome === 'known_client' ? await this.router.responsible(tenantId, routed.owner_id) : null;
      if (!conv) {
        conv = (await this.db.query(
          `INSERT INTO conversations (tenant_id, channel, external_id, widget_id, visitor_token_hash, customer_name, customer_phone, customer_email, subject,
                                      lead_id, deal_id, contact_id, assigned_to, blocked)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           ON CONFLICT (tenant_id, channel, external_id) DO UPDATE SET last_message_at = conversations.last_message_at RETURNING *`,
          [tenantId, channel, threadKey, extra.widgetId ?? null, extra.visitorTokenHash ?? null, c.name, c.phone, c.email, m.subject?.slice(0, 300) ?? null,
           routed.lead_id, routed.deal_id, routed.contact_id, owner, routed.outcome === 'blocked'], sys(tenantId))).rows[0];
        created = true;
        // A thread is one line on the client; its later messages stay in the inbox.
        await this.router.logOnClient(tenantId, routed, channel === 'email' ? 'email' : channel === 'whatsapp' ? 'whatsapp' : 'note', `${CHANNEL_LABEL[channel]} message: ${text.slice(0, 1000)}`);
      } else {
        conv = (await this.db.query(`UPDATE conversations SET lead_id = $2, deal_id = $3, contact_id = COALESCE($4, contact_id), assigned_to = COALESCE(assigned_to, $5) WHERE id = $1 RETURNING *`,
          [conv.id, routed.lead_id, routed.deal_id, routed.contact_id, owner], sys(tenantId))).rows[0];
      }
    }
    // The message, and the thread's state: open again, one more unread, the customer waiting since now (if not already).
    const msg = (await this.db.query(
      `INSERT INTO conversation_messages (tenant_id, conversation_id, direction, body, external_id, status) VALUES ($1, $2, 'in', $3, $4, 'received') RETURNING id, created_at`,
      [tenantId, conv.id, text, m.externalId ?? null], sys(tenantId))).rows[0];
    const reopened = conv.status === 'closed';
    conv = (await this.db.query(
      `UPDATE conversations SET status = 'open', closed_at = NULL, closed_by = NULL, unread = unread + 1, last_message_at = $2, last_preview = $3, last_direction = 'in',
              waiting_since = COALESCE(waiting_since, $2),
              customer_name = COALESCE(customer_name, $4), customer_phone = COALESCE(customer_phone, $5), customer_email = COALESCE(customer_email, $6)
        WHERE id = $1 RETURNING *`,
      [conv.id, msg.created_at, preview(text), c.name, c.phone, c.email], sys(tenantId))).rows[0];

    // An open incoming item on the record while the thread waits for someone: one per thread at a time.
    const record = recordOf(conv);
    if (record) {
      const open = conv.activity_id ? (await this.db.query(`SELECT 1 FROM crm_activities WHERE id = $1 AND completed_at IS NULL`, [conv.activity_id], sys(tenantId))).rows.length > 0 : false;
      if (!open) {
        const who = conv.customer_name ?? conv.customer_email ?? conv.customer_phone ?? 'a customer';
        const kind = channel === 'email' ? 'email' : 'chat';
        const subject = channel === 'email' ? `Email from ${who}${conv.subject ? `: ${conv.subject}` : ''}` : `${CHANNEL_LABEL[channel]} message from ${who}`;
        const activityId = await this.router.incomingItem(tenantId, { lead_id: conv.lead_id, deal_id: conv.deal_id, owner_id: conv.assigned_to }, kind, subject, text.slice(0, 1000), `/contact-center?open=${conv.id}`);
        if (activityId) await this.db.query(`UPDATE conversations SET activity_id = $2 WHERE id = $1`, [conv.id, activityId], sys(tenantId));
      }
    } else if (conv.assigned_to && (created || reopened)) {
      await this.notifications.notify({ tenantId }, [conv.assigned_to], { type: 'channel_incoming', title: `New ${CHANNEL_LABEL[channel]} message`, link: `/contact-center?open=${conv.id}` }).catch(() => undefined);
    }

    const base = { tenantId, conversationId: conv.id as string, channel, messageId: msg.id as string, text, record };
    if (created) await this.events.onInitialMessage(base);
    await this.events.onCustomerMessage({ ...base, first: created });
    if (channel === 'email') await this.events.onIncomingEmail({ tenantId, conversationId: conv.id, messageId: msg.id, from: c.email ?? threadKey, subject: conv.subject ?? null, text, record });
    return { conversationId: conv.id, messageId: msg.id, created, outcome: created ? outcome : reopened ? 'reopened' : 'existing', record };
  }

  // ---- The inbox ----

  async list(ctx: Ctx, raw: Record<string, unknown>) {
    const status = raw.status === 'closed' ? 'closed' : raw.status === 'all' ? null : 'open';
    const who = raw.who === 'mine' ? 'mine' : raw.who === 'unassigned' ? 'unassigned' : 'all';
    const channel = typeof raw.channel === 'string' && raw.channel ? cleanChannel(raw.channel) : null;
    const search = typeof raw.search === 'string' ? raw.search.trim().slice(0, 100) : '';
    const skip = Math.max(parseInt(String(raw.skip ?? '0'), 10) || 0, 0);
    const take = Math.min(Math.max(parseInt(String(raw.take ?? PAGE), 10) || PAGE, 1), 200);
    const like = `%${search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const where = `($1::text IS NULL OR c.status = $1) AND ($2::text IS NULL OR c.channel = $2)
      AND ($3 = 'all' OR ($3 = 'mine' AND c.assigned_to = $4::uuid) OR ($3 = 'unassigned' AND c.assigned_to IS NULL))
      AND ($5 = '' OR c.customer_name ILIKE $6 OR c.customer_email ILIKE $6 OR c.customer_phone ILIKE $6 OR c.last_preview ILIKE $6 OR c.subject ILIKE $6)`;
    const params = [status, channel, who, ctx.userId, search, like];
    return this.db.transaction(async (client) => {
      const rows = (await client.query(
        `SELECT c.id, c.channel, c.customer_name, c.customer_phone, c.customer_email, c.subject, c.status, c.blocked, c.unread, c.assigned_to,
                c.last_message_at, c.last_preview, c.last_direction, c.waiting_since, c.lead_id, c.deal_id, c.response_seconds,
                COALESCE(l.name, d.name) AS record_name, count(*) OVER ()::int AS full_count
           FROM conversations c LEFT JOIN leads l ON l.id = c.lead_id LEFT JOIN deals d ON d.id = c.deal_id
          WHERE ${where} ORDER BY c.last_message_at DESC, c.id LIMIT ${take} OFFSET ${skip}`, params)).rows;
      const counts = (await client.query(
        `SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'open' AND assigned_to = $1)::int AS mine,
                count(*) FILTER (WHERE status = 'open' AND assigned_to IS NULL)::int AS unassigned, COALESCE(sum(unread) FILTER (WHERE status = 'open'), 0)::int AS unread,
                count(*)::int AS all_count FROM conversations`, [ctx.userId])).rows[0];
      return { conversations: rows.map(({ full_count: _f, ...r }) => r), total: rows[0]?.full_count ?? 0, counts };
    }, ctx);
  }

  /** Unread messages in open conversations the person can see, for the sidebar badge. */
  async unread(ctx: Ctx) {
    const r = await this.db.query(`SELECT COALESCE(sum(unread), 0)::int AS n FROM conversations WHERE status = 'open'`, [], ctx);
    return { unread: r.rows[0].n as number };
  }

  private async load(client: PoolClient, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Conversation not found');
    const c = (await client.query(`SELECT * FROM conversations WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!c) throw new NotFoundException('Conversation not found');
    return c;
  }

  /** One conversation with its messages (the latest 300). Opening it as the person handling it (or when nobody does) marks it read. */
  async get(ctx: Ctx, id: string) {
    return this.db.transaction(async (client) => {
      const c = await this.load(client, id);
      if (c.unread > 0 && (!c.assigned_to || c.assigned_to === ctx.userId)) await client.query(`UPDATE conversations SET unread = 0 WHERE id = $1`, [id]);
      const messages = (await client.query(
        `SELECT * FROM (SELECT id, direction, body, author_id, status, created_at FROM conversation_messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 300) x ORDER BY created_at, id`, [id])).rows;
      const rec = c.lead_id
        ? (await client.query(`SELECT id, name, owner_id FROM leads WHERE id = $1`, [c.lead_id])).rows[0]
        : c.deal_id ? (await client.query(`SELECT id, name, owner_id FROM deals WHERE id = $1`, [c.deal_id])).rows[0] : null;
      const setting = (await client.query(`SELECT enabled, provider FROM channel_settings WHERE kind = $1`, [c.channel])).rows[0];
      return {
        conversation: { ...c, visitor_token_hash: undefined, unread: c.assigned_to && c.assigned_to !== ctx.userId ? c.unread : 0 },
        messages,
        // The record may be one the person cannot open (they see the thread because it is assigned to them).
        record: c.lead_id ? { type: 'lead', id: c.lead_id, name: rec?.name ?? null } : c.deal_id ? { type: 'deal', id: c.deal_id, name: rec?.name ?? null } : null,
        can_reply: !c.blocked && setting?.enabled === true && !!setting?.provider,
        channel_ready: setting?.enabled === true && !!setting?.provider,
      };
    }, ctx);
  }

  /** A reply goes out through the channel's provider (the test provider records it), and is stored on the thread. */
  async reply(ctx: Ctx, id: string, body: { text?: unknown }) {
    const text = cleanText(body?.text, 'Reply');
    const c = (await this.db.query(`SELECT * FROM conversations WHERE id = $1`, [UUID.test(id) ? id : '00000000-0000-0000-0000-000000000000'], ctx)).rows[0];
    if (!c) throw new NotFoundException('Conversation not found');
    if (c.blocked) throw new BadRequestException('This sender is on the exceptions list. Remove them from it to reply.');
    const s = await this.setting(ctx.tenantId, c.channel);
    const adapter = s.enabled ? this.adapters.message(c.channel, s.provider) : null;
    if (!adapter) throw new BadRequestException(`${CHANNEL_LABEL[c.channel as MessageChannel]} is not set up. An admin can switch it on in Settings → Channels.`);
    const to = c.channel === 'email' ? (c.customer_email ?? c.external_id) : ['whatsapp', 'sms'].includes(c.channel) ? (c.customer_phone ?? c.external_id) : c.external_id;
    const sent = await adapter.send(ctx.tenantId, { conversationId: c.id, to, subject: c.subject ? `Re: ${c.subject}` : null, text });
    const r = await this.db.transaction(async (client) => {
      const cur = await this.load(client, id);
      const msg = (await client.query(
        `INSERT INTO conversation_messages (tenant_id, conversation_id, direction, body, author_id, external_id, status) VALUES ($1, $2, 'out', $3, $4, $5, 'sent') RETURNING id, created_at`,
        [ctx.tenantId, id, text, ctx.userId, sent.externalId])).rows[0];
      // The first reply also accepts the chat if nobody had (Bitrix24: answering takes the chat).
      const accepting = !cur.accepted_at;
      const firstIn = (await client.query(`SELECT min(created_at) AS at FROM conversation_messages WHERE conversation_id = $1 AND direction = 'in'`, [id])).rows[0]?.at as Date | null;
      await withSystem(client, () => client.query(
        `UPDATE conversations SET last_message_at = $2, last_preview = $3, last_direction = 'out', waiting_since = NULL, unread = 0, status = 'open', closed_at = NULL,
                assigned_to = COALESCE(assigned_to, $4), accepted_at = COALESCE(accepted_at, $2), accepted_by = COALESCE(accepted_by, $4),
                first_response_at = COALESCE(first_response_at, $2),
                response_seconds = COALESCE(response_seconds, CASE WHEN $5::timestamptz IS NOT NULL THEN GREATEST(0, extract(epoch FROM ($2::timestamptz - $5::timestamptz)))::int END)
          WHERE id = $1`,
        [id, msg.created_at, preview(text), ctx.userId, firstIn]));
      return { msg, accepting, firstIn, cur };
    }, ctx);
    const record = recordOf(r.cur);
    if (r.accepting) await this.events.onChatAccepted({ tenantId: ctx.tenantId, conversationId: id, channel: c.channel, userId: ctx.userId, secondsToAccept: r.firstIn ? Math.max(0, Math.round((new Date(r.msg.created_at).getTime() - new Date(r.firstIn).getTime()) / 1000)) : 0, record });
    await this.events.onOutgoingMessage({ tenantId: ctx.tenantId, conversationId: id, channel: c.channel, messageId: r.msg.id, userId: ctx.userId, text, record });
    return this.get(ctx, id);
  }

  /** "Accept": the person takes the conversation (chat accepted, with the time it took). */
  async accept(ctx: Ctx, id: string) {
    const r = await this.db.transaction(async (client) => {
      const c = await this.load(client, id);
      if (c.accepted_at && c.assigned_to === ctx.userId) return null;
      const firstIn = (await client.query(`SELECT min(created_at) AS at FROM conversation_messages WHERE conversation_id = $1 AND direction = 'in'`, [id])).rows[0]?.at as Date | null;
      const now = (await client.query(`SELECT now() AS t`)).rows[0].t as Date;
      await withSystem(client, () => client.query(`UPDATE conversations SET assigned_to = $2, accepted_by = $2, accepted_at = COALESCE(accepted_at, now()) WHERE id = $1`, [id, ctx.userId]));
      return { c, seconds: firstIn ? Math.max(0, Math.round((now.getTime() - new Date(firstIn).getTime()) / 1000)) : 0, first: !c.accepted_at };
    }, ctx);
    if (r?.first) await this.events.onChatAccepted({ tenantId: ctx.tenantId, conversationId: id, channel: r.c.channel, userId: ctx.userId, secondsToAccept: r.seconds, record: recordOf(r.c) });
    return this.get(ctx, id);
  }

  /** Gives the conversation to someone in the company (or to nobody). They are told. */
  async assign(ctx: Ctx, id: string, userId: unknown) {
    const to = userId === null || userId === '' ? null : typeof userId === 'string' && UUID.test(userId) ? userId : undefined;
    if (to === undefined) throw new BadRequestException('Choose a person');
    await this.db.transaction(async (client) => {
      await this.load(client, id);
      if (to) {
        const ok = (await client.query(`SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`, [to])).rows.length;
        if (!ok) throw new BadRequestException('That person is not an active member of this company');
      }
      // Giving it away can take it out of the person's own reach, so the change itself runs company-wide.
      await withSystem(client, () => client.query(`UPDATE conversations SET assigned_to = $2 WHERE id = $1`, [id, to]));
    }, ctx);
    if (to && to !== ctx.userId) await this.notifications.notify(ctx, [to], { type: 'channel_assigned', title: 'A conversation was given to you', link: `/contact-center?open=${id}` }).catch(() => undefined);
    return to === ctx.userId || !to ? this.get(ctx, id).catch(() => ({ assigned: to })) : { assigned: to };
  }

  /** Closing ends the wait and completes the thread's incoming item. A new message reopens it. */
  async close(ctx: Ctx, id: string) {
    await this.db.transaction(async (client) => {
      const c = await this.load(client, id);
      await client.query(`UPDATE conversations SET status = 'closed', closed_at = now(), closed_by = $2, waiting_since = NULL, unread = 0 WHERE id = $1`, [id, ctx.userId]);
      if (c.activity_id) await withSystem(client, () => client.query(`UPDATE crm_activities SET completed_at = now(), completed_by = $2 WHERE id = $1 AND completed_at IS NULL`, [c.activity_id, ctx.userId]));
    }, ctx);
    return this.get(ctx, id);
  }

  async reopen(ctx: Ctx, id: string) {
    await this.db.transaction(async (client) => {
      await this.load(client, id);
      await client.query(`UPDATE conversations SET status = 'open', closed_at = NULL, closed_by = NULL WHERE id = $1`, [id]);
    }, ctx);
    return this.get(ctx, id);
  }

  /** Links the conversation to a lead or deal the person can see (for a blocked sender, or to move a thread to another record). */
  async link(ctx: Ctx, id: string, body: { type?: unknown; id?: unknown }) {
    const type = body?.type === 'lead' ? 'lead' : body?.type === 'deal' ? 'deal' : null;
    if (!type || typeof body.id !== 'string' || !UUID.test(body.id)) throw new BadRequestException('Choose a lead or a deal');
    await this.db.transaction(async (client) => {
      await this.load(client, id);
      const rec = (await client.query(`SELECT id, contact_id FROM ${type}s WHERE id = $1`, [body.id])).rows[0];
      if (!rec) throw new NotFoundException(`${type === 'lead' ? 'Lead' : 'Deal'} not found`);
      await client.query(`UPDATE conversations SET lead_id = $2, deal_id = $3, contact_id = COALESCE($4, contact_id), blocked = false WHERE id = $1`,
        [id, type === 'lead' ? body.id : null, type === 'deal' ? body.id : null, rec.contact_id ?? null]);
    }, ctx);
    return this.get(ctx, id);
  }

  /** Conversations on one lead or deal, for its page. */
  async forRecord(ctx: Ctx, type: string, recordId: string) {
    if ((type !== 'lead' && type !== 'deal') || !UUID.test(recordId)) throw new NotFoundException('Not found');
    const r = await this.db.query(
      `SELECT id, channel, customer_name, status, unread, last_message_at, last_preview FROM conversations WHERE ${type}_id = $1 ORDER BY last_message_at DESC LIMIT 50`, [recordId], ctx);
    return { conversations: r.rows };
  }

  /**
   * Development only: a message "arrives" through a channel's test provider, as a provider's webhook would deliver it. Needs the
   * "CRM settings" right, and is switched off in production.
   */
  async simulate(ctx: Ctx, body: Record<string, unknown>) {
    if (process.env.NODE_ENV === 'production') throw new NotFoundException('Not found');
    if (!(await hasRight(this.db, ctx, 'crm_settings'))) throw new ForbiddenException('You do not have permission to simulate incoming messages');
    const channel = cleanChannel(body?.channel);
    const s = await this.setting(ctx.tenantId, channel);
    if (!s.enabled || s.provider !== 'test') throw new BadRequestException(`Switch ${CHANNEL_LABEL[channel]} on with the test provider first`);
    const phone = typeof body.phone === 'string' ? body.phone : null;
    const email = typeof body.email === 'string' ? body.email : null;
    const threadKey = channel === 'email' ? (email ?? '') : ['whatsapp', 'sms'].includes(channel) ? (cleanCustomer({ phone }).phone ?? phone ?? '') : String(body.thread ?? phone ?? email ?? `${channel}-${Date.now()}`);
    return this.receive(ctx.tenantId, channel, { threadKey, name: typeof body.name === 'string' ? body.name : null, phone, email, subject: typeof body.subject === 'string' ? body.subject : null, text: String(body.text ?? '') });
  }
}

/** Runs a change company-wide inside the person's transaction (they were checked when the row was locked). */
const withSystem = <T>(client: PoolClient, fn: () => Promise<T>): Promise<T> => withCompanyWide(client as never, fn);
