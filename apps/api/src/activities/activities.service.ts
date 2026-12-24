import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { NotificationsService } from '../collab/notifications.service.js';
import { lockInScope } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId: string };

export const PARENTS = {
  lead: { col: 'lead_id', table: 'leads' },
  deal: { col: 'deal_id', table: 'deals' },
  contact: { col: 'contact_id', table: 'contacts' },
  company: { col: 'company_id', table: 'companies' },
  invoice: { col: 'invoice_id', table: 'invoices' },
  // An item of a company's own record type (CRM-47).
  item: { col: 'item_id', table: 'crm_items' },
} as const;
export type ParentType = keyof typeof PARENTS;
export const KINDS = ['call', 'meeting', 'todo', 'email'] as const;
export const COLORS = ['none', 'red', 'orange', 'green', 'blue'] as const;
/** A record holds at most this many open activities, so a list and a timeline stay usable. */
export const MAX_OPEN = 200;
const MAX_REMINDERS = 5;
const MAX_REMINDER_MINUTES = 30 * 24 * 60;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const KIND_NAME: Record<string, string> = { call: 'call', meeting: 'meeting', todo: 'to-do', email: 'email' };

/** A date as people in India read it: 21 Dec 2026, 10:00 (IST). */
export function istText(d: Date | string): string {
  const parts = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(d));
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return `${p('day')} ${p('month')} ${p('year')}, ${p('hour')}:${p('minute')}`;
}

function link(type: ParentType, id: string): string {
  return type === 'lead' ? `/leads?open=${id}` : type === 'deal' ? `/deals/${id}` : type === 'contact' ? `/contacts?open=${id}` : type === 'company' ? `/contacts?company=${id}` : type === 'item' ? `/records/item/${id}` : '/invoices';
}

function text(v: unknown, name: string, max: number): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new BadRequestException(`${name} must be text`);
  const t = v.trim();
  if (t.length > max) throw new BadRequestException(`${name} can be at most ${max} characters`);
  return t || null;
}

function ids(v: unknown, name: string, max: number): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !UUID.test(x))) throw new BadRequestException(`${name} must be a list of people`);
  const out = [...new Set(v as string[])];
  if (out.length > max) throw new BadRequestException(`${name} can have at most ${max} entries`);
  return out;
}

/** Reminders as minutes before the deadline: 0 is "at the time". */
function reminders(v: unknown): number[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => !Number.isInteger(x) || x < 0 || x > MAX_REMINDER_MINUTES)) {
    throw new BadRequestException('Reminders are whole minutes before the deadline, up to 30 days');
  }
  const out = [...new Set(v as number[])].sort((a, b) => a - b);
  if (out.length > MAX_REMINDERS) throw new BadRequestException(`An activity can have at most ${MAX_REMINDERS} reminders`);
  return out;
}

function when(v: unknown, name = 'Deadline'): Date | null {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new BadRequestException(`${name} must be a date and time like 2026-12-31T10:00:00+05:30`);
  return d;
}

function url(v: unknown): string | null {
  const t = text(v, 'Video link', 500);
  if (t && !/^https?:\/\/[^\s]+$/i.test(t)) throw new BadRequestException('The video link must start with http:// or https://');
  return t;
}

/**
 * Activities on CRM records (CRM-31): calls, meetings, to-dos and logged emails with a deadline and reminders, and the
 * "incoming" items the system leaves (an enquiry, a payment). Who may see one follows its record, through the record's own
 * row-level security; who may change one is whoever may edit the record. Reminders are swept by the database every 30 s.
 */
@Injectable()
export class ActivitiesService {
  constructor(
    private db: DatabaseService,
    private notifications: NotificationsService
  ) {}

  private parent(type: unknown): (typeof PARENTS)[ParentType] & { type: ParentType } {
    if (typeof type !== 'string' || !(type in PARENTS)) throw new BadRequestException(`type must be one of: ${Object.keys(PARENTS).join(', ')}`);
    return { ...PARENTS[type as ParentType], type: type as ParentType };
  }

