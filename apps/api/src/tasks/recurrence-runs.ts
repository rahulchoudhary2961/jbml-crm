import type { PoolClient } from 'pg';
import { companyTime } from '../automation/company-time.js';
import { addDays, istParts, istToUtc } from '../automation/timing.js';
import { withCompanyWide } from '../common/access.js';
import { copyStoredFile } from '../documents/storage.js';
import { nextDate, type Repeat } from './recurrence.js';
import type { CreateTaskInput, TasksService } from './tasks.service.js';
import { inWorkingDays, isWorking, workingDayFrom } from './working-days.js';

export type Template = { id: string; title: string; for_new_users?: boolean; data: Record<string, any>; repeat: Repeat | null; paused: boolean; created_by: string; next_run: string | null };

interface MakeOpts {
  by?: string;
  /** What a person changed in the form. */
  over?: Record<string, unknown>;
  link?: boolean;
  system?: boolean;
  /** Also a task from each subtask template linked to this one. */
  withLinked?: boolean;
  /** Files of the template that were taken out in the form. */
  skipFiles?: string[];
}

/** Makes a task, or one for each of its assignees, with files, reminders and subtasks, from a template. */
export async function taskFromTemplate(tasks: TasksService, client: PoolClient, tenantId: string, t: Template, opts: MakeOpts = {}): Promise<string[]> {
  const { deadline_days, subtasks, reminders, created_by: owner, ...data } = t.data;
  const over = opts.over ?? {};
  if ('responsible_id' in over || 'responsible_ids' in over) { delete data.responsible_id; delete data.responsible_ids; }
  // Tasks that make themselves belong to the creator the template names; whoever uses it by hand is the creator of what they make.
  const named = !opts.by && owner && (await client.query(`SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`, [owner])).rows.length ? (owner as string) : null;
  const ctx = { tenantId, userId: opts.by ?? named ?? t.created_by };
  const body: CreateTaskInput = { title: t.title, ...data, ...(Number.isInteger(deadline_days) ? { deadline: await inWorkingDays(client, deadline_days) } : {}), ...over };
  // A copy made for a series is linked to it; a one-off from the same template is not, or closing it would make another.
  const ids = await tasks.createFor(client, body, (b) => tasks.createIn(client, ctx, b, { system: opts.system, templateId: opts.link ? t.id : undefined }));
  const files = (await client.query(`SELECT id, file_id, name, content_type, size_bytes FROM task_template_files WHERE template_id = $1 AND id <> ALL ($2::uuid[]) ORDER BY created_at`, [t.id, opts.skipFiles ?? []])).rows;
  const linked = opts.withLinked ? ((await client.query(`SELECT * FROM task_templates WHERE parent_id = $1 ORDER BY created_at`, [t.id])).rows as Template[]) : [];
  for (const id of ids) await withCompanyWide(client, async () => {
    for (const f of files) {
      await client.query(`INSERT INTO task_files (tenant_id, task_id, file_id, name, content_type, size_bytes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [tenantId, id, await copyStoredFile(client, tenantId, f.file_id, 'tasks'), f.name, f.content_type, f.size_bytes, ctx.userId]);
    }
    // A reminder whose moment has already passed is left out.
    for (const r of Array.isArray(reminders) ? reminders : []) {
      await client.query(
        `INSERT INTO task_reminders (tenant_id, task_id, created_by, recipient, channel, before_minutes) SELECT $1, id, $3, $4, $5, $6 FROM tasks WHERE id = $2 AND deadline - make_interval(mins => $6::int) > now()`,
        [tenantId, id, ctx.userId, r.recipient, r.channel, r.before_minutes]);
    }
  });
  for (const id of ids) for (const s of Array.isArray(subtasks) ? subtasks : []) {
    const { deadline_days: d, ...rest } = s;
    await tasks.createIn(client, ctx, { ...rest, parent_task_id: id, ...(Number.isInteger(d) ? { deadline: await inWorkingDays(client, d) } : {}) }, { system: opts.system });
  }
  for (const id of ids) for (const l of linked) await taskFromTemplate(tasks, client, tenantId, l, { by: ctx.userId, system: opts.system, withLinked: true, over: { parent_task_id: id } });
  return ids;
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
async function runOnce(tasks: TasksService, client: PoolClient, tenantId: string, t: Template, key: string, over?: Record<string, unknown>): Promise<string | null> {
  const mine = await client.query(`INSERT INTO task_template_runs (tenant_id, template_id, run_key) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING run_key`, [tenantId, t.id, key]);
  if (!mine.rows.length) return null;
  await client.query('SAVEPOINT copy');
  try {
    const [id] = await taskFromTemplate(tasks, client, tenantId, t, { link: !over, system: true, withLinked: true, over });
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

/** The tasks that wait for everyone who joins (20883624): one from each such template, once for a person. */
export async function welcome(tasks: TasksService, client: PoolClient, tenantId: string) {
  const people = (await client.query(`SELECT n.user_id FROM task_newcomers n JOIN tenant_members() m ON m.id = n.user_id AND m.status = 'active' LIMIT 100 FOR UPDATE OF n SKIP LOCKED`)).rows.map((r) => r.user_id as string);
  const templates = (await client.query(`SELECT * FROM task_templates WHERE for_new_users ORDER BY created_at`)).rows as Template[];
  for (const u of people) {
    for (const t of templates) await runOnce(tasks, client, tenantId, t, `user:${u}`, { responsible_id: u });
    await client.query(`DELETE FROM task_newcomers WHERE user_id = $1`, [u]);
  }
  // Gone again before the tasks were made.
  await client.query(`DELETE FROM task_newcomers WHERE joined_at < now() - interval '1 day'`);
}

/** The next copy of a "when the last one closes" series, made as its author when one of its tasks closes. */
export async function runOnClose(tasks: TasksService, client: PoolClient, tenantId: string, closed: { id: string; template_id: string }) {
  await withCompanyWide(client, async () => {
    const t = (await client.query(`SELECT * FROM task_templates WHERE id = $1 FOR UPDATE`, [closed.template_id])).rows[0] as Template | undefined;
    if (t?.repeat?.kind !== 'on_close' || !(await mayRun(client, t, istParts(new Date()).date))) return;
    // With several assignees the next copies wait for the last of them.
    if ((await client.query(`SELECT 1 FROM tasks WHERE template_id = $1 AND status <> 'done' AND id <> $2 LIMIT 1`, [t.id, closed.id])).rows.length) return;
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
