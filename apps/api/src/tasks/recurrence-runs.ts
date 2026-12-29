import type { PoolClient } from 'pg';
import { companyTime } from '../automation/company-time.js';
import { addDays, istParts, istToUtc } from '../automation/timing.js';
import { withCompanyWide } from '../common/access.js';
import { nextDate, type Repeat } from './recurrence.js';
import type { CreateTaskInput, TasksService } from './tasks.service.js';
import { inWorkingDays, isWorking, workingDayFrom } from './working-days.js';

type Template = { id: string; title: string; data: Record<string, any>; repeat: Repeat | null; paused: boolean; created_by: string; next_run: string | null };

/** Makes a task, with its subtasks, from a template. `over` is what a person changed in the form. */
export async function taskFromTemplate(tasks: TasksService, client: PoolClient, tenantId: string, t: Template, opts: { by?: string; over?: Record<string, unknown>; link?: boolean; system?: boolean } = {}): Promise<string> {
  const { deadline_days, subtasks, ...data } = t.data;
  const ctx = { tenantId, userId: opts.by ?? t.created_by };
  const body: CreateTaskInput = { title: t.title, ...data, ...(Number.isInteger(deadline_days) ? { deadline: await inWorkingDays(client, deadline_days) } : {}), ...opts.over };
  // A copy made for a series is linked to it; a one-off from the same template is not, or closing it would make another.
  const id = await tasks.createIn(client, ctx, body, { system: opts.system, templateId: opts.link ? t.id : undefined });
  for (const s of Array.isArray(subtasks) ? subtasks : []) {
    const { deadline_days: d, ...rest } = s;
    await tasks.createIn(client, ctx, { ...rest, parent_task_id: id, ...(Number.isInteger(d) ? { deadline: await inWorkingDays(client, d) } : {}) }, { system: opts.system });
  }
  return id;
}

/** How many copies a series has made, and whether its end allows another. */
async function mayRun(client: PoolClient, t: Template, date: string): Promise<boolean> {
  if (!t.repeat || t.paused) return false;
  if (t.repeat.end_kind === 'on' && date > t.repeat.end_date!) return false;
  if (t.repeat.end_kind === 'after') {
    const n = (await client.query(`SELECT count(*)::int AS n FROM task_template_runs WHERE template_id = $1 AND task_id IS NOT NULL`, [t.id])).rows[0].n as number;
    if (n >= t.repeat.max_runs!) return false;
  }
  return true;
}

/** Makes one copy of a series, once for its key. A copy that cannot be made is noted on the template and leaves the rest of the work whole. */
async function runOnce(tasks: TasksService, client: PoolClient, tenantId: string, t: Template, key: string): Promise<string | null> {
  const mine = await client.query(`INSERT INTO task_template_runs (tenant_id, template_id, run_key) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING run_key`, [tenantId, t.id, key]);
  if (!mine.rows.length) return null;
  await client.query('SAVEPOINT copy');
  try {
    const id = await taskFromTemplate(tasks, client, tenantId, t, { link: true, system: true });
    await client.query(`UPDATE task_template_runs SET task_id = $3 WHERE template_id = $1 AND run_key = $2`, [t.id, key, id]);
    await client.query(`UPDATE task_templates SET last_error = NULL WHERE id = $1 AND last_error IS NOT NULL`, [t.id]);
    await client.query('RELEASE SAVEPOINT copy');
    return id;
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT copy');
    const why = err instanceof Error ? err.message.slice(0, 500) : 'Unknown error';
    await client.query(`UPDATE task_templates SET last_error = $2 WHERE id = $1`, [t.id, why]);
    await client.query(`INSERT INTO notifications (tenant_id, user_id, type, title, link) VALUES ($1, $2, 'task_repeat_failed', $3, '/tasks/templates')`, [tenantId, t.created_by, `The recurring task “${t.title}” could not be created: ${why}`.slice(0, 300)]);
    return null;
  }
}

/** The next copy of a "when the last one closes" series, made as its author when one of its tasks closes. */
export async function runOnClose(tasks: TasksService, client: PoolClient, tenantId: string, closed: { id: string; template_id: string }) {
  await withCompanyWide(client, async () => {
    const t = (await client.query(`SELECT * FROM task_templates WHERE id = $1 FOR UPDATE`, [closed.template_id])).rows[0] as Template | undefined;
    if (t?.repeat?.kind !== 'on_close' || !(await mayRun(client, t, istParts(new Date()).date))) return;
    await runOnce(tasks, client, tenantId, t, closed.id);
  });
}

/** Starts a "when the last one closes" series: its first copy, unless one is already open. */
export async function startOnClose(tasks: TasksService, client: PoolClient, tenantId: string, templateId: string) {
  await withCompanyWide(client, async () => {
    const t = (await client.query(`SELECT * FROM task_templates WHERE id = $1 FOR UPDATE`, [templateId])).rows[0] as Template;
    const open = await client.query(`SELECT 1 FROM tasks WHERE template_id = $1 AND status <> 'done' LIMIT 1`, [templateId]);
    if (t.repeat?.kind !== 'on_close' || open.rows.length || !(await mayRun(client, t, istParts(new Date()).date))) return;
    await runOnce(tasks, client, tenantId, t, `start:${new Date().toISOString()}`);
  });
}

/** Writes down when a scheduled series runs next: the first date after `after`, and the clock time that day. */
export async function schedule(client: PoolClient, t: Pick<Template, 'id' | 'repeat'>, after: string) {
  let date = t.repeat && nextDate(t.repeat, after);
  let runOn = date;
  if (date && t.repeat!.days_off !== 'run') {
    const time = await companyTime(client);
    if (t.repeat!.days_off === 'next') {
      runOn = workingDayFrom(date, time);
      // Several dates that land on the same working day make one copy there.
      for (let d = nextDate(t.repeat!, date); d && d <= runOn; d = nextDate(t.repeat!, d)) date = d;
    }
    else for (let i = 0; date && !isWorking(date, time) && i < 1000; i++) runOn = date = nextDate(t.repeat!, date);
  }
  const at = runOn ? istToUtc(runOn, t.repeat!.time) : null;
  await client.query(`UPDATE task_templates SET next_run = $2, next_run_at = $3 WHERE id = $1`, [t.id, date, at]);
}

/** Makes the copies that are due, a missed date included, each once. Works on one series; the caller holds a system transaction. */
export async function runDue(tasks: TasksService, client: PoolClient, tenantId: string, templateId: string, now: Date): Promise<number> {
  let made = 0;
  for (let i = 0; i < 31; i++) {
    const t = (await client.query(`SELECT * FROM task_templates WHERE id = $1 AND NOT paused AND next_run_at <= $2 FOR UPDATE SKIP LOCKED`, [templateId, now.toISOString()])).rows[0] as Template | undefined;
    if (!t?.next_run) return made;
    if (!(await mayRun(client, t, t.next_run))) {
      await client.query(`UPDATE task_templates SET next_run = NULL, next_run_at = NULL WHERE id = $1`, [t.id]);
      return made;
    }
    if (await runOnce(tasks, client, tenantId, t, t.next_run)) made++;
    await schedule(client, t, t.next_run);
  }
  return made;
}
export const yesterday = () => addDays(istParts(new Date()).date, -1);
