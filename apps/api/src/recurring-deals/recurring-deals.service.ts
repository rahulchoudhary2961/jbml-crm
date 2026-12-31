import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { canEditSql, requireCan, requirePipelineAdd, withCompanyWide } from '../common/access.js';
import { LINE_COLUMNS } from '../record-products/record-products.service.js';

type Ctx = { tenantId: string; userId?: string };

export const UNITS = ['days', 'weeks', 'months', 'years'] as const;
const UNIT_WORD: Record<string, [string, string]> = { days: ['day', 'days'], weeks: ['week', 'weeks'], months: ['month', 'months'], years: ['year', 'years'] };

/** A record's product lines as one value, without their ids, to tell whether two of them are the same. */
const linesOf = (table: string, parent: string, order: string) =>
  `(SELECT COALESCE(jsonb_agg(jsonb_build_array(${LINE_COLUMNS.map((c) => `l.${c}`).join(', ')}) ORDER BY ${order}), '[]'::jsonb) FROM ${table} l WHERE ${parent})`;
/** Whether a new run would get the products, amount and currency the deal has today. Null when the deal is gone or out of the person's reach. */
const SAME_AS_DEAL = `(SELECT d.currency = t.currency AND COALESCE(d.value, 0) = COALESCE(t.value, 0) AND d.value_manual = t.value_manual
      AND ${linesOf('record_products', 'l.deal_id = d.id', 'l.position, l.created_at, l.id')} = ${linesOf('deal_recurring_products', 'l.template_id = t.id', 'l.position, l.id')}
    FROM deals d WHERE d.id = t.source_deal_id)`;

/** What a template looks like to the screens: its fields, what every new deal gets, the schedule, and where it stands. */
const SELECT = `SELECT t.id, t.name, t.description, t.pipeline_id, p.name AS pipeline_name, t.stage_id, s.name AS stage_name, t.value, t.currency, t.value_manual,
    (SELECT count(*)::int FROM deal_recurring_products l WHERE l.template_id = t.id) AS products_count,
    (SELECT COALESCE(sum(l.line_total_in_paise + l.tax_in_paise), 0)::bigint FROM deal_recurring_products l WHERE l.template_id = t.id) AS products_total,
    ${SAME_AS_DEAL} AS same_as_deal, t.owner_id,
    t.contact_id, t.company_id, t.source, t.deal_type, t.custom, t.source_deal_id, t.every, t.unit, t.start_date::text AS start_date,
    t.end_kind, t.max_runs, t.end_date::text AS end_date, t.wait_days, t.duration_days, t.status,
    (SELECT COALESCE(json_agg(json_build_object('id', c.id, 'name', crm_person_name(c.first_name, c.last_name, c.salutation)) ORDER BY x.n), '[]')
       FROM unnest(t.extra_contact_ids) WITH ORDINALITY AS x(id, n) JOIN contacts c ON c.id = x.id) AS extra_contacts,
    (SELECT count(*)::int FROM deal_recurring_runs r WHERE r.template_id = t.id AND r.manual) AS made_by_hand, t.last_error, t.created_at, t.updated_at,
    (SELECT count(*)::int FROM deal_recurring_runs r WHERE r.template_id = t.id) AS runs_done,
    (SELECT max(r.run_date)::text FROM deal_recurring_runs r WHERE r.template_id = t.id) AS last_run,
    (SELECT CASE WHEN t.status <> 'active' THEN NULL
                 WHEN t.end_kind = 'after' AND (SELECT count(*) FROM deal_recurring_runs r WHERE r.template_id = t.id AND NOT r.manual) >= t.max_runs THEN NULL
                 WHEN t.end_kind = 'on' AND crm_recurring_date(t.unit, t.every, t.start_date, t.next_index) > t.end_date THEN NULL
                 ELSE crm_recurring_date(t.unit, t.every, t.start_date, t.next_index)::text END) AS next_run
  FROM deal_recurring t JOIN pipelines p ON p.id = t.pipeline_id LEFT JOIN pipeline_stages s ON s.id = t.stage_id`;

