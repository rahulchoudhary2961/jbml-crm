import { BadRequestException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { NotificationsService } from '../collab/notifications.service.js';
import { DatabaseService } from '../database/database.service.js';
import { ReportMailer } from '../reports/mailer.js';
import { webAddress } from '../documents/public-link.js';
import { runDue, welcome } from './recurrence-runs.js';
import { insiders, openTask, UUID, type Ctx } from './task-access.js';
import { cleanInt, cleanMoment } from './task-fields.js';
import { TaskRulesService } from './task-rules.service.js';
import { TasksService } from './tasks.service.js';

const DAY = 86_400_000;
const REMIND = ['me', 'responsible', 'creator', 'helpers'] as const;

/** Copies of recurring tasks, reminders, overdue notices and escalation (TSK-07, TSK-08), every half minute, in each company's own scope. */
@Injectable()
export class TaskTimerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(TaskTimerService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private db: DatabaseService, private tasks: TasksService, private notifications: NotificationsService, @Optional() @Inject(ReportMailer) private mailer?: ReportMailer, @Optional() private rules?: TaskRulesService) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.sweep().catch((err) => this.log.warn(`Task timer: ${err instanceof Error ? err.message : err}`)).finally(() => { this.running = false; });
    }, 30_000);
    this.timer.unref?.();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(now = new Date(), only?: string) {
    // Messages past the time their chat gives them (25417622), in every company. Nobody can read them from that moment anyway.
    await this.db.query(`SELECT messages_sweep()`, [], { system: true });
    const due = (await this.db.query(`SELECT tenant_id FROM task_timer_tenants($1)`, [now.toISOString()], { system: true })).rows.map((r) => r.tenant_id as string);
    for (const tenantId of due) {
      if (only && tenantId !== only) continue;
      // One company's trouble does not hold up the others.
      try {
        await this.company(tenantId, now);
      } catch (err) {
        this.log.warn(`Task timer in ${tenantId}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  private async company(tenantId: string, now: Date) {
    const sys = { tenantId, system: true };
    const at = now.toISOString();
    const templates = (await this.db.query(`SELECT id FROM task_templates WHERE next_run_at <= $1 AND NOT paused ORDER BY next_run_at LIMIT 200`, [at], sys)).rows;
    for (const t of templates) await this.db.transaction((client) => runDue(this.tasks, client, tenantId, t.id, now), sys);
    await this.db.transaction((client) => welcome(this.tasks, client, tenantId), sys);
    await this.remind(tenantId, at, sys);
    await this.overdue(tenantId, now, sys);
    await this.rules?.sweep(tenantId, now);
  }

  private async remind(tenantId: string, at: string, sys: { tenantId: string; system: boolean }) {
    const mail: { to: string[]; title: string; taskId: string; deadline: string | null }[] = [];
    await this.db.transaction(async (client) => {
      const r = await client.query(
        `SELECT r.id, r.channel, r.recipient, r.created_by, r.task_id, t.title, t.deadline, t.responsible_id, t.created_by AS creator_id FROM task_reminders r JOIN tasks t ON t.id = r.task_id
          WHERE r.sent_at IS NULL AND t.status <> 'done' AND COALESCE(r.remind_at, t.deadline - make_interval(mins => r.before_minutes)) <= $1 LIMIT 500 FOR UPDATE OF r SKIP LOCKED`,
        [at]
      );
      for (const m of r.rows) {
        const to = m.recipient === 'me' ? [m.created_by] : m.recipient === 'responsible' ? [m.responsible_id] : m.recipient === 'creator' ? [m.creator_id]
          : (await client.query(`SELECT user_id FROM task_participants WHERE task_id = $1 AND role = 'helper'`, [m.task_id])).rows.map((x) => x.user_id as string);
        if (m.channel === 'email' && this.mailer) mail.push({ to, title: m.title, taskId: m.task_id, deadline: m.deadline });
        else await this.notifications.notify({ tenantId }, await insiders(client, m.task_id, to), { type: 'task_reminder', title: `Reminder: ${m.title}`, link: `/tasks/${m.task_id}` }, client);
        await client.query(`UPDATE task_reminders SET sent_at = $2 WHERE id = $1`, [m.id, at]);
      }
    }, sys);
    for (const m of mail) await this.email(tenantId, m, sys);
  }

  /** A reminder by email, through the app's one way out for emails. When it cannot be handed over, the person is told in the app instead. */
  private async email(tenantId: string, m: { to: string[]; title: string; taskId: string; deadline: string | null }, sys: { tenantId: string; system: boolean }) {
    const people = (await this.db.query(`SELECT p.id, p.email FROM project_people() p JOIN tasks t ON t.id = $2 WHERE p.id = ANY($1::uuid[]) AND p.status = 'active' AND NOT guest_outside(t.tenant_id, p.id, t.project_id)`, [m.to, m.taskId], sys)).rows;
    const safe = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    const due = m.deadline ? `<p>Deadline: ${new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(m.deadline))} IST</p>` : '';
    const url = `${webAddress()}/tasks/${m.taskId}`;
    for (const p of people) {
      try {
        await this.mailer!.send({ tenantId, toUserId: p.id, to: p.email, subject: `Reminder: ${m.title}`.slice(0, 200), html: `<p>${safe(m.title)}</p>${due}<p><a href="${safe(url)}">Open the task</a></p>` });
      } catch (err) {
        this.log.warn(`Reminder email: ${err instanceof Error ? err.message : err}`);
        await this.db.transaction((client) => this.notifications.notify({ tenantId }, [p.id], { type: 'task_reminder', title: `Reminder: ${m.title}`, link: `/tasks/${m.taskId}` }, client), sys);
      }
    }
  }

  private async overdue(tenantId: string, now: Date, sys: { tenantId: string; system: boolean }) {
    await this.db.transaction(async (client) => {
      const at = now.toISOString();
      const late = await client.query(
        `INSERT INTO task_overdues (tenant_id, task_id, user_id, deadline) SELECT t.tenant_id, t.id, t.responsible_id, t.deadline FROM tasks t WHERE t.status <> 'done' AND t.deadline < $1
         ON CONFLICT DO NOTHING RETURNING task_id, user_id, deadline`, [at]
      );
      const say = (id: string, users: string[], type: string, title: string) => this.tasks.tell(client, { tenantId } as Ctx, id, users, type, title);
      for (const o of late.rows) {
        // Work that was late long before anyone was watching is counted, not announced.
        if (now.getTime() - new Date(o.deadline).getTime() > DAY) continue;
        const t = await openTask(client, o.task_id);
        await say(t.id, [t.responsible_id, t.created_by], 'task_overdue', `Overdue: ${t.title}`);
      }
      const set = (await client.query(`SELECT escalate_after_hours AS h FROM task_settings`)).rows[0];
      const hours = set ? (set.h as number | null) : 24;
      const up = await client.query(
        `SELECT o.task_id, o.deadline, t.title, t.responsible_id, t.project_id FROM task_overdues o JOIN tasks t ON t.id = o.task_id AND t.deadline = o.deadline AND t.status <> 'done'
          WHERE o.escalated_at IS NULL AND ($2::int IS NULL OR o.deadline <= $1::timestamptz - make_interval(hours => $2::int)) LIMIT 500 FOR UPDATE OF o SKIP LOCKED`, [at, hours]
      );
      for (const o of up.rows) {
        await client.query(`UPDATE task_overdues SET escalated_at = $3 WHERE task_id = $1 AND deadline = $2`, [o.task_id, o.deadline, at]);
        if (hours === null || now.getTime() - new Date(o.deadline).getTime() > hours * 3_600_000 + 7 * DAY) continue;
        // The nearest head who may see it: a private project stays private.
        const head = (await client.query(
          `SELECT h.user_id FROM department_heads($1) h JOIN tenant_members() m ON m.id = h.user_id AND m.status = 'active'
            WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = $2 AND p.is_private AND NOT EXISTS (SELECT 1 FROM project_members x WHERE x.project_id = p.id AND x.user_id = h.user_id)) ORDER BY h.depth LIMIT 1`,
          [o.responsible_id, o.project_id]
        )).rows[0];
        if (!head) continue;
        const who = (await client.query(`SELECT COALESCE(full_name, email) AS name FROM project_people() WHERE id = $1`, [o.responsible_id])).rows[0]?.name ?? 'someone';
        await say(o.task_id, [head.user_id], 'task_escalated', `Overdue task of ${who}: ${o.title}`);
      }
    }, sys);
  }

  // ---- reminders a person sets ----------------------------------------------------------------------------------------------------

  async addReminder(ctx: Ctx, taskId: string, body: { recipient?: string; channel?: string; remind_at?: string; before_minutes?: number }) {
    const recipient = body?.recipient ?? 'me';
    if (!(REMIND as readonly string[]).includes(recipient)) throw new BadRequestException('Choose who to remind');
    const channel = body?.channel ?? 'app';
    if (channel !== 'app' && channel !== 'email') throw new BadRequestException('A reminder comes in the app or by email');
    const at = cleanMoment(body?.remind_at, 'remind_at');
    const before = cleanInt(body?.before_minutes, 'Minutes before the deadline', 5, 527_040);
    if ((at === null) === (before === null)) throw new BadRequestException('Choose a time, or how long before the deadline');
    if (at && new Date(at) <= new Date()) throw new BadRequestException('Choose a time that is still to come');
    return this.db.transaction(async (client) => {
      const t = await openTask(client, taskId);
      if (t.status === 'done') throw new BadRequestException('This task is already completed');
      if (before !== null) {
        if (!t.deadline) throw new BadRequestException('This task has no deadline. Choose a date and time instead.');
        if (new Date(t.deadline).getTime() - before * 60_000 <= Date.now()) throw new BadRequestException('That moment has already passed');
      }
      await client.query(`INSERT INTO task_reminders (tenant_id, task_id, created_by, recipient, remind_at, before_minutes, channel) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [ctx.tenantId, taskId, ctx.userId, recipient, at, before, channel]);
      return this.tasks.loadTask(client, taskId, ctx);
    }, ctx);
  }

  async removeReminder(ctx: Ctx, taskId: string, id: string) {
    return this.db.transaction(async (client) => {
      await openTask(client, taskId);
      const r = UUID.test(id) ? await client.query(`DELETE FROM task_reminders WHERE id = $1 AND task_id = $2`, [id, taskId]) : null;
      if (!r?.rowCount) throw new NotFoundException('Reminder not found');
      return this.tasks.loadTask(client, taskId, ctx);
    }, ctx);
  }
}
