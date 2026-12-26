import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { hasRight } from '../common/access.js';
import { normalizePhone } from '../common/db-helpers.js';
import { ChannelAdapters, type CallEvent } from './adapters.js';
import { ChannelEvents, type EventRecord } from './channel-events.js';
import { RecordRouter } from './record-router.js';

type Ctx = { tenantId: string; userId: string };
const sys = (tenantId: string) => ({ tenantId, system: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const recordOf = (c: { lead_id: string | null; deal_id: string | null }): EventRecord => (c.lead_id ? { type: 'lead', id: c.lead_id } : c.deal_id ? { type: 'deal', id: c.deal_id } : null);
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * Telephony (CRM-15): the call log, click to call, and calls that come in. Every call is linked to its lead or deal by the caller's
 * number. A missed call is an incoming item (CRM-31) on that record and counts in the Incoming counter (CRM-32); a call that was
 * answered or made is logged as a finished call activity on the record's timeline. A stranger's call makes a lead (or a deal without
 * leads), unless the number is on the exceptions list (CRM-35).
 */
@Injectable()
export class CallsService {
  constructor(private db: DatabaseService, private adapters: ChannelAdapters, private router: RecordRouter, private events: ChannelEvents) {}

  private async provider(tenantId: string) {
    const r = (await this.db.query(`SELECT enabled, provider FROM channel_settings WHERE kind = 'telephony'`, [], sys(tenantId))).rows[0];
    return r?.enabled ? (r.provider as string | null) : null;
  }

  /** A finished call on the record's timeline (a "call" activity, already done). */
  private async logCall(tenantId: string, rec: { lead_id: string | null; deal_id: string | null }, responsible: string | null, subject: string, description: string | null) {
    if ((!rec.lead_id && !rec.deal_id) || !responsible) return null;
    const col = rec.lead_id ? 'lead_id' : 'deal_id';
    return (await this.db.query(
      `INSERT INTO crm_activities (tenant_id, ${col}, kind, subject, description, deadline, responsible_id, completed_at, completed_by)
       VALUES ($1, $2, 'call', $3, $4, now(), $5, now(), $5) RETURNING id`,
      [tenantId, rec.lead_id ?? rec.deal_id, subject.slice(0, 200), description, responsible], sys(tenantId))).rows[0].id as string;
  }

  /** A call the provider reports (an inbound call answered or missed). A retry of the same call is stored once. */
  async receive(tenantId: string, e: CallEvent) {
    if (e.direction !== 'inbound' || (e.status !== 'answered' && e.status !== 'missed')) throw new BadRequestException('Only inbound calls arrive this way');
    const from = normalizePhone(e.from) ?? String(e.from ?? '').trim().slice(0, 30);
    if (!from) throw new BadRequestException('The caller’s number is missing');
    const to = String(e.to ?? '').trim().slice(0, 30) || 'office';
    const duration = Math.max(0, Math.min(86400, Math.round(Number(e.durationSeconds ?? 0)) || 0));
    if (e.recordingUrl && !e.recordingUrl.startsWith('https://')) throw new BadRequestException('A recording address must start with https://');
    const provider = (await this.provider(tenantId)) ?? 'test';
    if (e.externalId) {
      const dup = (await this.db.query(`SELECT id FROM calls WHERE provider = $1 AND external_id = $2`, [provider, e.externalId], sys(tenantId))).rows[0];
      if (dup) return { callId: dup.id as string, duplicate: true };
    }
    const routed = await this.router.route(tenantId, { phone: from }, { source: 'Phone call', blockable: true, fallbackName: `Caller ${from}` });
    const client = routed.outcome === 'known_client';
    const responsible = routed.lead_id || routed.deal_id || client ? await this.router.responsible(tenantId, routed.owner_id) : null;
    const call = (await this.db.query(
      `INSERT INTO calls (tenant_id, direction, status, from_number, to_number, user_id, duration_seconds, recording_url, lead_id, deal_id, contact_id, blocked, provider, external_id, started_at)
       VALUES ($1, 'inbound', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
      [tenantId, e.status, from, to, e.status === 'answered' ? responsible : null, e.status === 'answered' ? duration : 0, e.recordingUrl ?? null,
       routed.lead_id, routed.deal_id, routed.contact_id, routed.outcome === 'blocked', provider, e.externalId ?? null, e.startedAt ?? new Date()], sys(tenantId))).rows[0];
    const record = recordOf(call);
    let activityId: string | null = null;
    if (e.status === 'missed') activityId = await this.router.incomingItem(tenantId, { ...routed }, 'missed_call', `Missed call from ${from}`, null);
    else activityId = await this.logCall(tenantId, routed, responsible, `Incoming call from ${from}`, `Answered · ${mmss(duration)}${e.recordingUrl ? `\nRecording: ${e.recordingUrl}` : ''}`);
    if (client) {
      const missed = e.status === 'missed';
      await this.router.logOnClient(tenantId, routed, 'call', missed ? `Missed call from ${from}` : `Incoming call from ${from} · ${mmss(duration)}`);
      if (missed) await this.router.tell(tenantId, responsible, `Missed call from ${from}`, routed);
    }
    if (activityId) await this.db.query(`UPDATE calls SET activity_id = $2 WHERE id = $1`, [call.id, activityId], sys(tenantId));
    await this.events.onInboundCall({ tenantId, callId: call.id, from, to, status: e.status, durationSeconds: call.duration_seconds, record });
    if (e.status === 'missed') await this.events.onMissedCall({ tenantId, callId: call.id, from, to, record });
    return { callId: call.id as string, outcome: routed.outcome, record };
  }

  /** Click to call from a lead or deal the person can see: the provider rings them, then the customer. */
  async place(ctx: Ctx, body: { type?: unknown; id?: unknown; phone?: unknown }) {
    const type = body?.type === 'lead' ? 'lead' : body?.type === 'deal' ? 'deal' : null;
    if (!type || typeof body.id !== 'string' || !UUID.test(body.id)) throw new BadRequestException('Choose a lead or a deal to call');
    const rec = type === 'lead'
      ? (await this.db.query(`SELECT l.id, l.phone, l.contact_id FROM leads l WHERE l.id = $1`, [body.id], ctx)).rows[0]
      : (await this.db.query(`SELECT d.id, COALESCE(c.phone, c.phone_normalized) AS phone, d.contact_id FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id WHERE d.id = $1`, [body.id], ctx)).rows[0];
    if (!rec) throw new NotFoundException(`${type === 'lead' ? 'Lead' : 'Deal'} not found`);
    const to = normalizePhone(typeof body.phone === 'string' && body.phone ? body.phone : rec.phone);
    if (!to) throw new BadRequestException('There is no valid phone number to call');
    const provider = await this.provider(ctx.tenantId);
    const adapter = this.adapters.phone(provider);
    if (!adapter) throw new BadRequestException('Phone calls are not set up. An admin can switch them on in Settings → Channels.');
    const placed = await adapter.placeCall(ctx.tenantId, { userId: ctx.userId, to });
    const link = { lead_id: type === 'lead' ? rec.id : null, deal_id: type === 'deal' ? rec.id : null };
    const call = (await this.db.query(
      `INSERT INTO calls (tenant_id, direction, status, from_number, to_number, user_id, lead_id, deal_id, contact_id, provider, external_id)
       VALUES ($1, 'outbound', 'dialled', 'office', $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [ctx.tenantId, to, ctx.userId, link.lead_id, link.deal_id, rec.contact_id ?? null, adapter.provider, placed.externalId], sys(ctx.tenantId))).rows[0];
    const activityId = await this.logCall(ctx.tenantId, link, ctx.userId, `Outgoing call to ${to}`, null);
    if (activityId) await this.db.query(`UPDATE calls SET activity_id = $2 WHERE id = $1`, [call.id, activityId], sys(ctx.tenantId));
    await this.events.onOutboundCall({ tenantId: ctx.tenantId, callId: call.id, to, userId: ctx.userId, record: recordOf(call) });
    return { call };
  }

  /** The call log: one record's calls, or every call the person can see (newest first). */
  async list(ctx: Ctx, q: { type?: string; id?: string; take?: string }) {
    const take = Math.min(Math.max(parseInt(String(q.take ?? '50'), 10) || 50, 1), 200);
    let where = 'true';
    const params: unknown[] = [];
    if (q.type) {
      if ((q.type !== 'lead' && q.type !== 'deal') || !q.id || !UUID.test(q.id)) throw new NotFoundException('Not found');
      where = `${q.type}_id = $1`;
      params.push(q.id);
    }
    const r = await this.db.query(
      `SELECT id, direction, status, from_number, to_number, user_id, duration_seconds, recording_url, lead_id, deal_id, blocked, started_at
         FROM calls WHERE ${where} ORDER BY started_at DESC, id LIMIT ${take}`, params, ctx);
    const ready = !!(await this.provider(ctx.tenantId));
    return { calls: r.rows, can_call: ready };
  }

  /** Development only: a call "arrives" through the test provider. Needs the "CRM settings" right. */
  async simulate(ctx: Ctx, body: Record<string, unknown>) {
    if (process.env.NODE_ENV === 'production') throw new NotFoundException('Not found');
    if (!(await hasRight(this.db, ctx, 'crm_settings'))) throw new ForbiddenException('You do not have permission to simulate calls');
    if ((await this.provider(ctx.tenantId)) !== 'test') throw new BadRequestException('Switch phone calls on with the test provider first');
    return this.receive(ctx.tenantId, {
      direction: 'inbound', status: body?.status === 'answered' ? 'answered' : 'missed', from: String(body?.from ?? ''), to: 'office',
      durationSeconds: Number(body?.duration ?? 0), recordingUrl: typeof body?.recording_url === 'string' && body.recording_url ? body.recording_url : null,
    });
  }
}
