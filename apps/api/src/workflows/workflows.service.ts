import { BadRequestException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { canEditSql, requireCan, requireRight, hasRight } from '../common/access.js';
import { FIELDS } from '../automation/catalogue.js';
import { customFields } from '../automation/custom.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { cleanConditions, OPERATORS } from '../automation/conditions.js';
import { RULES, TRIGGERS } from '../automation/catalogue.js';
import { WorkflowEngine } from './engine.js';
import { STEP_TYPES, STEP_LABELS, START_MODES, EXCLUDED_RULE_TYPES, missingIn, validateStates, validateSteps, type State, type Step } from './catalogue.js';
import { WORKFLOW_ENTITIES, type WorkflowEntity } from './records.js';

type Ctx = { tenantId: string; userId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCESS: Record<WorkflowEntity, 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice'> = {
  lead: 'lead', deal: 'deal', contact: 'contact', company: 'company', quote: 'quote', invoice: 'invoice',
};
const RECORD_TABLE = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', quote: 'invoices', invoice: 'invoices' } as const;
/** The state a state-based run (r) is in, by name; NULL for a step-by-step one. */
const STATE_NAME = `(SELECT x->>'name' FROM jsonb_array_elements(COALESCE(r.states_snapshot, '[]')) x WHERE x->>'id' = r.state) AS state_name`;
/** How many workflows one company may build (the "limit reached" state). */
export const WORKFLOW_LIMIT = 50;

function entityOf(v: unknown): WorkflowEntity {
  if (typeof v !== 'string' || !(WORKFLOW_ENTITIES as readonly string[]).includes(v)) throw new BadRequestException('Choose leads, deals, contacts, companies, quotes or invoices');
  return v as WorkflowEntity;
}

/**
 * Managing workflows (CRM-46): building, listing and running them, their runs, and approvals. Building one needs the same
 * "Manage automation rules" right as the phase 7 rule boards (automation.ts); deciding an approval needs only to be the
 * approver (the database's workflow_approvals_decide policy is the real guard; the check here is so the screen can say why
 * a decision was refused instead of a bare database error).
 */
@Injectable()
export class WorkflowsService {
  private cf: CustomFieldsService;
  constructor(private db: DatabaseService, private engine: WorkflowEngine) {
    this.cf = new CustomFieldsService(db);
  }

  /** The stages a "Stage" condition can compare with, by the value stored on the record. */
  private async stages(ctx: Ctx): Promise<Partial<Record<WorkflowEntity, { id: string; name: string }[]>>> {
    const q = async (sql: string) => (await this.db.query(sql, [], ctx)).rows;
    const [lead, deal, docs] = await Promise.all([
      q(`SELECT code AS id, name FROM lead_stages ORDER BY position`),
      q(`SELECT s.id::text AS id, CASE WHEN (SELECT count(*) FROM pipelines) > 1 THEN p.name || ': ' || s.name ELSE s.name END AS name
            FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id ORDER BY p.is_default DESC, p.name, s.position`),
      q(`SELECT id::text AS id, name, kind FROM document_stages ORDER BY position`),
    ]);
    return { lead, deal, quote: docs.filter((s) => s.kind === 'quote'), invoice: docs.filter((s) => s.kind === 'invoice') };
  }

  // ---- building ----------------------------------------------------------------------------------------------------------

  async catalogue(ctx: Ctx) {
    const [people, stages, custom] = await Promise.all([
      this.db.query(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members() WHERE status = 'active' ORDER BY 2`, [], ctx),
      this.stages(ctx),
      this.cf.list(ctx),
    ]);
    return {
      step_types: STEP_TYPES.map((t) => ({ type: t, label: STEP_LABELS[t] })),
      start_modes: START_MODES,
      entities: WORKFLOW_ENTITIES,
      fields: Object.fromEntries(WORKFLOW_ENTITIES.map((e) => [e, [...FIELDS[e], ...customFields(custom.fields.filter((d) => d.entity === e), ctx.userId)].map((f) => (f.type === 'stage' ? { ...f, options: stages[e] ?? [] } : f))])),
      operators: OPERATORS,
      rules: [...RULES, ...TRIGGERS].filter((r) => r.kind === 'rule' && r.status === 'ready' && !EXCLUDED_RULE_TYPES.has(r.type)),
      people: people.rows,
    };
  }

  /** `ready`: it is (to be) turned on, so every block must have what it needs. One that is off can be saved half done. */
  private async validate(ctx: Ctx, entity: WorkflowEntity, body: Record<string, unknown>, kind: 'sequential' | 'states', ready: boolean) {
    // Every custom field, also one kept private from this person: a colleague may have used it here.
    const fields = [...FIELDS[entity], ...customFields(await this.cf.defs(ctx.tenantId, entity))].map((f) => f.key);
    try {
      return this.check(entity, body, fields, kind, ready);
    } catch (err) {
      // What the checks refuse is the person's to fix, never a server error.
      throw err instanceof HttpException ? err : new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  private check(entity: WorkflowEntity, body: Record<string, unknown>, fields: string[], kind: 'sequential' | 'states', ready: boolean) {
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 200) throw new BadRequestException('Give the workflow a name (1-200 characters)');
    const startMode = String(body.start_mode ?? '');
    if (!(START_MODES as readonly string[]).includes(startMode)) throw new BadRequestException('Choose when it starts');
    const startFields = Array.isArray(body.start_fields) ? body.start_fields.map(String).filter((f) => fields.includes(f)) : [];
    const startConditions = cleanConditions(body.start_conditions, fields);
    const states: State[] = kind === 'states' ? validateStates(entity, body.states) : [];
    const steps: Step[] = kind === 'states' ? [] : validateSteps(entity, body.steps ?? []);
    const required = (type: string) => RULES.find((r) => r.type === type)?.settings.filter((s) => s.required) ?? [];
    for (const [s, where] of [...steps.map((x) => [x, ''] as const), ...states.flatMap((st) => st.steps.map((x) => [x, `“${st.name}”, `] as const))]) {
      if (s.type === 'goto' && kind !== 'states') throw new BadRequestException(`“${s.name}” only works in a workflow with states`);
      if (s.type === 'condition') s.settings = { ...s.settings, conditions: cleanConditions(s.settings.conditions, fields) };
      // {{var.<name>}} is only recognised with these characters, so any other name would never be filled in.
      const key = s.type === 'set_variable' ? String(s.settings.key ?? '').trim() : '';
      if (key && !/^[A-Za-z0-9_-]{1,40}$/.test(key)) throw new BadRequestException(`${where}“${s.name}”: a variable's name can have English letters, numbers, - and _, for example budget_ok`);
      const gap = ready ? missingIn(s, required) : null;
      if (gap) throw new BadRequestException(`${where}“${s.name}”: ${gap}. Or turn the workflow off to save it unfinished.`);
      if (s.type === 'rule' && s.settings.rule_type) {
        const type = String(s.settings.rule_type);
        const d = RULES.find((r) => r.type === type && r.status === 'ready' && !EXCLUDED_RULE_TYPES.has(type));
        if (!d || !d.entities.includes(entity as any)) throw new BadRequestException(`${where}“${s.name}”: choose a rule that can run on ${entity === 'company' ? 'companies' : `${entity}s`}`);
      }
    }
    const variables = Array.isArray(body.variables) ? body.variables.filter((v: any) => v && typeof v.key === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(v.key)).slice(0, 50) : [];
    const runAs = typeof body.run_as === 'string' && UUID.test(body.run_as) ? body.run_as : null;
    const description = typeof body.description === 'string' ? body.description.slice(0, 2000) : null;
    return { name, startMode, startFields, startConditions, steps, states, variables, runAs, description };
  }

  async create(ctx: Ctx, body: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'automation', 'build workflows');
    const entity = entityOf(body.entity);
    await requireCan(this.db, ctx, ACCESS[entity], 'read', `You do not have access to ${entity === 'quote' ? 'quotes' : entity === 'company' ? 'companies' : `${entity}s`}`);
    const count = (await this.db.query(`SELECT count(*)::int AS n FROM workflow_definitions WHERE deleted_at IS NULL`, [], ctx)).rows[0].n;
    if (count >= WORKFLOW_LIMIT) throw new BadRequestException(`A company may build up to ${WORKFLOW_LIMIT} workflows`);
    const kind = body.kind === 'states' ? 'states' : 'sequential';
    const enabled = body.enabled !== false;
    const v = await this.validate(ctx, entity, body, kind, enabled);
    const r = await this.db.query(
      `INSERT INTO workflow_definitions (tenant_id, entity, name, description, start_mode, start_fields, start_conditions, steps, variables, run_as, created_by, updated_by, kind, states, enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11, $12, $13, $14) RETURNING id`,
      [ctx.tenantId, entity, v.name, v.description, v.startMode, v.startFields, JSON.stringify(v.startConditions), JSON.stringify(v.steps), JSON.stringify(v.variables), v.runAs, ctx.userId, kind, JSON.stringify(v.states), enabled],
      ctx
    );
    return this.get(ctx, r.rows[0].id);
  }

  async update(ctx: Ctx, id: string, body: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'automation', 'build workflows');
    const existing = await this.get(ctx, id);
    const entity = existing.entity as WorkflowEntity;
    const enabled = body.enabled !== false;
    const v = await this.validate(ctx, entity, body, existing.kind, enabled);
    const r = await this.db.query(
      `UPDATE workflow_definitions SET name = $2, description = $3, start_mode = $4, start_fields = $5, start_conditions = $6, steps = $7,
              variables = $8, run_as = $9, enabled = $10, updated_by = $11, states = $12, updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id`,
      [id, v.name, v.description, v.startMode, v.startFields, JSON.stringify(v.startConditions), JSON.stringify(v.steps), JSON.stringify(v.variables), v.runAs, enabled, ctx.userId, JSON.stringify(v.states)],
      ctx
    );
    if (!r.rows.length) throw new NotFoundException('That workflow was not found');
    return this.get(ctx, id);
  }

  async remove(ctx: Ctx, id: string) {
    await requireRight(this.db, ctx, 'automation', 'build workflows');
    const r = await this.db.query(`UPDATE workflow_definitions SET deleted_at = now(), updated_by = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [id, ctx.userId], ctx);
    if (!r.rows.length) throw new NotFoundException('That workflow was not found');
    return { ok: true };
  }

  async list(ctx: Ctx, entityRaw?: unknown) {
    const entity = entityRaw ? entityOf(entityRaw) : null;
    const r = await this.db.query(
      `SELECT d.*, (SELECT count(*)::int FROM workflow_runs r WHERE r.workflow_id = d.id AND r.status = 'active') AS active_runs
         FROM workflow_definitions d WHERE deleted_at IS NULL AND ($1::text IS NULL OR entity = $1) ORDER BY created_at DESC`,
      [entity], ctx
    );
    return r.rows;
  }

  async get(ctx: Ctx, id: string) {
    const r = await this.db.query(`SELECT * FROM workflow_definitions WHERE id = $1 AND deleted_at IS NULL`, [id], ctx);
    if (!r.rows.length) throw new NotFoundException('That workflow was not found');
    return r.rows[0];
  }

  // ---- import / export ------------------------------------------------------------------------------------------------------

  /** A workflow as a file: its blocks, names and settings, but never ids (people, pipelines, stages) from the exporting company. */
  async export(ctx: Ctx, id: string) {
    const d = await this.get(ctx, id);
    return {
      format: 'crm-workflow', version: 1, entity: d.entity, name: d.name, description: d.description, start_mode: d.start_mode,
      start_fields: d.start_fields, start_conditions: d.start_conditions, steps: d.steps, variables: d.variables, kind: d.kind, states: d.states,
    };
  }

  /** Imports a workflow from an exported file: it lands disabled, and every person, pipeline and stage must be re-chosen,
   * because ids from another company (or another company's export of the same file) mean nothing here. */
  async import(ctx: Ctx, body: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'automation', 'build workflows');
    if (body?.format !== 'crm-workflow') throw new BadRequestException('That is not a workflow file');
    const entity = entityOf(body.entity);
    await requireCan(this.db, ctx, ACCESS[entity], 'read', `You do not have access to ${entity}s`);
    const kind = body.kind === 'states' ? 'states' : 'sequential';
    const states = (Array.isArray(body.states) ? (body.states as Record<string, any>[]) : []).map((s) => ({
      ...s,
      steps: this.stripIds(s?.steps),
      buttons: (Array.isArray(s?.buttons) ? s.buttons : []).map((b: Record<string, any>) => {
        const who = (Array.isArray(b?.who) ? b.who : []).map(String);
        const kept = who.filter((w: string) => !UUID.test(w));
        // A button that was for certain people must not open up to everyone because they are unknown here.
        return { ...b, who: who.length && !kept.length ? ['owner'] : kept };
      }),
    }));
    const v = await this.validate(ctx, entity, { ...body, steps: this.stripIds(body.steps), states, run_as: null }, kind, false);
    const r = await this.db.query(
      `INSERT INTO workflow_definitions (tenant_id, entity, name, description, start_mode, start_fields, start_conditions, steps, variables, enabled, created_by, updated_by, kind, states)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, $10, $10, $11, $12) RETURNING id`,
      [ctx.tenantId, entity, `${v.name} (imported)`, v.description, v.startMode, v.startFields, JSON.stringify(v.startConditions), JSON.stringify(v.steps), JSON.stringify(v.variables), ctx.userId, kind, JSON.stringify(v.states)],
      ctx
    );
    return this.get(ctx, r.rows[0].id);
  }

  /** Clears people pickers in imported steps; pipelines and stages are plain text here (CRM-46 has none of its own pickers
   * yet beyond people), so the person re-adding the workflow chooses them again on the designer screen. */
  private stripIds(steps: unknown): unknown {
    if (!Array.isArray(steps)) return [];
    const clear = (v: unknown): unknown => {
      if (typeof v === 'string' && UUID.test(v)) return null;
      if (Array.isArray(v)) return v.map(clear).filter((x) => x !== null);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clear(x)]));
      return v;
    };
    return steps.map((s: any) => ({ ...s, settings: { ...(clear(s.settings) as Record<string, unknown>), fields: s.settings?.fields, conditions: s.settings?.conditions } }));
  }

  // ---- running --------------------------------------------------------------------------------------------------------------

  /** Whether this person may see this record (else "not found") and may change it, which running or stopping a workflow on it needs. */
  private async access(ctx: Ctx, entity: WorkflowEntity, recordId: string): Promise<boolean> {
    if (!UUID.test(recordId)) throw new NotFoundException('Record not found');
    const table = RECORD_TABLE[entity];
    const only = table === 'invoices' ? ` AND x.invoice_type = '${entity}'` : '';
    const r = (await this.db.query(`SELECT ${canEditSql(table, 'x')} AS ok FROM ${table} x WHERE x.id = $1${only}`, [recordId], ctx)).rows[0];
    if (!r) throw new NotFoundException('Record not found');
    return r.ok === true;
  }

  private async mustEdit(ctx: Ctx, entity: WorkflowEntity, recordId: string, what: string) {
    if (!(await this.access(ctx, entity, recordId))) throw new ForbiddenException(`You can see this record but your role does not let you change it, so you cannot ${what}.`);
  }

  async start(ctx: Ctx, workflowId: string, recordId: string) {
    const d = await this.get(ctx, workflowId);
    if (!d.enabled) throw new BadRequestException('This workflow is turned off');
    if (d.start_mode !== 'manual' && !(await hasRight(this.db, ctx, 'automation'))) throw new ForbiddenException('This workflow does not run by hand');
    await this.mustEdit(ctx, d.entity, recordId, 'run a workflow on it');
    return { run_id: await this.engine.start(ctx.tenantId, workflowId, d.entity, recordId, ctx.userId) };
  }

  async runsFor(ctx: Ctx, entityRaw: unknown, recordId: string) {
    const entity = entityOf(entityRaw);
    const canEdit = await this.access(ctx, entity, recordId);
    const runs = (await this.db.query(
      `SELECT id, workflow_id, workflow_name, status, cursor, stop_reason, started_at, finished_at, state, ${STATE_NAME} FROM workflow_runs r WHERE entity = $1 AND record_id = $2
        ORDER BY (status = 'active') DESC, started_at DESC LIMIT 20`,
      [entity, recordId], ctx
    )).rows;
    const ids = runs.map((r) => r.id);
    const steps = (await this.db.query(
      `SELECT id, run_id, step_index, step_type, step_name, state_name, status, message, error, run_at, finished_at FROM workflow_run_steps WHERE run_id = ANY($1::uuid[]) ORDER BY step_index`, [ids], ctx
    )).rows;
    const approvals = (await this.db.query(
      `SELECT a.run_step_id, a.status, a.comment, a.decided_at, COALESCE(m.full_name, m.email) AS name
         FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id LEFT JOIN tenant_members() m ON m.id = a.approver_id
        WHERE s.run_id = ANY($1::uuid[]) ORDER BY a.sequence`, [ids], ctx
    )).rows;
    const buttons = new Map<string, { id: string; label: string; to: string }[]>();
    for (const r of runs) if (r.status === 'active' && r.state) buttons.set(r.id, await this.engine.buttonsFor(ctx.tenantId, r.id, ctx.userId, canEdit));
    return runs.map((r) => {
      const own = steps.filter((s) => s.run_id === r.id).map((s) => ({ ...s, approvals: approvals.filter((a) => a.run_step_id === s.id) }));
      return { ...r, buttons: buttons.get(r.id) ?? [], steps: own, waiting_on: own.find((s) => s.status === 'waiting')?.step_name ?? null };
    });
  }

  /** The Workflows box on a record: its runs, and the workflows a person may start on it by hand. */
  async forRecord(ctx: Ctx, entityRaw: unknown, recordId: string) {
    const entity = entityOf(entityRaw);
    const canRun = await this.access(ctx, entity, recordId);
    const runs = await this.runsFor(ctx, entity, recordId);
    const manual = canRun
      ? (await this.db.query(`SELECT id, name FROM workflow_definitions WHERE entity = $1 AND start_mode = 'manual' AND enabled AND deleted_at IS NULL ORDER BY lower(name)`, [entity], ctx)).rows
      : [];
    return { runs, manual, can_run: canRun };
  }

  async stopRun(ctx: Ctx, runId: string) {
    const r = UUID.test(runId) ? (await this.db.query(`SELECT entity, record_id FROM workflow_runs WHERE id = $1`, [runId], ctx)).rows[0] : null;
    if (!r) throw new NotFoundException('That run was not found');
    await this.mustEdit(ctx, r.entity, r.record_id, 'stop its workflows');
    const who = (await this.db.query(`SELECT COALESCE(full_name, email) AS n FROM tenant_members() WHERE id = $1`, [ctx.userId], ctx)).rows[0]?.n ?? 'someone';
    await this.engine.stopRun(ctx.tenantId, runId, `Stopped by ${who}`);
    return this.forRecord(ctx, r.entity, r.record_id);
  }

  /** Presses one of a state's buttons. The people named on the button may, or, with nobody named, anyone who can change the record. */
  async press(ctx: Ctx, runId: string, body: { button?: unknown; state?: unknown }) {
    const r = UUID.test(runId) ? (await this.db.query(`SELECT entity, record_id FROM workflow_runs WHERE id = $1`, [runId], ctx)).rows[0] : null;
    if (!r) throw new NotFoundException('That run was not found');
    const canEdit = await this.access(ctx, r.entity, r.record_id);
    try {
      await this.engine.press(ctx.tenantId, runId, ctx.userId, canEdit, String(body?.button ?? ''), typeof body?.state === 'string' ? body.state : null);
    } catch (err) {
      throw err instanceof HttpException ? err : new BadRequestException(err instanceof Error ? err.message : String(err));
    }
    return this.forRecord(ctx, r.entity, r.record_id);
  }

  async runs(ctx: Ctx, workflowId?: string) {
    await requireRight(this.db, ctx, 'automation', 'see workflow runs');
    const r = await this.db.query(
      `SELECT id, workflow_id, workflow_name, entity, record_id, status, cursor, stop_reason, started_at, finished_at, ${STATE_NAME},
              CASE entity WHEN 'lead' THEN (SELECT x.name FROM leads x WHERE x.id = r.record_id) WHEN 'deal' THEN (SELECT x.name FROM deals x WHERE x.id = r.record_id)
                          WHEN 'contact' THEN (SELECT concat_ws(' ', x.first_name, x.last_name) FROM contacts x WHERE x.id = r.record_id)
                          WHEN 'company' THEN (SELECT x.name FROM companies x WHERE x.id = r.record_id) ELSE (SELECT x.invoice_number FROM invoices x WHERE x.id = r.record_id) END AS record_name
         FROM workflow_runs r
        WHERE ($1::uuid IS NULL OR workflow_id = $1) ORDER BY started_at DESC LIMIT 200`,
      [workflowId ?? null], ctx
    );
    return r.rows;
  }

  // ---- approvals -------------------------------------------------------------------------------------------------------------

  /** The approvals waiting for me now: visible to me as the approver, whatever my access to the underlying record. One that
   * is still waiting for someone before me ("in turn") is not listed. The record's name comes from the system, because an
   * approver may have no access to the record itself. */
  async myApprovals(ctx: Ctx) {
    const r = await this.db.query(
      `SELECT a.id, a.sequence, a.created_at, r.workflow_name, s.step_name, r.entity, r.record_id
         FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id JOIN workflow_runs r ON r.id = s.run_id
        WHERE a.approver_id = $1 AND a.status = 'pending' AND s.status = 'waiting' AND r.status = 'active'
          AND NOT (COALESCE(s.def, r.steps_snapshot->s.step_index)->'settings'->>'mode' = 'turn'
                   AND EXISTS (SELECT 1 FROM workflow_approvals e WHERE e.run_step_id = a.run_step_id AND e.status = 'pending' AND e.sequence < a.sequence))
        ORDER BY a.created_at`,
      [ctx.userId], { ...ctx, system: true }
    );
    return Promise.all(r.rows.map(async (x) => ({ ...x, record_name: await this.engine.nameOf(ctx.tenantId, x.entity, x.record_id) })));
  }

  async decide(ctx: Ctx, approvalId: string, approve: boolean, comment?: string) {
    try {
      await this.engine.decide(ctx.tenantId, approvalId, ctx.userId, approve, comment ?? null);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
    return { ok: true };
  }
}
