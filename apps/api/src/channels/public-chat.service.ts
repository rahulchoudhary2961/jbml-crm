import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { rateLimit } from '../web-forms/rate-limit.js';
import { InboxService } from './inbox.service.js';

const sys = (tenantId: string) => ({ tenantId, system: true });
const KEY = /^[A-Za-z0-9_-]{20,64}$/;
const TOKEN = /^[A-Za-z0-9_-]{40,60}$/;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

/**
 * Our own website chat, the visitor's side (CRM-14). No sign-in: a widget key names the company (public_chat_widget, the one lookup
 * that runs outside it), and a random visitor token, kept by the visitor's browser and stored only as a hash, is the only way to read
 * or add to a thread. Everything after the key lookup runs inside that company, so a key or a token can never reach another company.
 */
@Injectable()
export class PublicChatService {
  constructor(private db: DatabaseService, private inbox: InboxService) {}

  private async widget(key: string) {
    if (!KEY.test(String(key ?? ''))) throw new NotFoundException('This chat is not available');
    const r = (await this.db.queryNoContext(`SELECT tenant_id, company, widget FROM public_chat_widget($1)`, [key])).rows[0];
    if (!r) throw new NotFoundException('This chat is not available');
    return { tenantId: r.tenant_id as string, company: r.company as string, widget: r.widget as { id: string; name: string; title: string; greeting: string; accent: string; ask_contact: boolean; enabled: boolean } };
  }

  /** What the widget needs to draw itself. */
  async info(key: string) {
    const { company, widget } = await this.widget(key);
    return { company, title: widget.title, greeting: widget.greeting, accent: widget.accent, ask_contact: widget.ask_contact, online: widget.enabled };
  }

  private async thread(tenantId: string, widgetId: string, token: unknown) {
    if (typeof token !== 'string' || !TOKEN.test(token)) throw new NotFoundException('Chat not found');
    const c = (await this.db.query(`SELECT id, status FROM conversations WHERE widget_id = $1 AND visitor_token_hash = $2`, [widgetId, hash(token)], sys(tenantId))).rows[0];
    if (!c) throw new NotFoundException('Chat not found');
    return c as { id: string; status: string };
  }

  /** A visitor's first message: a new conversation, its lead or deal (CRM-30, CRM-38), and the visitor's token, given back once. */
  async start(key: string, body: Record<string, unknown>, ip: string) {
    const { tenantId, widget } = await this.widget(key);
    if (!widget.enabled) throw new GoneException('Chat is switched off. Please try again later.');
    // "website" is a field people never see; bots fill it in. They get an answer that looks right and nothing is stored.
    if (body?.website) return { token: randomBytes(32).toString('base64url'), messages: [] };
    rateLimit(`chat-start:${ip}:${key}`, 5);
    const text = typeof body?.text === 'string' ? body.text : '';
    const name = typeof body?.name === 'string' ? body.name.slice(0, 200) : null;
    const phone = typeof body?.phone === 'string' ? body.phone.slice(0, 30) : null;
    const email = typeof body?.email === 'string' ? body.email.slice(0, 200) : null;
    if (widget.ask_contact && !phone && !email) throw new BadRequestException('Please give a mobile number or an email so we can reply.');
    const token = randomBytes(32).toString('base64url');
    const r = await this.inbox.receive(tenantId, 'website_chat', { threadKey: `visitor-${randomBytes(12).toString('base64url')}`, name, phone, email, text }, { widgetId: widget.id, visitorTokenHash: hash(token) });
    return { token, messages: await this.messagesOf(tenantId, r.conversationId) };
  }

  async send(key: string, body: Record<string, unknown>, ip: string) {
    const { tenantId, widget } = await this.widget(key);
    if (!widget.enabled) throw new GoneException('Chat is switched off. Please try again later.');
    if (body?.website) return { ok: true };
    rateLimit(`chat:${ip}:${key}`, 30);
    const c = await this.thread(tenantId, widget.id, body?.token);
    const thread = (await this.db.query(`SELECT external_id FROM conversations WHERE id = $1`, [c.id], sys(tenantId))).rows[0];
    await this.inbox.receive(tenantId, 'website_chat', { threadKey: thread.external_id, text: String(body?.text ?? '') }, { widgetId: widget.id });
    return { messages: await this.messagesOf(tenantId, c.id) };
  }

  /** Messages after the last one the widget has (by its id; the widget asks every few seconds). Agents are shown by first name only. */
  async messages(key: string, token: unknown, after: unknown, ip: string) {
    const { tenantId, widget } = await this.widget(key);
    rateLimit(`chat-read:${ip}:${key}`, 120);
    const c = await this.thread(tenantId, widget.id, token);
    const since = typeof after === 'string' && /^[0-9a-f-]{36}$/i.test(after) ? after : null;
    return { status: c.status, messages: await this.messagesOf(tenantId, c.id, since) };
  }

  private async messagesOf(tenantId: string, conversationId: string, afterId: string | null = null) {
    // By (time, id) of the last message seen, so two messages in the same millisecond are never skipped or shown twice.
    const r = await this.db.query(
      `SELECT m.id, m.direction, m.body, m.created_at, CASE WHEN m.direction = 'out' THEN split_part(COALESCE(u.full_name, 'Team'), ' ', 1) END AS agent
         FROM conversation_messages m LEFT JOIN tenant_members() u ON u.id = m.author_id
        WHERE m.conversation_id = $1
          AND ($2::uuid IS NULL OR (m.created_at, m.id) > (SELECT p.created_at, p.id FROM conversation_messages p WHERE p.id = $2::uuid AND p.conversation_id = $1))
        ORDER BY m.created_at, m.id LIMIT 200`, [conversationId, afterId], sys(tenantId));
    return r.rows;
  }
}