function cleanDate(v: unknown, what: string): string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new BadRequestException(`${what} must look like 2026-12-31`);
  return v;
}

/** 2030-03-15 -> 15 Mar 2030. */
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

function describe(every: number, unit: string, once = false) {
  if (once) return 'once';
  const [one, many] = UNIT_WORD[unit];
  return every === 1 ? `every ${one}` : `every ${every} ${many}`;
}

/** Today's date in India. */
export const istToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);

@Injectable()
export class RecurringDealsService {
  constructor(private db: DatabaseService) {}

  private async log(client: PoolClient, ctx: Ctx, dealId: string | null, text: string) {
    if (!dealId) return;
    await client.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, body, user_id) VALUES ($1, $2, 'activity', $3, $4)`, [ctx.tenantId, dealId, text, ctx.userId ?? null]);
  }

  /** Why a change found no schedule: it is out of the person's reach, or they can see it but not change it. */
  private async refuse(client: PoolClient, id: string): Promise<never> {
    if ((await client.query(`SELECT 1 FROM deal_recurring WHERE id = $1 AND deleted_at IS NULL`, [id])).rows.length) {
      throw new ForbiddenException('You can see this recurring deal but your role does not let you change it.');
    }
    throw new NotFoundException('Recurring deal not found');
  }

  /** The deal a schedule copies, locked so that its amount and its product lines cannot change in between; null when the person cannot see it. */
  private async source(client: PoolClient, dealId: string) {
    if (!(await client.query(`SELECT 1 FROM deals WHERE id = $1`, [dealId])).rows.length) return null;
    // Whoever may read the deal may copy it, but a lock asks for the right to change it: take it as the system.
    await withCompanyWide(client, () => client.query(`SELECT 1 FROM deals WHERE id = $1 FOR UPDATE`, [dealId]));
    return (await client.query(
      `SELECT d.id, d.name, d.description, d.pipeline_id, d.stage_id, d.value, d.currency, d.value_manual, d.owner_id, d.contact_id, d.company_id, d.source, d.deal_type, d.custom,
              ${canEditSql('deals', 'd')} AS can_edit FROM deals d WHERE d.id = $1`,
      [dealId]
    )).rows[0] ?? null;
  }

  /** Gives a schedule the product lines its deal has now, in their order. */
  private async takeLines(client: PoolClient, id: string, dealId: string) {
    const cols = LINE_COLUMNS.join(', ');
    await client.query(`DELETE FROM deal_recurring_products WHERE template_id = $1`, [id]);
    await client.query(
      `INSERT INTO deal_recurring_products (tenant_id, template_id, ${cols}, position)
       SELECT tenant_id, $1, ${cols}, row_number() OVER (ORDER BY position, created_at, id) - 1 FROM record_products WHERE deal_id = $2`,
      [id, dealId]
    );
  }

  private schedule(body: Record<string, unknown>, prev?: { every: number; unit: string; start_date: string; end_kind: string; max_runs: number | null; end_date: string | null; wait_days: number; duration_days: number | null }) {
    const every = body.every === undefined ? prev?.every : Number(body.every);
    if (!Number.isInteger(every) || (every as number) < 1 || (every as number) > 365) throw new BadRequestException('Repeat every a whole number from 1 to 365');
    const unit = (body.unit ?? prev?.unit) as string;
    if (!(UNITS as readonly string[]).includes(unit)) throw new BadRequestException('Repeat in days, weeks, months or years');
    const start = cleanDate(body.start_date ?? prev?.start_date, 'The start date');
    const endKind = (body.end_kind ?? prev?.end_kind ?? 'never') as string;
    if (!['never', 'after', 'on'].includes(endKind)) throw new BadRequestException('End must be never, after a number of runs, or on a date');
    let maxRuns: number | null = null;
    let endDate: string | null = null;
    if (endKind === 'after') {
      maxRuns = Number(body.max_runs ?? prev?.max_runs);
      if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > 1000) throw new BadRequestException('The number of runs must be from 1 to 1000');
    }
    if (endKind === 'on') {
      endDate = cleanDate(body.end_date ?? prev?.end_date, 'The end date');
      if (endDate < start) throw new BadRequestException('The end date cannot be before the start date');
    }
    // The deal starts this many days after it is made, so its papers can be got ready; and it is open for this long (CRM-37).
    const wait = Number(body.wait_days ?? prev?.wait_days ?? 0);
    if (!Number.isInteger(wait) || wait < 0 || wait > 365) throw new BadRequestException('Wait a whole number of days, from 0 to 365');
    const rawLong = body.duration_days === undefined ? (prev?.duration_days ?? null) : body.duration_days;
    const duration = rawLong === null || rawLong === '' ? null : Number(rawLong);
    if (duration !== null && (!Number.isInteger(duration) || duration < 1 || duration > 3650)) throw new BadRequestException('The deal can be open for 1 to 3650 days');
    return { every: every as number, unit, start, endKind, maxRuns, endDate, wait, duration };
  }

  /** Gives a schedule the further contacts its deal has now. */
  private async takeContacts(client: PoolClient, id: string, dealId: string) {
    await client.query(`UPDATE deal_recurring SET extra_contact_ids = COALESCE((SELECT array_agg(contact_id ORDER BY position) FROM deal_contacts WHERE deal_id = $2), '{}') WHERE id = $1`, [id, dealId]);
  }

  private async assertVisible(client: PoolClient, table: 'contacts' | 'companies' | 'users', id: unknown, what: string) {
    if (!id) return;
    const sql = table === 'users' ? `SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'` : `SELECT 1 FROM ${table} WHERE id = $1`;
    if (!(await client.query(sql, [id])).rows.length) throw new BadRequestException(table === 'users' ? 'The owner must be an active member of this company' : `That ${what} does not exist`);
  }

  async list(ctx: Ctx) {
    await requireCan(this.db, ctx, 'deal', 'read');
    const r = await this.db.query(`${SELECT} WHERE t.deleted_at IS NULL ORDER BY t.created_at DESC`, [], ctx);
    return { templates: r.rows };
  }

  async get(ctx: Ctx, id: string) {
    await requireCan(this.db, ctx, 'deal', 'read');
    const r = await this.db.query(`${SELECT} WHERE t.id = $1 AND t.deleted_at IS NULL`, [id], ctx);
    if (!r.rows[0]) throw new NotFoundException('Recurring deal not found');
    return r.rows[0];
  }

  /** For a deal page: the schedule this deal is the template of, the schedule that made this deal, and what a repeat started now would carry. */
  async forDeal(ctx: Ctx, dealId: string) {
    const r = await this.db.transaction(async (client) => {
      const own = await client.query(`${SELECT} WHERE t.source_deal_id = $1 AND t.deleted_at IS NULL`, [dealId]);
      const made = await client.query(
        `SELECT t.id, t.name, r.run_date::text AS run_date FROM deal_recurring_runs r JOIN deal_recurring t ON t.id = r.template_id WHERE r.deal_id = $1 LIMIT 1`,
        [dealId]
      );
      const deal = await client.query(`SELECT value, currency, products_count FROM deals WHERE id = $1`, [dealId]);
      return { template: own.rows[0] ?? null, made_by: made.rows[0] ?? null, deal: deal.rows[0] ?? null };
    }, ctx);
    return r;
  }

  /** "Make recurring": copies the deal's current values and product lines into a template and starts the schedule. */
  async create(ctx: Ctx, body: Record<string, unknown>) {
    if (typeof body?.deal_id !== 'string') throw new BadRequestException('deal_id is required');
    await requireCan(this.db, ctx, 'deal', 'add', 'You do not have permission to add deals, so you cannot make one recurring');
    await requireCan(this.db, ctx, 'deal', 'edit', 'You do not have permission to change deals, so you cannot make one recurring');
    const s = this.schedule(body);
    const today = istToday();
    return this.db.transaction(async (client) => {
      const deal = await this.source(client, body.deal_id as string);
      if (!deal) throw new NotFoundException('Deal not found');
      if (!deal.can_edit) throw new ForbiddenException('You can see this deal but your role does not let you change it.');
      if ((await client.query(`SELECT 1 FROM deal_recurring WHERE source_deal_id = $1 AND deleted_at IS NULL`, [deal.id])).rows.length) {
        throw new ConflictException('This deal is already recurring. Change or stop its schedule instead.');
      }
      const r = await client.query(
        `INSERT INTO deal_recurring (tenant_id, source_deal_id, name, description, pipeline_id, stage_id, value, owner_id, contact_id, company_id, source, deal_type, custom,
                                     every, unit, start_date, end_kind, max_runs, end_date, next_index, created_by, currency, value_manual, wait_days, duration_days)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, crm_recurring_index_from($15, $14, $16::date, $20::date), $21, $22, $23, $24, $25) RETURNING id`,
        [ctx.tenantId, deal.id, deal.name, deal.description, deal.pipeline_id, deal.stage_id, deal.value, deal.owner_id ?? ctx.userId ?? null, deal.contact_id, deal.company_id,
         deal.source, deal.deal_type, JSON.stringify(deal.custom ?? {}), s.every, s.unit, s.start, s.endKind, s.maxRuns, s.endDate, today, ctx.userId ?? null, deal.currency, deal.value_manual, s.wait, s.duration]
      );
      await this.takeLines(client, r.rows[0].id, deal.id);
      await this.takeContacts(client, r.rows[0].id, deal.id);
      await this.log(client, ctx, deal.id, `Made the deal recurring: ${describe(s.every, s.unit, s.endKind === 'after' && s.maxRuns === 1)} from ${day(s.start)}`);
      return r.rows[0].id as string;
    }, ctx).then((id) => this.get(ctx, id));
  }

  async update(ctx: Ctx, id: string, body: Record<string, unknown>) {
    await requireCan(this.db, ctx, 'deal', 'edit');
    return this.db.transaction(async (client) => {
      const prev = (await client.query(`SELECT *, start_date::text AS start_date, end_date::text AS end_date FROM deal_recurring WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!prev) return this.refuse(client, id);
      const sets: string[] = [];
      const vals: unknown[] = [id];
      const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
      if (body.name !== undefined) {
        if (typeof body.name !== 'string' || !body.name.trim()) throw new BadRequestException('Deal name is required');
        set('name', body.name.trim().slice(0, 200));
      }
      if (body.description !== undefined) set('description', typeof body.description === 'string' && body.description.trim() ? body.description.trim().slice(0, 5000) : null);
      if (body.value !== undefined) {
        const n = body.value === null || body.value === '' ? null : Number(body.value);
        if (n !== null && (!Number.isInteger(n) || n < 0)) throw new BadRequestException('Deal value must be a whole number of paise, 0 or more');
        if (n === null) {
          // No amount typed: every new deal gets its products' total again, or no amount when there are none.
          const lines = (await client.query(`SELECT count(*)::int AS n, COALESCE(sum(line_total_in_paise + tax_in_paise), 0)::bigint AS total FROM deal_recurring_products WHERE template_id = $1`, [id])).rows[0];
          set('value', lines.n ? Number(lines.total) : null);
          set('value_manual', false);
        } else {
          set('value', n);
          // A new amount is set by hand; the same amount sent back leaves the schedule as it was.
          if (prev.value === null || n !== Number(prev.value)) set('value_manual', true);
        }
      }
      if (body.owner_id !== undefined) { await this.assertVisible(client, 'users', body.owner_id, 'owner'); set('owner_id', body.owner_id || null); }
      if (body.contact_id !== undefined) { await this.assertVisible(client, 'contacts', body.contact_id, 'contact'); set('contact_id', body.contact_id || null); }
      if (body.company_id !== undefined) { await this.assertVisible(client, 'companies', body.company_id, 'company'); set('company_id', body.company_id || null); }
      if (body.source !== undefined) set('source', typeof body.source === 'string' && body.source.trim() ? body.source.trim().slice(0, 200) : null);
      if (body.deal_type !== undefined) set('deal_type', typeof body.deal_type === 'string' && body.deal_type.trim() ? body.deal_type.trim().slice(0, 50) : null);
      if (body.stage_id !== undefined) {
        if (body.stage_id && !(await client.query(`SELECT 1 FROM pipeline_stages WHERE id = $1 AND pipeline_id = $2`, [body.stage_id, prev.pipeline_id])).rows.length) {
          throw new BadRequestException('That stage is not in this pipeline');
        }
        set('stage_id', body.stage_id || null);
      }
      if (body.wait_days !== undefined || body.duration_days !== undefined) {
        const s = this.schedule(body, prev);
        set('wait_days', s.wait); set('duration_days', s.duration);
      }
      const touchesSchedule = ['every', 'unit', 'start_date', 'end_kind', 'max_runs', 'end_date'].some((k) => body[k] !== undefined);
      let rescheduled = false;
      if (touchesSchedule) {
        const s = this.schedule(body, prev);
        set('every', s.every); set('unit', s.unit); set('start_date', s.start); set('end_kind', s.endKind); set('max_runs', s.maxRuns); set('end_date', s.endDate);
        rescheduled = true;
      }
      if (!sets.length) throw new BadRequestException('Nothing to change');
      const upd = await client.query(`UPDATE deal_recurring SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING id`, vals);
      if (!upd.rows.length) throw new ForbiddenException('You can see this recurring deal but your role does not let you change it.');
      if (rescheduled) await this.restart(client, id, false);
      await this.log(client, ctx, prev.source_deal_id, 'Changed the recurring schedule');
    }, ctx).then(() => this.get(ctx, id));
  }

  /**
   * Points the schedule at the next date from today (or the day after the last run). Dates in between are skipped, not made late.
   * An ended schedule starts again only if its end rules still allow another run.
   */
  private async restart(client: PoolClient, id: string, activate: boolean) {
    await client.query(
      `UPDATE deal_recurring t SET next_index = crm_recurring_index_from(t.unit, t.every, t.start_date,
           GREATEST((now() AT TIME ZONE 'Asia/Kolkata')::date, COALESCE((SELECT max(r.run_date) + 1 FROM deal_recurring_runs r WHERE r.template_id = t.id AND NOT r.manual), '0001-01-01'::date))),
         status = CASE WHEN $2 OR t.status = 'ended' THEN 'active' ELSE t.status END, last_error = NULL
       WHERE t.id = $1`,
      [id, activate]
    );
  }

  /**
   * "Take the products and amount from this deal again": deals made from now on get the products, amount and currency the deal has today.
   * Deals already made, and everything else on the schedule, stay as they are.
   */
  async refresh(ctx: Ctx, id: string) {
    await requireCan(this.db, ctx, 'deal', 'edit');
    await this.db.transaction(async (client) => {
      const t = (await client.query(`SELECT source_deal_id FROM deal_recurring WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0];
      if (!t) throw new NotFoundException('Recurring deal not found');
      // The deal is locked before the schedule, in the order a change of the deal itself takes them.
      const deal = t.source_deal_id ? await this.source(client, t.source_deal_id) : null;
      const locked = (await client.query(`SELECT id FROM deal_recurring WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!locked) return this.refuse(client, id);
      if (!deal) throw new BadRequestException('The deal this schedule was made from is deleted or out of your reach, so there is nothing to take from it.');
      await client.query(`UPDATE deal_recurring SET value = $2, value_manual = $3, currency = $4, updated_at = now() WHERE id = $1`, [id, deal.value, deal.value_manual, deal.currency]);
      await this.takeLines(client, id, deal.id);
      await this.takeContacts(client, id, deal.id);
      await this.log(client, ctx, deal.id, 'The recurring schedule took the products and amount from this deal again');
    }, ctx);
    return this.get(ctx, id);
  }

  /** "Create deal": one deal now, outside the schedule, for an order that cannot wait for its date. The dates and the repetitions left stay as they are. */
  async createNow(ctx: Ctx, id: string): Promise<{ deal_id: string }> {
    await requireCan(this.db, ctx, 'deal', 'add', 'You do not have permission to add deals');
    const t = await this.get(ctx, id);
    await requirePipelineAdd(this.db, ctx, t.pipeline_id);
    const dealId = await this.db.transaction(async (client) => {
      const deal = (await client.query(`SELECT crm_recurring_deal_now($1, $2) AS id`, [id, ctx.userId ?? null])).rows[0].id as string | null;
      if (!deal) throw new NotFoundException('Recurring deal not found');
      return deal;
    }, ctx);
    return { deal_id: dealId };
  }

  async setPaused(ctx: Ctx, id: string, paused: boolean) {
    await requireCan(this.db, ctx, 'deal', 'edit');
    await this.db.transaction(async (client) => {
      const prev = (await client.query(`SELECT source_deal_id, status FROM deal_recurring WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!prev) return this.refuse(client, id);
      if (paused) {
        const r = await client.query(`UPDATE deal_recurring SET status = 'paused', updated_at = now() WHERE id = $1 AND status = 'active' RETURNING id`, [id]);
        if (r.rows.length) await this.log(client, ctx, prev.source_deal_id, 'Paused the recurring schedule');
      } else {
        // Resuming skips the dates that passed while it was paused.
        await this.restart(client, id, true);
        await client.query(`UPDATE deal_recurring SET updated_at = now() WHERE id = $1`, [id]);
        await this.log(client, ctx, prev.source_deal_id, 'Resumed the recurring schedule');
      }
    }, ctx);
    return this.get(ctx, id);
  }

  /** Stops the schedule for good. Deals it already made stay. */
  async remove(ctx: Ctx, id: string) {
    await requireCan(this.db, ctx, 'deal', 'edit');
    await this.db.transaction(async (client) => {
      const r = await client.query(`UPDATE deal_recurring SET deleted_at = now(), deleted_by = $2, updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING source_deal_id`, [id, ctx.userId ?? null]);
      if (!r.rows.length) return this.refuse(client, id);
      await this.log(client, ctx, r.rows[0].source_deal_id, 'Stopped the recurring schedule');
    }, ctx);
    return { ok: true };
  }

  /** Makes every due deal, once, in every company (or only in `tenants`, for tests). `now` is a parameter so tests can move the clock. Returns how many deals were made. */
  async sweep(now: Date = new Date(), tenants?: string[]): Promise<number> {
    return (await this.db.query(`SELECT crm_run_recurring_deals($1::timestamptz, 31, $2::uuid[]) AS n`, [now.toISOString(), tenants ?? null])).rows[0].n as number;
  }
}

/** Runs the sweep every 30 seconds (and once at start), like the activity reminders. */
@Injectable()
export class RecurringDealsTimer implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private recurring: RecurringDealsService) {}

  onModuleInit() {
    const tick = () => {
      if (this.running) return;
      this.running = true;
      this.recurring
        .sweep()
        .catch((err) => console.error('Recurring deals failed:', err instanceof Error ? err.message : err))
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