  /**
   * A record that cannot be locked for editing is one of two things: out of the person's reach (it does not exist, as far
   * as they can tell) or in reach but not theirs to change (a role that reads everything and edits only its own). The second
   * deserves a reason.
   */
  private async refuse(client: PoolClient, table: string, recordId: string, what: string): Promise<never> {
    if ((await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [recordId])).rows.length) {
      throw new ForbiddenException('You can see this record but not change it, so you cannot add to or change its activities.');
    }
    throw new NotFoundException(what);
  }

  private async activeMembers(client: PoolClient, userIds: string[], what: string) {
    if (!userIds.length) return;
    const r = await client.query(`SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[]) AND status = 'active'`, [userIds]);
    if (r.rows.length !== userIds.length) throw new BadRequestException(`${what} must be active people in your company`);
  }

  /** Writes a line on the record's own timeline. */
  async history(client: PoolClient, ctx: Ctx, type: ParentType, id: string, body: string) {
    if (type !== 'lead' && type !== 'deal') {
      await client.query(`INSERT INTO crm_history (tenant_id, ${PARENTS[type].col}, kind, body, user_id) VALUES ($1, $2, 'activity', $3, $4)`, [ctx.tenantId, id, body.slice(0, 1000), ctx.userId]);
      return;
    }
    const sql =
      type === 'lead'
        ? `INSERT INTO lead_activities (tenant_id, lead_id, activity_type, body, user_id) VALUES ($1, $2, 'activity', $3, $4)`
        : `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, body, user_id) VALUES ($1, $2, 'activity', $3, $4)`;
    await client.query(sql, [ctx.tenantId, id, body.slice(0, 1000), ctx.userId]);
  }

  private async setReminders(client: PoolClient, ctx: Ctx, activityId: string, deadline: Date | null, offsets: number[]) {
    await client.query(`DELETE FROM crm_activity_reminders WHERE activity_id = $1`, [activityId]);
    if (!deadline || !offsets.length) return;
    // A reminder whose time has already passed is not sent late: it is stored as done.
    await client.query(
      `INSERT INTO crm_activity_reminders (tenant_id, activity_id, offset_minutes, remind_at, sent_at)
       SELECT $1, $2, o, $3::timestamptz - o * interval '1 minute', CASE WHEN $3::timestamptz - o * interval '1 minute' <= now() THEN now() END
         FROM unnest($4::int[]) AS o`,
      [ctx.tenantId, activityId, deadline.toISOString(), offsets]
    );
  }

  private readonly SELECT = `SELECT a.id, a.lead_id, a.deal_id, a.contact_id, a.company_id, a.invoice_id, a.item_id, a.kind, a.incoming_kind, a.subject, a.description,
      a.deadline, a.responsible_id, a.created_by, a.completed_at, a.completed_by, a.color, a.add_to_calendar, a.location, a.video_link,
      a.auto_complete, a.customer_ids, a.invitee_ids, a.postponed_count, a.created_at, a.updated_at,
      COALESCE(u.full_name, u.email) AS responsible_name,
      COALESCE((SELECT jsonb_agg(r.offset_minutes ORDER BY r.offset_minutes) FROM crm_activity_reminders r WHERE r.activity_id = a.id), '[]'::jsonb) AS reminders,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'size', f.size_bytes, 'type', f.content_type, 'added_by', f.created_by, 'added_at', f.created_at) ORDER BY f.created_at, f.id)
                  FROM crm_activity_files f WHERE f.activity_id = a.id), '[]'::jsonb) AS files
    FROM crm_activities a LEFT JOIN tenant_members() u ON u.id = a.responsible_id`;

  /** One record's activities: open first (incoming, then soonest deadline), then done, newest first. */
  async list(ctx: Ctx, type: unknown, recordId: unknown) {
    const p = this.parent(type);
    if (typeof recordId !== 'string' || !UUID.test(recordId)) throw new BadRequestException('id must be a record id');
    return this.db.transaction(async (client) => {
      if ((await client.query(`SELECT 1 FROM ${p.table} WHERE id = $1`, [recordId])).rows.length === 0) throw new NotFoundException('Record not found');
      const r = await client.query(
        `${this.SELECT} WHERE a.${p.col} = $1
         ORDER BY (a.completed_at IS NOT NULL), (a.kind <> 'incoming'), a.deadline NULLS FIRST, a.completed_at DESC NULLS LAST, a.created_at DESC, a.id
         LIMIT 300`,
        [recordId]
      );
      return { activities: r.rows };
    }, ctx);
  }

  async create(ctx: Ctx, body: Record<string, any>) {
    const p = this.parent(body?.type);
    const recordId = body?.id;
    if (typeof recordId !== 'string' || !UUID.test(recordId)) throw new BadRequestException('id must be a record id');
    const kind = body.kind;
    if (!(KINDS as readonly string[]).includes(kind)) throw new BadRequestException(`kind must be one of: ${KINDS.join(', ')}`);
    const log = body.log === true;
    // Default subject and deadline, as Bitrix24's: "Contact customer", three days ahead.
    const subject = text(body.subject, 'Subject', 200) ?? 'Contact customer';
    const deadline = when(body.deadline) ?? (log ? new Date() : new Date(Date.now() + 3 * 24 * 3600 * 1000));
    const offsets = log ? [] : reminders(body.reminders);
    const color = body.color ?? 'none';
    if (!(COLORS as readonly string[]).includes(color)) throw new BadRequestException(`color must be one of: ${COLORS.join(', ')}`);
    const customers = ids(body.customer_ids, 'Customers', 20);
    const invitees = ids(body.invitee_ids, 'Colleagues', 20);
    const responsible = body.responsible_id ?? ctx.userId;
    if (typeof responsible !== 'string' || !UUID.test(responsible)) throw new BadRequestException('responsible_id must be a person');

    return this.db.transaction(async (client) => {
      // Adding to a record is changing it: the person must be able to edit it, and not just see it.
      if ((await lockInScope(client, p.table, [recordId])).length === 0) await this.refuse(client, p.table, recordId, 'Record not found');
      const open = await client.query(`SELECT count(*)::int AS n FROM crm_activities WHERE ${p.col} = $1 AND completed_at IS NULL`, [recordId]);
      if (!log && open.rows[0].n >= MAX_OPEN) {
        throw new HttpException({ statusCode: 402, limit: true, message: `A record can have at most ${MAX_OPEN} open activities. Complete or delete some to add more.` }, HttpStatus.PAYMENT_REQUIRED);
      }
      await this.activeMembers(client, [responsible], 'The responsible person');
      await this.activeMembers(client, invitees, 'Colleagues');
      if (customers.length && (await client.query(`SELECT id FROM contacts WHERE id = ANY($1::uuid[])`, [customers])).rows.length !== customers.length) {
        throw new BadRequestException('One of the customers does not exist');
      }
      const r = await client.query(
        `INSERT INTO crm_activities (tenant_id, ${p.col}, kind, subject, description, deadline, responsible_id, created_by, completed_at, completed_by,
                                     color, add_to_calendar, location, video_link, auto_complete, customer_ids, invitee_ids)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id`,
        [
          ctx.tenantId, recordId, kind, subject, text(body.description, 'Description', 5000), deadline.toISOString(), responsible, ctx.userId,
          log ? new Date().toISOString() : null, log ? ctx.userId : null, color, body.add_to_calendar === true, text(body.location, 'Address', 300), url(body.video_link),
          !log && body.auto_complete === true, customers, invitees,
        ]
      );
      const id = r.rows[0].id as string;
      await this.setReminders(client, ctx, id, deadline, offsets);
      await this.history(client, ctx, p.type, recordId, log ? `Logged a ${KIND_NAME[kind]}: ${subject}` : `Scheduled a ${KIND_NAME[kind]}: ${subject} (due ${istText(deadline)})`);
      if (!log) {
        await this.notifications.notify(ctx, [responsible], { type: 'activity_assigned', title: `Activity given to you: ${subject}`, link: link(p.type, recordId) }, client);
        await this.notifications.notify(ctx, invitees, { type: 'activity_invited', title: `You are invited: ${subject} (${istText(deadline)})`, link: link(p.type, recordId) }, client);
      }
      return (await client.query(`${this.SELECT} WHERE a.id = $1`, [id])).rows[0];
    }, ctx);
  }

  /** The activity, its record's type, and a lock on both, under the person's own edit scope: only who may change the record gets this far. */
  async open(client: PoolClient, activityId: unknown) {
    if (typeof activityId !== 'string' || !UUID.test(activityId)) throw new NotFoundException('Activity not found');
    const r = await client.query(`SELECT * FROM crm_activities WHERE id = $1 FOR UPDATE`, [activityId]);
    const a = r.rows[0];
    if (!a) throw new NotFoundException('Activity not found');
    const type = (Object.keys(PARENTS) as ParentType[]).find((t) => a[PARENTS[t].col]) as ParentType;
    const recordId = a[PARENTS[type].col] as string;
    if ((await lockInScope(client, PARENTS[type].table, [recordId])).length === 0) await this.refuse(client, PARENTS[type].table, recordId, 'Activity not found');
    return { a, type, recordId };
  }

  async update(ctx: Ctx, activityId: string, body: Record<string, any>) {
    return this.db.transaction(async (client) => {
      const { a, type, recordId } = await this.open(client, activityId);
      if (a.kind === 'incoming') throw new BadRequestException('An incoming item can be completed or deleted, not edited');
      const sets: string[] = [];
      const vals: unknown[] = [];
      const set = (col: string, v: unknown) => sets.push(`${col} = $${vals.push(v)}`);
      if (body.subject !== undefined) set('subject', text(body.subject, 'Subject', 200) ?? 'Contact customer');
      if (body.description !== undefined) set('description', text(body.description, 'Description', 5000));
      if (body.color !== undefined) {
        if (!(COLORS as readonly string[]).includes(body.color)) throw new BadRequestException(`color must be one of: ${COLORS.join(', ')}`);
        set('color', body.color);
      }
      if (body.add_to_calendar !== undefined) set('add_to_calendar', body.add_to_calendar === true);
      if (body.location !== undefined) set('location', text(body.location, 'Address', 300));
      if (body.video_link !== undefined) set('video_link', url(body.video_link));
      if (body.auto_complete !== undefined) set('auto_complete', body.auto_complete === true);
      if (body.kind !== undefined) {
        if (!(KINDS as readonly string[]).includes(body.kind)) throw new BadRequestException(`kind must be one of: ${KINDS.join(', ')}`);
        set('kind', body.kind);
      }
      if (body.customer_ids !== undefined) {
        const customers = ids(body.customer_ids, 'Customers', 20);
        if (customers.length && (await client.query(`SELECT id FROM contacts WHERE id = ANY($1::uuid[])`, [customers])).rows.length !== customers.length) throw new BadRequestException('One of the customers does not exist');
        set('customer_ids', customers);
      }
      let newInvitees: string[] = [];
      if (body.invitee_ids !== undefined) {
        const invitees = ids(body.invitee_ids, 'Colleagues', 20);
        await this.activeMembers(client, invitees, 'Colleagues');
        newInvitees = invitees.filter((u) => !(a.invitee_ids as string[]).includes(u));
        set('invitee_ids', invitees);
      }
      let newResponsible: string | null = null;
      if (body.responsible_id !== undefined) {
        if (typeof body.responsible_id !== 'string' || !UUID.test(body.responsible_id)) throw new BadRequestException('responsible_id must be a person');
        await this.activeMembers(client, [body.responsible_id], 'The responsible person');
        if (body.responsible_id !== a.responsible_id) newResponsible = body.responsible_id;
        set('responsible_id', body.responsible_id);
      }
      let deadline: Date | null = a.deadline ? new Date(a.deadline) : null;
      const deadlineGiven = body.deadline !== undefined;
      if (deadlineGiven) {
        deadline = when(body.deadline);
        if (!deadline) throw new BadRequestException('A deadline is required');
        set('deadline', deadline.toISOString());
      }
      if (!sets.length && body.reminders === undefined) throw new BadRequestException('Nothing to change');
      if (sets.length) {
        sets.push('updated_at = now()');
        vals.push(activityId);
        await client.query(`UPDATE crm_activities SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
      }
      // Reminders follow the deadline; a finished activity keeps none pending.
      if ((body.reminders !== undefined || deadlineGiven) && !a.completed_at) {
        const offsets = body.reminders !== undefined ? reminders(body.reminders) : (await client.query(`SELECT offset_minutes FROM crm_activity_reminders WHERE activity_id = $1`, [activityId])).rows.map((x) => x.offset_minutes as number);
        await this.setReminders(client, ctx, activityId, deadline, offsets);
      }
      await this.history(client, ctx, type, recordId, `Changed the ${KIND_NAME[body.kind ?? a.kind]}: ${body.subject ?? a.subject}`);
      if (newResponsible) await this.notifications.notify(ctx, [newResponsible], { type: 'activity_assigned', title: `Activity given to you: ${body.subject ?? a.subject}`, link: link(type, recordId) }, client);
      await this.notifications.notify(ctx, newInvitees, { type: 'activity_invited', title: `You are invited: ${body.subject ?? a.subject}`, link: link(type, recordId) }, client);
      return (await client.query(`${this.SELECT} WHERE a.id = $1`, [activityId])).rows[0];
    }, ctx);
  }

  async complete(ctx: Ctx, activityId: string) {
    return this.db.transaction(async (client) => {
      const { a, type, recordId } = await this.open(client, activityId);
      if (a.completed_at) return (await client.query(`${this.SELECT} WHERE a.id = $1`, [activityId])).rows[0];
      await client.query(`UPDATE crm_activities SET completed_at = now(), completed_by = $2, updated_at = now() WHERE id = $1`, [activityId, ctx.userId]);
      await this.history(client, ctx, type, recordId, `Completed: ${a.subject}`);
      return (await client.query(`${this.SELECT} WHERE a.id = $1`, [activityId])).rows[0];
    }, ctx);
  }

  /** Postpone to a date, or by some minutes from the later of now and the current deadline. Relative reminders move with it. */
  async postpone(ctx: Ctx, activityId: string, body: { deadline?: unknown; minutes?: unknown }) {
    return this.db.transaction(async (client) => {
      const { a, type, recordId } = await this.open(client, activityId);
      if (a.kind === 'incoming') throw new BadRequestException('An incoming item has no deadline to postpone');
      if (a.completed_at) throw new BadRequestException('This activity is already done');
      let next = when(body?.deadline);
      if (!next) {
        const m = body?.minutes;
        if (!Number.isInteger(m) || (m as number) < 1 || (m as number) > 366 * 24 * 60) throw new BadRequestException('Give a new deadline, or a number of minutes to postpone by');
        next = new Date(Math.max(Date.now(), new Date(a.deadline).getTime()) + (m as number) * 60_000);
      }
      const offsets = (await client.query(`SELECT offset_minutes FROM crm_activity_reminders WHERE activity_id = $1`, [activityId])).rows.map((x) => x.offset_minutes as number);
      const later = next.getTime() > new Date(a.deadline).getTime();
      await client.query(`UPDATE crm_activities SET deadline = $2, postponed_count = postponed_count + $3, updated_at = now() WHERE id = $1`, [activityId, next.toISOString(), later ? 1 : 0]);
      await this.setReminders(client, ctx, activityId, next, offsets);
      await this.history(client, ctx, type, recordId, `${later ? 'Postponed' : 'Rescheduled'} "${a.subject}" to ${istText(next)}`);
      return (await client.query(`${this.SELECT} WHERE a.id = $1`, [activityId])).rows[0];
    }, ctx);
  }

  /**
   * Dragging a card in the Activities view (CRM-33): the record's earliest open to-do moves to the chosen column, keeping its time of
   * day in India time. The columns are today; this week (tomorrow, while it is still this week); next week (Monday); later (the Monday
   * after). Not into the past, and not into "none". A record with no dated to-do gets a "Contact customer" to-do on that day, for its
   * owner (our rule: Bitrix24's notes do not say). The change goes through postpone or create, so reminders, the timeline and the right to
   * edit the record all apply as they do anywhere else.
   */
  async moveToBucket(ctx: Ctx, body: { type?: unknown; id?: unknown; bucket?: unknown }) {
    const p = this.parent(body?.type);
    if (p.type !== 'lead' && p.type !== 'deal') throw new BadRequestException('Only leads and deals have an Activities view');
    const recordId = body?.id;
    if (typeof recordId !== 'string' || !UUID.test(recordId)) throw new BadRequestException('id must be a record id');
    const bucket = body?.bucket;
    if (bucket === 'overdue') throw new BadRequestException('A to-do cannot be moved into the past. Choose a later column.');
    if (bucket === 'none') throw new BadRequestException('To take a record out of the plan, finish or delete its to-do.');
    if (typeof bucket !== 'string' || !['today', 'this_week', 'next_week', 'later'].includes(bucket)) throw new BadRequestException('bucket must be today, this_week, next_week or later');

    const plan = await this.db.transaction(async (client) => {
      if ((await lockInScope(client, p.table, [recordId])).length === 0) await this.refuse(client, p.table, recordId, 'Record not found');
      const act = (await client.query(`SELECT id, deadline FROM crm_activities WHERE ${p.col} = $1 AND completed_at IS NULL AND kind <> 'incoming' AND deadline IS NOT NULL ORDER BY deadline, created_at LIMIT 1`, [recordId])).rows[0];
      const task = (await client.query(`SELECT number, deadline FROM tasks WHERE related_type = $2 AND related_id = $1 AND status <> 'done' AND deadline IS NOT NULL ORDER BY deadline LIMIT 1`, [recordId, p.type])).rows[0];
      if (task && (!act || new Date(task.deadline) < new Date(act.deadline))) {
        throw new ConflictException(`Its next to-do is task #${task.number}, so change its date on the task.`);
      }
      // The day for the column and the time of day to keep, worked out by the database in India time so it cannot disagree with the view.
      const t = (
        await client.query(
          `WITH c AS (
             SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AS today,
                    date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata') + interval '7 days' AS next_monday,
                    COALESCE(($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::time, time '10:00') AS tod
           ), d AS (
             SELECT c.*, CASE $1 WHEN 'today' THEN c.today WHEN 'this_week' THEN c.today + interval '1 day'
                                  WHEN 'next_week' THEN c.next_monday ELSE c.next_monday + interval '7 days' END AS day FROM c
           )
           SELECT (d.day + d.tod) AT TIME ZONE 'Asia/Kolkata' AS target,
                  (d.day >= d.next_monday AND $1 = 'this_week') AS no_days_left,
                  GREATEST(date_trunc('hour', now()) + interval '1 hour', now() + interval '15 minutes') AS soonest,
                  ((d.today + interval '1 day') AT TIME ZONE 'Asia/Kolkata') - interval '1 minute' AS end_of_today
             FROM d`,
          [bucket, act?.deadline ?? null]
        )
      ).rows[0];
      if (t.no_days_left) throw new BadRequestException('There are no days left this week. Choose next week.');
      let target = new Date(t.target);
      // Today at a time that has gone: the next hour, but still today.
      if (bucket === 'today' && target.getTime() <= Date.now()) target = new Date(Math.min(new Date(t.soonest).getTime(), new Date(t.end_of_today).getTime()));
      let responsible = ctx.userId;
      if (!act) {
        const owner = (await client.query(`SELECT owner_id FROM ${p.table} WHERE id = $1`, [recordId])).rows[0]?.owner_id as string | null;
        if (owner && (await client.query(`SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`, [owner])).rows.length) responsible = owner;
      }
      return { activityId: act?.id as string | undefined, target, responsible };
    }, ctx);

    if (plan.activityId) return { how: 'moved', activity: await this.postpone(ctx, plan.activityId, { deadline: plan.target.toISOString() }) };
    return {
      how: 'created',
      activity: await this.create(ctx, { type: p.type, id: recordId, kind: 'todo', subject: 'Contact customer', deadline: plan.target.toISOString(), responsible_id: plan.responsible }),
    };
  }

  async remove(ctx: Ctx, activityId: string) {
    return this.db.transaction(async (client) => {
      const { a, type, recordId } = await this.open(client, activityId);
      await client.query(`DELETE FROM crm_activities WHERE id = $1`, [activityId]);
      await this.history(client, ctx, type, recordId, `Deleted ${a.kind === 'incoming' ? 'incoming item' : KIND_NAME[a.kind]}: ${a.subject}`);
      return { deleted: true };
    }, ctx);
  }

  /** Sends every reminder that is due, once, in every company. Returns how many people were told. */
  async sweep(): Promise<number> {
    return (await this.db.query(`SELECT crm_send_due_reminders() AS n`)).rows[0].n as number;
  }
}

/** Runs the reminder sweep every 30 seconds (and once at start). Moves to a queue worker with the automation engine. */
@Injectable()
export class ActivityRemindersTimer implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private activities: ActivitiesService) {}

  onModuleInit() {
    const tick = () => {
      if (this.running) return;
      this.running = true;
      this.activities
        .sweep()
        .catch((err) => console.error('Activity reminders failed:', err instanceof Error ? err.message : err))
        .finally(() => {
          this.running = false;
        });
    };
    tick();
    this.timer = setInterval(tick, 30_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
