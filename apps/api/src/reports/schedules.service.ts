import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { hasRight, requireRight } from '../common/access.js';
import { requestWho } from '../common/request-context.js';
import { DashboardService } from '../dashboard/dashboard.service.js';
import { DatabaseService } from '../database/database.service.js';
import { FunnelsService } from './funnels.service.js';
import { ReportMailer } from './mailer.js';
import { namedPeriod, optionalUuid, PERIOD_LABEL, formatDay, rupees } from './period.js';
import { esc, funnelHtml, peopleHtml, planHtml, wrap } from './render.js';
import { ReportsService } from './reports.service.js';

type Who = { tenantId: string; userId: string };

export const REPORTS = {
  dashboard: 'Sales dashboard',
  leads_funnel: 'Lead funnel',
  deals_funnel: 'Deal funnel',
  people: 'Reports per person',
  sales_plan: 'Sales plan',
} as const;
export type ReportKind = keyof typeof REPORTS;
const PERIODS = Object.keys(PERIOD_LABEL);
export const MAX_SCHEDULES = 20;
const cols = (a = '') => `${a}id, ${a}owner_id, ${a}name, ${a}report, ${a}period, ${a}pipeline_id, ${a}weekday, to_char(${a}send_time, 'HH24:MI') AS send_time, ${a}recipient_ids, ${a}enabled, ${a}created_at`;
const COLUMNS = cols();

interface ScheduleRow {
  id: string;
  owner_id: string;
  name: string;
  report: ReportKind;
  period: string;
  pipeline_id: string | null;
  weekday: number;
  send_time: string;
  recipient_ids: string[];
  enabled: boolean;
}

/** Scheduled report emails (CRM-43): the schedules, the sweep that sends the ones that are due, and "send now". */
@Injectable()
export class SchedulesService {
  private log = new Logger('ReportSchedules');
  private dashboard: DashboardService;

  constructor(
    private db: DatabaseService,
    private funnels: FunnelsService,
    private reports: ReportsService,
    private mailer: ReportMailer
  ) {
    this.dashboard = new DashboardService(db);
  }

  // ---- Schedules ---------------------------------------------------------------------------------------------------

  async list(who: Who) {
    const r = await this.db.query(
      `SELECT ${cols('s.')},
              (SELECT row_to_json(x) FROM (SELECT run.status, run.slot, run.recipients, run.error, run.claimed_at FROM report_runs run
                 WHERE run.schedule_id = s.id ORDER BY run.claimed_at DESC LIMIT 1) x) AS last_run
         FROM report_schedules s ORDER BY s.created_at DESC`,
      [],
      who
    );
    return { schedules: r.rows, limit: MAX_SCHEDULES };
  }

