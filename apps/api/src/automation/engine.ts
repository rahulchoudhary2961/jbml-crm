import { BadRequestException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { showDeleted } from '../common/recycle.js';
import { CHAIN_BREAK_MS, causedBy, requestWho } from '../common/request-context.js';
import { defOf, withDefaults, type AutoEntity } from './catalogue.js';
import { meets, type Conditions } from './conditions.js';
import { AutomationExecutors, type Outcome, type X } from './executors.js';
import { JobWorker, PgJobQueue, type Job, type JobHandler } from './queue.js';
import { loadRecord, pipelineOf, related, stageOf, stagesOf, type Q } from './records.js';
import { DEFAULT_SCHEDULE, dueAt, istParts, type Schedule, type Timing } from './timing.js';
import { fillSettings, type Scope } from './values.js';
import { bindConditions, valuesFor } from './company-values.js';

const WAITS = ['wait_lead_stage', 'wait_deal_stage'];
/** Events the API reports itself (the database sees the rest). Channel events (CRM-13/14/15) come through here too: our own
 * channel is the provider for them now, so they no longer wait on "Needs a provider". */
export const API_EVENTS = [
  'chat_first_message', 'chat_accepted', 'chat_accepted_time', 'chat_message', 'document_viewed',
  'email_incoming', 'call_inbound', 'call_missed', 'call_outbound',
] as const;
export type ApiEvent = (typeof API_EVENTS)[number];
/** A record that changes stage more than this often in 10 minutes by automation is stopped, so two rules cannot bounce it for ever. */
const LOOP_LIMIT = 30;

/** Something that happened to a record. `chain`: the rules and workflows whose doing led to it in one go; empty when a person did it. */
type AutoEvent = { event: string; entity: AutoEntity; record_id: string; data: Record<string, any>; at: string; chain?: string[] };

type Sys = { tenantId: string; system: true };
const sys = (tenantId: string): Sys => ({ tenantId, system: true });
const short = (s: unknown, n = 1000) => String(s as string).slice(0, n);

export type CompanyTime = { schedule: Schedule; daysOff: Set<string> };

export async function companyTime(q: Q): Promise<CompanyTime> {
  const s = (await q.query(`SELECT days, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end" FROM crm_work_schedule`)).rows[0];
  const off = (await q.query(`SELECT day::text AS day FROM crm_days_off`)).rows.map((r) => r.day as string);
  return { schedule: s ? { days: s.days.map(Number), start: s.start, end: s.end } : DEFAULT_SCHEDULE, daysOff: new Set(off) };
}

/**
 * The automation engine (CRM-44, CRM-45, CRM-36). It turns events into runs and steps, works out when each step is due, and runs due
 * steps through the job queue. Bookkeeping (which rules apply, step states) is the system's work inside one company; every change to
 * a record is made by the rule's person through the record's own service, under row-level security.
 *
 * Exactly once: a job is claimed by one worker (SKIP LOCKED), and a step moves waiting -> running in its own transaction before it
 * acts. A step found "running" when its job is claimed again (the server stopped part-way) is marked failed, never repeated, so a
 * rule never acts twice. A failure is recorded on the step with its reason and does not hold up other records.
 *
 * Never without end: in one go, a rule is not run again by its own doing ("copy deal" on the first stage would copy its own copies for
 * ever). Events carry the chain of rules that led to them; see advance.
 */
@Injectable()
export class AutomationEngine {
  readonly exec: AutomationExecutors;
  private worker: JobWorker;

  constructor(private db: DatabaseService, private queue: PgJobQueue) {
    this.exec = new AutomationExecutors(db);
    this.worker = new JobWorker(queue, {
      'automation.event': (job, now) => this.onEvent(job, now),
      'automation.step': (job, now) => this.onStep(job, now),
    });
  }

  /** Runs every due job, in every company or only in `tenants` (tests). `now` is the clock, so tests can move it. */
  sweep(now: Date = new Date(), tenants?: string[]): Promise<number> {
    return this.worker.drain(now, tenants);
  }

  /** Lets another module (workflows, CRM-46) add its own job kind to this one worker, so there is still a single sweep
   * claiming crm_jobs: two independent workers claiming the same table would steal each other's jobs. */
  register(kind: string, handler: JobHandler) {
    this.worker.register(kind, handler);
  }

  /** For code the database cannot watch: website chat (CRM-14) and a document link being opened. */
  async emit(ctx: { tenantId: string; userId?: string }, entity: AutoEntity, recordId: string, event: ApiEvent, data: Record<string, unknown> = {}) {
    if (!(API_EVENTS as readonly string[]).includes(event)) throw new BadRequestException('Unknown automation event');
    const r = await this.db.query(`SELECT crm_automation_emit_here($1, $2, $3, $4) AS ok`, [entity, recordId, event, JSON.stringify(data)], { tenantId: ctx.tenantId, system: true });
    return r.rows[0].ok === true;
  }

  /**
   * Starts the rules of the stage each record is on again, from the first (CRM-44, "Restart automation rules"). What still waits on it
   * stops when its turn comes. Records already queued for a restart are not queued twice, so pressing it twice runs the rules once.
   */
  async restart(tenantId: string, entity: AutoEntity, records: { id: string; stage: string }[], by: string): Promise<number> {
    if (!records.length) return 0;
    const now = new Date().toISOString();
    return this.tx(tenantId, async (c) => (await c.query(
      `INSERT INTO crm_jobs (tenant_id, kind, payload, run_at, idempotency_key, max_attempts)
       SELECT $1, 'automation.event', jsonb_build_object('event', 'entered', 'entity', $2::text, 'record_id', u.id, 'at', $4::text, 'chain', '[]'::jsonb, 'data', jsonb_build_object('stage', u.stage, 'restart', $3::text)),
              $4::timestamptz, 'restart:' || u.id || ':' || gen_random_uuid(), 3
         FROM unnest($5::uuid[], $6::text[]) AS u(id, stage)
        WHERE NOT EXISTS (SELECT 1 FROM crm_jobs j WHERE j.status = 'queued' AND j.kind = 'automation.event' AND j.payload->>'record_id' = u.id::text AND j.payload->'data' ? 'restart')`,
      [tenantId, entity, short(by, 200), now, records.map((r) => r.id), records.map((r) => r.stage)]
    )).rowCount ?? 0);
  }

  /** Stops every run on a record (the "Stop remaining rules" button, the recycle bin). */
  async stopRecord(tenantId: string, recordId: string, reason: string, keep: string[] = [], client?: PoolClient) {
    const work = async (c: Q) => {
      const runs = (await c.query(
        `UPDATE automation_runs SET status = 'stopped', stop_reason = $2, finished_at = now() WHERE record_id = $1 AND status = 'active' AND NOT (id = ANY($3::uuid[])) RETURNING id`,
        [recordId, short(reason, 300), keep]
      )).rows.map((r) => r.id as string);
      if (runs.length) {
        await c.query(`UPDATE automation_steps SET status = 'stopped', message = $2, finished_at = now() WHERE run_id = ANY($1::uuid[]) AND status IN ('pending', 'waiting')`, [runs, short(reason)]);
      }
      return runs.length;
    };
    if (client) return work(client);
    return this.tx(tenantId, (c) => work(c));
  }

  /**
   * The engine's own bookkeeping: the system's work inside one company. It sees records in the recycle bin too, so a run on a record
   * that was just deleted can still be closed; records themselves are loaded with deleted_at IS NULL.
   */
  private tx<T>(tenantId: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    return this.db.transaction(async (c) => {
      await showDeleted(c);
      return fn(c);
    }, sys(tenantId));
  }

  // ---- events --------------------------------------------------------------------------------------------------------------------

  private async onEvent(job: Job, now: Date) {
    const p = job.payload as AutoEvent;
    if (p.event === 'removed') {
      await this.stopRecord(job.tenantId, p.record_id, 'The record went to the recycle bin');
      return;
    }
    if (p.event === 'entered') return this.onEntered(job.tenantId, p, now);
    return this.onTrigger(job.tenantId, p, now);
  }

  private async loopGuard(c: Q, recordId: string): Promise<boolean> {
    const n = (await c.query(`SELECT count(*)::int AS n FROM automation_runs WHERE record_id = $1 AND created_at > clock_timestamp() - interval '10 minutes'`, [recordId])).rows[0].n;
    return n >= LOOP_LIMIT;
  }

  /** A record entered a stage: its other runs stop (unless one was waiting for this stage), and the stage's rules start. */
  private async onEntered(tenantId: string, p: AutoEvent, now: Date) {
    const resume: string[] = [];
    let started: string | null = null;
    await this.tx(tenantId, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`automation:${p.record_id}`]);
      const rec = await loadRecord(c, p.entity, p.record_id);
      if (!rec) return;
      const stage = String(p.data.stage);
      const stages = await stagesOf(c, p.entity, pipelineOf(p.entity, rec));
      const here = stages.find((s) => s.key === stage);
      const restart = typeof p.data.restart === 'string';
      // Restarted by hand: only where it still is. Nothing carries on, a rule waiting for this very stage included.
      if (restart && stageOf(p.entity, rec) !== stage) return;
      // A run waiting for this stage carries on.
      const waits = restart ? [] : (await c.query(
        `SELECT s.id, s.run_id, s.wait_stages FROM automation_steps s JOIN automation_runs r ON r.id = s.run_id
          WHERE s.record_id = $1 AND s.status = 'waiting' AND s.rule_type = ANY($2::text[]) AND r.status = 'active'`,
        [p.record_id, WAITS]
      )).rows;
      for (const w of waits) {
        const list = (w.wait_stages ?? []) as string[];
        if (list.includes(stage) || (list.includes('*final') && here && here.semantic !== 'open')) {
          await c.query(`UPDATE automation_steps SET status = 'done', message = $2, finished_at = $3 WHERE id = $1`, [w.id, `The record reached “${here?.name ?? stage}”`, now.toISOString()]);
          resume.push(w.run_id);
        }
      }
      await this.stopRecord(tenantId, p.record_id, restart ? `Restarted by ${p.data.restart}` : `Moved to “${here?.name ?? 'another stage'}”`, resume, c as PoolClient);
      // They go on because of this move, so what led to it is what leads to their next rules.
      if (resume.length) await c.query(`UPDATE automation_runs SET chain = $2 WHERE id = ANY($1::uuid[])`, [resume, p.chain ?? []]);
      // The record has moved on since this event: a later event starts that stage's rules.
      if (stageOf(p.entity, rec) !== stage) return;
      const rules = (await c.query(
        `SELECT id, type, name, with_previous FROM automation_rules
          WHERE entity = $1 AND kind = 'rule' AND enabled AND stage = $2 AND pipeline_id IS NOT DISTINCT FROM $3::uuid ORDER BY position, created_at`,
        [p.entity, stage, pipelineOf(p.entity, rec)]
      )).rows;
      if (!rules.length) return;
      const looping = await this.loopGuard(c, p.record_id);
      const run = (await c.query(
        `INSERT INTO automation_runs (tenant_id, entity, record_id, pipeline_id, stage, status, stop_reason, started_at, finished_at, chain)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $6 = 'stopped' THEN now() END, $9) RETURNING id`,
        [tenantId, p.entity, p.record_id, pipelineOf(p.entity, rec), stage, looping ? 'stopped' : 'active',
         looping ? 'Stopped: rules moved this record between stages too often. Check for two rules that undo each other.' : null,
         // When it entered, by the database's clock, never later than this sweep's "now" (the two clocks differ by a few ms).
         p.at && new Date(p.at).getTime() < now.getTime() ? p.at : now.toISOString(), p.chain ?? []]
      )).rows[0].id as string;
      let block = 0;
      for (const [i, r] of rules.entries()) {
        if (i > 0 && !r.with_previous) block++;
        await c.query(
          `INSERT INTO automation_steps (tenant_id, run_id, record_id, rule_id, rule_type, rule_name, position, block, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [tenantId, run, p.record_id, r.id, r.type, r.name, i, block, looping ? 'stopped' : 'pending']
        );
      }
      if (!looping) started = run;
    });
    for (const run of [...resume, ...(started ? [started] : [])]) await this.advance(tenantId, run, now);
  }

  /** Starts the next block of a run when the one before it has finished: works out each step's time and queues it. */
  async advance(tenantId: string, runId: string, now: Date): Promise<void> {
    for (let guard = 0; guard < 100; guard++) {
      const again = await this.tx(tenantId, async (c) => {
        const run = (await c.query(`SELECT * FROM automation_runs WHERE id = $1 FOR UPDATE`, [runId])).rows[0];
        if (!run || run.status !== 'active') return false;
        const steps = (await c.query(`SELECT * FROM automation_steps WHERE run_id = $1 ORDER BY position`, [runId])).rows;
        if (steps.some((s) => s.status === 'waiting' || s.status === 'running')) return false;
        const pending = steps.filter((s) => s.status === 'pending');
        if (!pending.length) {
          await c.query(`UPDATE automation_runs SET status = 'done', finished_at = $2 WHERE id = $1`, [runId, now.toISOString()]);
          return false;
        }
        const block = Math.min(...pending.map((s) => s.block as number));
        const first = steps.every((s) => s.status === 'pending');
        // Delays count from the record entering the stage, and later blocks from the moment the block before them finished.
        const base = first ? new Date(run.started_at) : now;
        const rec = await loadRecord(c, run.entity, run.record_id);
        if (!rec) {
          await this.stopRecord(tenantId, run.record_id, 'The record was not found', [], c as PoolClient);
          return false;
        }
        const time = await companyTime(c);
        const away = rec.owner_id ? (await c.query(`SELECT away_until::text AS d FROM member_away WHERE user_id = $1`, [rec.owner_id])).rows[0]?.d ?? null : null;
        const stages = await stagesOf(c, run.entity, pipelineOf(run.entity, rec));
        const here = stages.find((s) => s.key === stageOf(run.entity, rec));
        let queued = 0;
        for (const s of pending.filter((x) => x.block === block)) {
          const rule = s.rule_id ? (await c.query(`SELECT * FROM automation_rules WHERE id = $1`, [s.rule_id])).rows[0] : null;
          const set = (status: string, msg: string | null, err: string | null = null) =>
            c.query(`UPDATE automation_steps SET status = $2, message = $3, error = $4, finished_at = CASE WHEN $2 IN ('done','failed','skipped') THEN $5::timestamptz END WHERE id = $1`,
              [s.id, status, msg, err, now.toISOString()]);
          if (!rule || !rule.enabled) {
            await set('skipped', 'The rule was removed or turned off');
            continue;
          }
          if (WAITS.includes(rule.type)) {
            const list = [...((rule.settings.stages ?? []) as string[]).map(String), ...(rule.settings.any_final ? ['*final'] : [])];
            if (!list.length) {
              await set('failed', null, 'Choose the stages to wait for');
              continue;
            }
            if (here && (list.includes(here.key) || (list.includes('*final') && here.semantic !== 'open'))) {
              await set('done', 'The record is already there');
              continue;
            }
            await c.query('SAVEPOINT wait_copy');
            try {
              await c.query(`UPDATE automation_steps SET status = 'waiting', wait_stages = $2, message = 'Waiting for the record to reach the stage' WHERE id = $1`, [s.id, list]);
              await c.query('RELEASE SAVEPOINT wait_copy');
              queued++;
            } catch (err: any) {
              await c.query('ROLLBACK TO SAVEPOINT wait_copy');
              if (err?.code !== '23505') throw err;
              await set('skipped', 'Already waiting on this record: a second waiting copy is refused');
            }
            continue;
          }
          const due = dueAt(rule.timing as Timing, { base, record: rec, schedule: time.schedule, daysOff: time.daysOff, ownerAwayUntil: away });
          if ('error' in due) {
            await set('failed', null, due.error);
            continue;
          }
          // A time already passed (the record arrived late) runs at once.
          const at = due.at.getTime() < now.getTime() ? now : due.at;
          // After a wait only the rule itself is left in the chain: a deal copied on its close date gives a copy whose date has come too.
          const waits = at.getTime() - now.getTime() >= CHAIN_BREAK_MS;
          if (!waits && (run.chain as string[]).includes(rule.id)) {
            await set('skipped', 'Not run again: this rule led here itself, and would have gone on for ever');
            continue;
          }
          await c.query(`UPDATE automation_steps SET status = 'waiting', run_at = $2 WHERE id = $1`, [s.id, at.toISOString()]);
          await this.queue.enqueue({ tenantId, kind: 'automation.step', payload: { step_id: s.id, waits, chain: waits ? [rule.id] : [...(run.chain as string[]), rule.id] }, runAt: at, key: `step:${s.id}`, maxAttempts: 1 }, c as PoolClient);
          queued++;
        }
        // Nothing to wait for in this block (every step finished at once): go straight on to the next.
        return queued === 0;
      });
      if (!again) return;
    }
  }

  // ---- steps ---------------------------------------------------------------------------------------------------------------------

  private async onStep(job: Job, now: Date) {
    const stepId = job.payload.step_id as string;
    const tenantId = job.tenantId;
    const claimed = await this.tx(tenantId, async (c) => {
      const s = (await c.query(
        `SELECT s.*, r.status AS run_status, r.entity, r.stage FROM automation_steps s JOIN automation_runs r ON r.id = s.run_id WHERE s.id = $1 FOR UPDATE OF s`,
        [stepId]
      )).rows[0];
      if (!s) return null;
      if (s.status === 'running') {
        // Claimed again after the server stopped part-way: it may have acted already, so it is not repeated.
        await c.query(`UPDATE automation_steps SET status = 'failed', error = $2, finished_at = $3 WHERE id = $1`,
          [stepId, 'Stopped part-way (the server restarted). Not repeated, so nothing is done twice. Check the record.', now.toISOString()]);
        return { s, skip: true };
      }
      if (s.status !== 'waiting') return null;
      if (s.run_status !== 'active') {
        await c.query(`UPDATE automation_steps SET status = 'stopped', finished_at = $2 WHERE id = $1`, [stepId, now.toISOString()]);
        return null;
      }
      await c.query(`UPDATE automation_steps SET status = 'running', started_at = $2 WHERE id = $1`, [stepId, now.toISOString()]);
      return { s, skip: false };
    });
    if (!claimed) return;
    if (!claimed.skip) {
      const s = claimed.s;
      const out = await this.runStep(tenantId, s.entity as AutoEntity, s.record_id, s.rule_id, s.run_id, now, (job.payload.chain as string[] | undefined) ?? [s.rule_id].filter(Boolean));
      await this.tx(tenantId, async (c) => {
        await c.query(
          `UPDATE automation_steps SET status = $2, message = $3, error = $4, result = $5, run_as = $6, finished_at = $7 WHERE id = $1`,
          [stepId, out.status, out.message ? short(out.message) : null, out.error ? short(out.error) : null, out.result ? JSON.stringify(out.result) : null, out.runAs, now.toISOString()]
        );
        // The rules after a wait are not in one go with what came before it.
        if (job.payload.waits) await c.query(`UPDATE automation_runs SET chain = '{}' WHERE id = $1`, [s.run_id]);
        // "Change stage", "Change pipeline", converting or deleting: the record moved on, so the rest of this run stops.
        if (out.stop) {
          await c.query(`UPDATE automation_runs SET status = 'stopped', stop_reason = $2, finished_at = $3 WHERE id = $1 AND status = 'active'`, [s.run_id, short(out.stop, 300), now.toISOString()]);
          await c.query(`UPDATE automation_steps SET status = 'stopped', message = $2, finished_at = $3 WHERE run_id = $1 AND status IN ('pending', 'waiting')`, [s.run_id, short(out.stop), now.toISOString()]);
        }
      });
    }
    await this.advance(tenantId, claimed.s.run_id, now);
  }

  /** The person a rule acts as: its "on behalf of" person, else the record's owner. Never the system. */
  private async actor(c: Q, rule: Record<string, any>, rec: Record<string, any>): Promise<{ id: string } | { error: string }> {
    const id = rule.run_as ?? rec.owner_id ?? null;
    if (!id) return { error: 'Nobody to act as: the record has no owner and the rule has no “on behalf of” person' };
    const m = (await c.query(`SELECT COALESCE(full_name, email) AS name, status FROM tenant_members() WHERE id = $1`, [id])).rows[0];
    if (!m || m.status !== 'active') return { error: `${m?.name ?? 'The person the rule acts as'} is no longer an active member of this company` };
    return { id };
  }

  /** Earlier rules' results in this run, for {{result.<rule id>.<key>}}. */
  private async scope(c: Q, rec: Record<string, any>, runId: string | null, now: Date, entity: AutoEntity, settings: unknown): Promise<Scope> {
    const rel = await related(c, rec);
    const results: Record<string, Record<string, unknown>> = {};
    if (runId) {
      for (const r of (await c.query(`SELECT rule_id, result FROM automation_steps WHERE run_id = $1 AND status = 'done' AND result IS NOT NULL AND rule_id IS NOT NULL ORDER BY position`, [runId])).rows) {
        results[r.rule_id] = r.result;
      }
    }
    const stages = await stagesOf(c, entity, pipelineOf(entity, rec));
    const stage = stages.find((s) => s.key === stageOf(entity, rec)) ?? null;
    return { record: rec, ...rel, ...(await valuesFor(c, settings, entity, pipelineOf(entity, rec))), stage, result: results, today: istParts(now).date };
  }

  private async runStep(tenantId: string, entity: AutoEntity, recordId: string, ruleId: string | null, runId: string, now: Date, chain: string[]) {
    type Done = { status: 'done' | 'failed' | 'skipped'; message?: string; error?: string; result?: Record<string, unknown>; stop?: string; runAs: string | null };
    const prep = await this.tx(tenantId, async (c) => {
      const rule = ruleId ? (await c.query(`SELECT * FROM automation_rules WHERE id = $1`, [ruleId])).rows[0] : null;
      if (!rule || !rule.enabled) return { done: { status: 'skipped', message: 'The rule was removed or turned off', runAs: null } as Done };
      const rec = await loadRecord(c, entity, recordId);
      if (!rec) return { done: { status: 'failed', error: 'The record was not found (deleted?)', runAs: null } as Done };
      const who = await this.actor(c, rule, rec);
      if ('error' in who) return { done: { status: 'failed', error: who.error, runAs: null } as Done };
      if (!meets(await bindConditions(c, rule.conditions as Conditions, rec, entity, pipelineOf(entity, rec)), rec, now)) return { done: { status: 'skipped', message: 'Its conditions were not met', runAs: who.id } as Done };
      const def = defOf('rule', rule.type);
      if (!def || def.status !== 'ready') return { done: { status: 'failed', error: def?.note ?? 'This rule cannot run', runAs: who.id } as Done };
      const raw = withDefaults(def, rule.settings);
      const scope = await this.scope(c, rec, runId, now, entity, raw);
      const time = await companyTime(c);
      return { rule, rec, who: who.id, settings: fillSettings(raw, scope) as Record<string, any>, raw, scope, time };
    });
    if ('done' in prep) return prep.done as Done;
    const x: X = {
      tenantId, userId: prep.who, entity, recordId, record: prep.rec, s: prep.settings, ruleId, runId, now, test: false,
      schedule: prep.time.schedule, daysOff: prep.time.daysOff, raw: prep.raw, scope: prep.scope,
    };
    try {
      const out: Outcome = await causedBy.run({ chain, by: ruleId }, () => this.exec.run(prep.rule.type, x));
      return { status: out.skipped ? 'skipped' : 'done', message: out.message, result: out.result, stop: out.stop, runAs: prep.who } as Done;
    } catch (err) {
      return { status: 'failed', error: err instanceof Error ? err.message : String(err), runAs: prep.who } as Done;
    }
  }

  // ---- triggers ------------------------------------------------------------------------------------------------------------------

  private matches(t: Record<string, any>, data: Record<string, any>): boolean {
    const s = t.settings ?? {};
    switch (t.type) {
      case 'field_changed': {
        const want = (Array.isArray(s.fields) ? s.fields : s.fields ? [s.fields] : []).map(String);
        const got = (data.fields ?? []) as string[];
        return want.length === 0 ? got.length > 0 : want.some((f: string) => got.includes(f));
      }
      case 'document_created':
        return !s.template_key || s.template_key === data.template_key;
      case 'form_submitted':
        return !s.form_id || s.form_id === data.form_id;
      case 'chat_accepted_time':
        return Number(data.seconds ?? 0) > Number(s.seconds ?? 0);
      case 'chat_message':
        return !!s.phrase && String(data.text ?? '').toLowerCase().includes(String(s.phrase).toLowerCase().trim());
      default:
        return true;
    }
  }

  /**
   * Something happened to a record: a trigger on a later stage (or an earlier one, when it may move records back) moves the record
   * there, as the trigger's person (default: the owner). With several, the furthest stage wins. The move passes on what led here; a
   * trigger needs no guard of its own, since it never hears of a stage, so every way back to it goes through a rule or a workflow.
   */
  private async onTrigger(tenantId: string, p: AutoEvent, now: Date) {
    const plan = await this.tx(tenantId, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`automation:${p.record_id}`]);
      const rec = await loadRecord(c, p.entity, p.record_id);
      if (!rec) return null;
      const triggers = (await c.query(
        `SELECT * FROM automation_rules WHERE entity = $1 AND kind = 'trigger' AND type = $2 AND enabled AND pipeline_id IS NOT DISTINCT FROM $3::uuid ORDER BY position`,
        [p.entity, p.event, pipelineOf(p.entity, rec)]
      )).rows;
      if (!triggers.length) return null;
      const stages = await stagesOf(c, p.entity, pipelineOf(p.entity, rec));
      const cur = stages.findIndex((s) => s.key === stageOf(p.entity, rec));
      const met: typeof triggers = [];
      for (const t of triggers) {
        if (this.matches(t, p.data) && meets(await bindConditions(c, t.conditions as Conditions, rec, p.entity, pipelineOf(p.entity, rec)), rec, now)) met.push(t);
      }
      const pick = met
        .map((t) => ({ t, pos: stages.findIndex((s) => s.key === t.stage) }))
        .filter(({ t, pos }) => pos >= 0 && pos !== cur && (pos > cur || t.settings?.allow_back === true))
        .sort((a, b) => b.pos - a.pos)[0];
      if (!pick) return null;
      const looping = await this.loopGuard(c, p.record_id);
      const run = (await c.query(
        `INSERT INTO automation_runs (tenant_id, entity, record_id, pipeline_id, stage, source, status, stop_reason, started_at, finished_at)
         VALUES ($1, $2, $3, $4, $5, 'trigger', $6, $7, $8, $8) RETURNING id`,
        [tenantId, p.entity, p.record_id, pipelineOf(p.entity, rec), pick.t.stage, looping ? 'stopped' : 'done', looping ? 'Stopped: moved between stages too often' : null, now.toISOString()]
      )).rows[0].id as string;
      const step = (await c.query(
        `INSERT INTO automation_steps (tenant_id, run_id, record_id, rule_id, rule_type, rule_name, position, block, status, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, 0, 0, $7, $8) RETURNING id`,
        [tenantId, run, p.record_id, pick.t.id, pick.t.type, pick.t.name, looping ? 'stopped' : 'running', now.toISOString()]
      )).rows[0].id as string;
      if (looping) return null;
      const who = await this.actor(c, pick.t, rec);
      const time = await companyTime(c);
      return { rec, t: pick.t, step, who, time, target: stages[pick.pos] };
    });
    if (!plan) return;
    let status = 'done';
    let message: string | null = null;
    let error: string | null = null;
    if ('error' in plan.who) {
      status = 'failed';
      error = plan.who.error;
    } else {
      const userId = plan.who.id;
      const x: X = {
        tenantId, userId, entity: p.entity, recordId: p.record_id, record: plan.rec, s: {}, ruleId: plan.t.id, runId: null, now, test: false,
        schedule: plan.time.schedule, daysOff: plan.time.daysOff,
      };
      try {
        const move = () => this.exec.moveTo(x, plan.t.stage, `Moved by the trigger “${plan.t.name}”`);
        await causedBy.run({ chain: p.chain ?? [], by: null }, () => requestWho.run({ tenantId, userId }, move));
        message = `Moved it to “${plan.target.name}”`;
      } catch (err) {
        status = 'failed';
        error = err instanceof Error ? err.message : String(err);
      }
    }
    await this.tx(tenantId, (c) =>
      c.query(`UPDATE automation_steps SET status = $2, message = $3, error = $4, run_as = $5, finished_at = $6 WHERE id = $1`, [
        plan.step, status, message, error ? short(error) : null, 'error' in plan.who ? null : plan.who.id, now.toISOString(),
      ])
    );
  }
}

/** Runs the automation sweep every 15 seconds (and once at start). */
@Injectable()
export class AutomationTimer implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private prunedAt = 0;

  constructor(private engine: AutomationEngine, private queue: PgJobQueue) {}

  onModuleInit() {
    if (process.env.AUTOMATION_WORKER === 'off') return;
    const tick = () => {
      if (this.running) return;
      this.running = true;
      // Once a day is plenty for clearing out old jobs.
      if (Date.now() - this.prunedAt > 86_400_000) {
        this.prunedAt = Date.now();
        this.queue.prune(new Date()).catch((err) => console.error('Job clean-up failed:', err instanceof Error ? err.message : err));
      }
      this.engine
        .sweep()
        .catch((err) => console.error('Automation failed:', err instanceof Error ? err.message : err))
        .finally(() => {
          this.running = false;
        });
    };
    tick();
    this.timer = setInterval(tick, 15_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
