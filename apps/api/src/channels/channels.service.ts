import { randomBytes } from 'node:crypto';
import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { requireRight } from '../common/access.js';
import { CHANNEL_KINDS, CHANNEL_LABEL, ChannelAdapters, type ChannelKind } from './adapters.js';

type Ctx = { tenantId: string; userId: string };
const ACCENTS = ['blue', 'green', 'purple', 'orange', 'ink'];
const MAX_WIDGETS = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanKind(v: unknown): ChannelKind {
  if (typeof v !== 'string' || !(CHANNEL_KINDS as readonly string[]).includes(v)) throw new NotFoundException('Unknown channel');
  return v as ChannelKind;
}
function text(v: unknown, what: string, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new BadRequestException(`${what} is required`);
  if (s.length > max) throw new BadRequestException(`${what} can be at most ${max} characters`);
  return s;
}

/**
 * Settings → Channels (phase 9). Each channel is switched on with a provider. No real provider is chosen yet, so each offers only
 * "Test (no real sending)", which records what would go out; the website chat is our own and needs none. No credentials are asked
 * for or stored until a real provider exists. Everyone may read the settings (the inbox shows which channels can reply); the "CRM
 * settings" right changes them.
 */
@Injectable()
export class ChannelsService {
  constructor(private db: DatabaseService, private adapters: ChannelAdapters) {}

  async list(ctx: Ctx) {
    const rows = (await this.db.query(`SELECT kind, enabled, provider, updated_at FROM channel_settings`, [], ctx)).rows;
    const outbox = (await this.db.query(`SELECT channel, count(*)::int AS n FROM channel_outbox GROUP BY channel`, [], ctx)).rows;
    return {
      channels: CHANNEL_KINDS.map((kind) => {
        const r = rows.find((x) => x.kind === kind);
        return {
          kind, label: CHANNEL_LABEL[kind], enabled: r?.enabled === true, provider: r?.provider ?? null,
          providers: this.adapters.providers(kind), sent_by_test: outbox.find((o) => o.channel === kind)?.n ?? 0,
        };
      }),
      simulate: process.env.NODE_ENV !== 'production',
    };
  }

  async update(ctx: Ctx, kindRaw: string, body: { enabled?: unknown; provider?: unknown }) {
    await requireRight(this.db, ctx, 'crm_settings', 'change channels');
    const kind = cleanKind(kindRaw);
    if (body?.enabled !== undefined && typeof body.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    let provider: string | null | undefined;
    if (body?.provider !== undefined) {
      provider = body.provider === null || body.provider === '' ? null : String(body.provider);
      if (provider && !this.adapters.providers(kind).some((p) => p.id === provider)) throw new BadRequestException('That provider is not available yet');
    }
    const cur = (await this.db.query(`SELECT enabled, provider FROM channel_settings WHERE kind = $1`, [kind], ctx)).rows[0];
    const enabled = body?.enabled ?? cur?.enabled ?? false;
    const next = provider !== undefined ? provider : (cur?.provider ?? (kind === 'website_chat' ? 'own' : null));
    if (enabled && !next) throw new BadRequestException(`Choose a provider for ${CHANNEL_LABEL[kind]} first`);
    await this.db.query(
      `INSERT INTO channel_settings (tenant_id, kind, enabled, provider, updated_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, kind) DO UPDATE SET enabled = EXCLUDED.enabled, provider = EXCLUDED.provider, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [ctx.tenantId, kind, enabled, next, ctx.userId], ctx
    );
    return this.list(ctx);
  }

  /** What the test providers recorded, newest first: the proof that nothing real was sent. */
  async outbox(ctx: Ctx, kindRaw?: string) {
    // The outbox holds message text for every conversation, so it is not filtered by record visibility: settings right only.
    await requireRight(this.db, ctx, 'crm_settings', 'see what the test provider recorded');
    const kind = kindRaw ? cleanKind(kindRaw) : null;
    const r = await this.db.query(
      `SELECT id, channel, to_address, body, payload, created_at FROM channel_outbox WHERE ($1::text IS NULL OR channel = $1) ORDER BY created_at DESC LIMIT 50`, [kind], ctx);
    return { messages: r.rows };
  }

  // ---- Website chat widgets (CRM-14) ----

  async widgets(ctx: Ctx) {
    const r = await this.db.query(
      `SELECT w.id, w.key, w.name, w.title, w.greeting, w.accent, w.ask_contact, w.is_active, w.created_at,
              (SELECT count(*) FROM conversations c WHERE c.widget_id = w.id)::int AS conversations
         FROM chat_widgets w ORDER BY w.created_at`, [], { ...ctx, system: true });
    return { widgets: r.rows, max: MAX_WIDGETS };
  }

  private clean(body: Record<string, unknown>, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || body.name !== undefined) out.name = text(body.name, 'Name', 100);
    if (body.title !== undefined) out.title = text(body.title, 'Title', 60);
    if (body.greeting !== undefined) out.greeting = text(body.greeting, 'Greeting', 300);
    if (body.accent !== undefined) {
      if (!ACCENTS.includes(String(body.accent))) throw new BadRequestException('Choose one of the colours');
      out.accent = body.accent;
    }
    for (const k of ['ask_contact', 'is_active']) {
      if (body[k] !== undefined) {
        if (typeof body[k] !== 'boolean') throw new BadRequestException(`${k} must be true or false`);
        out[k] = body[k];
      }
    }
    return out;
  }

  async createWidget(ctx: Ctx, body: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'crm_settings', 'change the website chat');
    const data = this.clean(body ?? {}, false);
    await this.db.transaction(async (client) => {
      const n = (await client.query(`SELECT count(*)::int AS n FROM chat_widgets`)).rows[0].n as number;
      if (n >= MAX_WIDGETS) throw new HttpException({ statusCode: 402, message: `A company can have up to ${MAX_WIDGETS} chat widgets`, limit: true }, HttpStatus.PAYMENT_REQUIRED);
      const cols = ['tenant_id', 'key', ...Object.keys(data)];
      const vals = [ctx.tenantId, randomBytes(18).toString('base64url'), ...Object.values(data)];
      await client.query(`INSERT INTO chat_widgets (${cols.join(', ')}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
      // The first widget also switches the website chat on, as our own (it needs no provider).
      await client.query(
        `INSERT INTO channel_settings (tenant_id, kind, enabled, provider, updated_by) VALUES ($1, 'website_chat', true, 'own', $2) ON CONFLICT (tenant_id, kind) DO NOTHING`,
        [ctx.tenantId, ctx.userId]);
    }, ctx);
    return this.widgets(ctx);
  }

  async updateWidget(ctx: Ctx, id: string, body: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'crm_settings', 'change the website chat');
    if (!UUID.test(id)) throw new NotFoundException('Widget not found');
    const data = this.clean(body ?? {}, true);
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('Nothing to change');
    const r = await this.db.query(`UPDATE chat_widgets SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 RETURNING id`, [id, ...Object.values(data)], ctx);
    if (!r.rows.length) throw new NotFoundException('Widget not found');
    return this.widgets(ctx);
  }

  /** Removing a widget stops its embed code working; its conversations stay in the inbox. */
  async removeWidget(ctx: Ctx, id: string) {
    await requireRight(this.db, ctx, 'crm_settings', 'change the website chat');
    if (!UUID.test(id)) throw new NotFoundException('Widget not found');
    const r = await this.db.query(`DELETE FROM chat_widgets WHERE id = $1 RETURNING id`, [id], ctx);
    if (!r.rows.length) throw new NotFoundException('Widget not found');
    return this.widgets(ctx);
  }
}
