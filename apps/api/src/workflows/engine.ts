import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { showDeleted } from '../common/recycle.js';
import { CHAIN_BREAK_MS, causedBy, requestWho } from '../common/request-context.js';
import { companyTime } from '../automation/company-time.js';
import { AutomationEngine } from '../automation/engine.js';
import { meets, type Conditions } from '../automation/conditions.js';
import { FIELDS, defOf } from '../automation/catalogue.js';
import { PgJobQueue, type Job } from '../automation/queue.js';
import { istParts } from '../automation/timing.js';
import { canLoop, called, EXCLUDED_RULE_TYPES, innerSteps, loopOver, MAX_MOVES, type State, type Step } from './catalogue.js';
import { nextTaskNumber } from '../tasks/task-number.js';
import { loadRecord, related, LINK, isAutoEntity, isWorkflowEntity, RECORD_TABLE, type WorkflowEntity } from './records.js';
import { fillRule, fillValue, fillWords, peopleValue, offsetFrom, type WorkflowScope } from './values.js';
import { bindConditions, valuesFor } from '../automation/company-values.js';

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
const sys = (tenantId: string) => ({ tenantId, system: true as const });
/** How an approval is decided: every approver at once, any one of them, or one after another. */
const approvalMode = (def: Step | undefined): 'all' | 'any' | 'turn' => {
  const m = def?.settings?.mode;
  return m === 'any' || m === 'turn' ? m : 'all';
};
const recordName = (rec: Record<string, any> | null) =>
  String(rec?.name ?? (rec?.first_name ? [rec.first_name, rec.last_name].filter(Boolean).join(' ') : null) ?? rec?.invoice_number ?? '').slice(0, 120);
/** A block's own definition: kept on it in a state-based run, and by its place in a step-by-step one. */
const defOfStep = (step: Record<string, any>, stepsSnapshot: unknown): Step => (step.def ?? (stepsSnapshot as Step[])[step.step_index]) as Step;
const short = (s: unknown, n = 1000) => String(s as string).slice(0, n);
/** How many records one loop block goes through. */
const LOOP_MAX = 100;
/** How long one loop may take. Every job is on a lease (queue.ts): one still at work when it runs out would be taken for lost. */
const LOOP_MS = 120_000;

/** What an acting block did. */
type Done = { status: 'done' | 'failed' | 'skipped' | 'stopped'; message?: string; error?: string; result?: Record<string, unknown>; who?: string | null };
/** What a loop did with one record, block by block. */
export type Round = { id: string; blocks: { type: string; name: string; status: Done['status']; said: string }[] };
/** Kept on a loop's step as its result, record by record, so the history can tell each one's story, also after a restart part-way. */
export type LoopResult = { entity: WorkflowEntity; rounds: Round[] };

/** People who are no longer here, in words. */
const gone = (names: string[]) => (names.length === 1 ? `${names[0]} is no longer an active member of this company` : `${names[0]} and ${names.length - 1} more are no longer active members of this company`);

/** A loop in one sentence: how many records it ran on, which it could not do and why, and what it left out. */
function loopSays(rounds: Round[], more: boolean, left: number, stopped: boolean): Done {
  const count = (r: Round) => r.blocks.filter((b) => b.status === 'done').length;
  const why = (list: Round[]) => list[0].blocks.find((b) => b.status !== 'done')?.said ?? '';
  const many = (n: number) => `${n} ${n === 1 ? 'record' : 'records'}`;
  const partly = rounds.filter((r) => count(r) > 0 && count(r) < r.blocks.length);
  const none = rounds.filter((r) => !count(r));
  const ran = rounds.length - none.length;
  const say = [`Ran it on ${many(ran)}${partly.length ? `, ${ran === 1 ? 'only partly' : `${partly.length} of them only partly`} (${why(partly)})` : ''}`];
  if (none.length) say.push(`${none.length} could not be done (${why(none)})`);
  if (left) say.push(stopped ? `stopped before the other ${left}` : `there was no time for the other ${left}`);
  if (more) say.push(`more than ${LOOP_MAX} matched, so the rest were left out`);
  if (stopped) return { status: 'stopped', message: say.join('; ') };
  if (!none.length || ran) return { status: 'done', message: say.join('; ') };
  if (none.some((r) => r.blocks.some((b) => b.status === 'failed'))) return { status: 'failed', error: `None of the ${many(none.length)} could be done: ${why(none)}` };
  return { status: 'skipped', message: `Nothing was done on the ${many(none.length)}: ${why(none)}` };
}

/**
 * The workflow run engine (CRM-46). A run is a sequential walk over its definition's steps, frozen at the moment the run
 * started (workflow_runs.steps_snapshot), so editing the workflow later never changes a run under way.
 *
 * It shares the phase 7 automation engine's job queue (crm_jobs): this class registers its own job kinds
 * ('workflow.event', 'workflow.step') on that engine's single worker, rather than running a second sweep against the same
 * table, which would have the two engines claim and drop each other's jobs. 'rule' blocks call straight into
 * AutomationEngine's AutomationExecutors, so "send a notification", "change the responsible person" and the rest of the
 * phase 7 catalogue are never reimplemented here.
 *
 * A state-based run (kind "states") uses the same steps, jobs and approvals: entering a state adds that state's blocks to the run and
 * points the cursor at them. When they are done the run waits in the state; see enterState for the ways out.
 *
 * Never without end: a workflow is not started again by its own changes to a record, nor, in one go, by anything it set off (a deal it
 * added, a rule or another workflow it woke). workflow_runs.chain holds what led to the run, itself included; a wait of a minute or
 * more, or a person's decision, empties it.
 *
 * Inline blocks (condition, set_variable) run immediately, inside the bookkeeping transaction, while the run row is held
 * FOR UPDATE. Acting blocks (set_field, notification, task, rule, loop, wait, approval) get their own
 * workflow_run_steps row and job, keyed on that row's id so a retried event can never enqueue the same step twice.
 */
@Injectable()
export class WorkflowEngine {
  private loopMs = LOOP_MS;

  constructor(private db: DatabaseService, private automation: AutomationEngine, private queue: PgJobQueue) {
    automation.register('workflow.event', (job, now) => this.onEvent(job, now));
    automation.register('workflow.step', (job, now) => this.onStep(job, now));
    automation.register('workflow.timeout', (job, now) => this.onTimeout(job, now));
  }