  private async clean(who: Who, body: any, current?: ScheduleRow) {
    const name = String(body?.name ?? current?.name ?? '').trim().slice(0, 100);
    if (!name) throw new BadRequestException('Give the schedule a name');
    const report = (body?.report ?? current?.report) as ReportKind;
    if (!(report in REPORTS)) throw new BadRequestException('Choose a report');
    const period = body?.period ?? current?.period ?? 'last_7_days';
    if (!PERIODS.includes(period)) throw new BadRequestException('Choose a period');
    const weekday = Number(body?.weekday ?? current?.weekday);
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw new BadRequestException('Choose a day of the week');
    const time = String(body?.send_time ?? current?.send_time ?? '');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new BadRequestException('Time must look like 09:00');
    const ids = body?.recipient_ids ?? current?.recipient_ids ?? [who.userId];
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 50) throw new BadRequestException('Choose between 1 and 50 recipients');
    const recipients = [...new Set(ids.map((i: unknown) => optionalUuid(i, 'recipient')).filter((x): x is string => !!x))];
    if (recipients.length === 0) throw new BadRequestException('Choose at least one recipient');
    const pipeline = body?.pipeline_id !== undefined ? optionalUuid(body.pipeline_id, 'pipeline_id') : current?.pipeline_id ?? null;
    const enabled = body?.enabled === undefined ? current?.enabled ?? true : body.enabled === true;
    // Sending the numbers you can see to other people is a company-level decision.
    if (recipients.some((id) => id !== who.userId) && !(await hasRight(this.db, who, 'crm_settings'))) {
      throw new HttpException('You can send a report to yourself. Sending it to others needs the CRM settings right.', HttpStatus.FORBIDDEN);
    }
    const active = await this.db.query(`SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[]) AND status = 'active'`, [recipients], who);
    if (active.rows.length !== recipients.length) throw new BadRequestException('Recipients must be active members of this company');
    return { name, report, period, weekday, time, recipients, pipeline, enabled };
  }

  async create(who: Who, body: any) {
    const c = await this.clean(who, body);
    // Counted across the company, not only the schedules this person can see.
    const n = (await this.db.query(`SELECT count(*)::int AS n FROM report_schedules`, [], { tenantId: who.tenantId, system: true })).rows[0].n as number;
    if (n >= MAX_SCHEDULES) {
      throw new HttpException({ statusCode: 402, limit: true, message: `A company can have at most ${MAX_SCHEDULES} scheduled reports. Delete one to add another.` }, HttpStatus.PAYMENT_REQUIRED);
    }
    const r = await this.db.query(
      `INSERT INTO report_schedules (tenant_id, owner_id, name, report, period, pipeline_id, weekday, send_time, recipient_ids, enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${COLUMNS}`,
      [who.tenantId, who.userId, c.name, c.report, c.period, c.pipeline, c.weekday, c.time, c.recipients, c.enabled],
      who
    );
    return r.rows[0];
  }

  private async mine(who: Who, id: string): Promise<ScheduleRow> {
    const r = await this.db.query(`SELECT ${COLUMNS} FROM report_schedules WHERE id = $1`, [optionalUuid(id, 'id')], who);
    if (!r.rows[0]) throw new NotFoundException('Schedule not found');
    return r.rows[0];
  }

  async update(who: Who, id: string, body: any) {
    const cur = await this.mine(who, id);
    const c = await this.clean(who, body, cur);
    const r = await this.db.query(
      `UPDATE report_schedules SET name = $2, report = $3, period = $4, pipeline_id = $5, weekday = $6, send_time = $7, recipient_ids = $8, enabled = $9, updated_at = now()
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, c.name, c.report, c.period, c.pipeline, c.weekday, c.time, c.recipients, c.enabled],
      who
    );
    return r.rows[0];
  }

  async remove(who: Who, id: string) {
    await this.mine(who, id);
    await this.db.query(`DELETE FROM report_schedules WHERE id = $1`, [id], who);
    return { ok: true };
  }

  /** The mail log: people with the CRM settings right see every message the default mailer wrote. */
  async outbox(who: Who) {
    await requireRight(this.db, who, 'crm_settings', 'see sent report emails');
    const r = await this.db.query(
      `SELECT o.id, o.schedule_id, o.to_email, o.subject, o.status, o.provider, o.created_at, s.name AS schedule_name
         FROM report_outbox o LEFT JOIN report_schedules s ON s.id = o.schedule_id WHERE NOT o.is_private ORDER BY o.created_at DESC LIMIT 50`,
      [],
      who
    );
    return { messages: r.rows };
  }

  async outboxMessage(who: Who, id: string) {
    await requireRight(this.db, who, 'crm_settings', 'see sent report emails');
    const r = await this.db.query(`SELECT id, to_email, subject, html, status, created_at FROM report_outbox WHERE id = $1 AND NOT is_private`, [optionalUuid(id, 'id')], who);
    if (!r.rows[0]) throw new NotFoundException('Message not found');
    return r.rows[0];
  }

  // ---- Sending -----------------------------------------------------------------------------------------------------

  /** Sends the schedule now, outside its weekly slot. */
  async sendNow(who: Who, id: string, now: Date = new Date()) {
    await this.mine(who, id);
    const run = await this.db.query(
      `INSERT INTO report_runs (tenant_id, schedule_id, slot) VALUES ($1, $2, $3) RETURNING id`,
      [who.tenantId, id, `manual-${now.toISOString()}`],
      who
    );
    return this.deliver(who.tenantId, id, run.rows[0].id, now);
  }

  /**
   * Sends every schedule that is due at `now` (passed in so it can be tested). Each schedule is claimed once per slot by
   * report_claim_due(), so two API instances, or two sweeps in the same minute, send it once. A claimed slot is not
   * retried when sending fails: the run keeps the error and "Send now" tries again.
   */
  async sweep(now: Date = new Date()): Promise<number> {
    const claimed = (await this.db.query(`SELECT o_run_id, o_tenant_id, o_schedule_id FROM report_claim_due($1)`, [now.toISOString()])).rows as {
      o_run_id: string; o_tenant_id: string; o_schedule_id: string;
    }[];
    let sent = 0;
    for (const c of claimed) {
      const r = await this.deliver(c.o_tenant_id, c.o_schedule_id, c.o_run_id, now);
      if (r.status === 'sent') sent++;
    }
    return sent;
  }

  private async deliver(tenantId: string, scheduleId: string, runId: string, now: Date) {
    const system = { tenantId, system: true } as const;
    const finish = async (status: 'sent' | 'failed', recipients: number, error: string | null) => {
      await this.db.query(`UPDATE report_runs SET status = $2, recipients = $3, error = $4, finished_at = now() WHERE id = $1`, [runId, status, recipients, error?.slice(0, 500) ?? null], system);
      return { run_id: runId, status, recipients, error };
    };
    try {
      const s = (await this.db.query(`SELECT ${COLUMNS} FROM report_schedules WHERE id = $1`, [scheduleId], system)).rows[0] as ScheduleRow | undefined;
      if (!s) return await finish('failed', 0, 'The schedule was deleted');
      // Everyone gets the numbers as the schedule's owner sees them (their role's scope), never the company's.
      const who = { tenantId, userId: s.owner_id };
      const members = (await this.db.query(`SELECT id, email, full_name, status FROM tenant_members()`, [], who)).rows as { id: string; email: string; full_name: string | null; status: string }[];
      const active = members.filter((m) => m.status === 'active');
      if (!active.some((m) => m.id === s.owner_id)) return await finish('failed', 0, 'The owner is no longer in the company');
      const to = active.filter((m) => s.recipient_ids.includes(m.id));
      if (to.length === 0) return await finish('failed', 0, 'None of the recipients are active members any more');
      const nameOf = (id: string | null) => {
        const m = members.find((x) => x.id === id);
        return m ? m.full_name || m.email.split('@')[0] : id ? 'Former member' : 'Not assigned';
      };
      const { subject, html } = await requestWho.run(who, () => this.render(who, s, now, nameOf));
      for (const m of to) await this.mailer.send({ tenantId, scheduleId, runId, toUserId: m.id, to: m.email, subject, html });
      return await finish('sent', to.length, null);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sending failed';
      this.log.error(`Schedule ${scheduleId} failed: ${message}`);
      return await finish('failed', 0, message);
    }
  }

  private async render(who: Who, s: ScheduleRow, now: Date, nameOf: (id: string | null) => string) {
    const p = namedPeriod(s.period, now);
    const sub = `${formatDay(p.from)} to ${formatDay(p.to)}`;
    let body = '';
    switch (s.report) {
      case 'leads_funnel':
        for (const mode of ['conversion', 'classic'] as const) {
          body += funnelHtml(await this.funnels.funnel(who, { kind: 'leads', mode, from: p.from, to: p.to }, now), mode === 'conversion' ? 'Conversion funnel' : 'Classic funnel');
        }
        break;
      case 'deals_funnel':
        for (const mode of ['conversion', 'classic'] as const) {
          body += funnelHtml(await this.funnels.funnel(who, { kind: 'deals', mode, from: p.from, to: p.to, pipeline_id: s.pipeline_id ?? undefined }, now), mode === 'conversion' ? 'Conversion funnel' : 'Classic funnel');
        }
        break;
      case 'people':
        body = peopleHtml((await this.reports.people(who, { from: p.from, to: p.to }, now)).rows, nameOf);
        break;
      case 'sales_plan': {
        const month = p.to.slice(0, 7);
        body = planHtml((await this.reports.salesPlan(who, { month }, now)).rows, nameOf, month);
        break;
      }
      default: {
        const d: any = await this.dashboard.getFullDashboard(who.tenantId, { from: p.from, to: p.to });
        const li = (label: string, v: string) => `<li style="margin:4px 0"><strong>${esc(v)}</strong> ${esc(label)}</li>`;
        body =
          `<ul style="padding-left:18px;font-size:14px">` +
          li('leads in the period', String(d.leads.total)) +
          li('leads converted', `${d.leads.converted} (${d.leads.conversion_rate_percent}%)`) +
          li('open pipeline', `${rupees(d.deals.open_value_in_paise)} in ${d.deals.open} deals`) +
          li('won in the period', `${rupees(d.deals.won_value_in_paise)} from ${d.deals.won} deals`) +
          li('deals lost', String(d.deals.lost)) +
          li('invoiced', rupees(d.revenue.invoiced_in_paise)) +
          li('collected', rupees(d.revenue.collected_in_paise)) +
          li('outstanding', rupees(d.revenue.outstanding_in_paise)) +
          `</ul>`;
      }
    }
    return { subject: `${s.name} · ${sub}`, html: wrap(s.name, `${REPORTS[s.report]} · ${sub}`, body) };
  }
}

/** Looks for due schedules once a minute (and at start). Moves to a queue worker with the automation engine. */
@Injectable()
export class ReportSchedulesTimer implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private schedules: SchedulesService) {}

  onModuleInit() {
    const tick = () => {
      if (this.running) return;
      this.running = true;
      this.schedules
        .sweep()
        .catch((err) => console.error('Scheduled reports failed:', err instanceof Error ? err.message : err))
        .finally(() => {
          this.running = false;
        });
    };
    tick();
    this.timer = setInterval(tick, 60_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