  private tx<T>(tenantId: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    return this.db.transaction(async (c) => {
      await showDeleted(c);
      return fn(c);
    }, sys(tenantId));
  }

  /** Runs due jobs now (tests move the clock; production relies on AutomationEngine's own 15s timer, which drains every
   * registered kind, this one included). */
  sweep(now: Date = new Date(), tenants?: string[]): Promise<number> {
    return this.automation.sweep(now, tenants);
  }

  /** One change to a run at a time, whoever makes it: a block finishing, a decision, a button, a time limit or a stop. */
  private async lockRun(c: Q, runId: string) {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`workflow-run:${runId}`]);
  }

  /** One active run of a workflow on a record at a time. The caller holds the record's lock. */
  private async runningOn(c: Q, workflowId: string, recordId: string): Promise<boolean> {
    return (await c.query(`SELECT 1 FROM workflow_runs WHERE workflow_id = $1 AND record_id = $2 AND status = 'active'`, [workflowId, recordId])).rows.length > 0;
  }

  /** What follows a wait or a person's decision is not in one go with what came before it. */
  private async breakChain(c: Q, runId: string) {
    await c.query(`UPDATE workflow_runs SET chain = '{}' WHERE id = $1`, [runId]);
  }

  private async createRun(c: Q, tenantId: string, d: Record<string, any>, recordId: string, actorId: string | null, now: Date, ledBy: string[]): Promise<string> {
    const vars: Record<string, unknown> = {};
    for (const v of (d.variables ?? []) as { key: string; value: unknown }[]) vars[v.key] = v.value ?? null;
    const states = d.kind === 'states' ? (d.states as State[]) : null;
    const steps = states ? [] : (d.steps as Step[]);
    const run = (await c.query(
      `INSERT INTO workflow_runs (tenant_id, workflow_id, workflow_name, entity, record_id, steps_snapshot, states_snapshot, variables, actor_id, run_as, started_at, chain)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
      [tenantId, d.id, d.name, d.entity, recordId, JSON.stringify(steps), states ? JSON.stringify(states) : null, JSON.stringify(vars), actorId, d.run_as, now.toISOString(), [...ledBy, d.id]]
    )).rows[0];
    for (const [i, s] of steps.entries()) {
      await c.query(`INSERT INTO workflow_run_steps (tenant_id, run_id, step_index, step_type, step_name, status) VALUES ($1, $2, $3, $4, $5, 'pending')`, [tenantId, run.id, i, s.type, s.name]);
    }
    if (states) await this.enterState(c, run, states[0].id, now);
    return run.id;
  }

  // ---- starting a run --------------------------------------------------------------------------------------------------------

  private async onEvent(job: Job, now: Date) {
    const p = job.payload as { event: 'create' | 'change' | 'removed'; entity: WorkflowEntity; record_id: string; fields: string[]; actor: string | null; chain?: string[]; by?: string | null };
    const chain = p.chain ?? [];
    const tenantId = job.tenantId;
    if (p.event === 'removed') {
      await this.stopRecord(tenantId, p.record_id, 'The record was removed', now);
      return;
    }
    const started: string[] = [];
    await this.tx(tenantId, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`workflow:${p.record_id}`]);
      const rec = await loadRecord(c, p.entity, p.record_id);
      if (!rec) return;
      const defs = (await c.query(
        `SELECT * FROM workflow_definitions WHERE tenant_id = $1 AND entity = $2 AND start_mode = $3 AND enabled AND deleted_at IS NULL ORDER BY created_at`,
        [tenantId, p.entity, p.event]
      )).rows;
      for (const d of defs) {
        if (chain.includes(d.id)) continue;
        if (p.event === 'change') {
          if (p.by === d.id) continue;
          const want = (d.start_fields ?? []) as string[];
          if (want.length && !want.some((f) => p.fields.includes(f))) continue;
        }
        if (!meets(await bindConditions(c, d.start_conditions as Conditions, rec, p.entity, null), rec, now)) continue;
        if (await this.runningOn(c, d.id, p.record_id)) continue;
        const run = await this.createRun(c, tenantId, d, p.record_id, p.actor, now, chain);
        started.push(run);
      }
    });
    for (const run of started) await this.advance(tenantId, run, now);
  }

  /** Starts a run by hand ("Run" on a record). */
  async start(tenantId: string, workflowId: string, entity: WorkflowEntity, recordId: string, actorId: string, now: Date = new Date()): Promise<string> {
    const run = await this.tx(tenantId, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`workflow:${recordId}`]);
      const d = (await c.query(`SELECT * FROM workflow_definitions WHERE tenant_id = $1 AND id = $2 AND entity = $3 AND deleted_at IS NULL`, [tenantId, workflowId, entity])).rows[0];
      if (!d) throw new NotFoundException('That workflow was not found');
      const rec = await loadRecord(c, entity, recordId);
      if (!rec) throw new NotFoundException('That record was not found');
      if (await this.runningOn(c, workflowId, recordId)) throw new BadRequestException(`“${d.name}” is already running on this record`);
      return this.createRun(c, tenantId, d, recordId, actorId, now, []);
    });
    await this.advance(tenantId, run, now);
    return run;
  }

  /** Stops every active run on a record (the recycle bin, "stop this run"). */
  stopRecord(tenantId: string, recordId: string, reason: string, now: Date) {
    return this.stopRuns(tenantId, 'record_id', recordId, reason, now);
  }

  /** Stops one run by hand. */
  stopRun(tenantId: string, runId: string, reason: string, now: Date = new Date()) {
    return this.stopRuns(tenantId, 'id', runId, reason, now);
  }

  private async stopRuns(tenantId: string, column: 'id' | 'record_id', value: string, reason: string, now: Date) {
    await this.tx(tenantId, async (c) => {
      for (const r of (await c.query(`SELECT id FROM workflow_runs WHERE ${column} = $1 AND status = 'active' ORDER BY id`, [value])).rows) await this.lockRun(c, r.id);
      const runs = (await c.query(
        `UPDATE workflow_runs SET status = 'stopped', stop_reason = $2, finished_at = $3 WHERE ${column} = $1 AND status = 'active' RETURNING id`,
        [value, short(reason, 300), now.toISOString()]
      )).rows.map((r) => r.id as string);
      if (runs.length) {
        await c.query(`UPDATE workflow_run_steps SET status = 'stopped', message = $2, finished_at = $3 WHERE run_id = ANY($1::uuid[]) AND status IN ('pending', 'waiting')`, [runs, short(reason), now.toISOString()]);
        for (const id of runs) await this.closeTasks(c, 'run_step_id IN (SELECT id FROM workflow_run_steps WHERE run_id = $1)', id, now);
      }
    });
  }

  /** Ends a run that cannot go on, and everything in it that was still to happen. */
  private async failRun(c: Q, runId: string, reason: string, now: Date) {
    await c.query(`UPDATE workflow_runs SET status = 'failed', stop_reason = $2, finished_at = $3 WHERE id = $1 AND status = 'active'`, [runId, short(reason, 300), now.toISOString()]);
    await c.query(`UPDATE workflow_run_steps SET status = 'stopped', finished_at = $2 WHERE run_id = $1 AND status = 'pending'`, [runId, now.toISOString()]);
  }

  // ---- states ---------------------------------------------------------------------------------------------------------------

  /**
   * Moves a state-based run into a state. What the old state still had to do is dropped: its waiting blocks, its approvals (their tasks
   * are closed) and its time limit, whose job finds the run has moved on. Returns false when the run ended instead.
   * The caller holds the run's lock and has checked that no block is running.
   */
  private async enterState(c: Q, run: Record<string, any>, stateId: string, now: Date): Promise<boolean> {
    const state = (run.states_snapshot as State[]).find((s) => s.id === stateId);
    if (!state) {
      await this.failRun(c, run.id, 'The next state is not in this workflow', now);
      return false;
    }
    const left = (await c.query(`UPDATE workflow_run_steps SET status = 'stopped', message = 'The state was left', finished_at = $2 WHERE run_id = $1 AND status IN ('pending', 'waiting') RETURNING id`, [run.id, now.toISOString()])).rows;
    for (const s of left) await this.closeTasks(c, 'run_step_id = $1', s.id, now);
    const moves = (await c.query(`SELECT moves FROM workflow_runs WHERE id = $1`, [run.id])).rows[0].moves as number;
    if (moves >= MAX_MOVES) {
      await this.failRun(c, run.id, `It changed state ${MAX_MOVES} times without finishing: the states lead round in a circle`, now);
      return false;
    }
    const first = (await c.query(`SELECT COALESCE(max(step_index) + 1, 0)::int AS n FROM workflow_run_steps WHERE run_id = $1`, [run.id])).rows[0].n as number;
    for (const [i, s] of state.steps.entries()) {
      await c.query(`INSERT INTO workflow_run_steps (tenant_id, run_id, step_index, step_type, step_name, status, def, state_name) VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7)`,
        [run.tenant_id, run.id, first + i, s.type, s.name, JSON.stringify(s), state.name]);
    }
    await c.query(`UPDATE workflow_runs SET state = $2, cursor = $3, moves = moves + 1 WHERE id = $1`, [run.id, state.id, first]);
    if (state.timeout) {
      await this.queue.enqueue({ tenantId: run.tenant_id, kind: 'workflow.timeout', payload: { run_id: run.id, move: moves + 1 }, runAt: offsetFrom(now, state.timeout), key: `workflow-timeout:${run.id}:${moves + 1}` }, c as PoolClient);
    }
    return true;
  }

  /** Writes a move into the run's story: who pressed which button, or that the time limit passed. */
  private async noteMove(c: Q, run: Record<string, any>, type: 'button' | 'timeout', name: string, message: string, by: string | null, now: Date) {
    await c.query(
      `INSERT INTO workflow_run_steps (tenant_id, run_id, step_index, step_type, step_name, status, message, run_as, state_name, finished_at)
       SELECT $1, $2, COALESCE(max(step_index) + 1, 0), $3, $4, 'done', $5, $6, $7, $8 FROM workflow_run_steps WHERE run_id = $2`,
      [run.tenant_id, run.id, type, short(name, 200), short(message), by, (run.states_snapshot as State[]).find((s) => s.id === run.state)?.name ?? null, now.toISOString()]
    );
  }

  /** A state's time limit passed. If the run has moved on since, there is nothing to do. */
  private async onTimeout(job: Job, now: Date) {
    const { run_id: runId, move } = job.payload as { run_id: string; move: number };
    const moved = await this.tx(job.tenantId, async (c) => {
      await this.lockRun(c, runId);
      const run = (await c.query(`SELECT * FROM workflow_runs WHERE id = $1 FOR UPDATE`, [runId])).rows[0];
      if (!run || run.status !== 'active' || run.moves !== move) return false;
      const state = (run.states_snapshot as State[]).find((s) => s.id === run.state);
      if (!state?.timeout) return false;
      // A block at work is let finish: the limit is looked at again a minute later.
      if ((await c.query(`SELECT 1 FROM workflow_run_steps WHERE run_id = $1 AND status = 'running'`, [runId])).rows.length) {
        await this.queue.enqueue({ tenantId: job.tenantId, kind: 'workflow.timeout', payload: job.payload, runAt: new Date(now.getTime() + 60_000), key: `workflow-timeout:${runId}:${move}:${now.getTime()}` }, c as PoolClient);
        return false;
      }
      const { amount, unit } = state.timeout;
      await this.noteMove(c, run, 'timeout', 'Time limit', `Nothing moved it on in ${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`, null, now);
      await this.breakChain(c, runId);
      return this.enterState(c, run, state.timeout.to, now);
    });
    if (moved) await this.advance(job.tenantId, runId, now);
  }

  /** The buttons this person may press now on an active state-based run. */
  async buttonsFor(tenantId: string, runId: string, userId: string, canEdit: boolean): Promise<{ id: string; label: string; to: string }[]> {
    return this.tx(tenantId, async (c) => {
      const run = (await c.query(`SELECT * FROM workflow_runs WHERE id = $1`, [runId])).rows[0];
      return run?.status === 'active' ? this.allowed(c, run, userId, canEdit) : [];
    });
  }

  private async allowed(c: Q, run: Record<string, any>, userId: string, canEdit: boolean) {
    const states = (run.states_snapshot ?? []) as State[];
    const buttons = states.find((s) => s.id === run.state)?.buttons ?? [];
    if (!buttons.length) return [];
    const rec = await loadRecord(c, run.entity, run.record_id);
    if (!rec) return [];
    const scope = await this.scope(c, run.entity, rec, run, new Date(), buttons);
    return buttons
      .filter((b) => (b.who.length ? peopleValue(b.who, scope, '').includes(userId) : canEdit))
      .map((b) => ({ id: b.id, label: b.label, to: states.find((s) => s.id === b.to)?.name ?? '' }));
  }

  /** Presses a button: the run leaves its state for the button's. `state` is the one the person was looking at. */
  async press(tenantId: string, runId: string, userId: string, canEdit: boolean, buttonId: string, state: string | null, now: Date = new Date()): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await this.lockRun(c, runId);
      const run = (await c.query(`SELECT * FROM workflow_runs WHERE id = $1 FOR UPDATE`, [runId])).rows[0];
      if (!run || run.status !== 'active') throw new Error('This workflow is no longer running');
      if (state && run.state !== state) throw new Error('It has already moved to another state. Look again before you choose.');
      const button = (run.states_snapshot as State[] | null)?.find((s) => s.id === run.state)?.buttons.find((b) => b.id === buttonId);
      if (!button) throw new Error('That button is not here any more');
      if (!(await this.allowed(c, run, userId, canEdit)).some((b) => b.id === buttonId)) throw new Error('This button is for other people');
      if ((await c.query(`SELECT 1 FROM workflow_run_steps WHERE run_id = $1 AND status = 'running'`, [runId])).rows.length) throw new Error('A block is at work right now. Try again in a moment.');
      const who = (await c.query(`SELECT COALESCE(full_name, email) AS n FROM tenant_members() WHERE id = $1`, [userId])).rows[0]?.n ?? 'someone';
      await this.noteMove(c, run, 'button', button.label, `Pressed by ${who}`, userId, now);
      await this.breakChain(c, runId);
      await this.enterState(c, run, button.to, now);
    });
    await this.advance(tenantId, runId, now);
  }

  // ---- the scope a block's values see ----------------------------------------------------------------------------------------

  /** `used`: the settings to fill in, so the company's variables and constants in them are read. */
  private async scope(c: Q, entity: WorkflowEntity, record: Record<string, any>, run: Record<string, any>, now: Date, used: unknown): Promise<WorkflowScope> {
    const rel = await related(c, entity, record);
    const actor = run.actor_id ? (await c.query(`SELECT id, COALESCE(full_name, email) AS name, email FROM tenant_members() WHERE id = $1`, [run.actor_id])).rows[0] ?? null : null;
    return { record, ...rel, ...(await valuesFor(c, used, entity, null)), stage: null, result: {}, today: istParts(now).date, var: run.variables ?? {}, actor };
  }

  /** The person a block acts as: its own "on behalf of", else the workflow's, else the record's owner, else who started the run. */
  private async who(c: Q, tenantId: string, scope: WorkflowScope, runAsSetting: unknown, workflowRunAs: string | null, record: Record<string, any>, actorId: string | null): Promise<{ id: string; name: string } | { error: string }> {
    let id: string | null = null;
    if (runAsSetting) id = peopleValue(Array.isArray(runAsSetting) ? runAsSetting : [runAsSetting], scope, actorId ?? '')[0] ?? null;
    id = id ?? workflowRunAs ?? record.owner_id ?? actorId ?? null;
    if (!id) return { error: 'Nobody to act as: choose a person, or give the record an owner' };
    const m = (await c.query(`SELECT COALESCE(full_name, email) AS name, status FROM tenant_members() WHERE id = $1`, [id])).rows[0];
    if (!m || m.status !== 'active') return { error: gone([m?.name ?? 'That person']) };
    return { id, name: m.name };
  }

  // ---- advancing a run ---------------------------------------------------------------------------------------------------------

  async advance(tenantId: string, runId: string, now: Date): Promise<void> {
    // Ends by itself: a run has at most 100 blocks, or 100 moves between states of at most 100 blocks each.
    for (;;) {
      const again = await this.tx(tenantId, async (c) => {
        await this.lockRun(c, runId);
        const run = (await c.query(`SELECT * FROM workflow_runs WHERE id = $1 FOR UPDATE`, [runId])).rows[0];
        if (!run || run.status !== 'active') return false;
        const steps = (await c.query(`SELECT * FROM workflow_run_steps WHERE run_id = $1 ORDER BY step_index`, [runId])).rows;
        if (steps.some((s) => s.status === 'waiting' || s.status === 'running')) return false;
        const current = steps.find((s) => s.step_index === run.cursor);
        const state = (run.states_snapshot as State[] | null)?.find((s) => s.id === run.state);
        if (!current) {
          // The state's blocks are done: a final state ends the run, any other waits for its way out.
          if (state && !state.final) return false;
          await c.query(`UPDATE workflow_runs SET status = 'done', finished_at = $2 WHERE id = $1`, [runId, now.toISOString()]);
          return false;
        }
        const def = defOfStep(current, run.steps_snapshot);
        const finishRecord = async () => {
          const rec = await loadRecord(c, run.entity, run.record_id);
          if (!rec) {
            await c.query(`UPDATE workflow_run_steps SET status = 'stopped', message = 'The record was not found', finished_at = $2 WHERE id = $1`, [current.id, now.toISOString()]);
            await c.query(`UPDATE workflow_runs SET status = 'stopped', stop_reason = 'The record was not found', finished_at = $2 WHERE id = $1`, [runId, now.toISOString()]);
            return null;
          }
          return rec;
        };
        const advanceCursor = async () => c.query(`UPDATE workflow_runs SET cursor = cursor + 1 WHERE id = $1`, [runId]);
        const stopRun = async (reason: string, status: 'stopped' | 'failed' | 'done' = 'stopped') =>
          c.query(`UPDATE workflow_runs SET status = $2, stop_reason = $3, finished_at = $4 WHERE id = $1`, [runId, status, short(reason, 300), now.toISOString()]);
        const finishStep = async (status: string, message: string | null, error: string | null = null) =>
          c.query(`UPDATE workflow_run_steps SET status = $2, message = $3, error = $4, finished_at = $5 WHERE id = $1`, [current.id, status, message ? short(message) : null, error ? short(error) : null, now.toISOString()]);

        // Inline blocks: evaluated immediately, holding the run row.
        if (def.type === 'goto') {
          const to = (run.states_snapshot as State[] | null)?.find((s) => s.id === def.settings.state);
          await finishStep(to ? 'done' : 'failed', to ? `Went to “${to.name}”` : null, to ? null : 'Choose the state to go to');
          return this.enterState(c, run, String(def.settings.state ?? ''), now);
        }
        if (def.type === 'condition') {
          const rec = await finishRecord();
          if (!rec) return false;
          const ok = meets(await bindConditions(c, (def.settings.conditions ?? []) as Conditions, rec, run.entity, null), rec, now);
          if (!ok && state) {
            // Here an unmet condition ends the state's blocks, not the run.
            const to = (run.states_snapshot as State[]).find((s) => s.id === def.settings.else_to);
            await finishStep('done', `The condition was not met: ${to ? `went to “${to.name}”` : 'the rest of this state was left out'}`);
            if (to) return this.enterState(c, run, to.id, now);
            await c.query(`UPDATE workflow_run_steps SET status = 'skipped', finished_at = $2 WHERE run_id = $1 AND status = 'pending'`, [runId, now.toISOString()]);
            await c.query(`UPDATE workflow_runs SET cursor = $2 WHERE id = $1`, [runId, steps[steps.length - 1].step_index + 1]);
            return true;
          }
          await finishStep(ok ? 'done' : 'stopped', ok ? 'The condition was met' : 'The condition was not met: the workflow stopped here');
          if (!ok) {
            await stopRun('The condition was not met', 'done');
            return false;
          }
          await advanceCursor();
          return true;
        }
        if (def.type === 'set_variable') {
          const rec = await finishRecord();
          if (!rec) return false;
          const scope = await this.scope(c, run.entity, rec, run, now, def.settings);
          const key = String(def.settings.key ?? '').trim();
          if (!key) {
            await finishStep('failed', null, 'Choose a variable name');
            await advanceCursor();
            return true;
          }
          const raw = def.settings.value;
          const val = raw && typeof raw === 'object' && 'amount' in (raw as object) ? offsetFrom(now, raw).toISOString() : fillValue(raw, scope);
          await c.query(`UPDATE workflow_runs SET variables = jsonb_set(variables, $2, $3::jsonb, true) WHERE id = $1`, [runId, `{${key}}`, JSON.stringify(val ?? null)]);
          await finishStep('done', `Set “${key}”`);
          await advanceCursor();
          return true;
        }

        // Everything else acts through a service, as a chosen person: its own job, so the bookkeeping transaction never
        // waits on (or holds a lock through) a side effect.
        const at = def.type === 'wait' ? offsetFrom(now, def.settings) : now;
        if (at.getTime() - now.getTime() >= CHAIN_BREAK_MS) await this.breakChain(c, runId);
        await c.query(`UPDATE workflow_run_steps SET status = 'waiting', run_at = $2 WHERE id = $1`, [current.id, at.toISOString()]);
        if (def.type !== 'approval') {
          await this.queue.enqueue({ tenantId, kind: 'workflow.step', payload: { run_step_id: current.id }, runAt: at, key: `workflow-step:${current.id}`, maxAttempts: 1 }, c as PoolClient);
          return false;
        }
        // Approvals are resumed by a decision (the API), not by the clock: build them now, inline, still holding the run.
        const rec = await finishRecord();
        if (!rec) return false;
        const scope = await this.scope(c, run.entity, rec, run, now, def.settings);
        const whoRes = await this.who(c, tenantId, scope, def.settings.run_as, run.run_as, rec, run.actor_id);
        const approvers = peopleValue(def.settings.approvers, scope, 'id' in whoRes ? whoRes.id : '');
        if (!approvers.length) {
          await finishStep('failed', null, 'Choose who approves');
          await this.failRun(c, runId, 'Nobody was chosen to approve', now);
          return false;
        }
        const mode = approvalMode(def);
        const active = (await c.query(`SELECT id, COALESCE(full_name, email) AS name, status FROM tenant_members() WHERE id = ANY($1::uuid[])`, [approvers])).rows;
        const isActive = (id: string) => active.some((m) => m.id === id && m.status === 'active');
        // "Any one" can go on without someone who left; "every" and "in turn" never could, so the run says so now.
        const asked = mode === 'any' ? approvers.filter(isActive) : approvers;
        const left = asked.find((id) => !isActive(id));
        if (!asked.length || left) {
          const reason = gone([active.find((m) => m.id === (left ?? approvers[0]))?.name ?? 'An approver']);
          await finishStep('failed', null, reason);
          await this.failRun(c, runId, reason, now);
          return false;
        }
        const by = 'id' in whoRes ? whoRes.id : null;
        await c.query(`UPDATE workflow_run_steps SET run_as = $2 WHERE id = $1`, [current.id, by]);
        for (const [i, id] of asked.entries()) {
          await c.query(`INSERT INTO workflow_approvals (tenant_id, run_step_id, approver_id, sequence) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [tenantId, current.id, id, i]);
        }
        for (const id of mode === 'turn' ? asked.slice(0, 1) : asked) await this.askApprover(c, tenantId, current.id, id);
        await c.query(`UPDATE workflow_run_steps SET message = 'Waiting for approval' WHERE id = $1`, [current.id]);
        return false;
      });
      if (!again) return;
    }
  }

  // ---- executing one acting step (its own job) ---------------------------------------------------------------------------------

  private async onStep(job: Job, now: Date) {
    const stepId = job.payload.run_step_id as string;
    const tenantId = job.tenantId;
    const claimed = await this.tx(tenantId, async (c) => {
      const runId = (await c.query(`SELECT run_id FROM workflow_run_steps WHERE id = $1`, [stepId])).rows[0]?.run_id as string | undefined;
      if (!runId) return null;
      await this.lockRun(c, runId);
      const s = (await c.query(
        `SELECT s.*, r.status AS run_status, r.entity, r.steps_snapshot, r.variables, r.actor_id, r.run_as, r.record_id, r.workflow_id, r.chain
           FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id WHERE s.id = $1 FOR UPDATE OF s`,
        [stepId]
      )).rows[0];
      if (!s) return null;
      if (s.status === 'running') {
        await c.query(`UPDATE workflow_run_steps SET status = 'failed', error = $2, finished_at = $3 WHERE id = $1`,
          [stepId, 'Stopped part-way (the server restarted). Not repeated. Check the record.', now.toISOString()]);
        // The run ends too: advancing would queue this same step again under a key that already exists, and hang for ever.
        await this.failRun(c, s.run_id, 'A block stopped part-way (the server restarted)', now);
        return null;
      }
      if (s.status !== 'waiting') return null;
      if (s.run_status !== 'active') {
        await c.query(`UPDATE workflow_run_steps SET status = 'stopped', finished_at = $2 WHERE id = $1`, [stepId, now.toISOString()]);
        return null;
      }
      await c.query(`UPDATE workflow_run_steps SET status = 'running', started_at = $2 WHERE id = $1`, [stepId, now.toISOString()]);
      return { s };
    });
    if (!claimed) return;
    {
      const s = claimed.s;
      const def = defOfStep(s, s.steps_snapshot);
      const out = await causedBy.run({ chain: s.chain, by: s.workflow_id }, () =>
        def.type === 'loop'
          ? this.runLoop(tenantId, s.entity as WorkflowEntity, s.record_id, def, { ...s.variables }, s.actor_id, s.run_as, stepId, now)
          : this.runAction(tenantId, s.entity as WorkflowEntity, s.record_id, def, { ...s.variables }, s.actor_id, s.run_as, now));
      await this.tx(tenantId, async (c) => {
        await this.lockRun(c, s.run_id);
        await c.query(`UPDATE workflow_run_steps SET status = $2, message = $3, error = $4, result = $5, run_as = $6, finished_at = $7 WHERE id = $1`,
          [stepId, out.status, out.message ? short(out.message) : null, out.error ? short(out.error) : null, out.result ? JSON.stringify(out.result) : null, out.who ?? null, now.toISOString()]);
        if (out.status === 'failed') {
          await this.failRun(c, s.run_id, out.error ?? 'A block failed', now);
        } else {
          await c.query(`UPDATE workflow_runs SET cursor = cursor + 1 WHERE id = $1 AND cursor = $2 AND status = 'active'`, [s.run_id, s.step_index]);
        }
      });
    }
    await this.advance(tenantId, claimed.s.run_id, now);
  }

  /** What an acting block does. Reuses AutomationExecutors for lead/deal/quote/invoice where that fits ('rule' blocks, and
   * set_field there, which needs the phase 7 catalogue's field validation); contacts and companies, which have no automation
   * catalogue of their own, go through their services directly. */
  private async runAction(tenantId: string, entity: WorkflowEntity, recordId: string, def: Step, variables: Record<string, unknown>, actorId: string | null, workflowRunAs: string | null, now: Date): Promise<Done> {
    const exec = this.automation.exec;
    return this.tx(tenantId, async (c) => {
      const rec = await loadRecord(c, entity, recordId);
      if (!rec) return { status: 'failed', error: 'The record was not found (deleted?)' } as Done;
      const scope = await this.scope(c, entity, rec, { variables, actor_id: actorId }, now, def.settings);
      const whoRes = await this.who(c, tenantId, scope, def.settings.run_as, workflowRunAs, rec, actorId);
      if ('error' in whoRes) return { status: 'failed', error: whoRes.error } as Done;
      const who = whoRes.id;
      const time = await companyTime(c);
      const base = { tenantId, userId: who, entity: isAutoEntity(entity) ? entity : 'deal', recordId, record: rec, s: {}, ruleId: null, runId: null, now, test: false, schedule: time.schedule, daysOff: time.daysOff } as const;

      try {
        if (def.type === 'rule') {
          if (!isAutoEntity(entity)) return { status: 'failed', error: '“Run an automation rule” only works on leads, deals, quotes and invoices', who } as Done;
          const type = String(def.settings.rule_type ?? '');
          const d = defOf('rule', type);
          if (!d || d.status !== 'ready' || EXCLUDED_RULE_TYPES.has(type)) return { status: 'failed', error: 'Choose a rule that can run', who } as Done;
          const raw = (def.settings.settings ?? {}) as Record<string, unknown>;
          const out = await exec.run(type, { ...base, s: fillRule(raw, scope), raw, scope });
          return { status: out.skipped ? 'skipped' : 'done', message: out.message, result: out.result, who } as Done;
        }

        if (def.type === 'notification') {
          const to = peopleValue(def.settings.to, scope, who);
          if (!to.length) return { status: 'failed', error: 'Choose who to tell', who } as Done;
          const text = fillWords(def.settings.text, scope).trim().slice(0, 1000);
          if (!text) return { status: 'failed', error: 'Write the message', who } as Done;
          const members = (await c.query(`SELECT id, COALESCE(full_name, email) AS name, status FROM tenant_members() WHERE id = ANY($1::uuid[])`, [to])).rows;
          const here = to.filter((id) => members.some((m) => m.id === id && m.status === 'active'));
          const left = to.filter((id) => !here.includes(id)).map((id) => (members.find((m) => m.id === id)?.name as string | undefined) ?? 'Someone chosen');
          // Someone who left cannot be told. That does not hold up the blocks after this one, but it is said.
          if (!here.length) return { status: 'skipped', message: `Nobody was told: ${gone(left)}`, who } as Done;
          // No userId here (matching r_notify in executors.ts): the notice comes from no one, so it is never filtered
          // out when it is sent to the same person the block acts as.
          await exec.notifications.notify({ tenantId }, here, { type: 'automation', title: text, link: LINK(entity, recordId) });
          return { status: 'done', message: `Told ${here.length} ${here.length === 1 ? 'person' : 'people'}${left.length ? `; ${gone(left)}` : ''}`, who } as Done;
        }

        if (def.type === 'task') {
          const title = fillWords(def.settings.title, scope).trim().slice(0, 500);
          if (!title) return { status: 'failed', error: 'Give the task a title', who } as Done;
          const responsible = peopleValue(def.settings.responsible, scope, who)[0] ?? who;
          const observers = peopleValue(def.settings.observers, scope, who).filter((o) => o !== responsible);
          const deadline = offsetFrom(now, def.settings.due_in ?? { amount: 1, unit: 'days' });
          const t = await exec.tasks.createTask({ tenantId, userId: who }, {
            title, description: fillWords(def.settings.description, scope) || undefined, responsible_id: responsible,
            watcher_ids: observers, deadline: deadline.toISOString(), related_type: entity === 'quote' ? 'invoice' : entity, related_id: recordId,
          }, { system: true });
          return { status: 'done', message: `Created the task “${title}”`, result: { task_id: t.id }, who } as Done;
        }

        if (def.type === 'set_field') {
          const fields = (def.settings.fields && typeof def.settings.fields === 'object' ? def.settings.fields : {}) as Record<string, unknown>;
          const filled = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, fillValue(v, scope)]));
          if (isAutoEntity(entity)) {
            const out = await exec.run('modify_item', { ...base, s: { fields: filled } });
            return { status: 'done', message: out.message, who } as Done;
          }
          const allowed = FIELDS[entity].filter((f) => f.editable).map((f) => f.key);
          const patch: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(filled)) {
            if (k.startsWith('custom.')) {
              patch.custom = { ...(patch.custom as Record<string, unknown> | undefined), [k.slice(7)]: v === '' ? null : v };
              continue;
            }
            if (!allowed.includes(k)) return { status: 'failed', error: `“${k}” cannot be changed`, who } as Done;
            patch[k] = v === '' ? null : v;
          }
          if (!Object.keys(patch).length) return { status: 'failed', error: 'Choose at least one field', who } as Done;
          // As the person, so their role and the record's history count here as they do for the other kinds.
          await requestWho.run({ tenantId, userId: who }, async () => {
            if (entity === 'contact') await exec.contacts.updateContact(tenantId, recordId, patch as any, who);
            else await exec.companies.updateCompany(tenantId, recordId, patch as any, who);
          });
          const names = new Map((await c.query(`SELECT code, label FROM custom_fields WHERE code = ANY($1::text[])`, [Object.keys(filled).filter((k) => k.startsWith('custom.')).map((k) => k.slice(7))])).rows.map((r) => [`custom.${r.code}`, r.label as string]));
          return { status: 'done', message: `Changed ${Object.keys(filled).map((k) => FIELDS[entity].find((f) => f.key === k)?.label ?? names.get(k) ?? k).join(', ')}`, who } as Done;
        }

        if (def.type === 'wait') return { status: 'done', message: 'Waited', who } as Done;

        return { status: 'failed', error: 'This block cannot run yet', who } as Done;
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        // "Your role does not let you" is about the person the block acts as, not whoever reads the history.
        return { status: 'failed', error: err instanceof ForbiddenException ? `Acting as ${whoRes.name}: ${error}` : error, who } as Done;
      }
    });
  }

  /**
   * A loop: its blocks, in order, on every record whose field equals the value. The records are chosen before the first block runs, so what a
   * block changes neither adds nor drops one. A block that cannot run on a record holds up neither the blocks after it nor the other records;
   * what each record got is kept as it goes, on the loop's own step.
   */
  private async runLoop(tenantId: string, entity: WorkflowEntity, recordId: string, def: Step, variables: Record<string, unknown>, actorId: string | null, workflowRunAs: string | null, stepId: string, now: Date): Promise<Done> {
    try {
      const found = await this.tx(tenantId, async (c) => {
        const rec = await loadRecord(c, entity, recordId);
        if (!rec) return { error: 'The record was not found (deleted?)' };
        const over = loopOver(def, entity);
        if (!isWorkflowEntity(over)) return { error: 'Choose which records to loop over' };
        // The field is a column name in the query, so only the catalogue's own names are let through (CRM-46).
        const field = String(def.settings.field ?? '');
        const custom = /^custom\.(cf_[0-9a-f]{10})$/.exec(field)?.[1];
        if (!custom && !FIELDS[over].some((f) => f.key === field)) return { error: 'Choose a field to match' };
        const given = fillValue(def.settings.value, await this.scope(c, entity, rec, { variables, actor_id: actorId }, now, def.settings.value));
        const value = given === null || given === undefined ? '' : String(given as string).trim();
        if (!value) return { over, ids: [] as string[], blank: true };
        const only = RECORD_TABLE[over] === 'invoices' ? ` AND invoice_type = '${over}'` : '';
        // Capitals and spaces around it make no difference, as in a condition.
        const rows = (await c.query(
          `SELECT id FROM ${RECORD_TABLE[over]} WHERE lower(btrim(${custom ? `custom->>'${custom}'` : `${field}::text`})) = lower($1) AND deleted_at IS NULL${only} ORDER BY created_at, id LIMIT ${LOOP_MAX + 1}`, [value]
        )).rows;
        return { over, ids: rows.map((r) => r.id as string), blank: false };
      });
      if ('error' in found) return { status: 'failed', error: found.error };
      const { over, ids } = found;
      const inner = innerSteps(def);
      if (!inner.length) return { status: 'done', message: 'There is no block inside the loop, so nothing was done' };
      if (found.blank) return { status: 'done', message: 'Ran it on 0 records: there was nothing to match, the value is empty on this record' };

      const todo = ids.slice(0, LOOP_MAX);
      const result: LoopResult = { entity: over, rounds: [] };
      const started = Date.now();
      let active = true;
      for (const id of todo) {
        if (!active || Date.now() - started > this.loopMs) break;
        const blocks: Round['blocks'] = [];
        for (const x of inner) {
          const one: Done = canLoop(x.type)
            ? await this.runAction(tenantId, over, id, { ...x, settings: x.settings ?? {} }, variables, actorId, workflowRunAs, now).catch((err) => ({ status: 'failed', error: err instanceof Error ? err.message : String(err) }))
            : { status: 'failed', error: `${called(x)} cannot run inside a loop` };
          blocks.push({ type: x.type, name: short(x.name ?? '', 200), status: one.status, said: short(one.error ?? one.message ?? '', 300) });
        }
        result.rounds.push({ id, blocks });
        // Kept as it goes: if the server stops here, the history still says which records were done. A run stopped meanwhile ends the loop.
        const run = await this.db.query(`UPDATE workflow_run_steps s SET result = $2 FROM workflow_runs r WHERE s.id = $1 AND r.id = s.run_id RETURNING r.status`, [stepId, JSON.stringify(result)], sys(tenantId));
        active = run.rows[0]?.status === 'active';
      }
      const left = todo.length - result.rounds.length;
      return { ...loopSays(result.rounds, ids.length > LOOP_MAX, left, !active && left > 0), result };
    } catch (err) {
      return { status: 'failed', error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** What to call a record on screen, for people who may not open it. */
  nameOf(tenantId: string, entity: WorkflowEntity, id: string): Promise<string> {
    return this.tx(tenantId, async (c) => recordName(await loadRecord(c, entity, id)));
  }

  // ---- approvals: decided through the API, not the clock ----------------------------------------------------------------------

  /** Gives one approver the task that asks them, linked to the record, and tells them. */
  private async askApprover(c: Q, tenantId: string, stepId: string, approverId: string) {
    const s = (await c.query(`SELECT s.run_as, r.entity, r.record_id, r.workflow_name FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id WHERE s.id = $1`, [stepId])).rows[0];
    const rec = await loadRecord(c, s.entity, s.record_id);
    const name = recordName(rec);
    const task = (await c.query(
      `INSERT INTO tasks (tenant_id, number, title, description, status, responsible_id, created_by, deadline, related_type, related_id, board_position)
       SELECT $1, $8::int, $2, $3, 'new', $4, $5, NULL, $6, $7, extract(epoch FROM clock_timestamp()) RETURNING id`,
      [tenantId, `Approve: ${s.workflow_name}`, `Approval needed for the ${s.entity} "${name}". Approve or reject it on the Tasks page, under "Waiting for your approval".`,
        approverId, s.run_as ?? approverId, s.entity === 'quote' ? 'invoice' : s.entity, s.record_id, await nextTaskNumber(c, tenantId)]
    )).rows[0];
    await c.query(`UPDATE workflow_approvals SET task_id = $3 WHERE run_step_id = $1 AND approver_id = $2`, [stepId, approverId, task.id]);
  }

  /** Closes the tasks of the matching approvals, so nobody is left with a question that no longer matters. */
  private async closeTasks(c: Q, which: string, value: string, now: Date) {
    await c.query(
      `UPDATE tasks SET status = 'done', completed_at = $2 WHERE status <> 'done' AND id IN (SELECT task_id FROM workflow_approvals WHERE ${which} AND task_id IS NOT NULL)`,
      [value, now.toISOString()]
    );
  }

  async decide(tenantId: string, approvalId: string, userId: string, approve: boolean, comment: string | null): Promise<void> {
    const now = new Date();
    const runId = await this.tx(tenantId, async (c) => {
      // Two people deciding at once take their turns here.
      const run = (await c.query(`SELECT s.run_id FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id WHERE a.id = $1`, [approvalId])).rows[0];
      if (run) await this.lockRun(c, run.run_id);
      const step = (await c.query(
        `SELECT s.*, r.status AS run_status, r.steps_snapshot, r.states_snapshot FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id
          WHERE s.id = (SELECT run_step_id FROM workflow_approvals WHERE id = $1) FOR UPDATE OF s`, [approvalId]
      )).rows[0];
      const a = (await c.query(`SELECT * FROM workflow_approvals WHERE id = $1 AND approver_id = $2 AND status = 'pending' FOR UPDATE`, [approvalId, userId])).rows[0];
      if (!a || !step || step.status !== 'waiting' || step.run_status !== 'active') throw new Error('There is nothing of yours to decide here');
      const def = defOfStep(step, step.steps_snapshot);
      const mode = approvalMode(def);
      const before = (await c.query(`SELECT id, approver_id, sequence, status FROM workflow_approvals WHERE run_step_id = $1 ORDER BY sequence`, [step.id])).rows;
      if (mode === 'turn' && before.some((x) => x.status === 'pending' && x.sequence < a.sequence)) throw new Error('It is not your turn yet: someone before you has still to decide');
      await c.query(`UPDATE workflow_approvals SET status = $2, comment = $3, decided_at = $4 WHERE id = $1`, [approvalId, approve ? 'approved' : 'rejected', comment ? short(comment) : null, now.toISOString()]);
      await this.closeTasks(c, 'id = $1', approvalId, now);
      await this.breakChain(c, step.run_id);

      const all = before.map((x) => (x.id === approvalId ? { ...x, status: approve ? 'approved' : 'rejected' } : x));
      const finish = async (approved: boolean) => {
        await this.closeTasks(c, 'run_step_id = $1', step.id, now);
        // A state-based workflow can say where a "no" leads; then it is an answer, not the end.
        const rejectTo = !approved && (step.states_snapshot as State[] | null)?.find((s) => s.id === def.settings.reject_to);
        await c.query(`UPDATE workflow_run_steps SET status = $2, message = $3, finished_at = $4 WHERE id = $1`,
          [step.id, approved || rejectTo ? 'done' : 'failed', approved ? 'Approved' : rejectTo ? `Rejected: went to “${rejectTo.name}”` : 'Rejected', now.toISOString()]);
        if (rejectTo) {
          const run = (await c.query(`SELECT * FROM workflow_runs WHERE id = $1 FOR UPDATE`, [step.run_id])).rows[0];
          return (await this.enterState(c, run, rejectTo.id, now)) ? (step.run_id as string) : null;
        }
        if (approved) {
          await c.query(`UPDATE workflow_runs SET cursor = cursor + 1 WHERE id = $1 AND cursor = $2 AND status = 'active'`, [step.run_id, step.step_index]);
          return step.run_id as string;
        }
        await c.query(`UPDATE workflow_runs SET status = 'stopped', stop_reason = 'Rejected', finished_at = $2 WHERE id = $1`, [step.run_id, now.toISOString()]);
        await c.query(`UPDATE workflow_run_steps SET status = 'stopped', finished_at = $2 WHERE run_id = $1 AND status = 'pending'`, [step.run_id, now.toISOString()]);
        return null;
      };
      if (mode === 'any') {
        if (approve) return finish(true);
        return all.every((x) => x.status === 'rejected') ? finish(false) : null;
      }
      if (!approve) return finish(false);
      if (all.every((x) => x.status === 'approved')) return finish(true);
      if (mode === 'turn') {
        const next = all.find((x) => x.status === 'pending')!;
        const m = (await c.query(`SELECT COALESCE(full_name, email) AS name, status FROM tenant_members() WHERE id = $1`, [next.approver_id])).rows[0];
        if (m?.status !== 'active') {
          const reason = gone([m?.name ?? 'The next approver']);
          await c.query(`UPDATE workflow_run_steps SET status = 'failed', error = $2, finished_at = $3 WHERE id = $1`, [step.id, reason, now.toISOString()]);
          await this.failRun(c, step.run_id, reason, now);
          return null;
        }
        await this.askApprover(c, tenantId, step.id, next.approver_id);
      }
      return null;
    });
    if (runId) await this.advance(tenantId, runId, now);
  }
}
