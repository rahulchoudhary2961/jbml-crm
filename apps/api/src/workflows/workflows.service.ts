import { BadRequestException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { canEditSql, requireAutomation, requireCan, requireRight, hasRight } from '../common/access.js';
import { FIELDS, type FieldDef } from '../automation/catalogue.js';
import { customFields } from '../automation/custom.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { cleanConditions, conditionKeys, OPERATORS, type Conditions } from '../automation/conditions.js';
import { VALUE_COLS, conditionProblem, settingsProblem, usableIn, valueRefs, type CompanyValue } from '../automation/company-values.js';
import { RULES, TRIGGERS } from '../automation/catalogue.js';
import { WorkflowEngine, type LoopResult } from './engine.js';
import { STEP_TYPES, STEP_LABELS, START_MODES, EXCLUDED_RULE_TYPES, LOOP_STEPS_MAX, called, canLoop, leftIn, loopOver, problemIn, validateStates, validateSteps, type Known, type State, type Step } from './catalogue.js';
import { MANY, RECORD_TABLE, WORKFLOW_ENTITIES, isWorkflowEntity, type WorkflowEntity } from './records.js';

type Ctx = { tenantId: string; userId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCESS: Record<WorkflowEntity, 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice'> = {
  lead: 'lead', deal: 'deal', contact: 'contact', company: 'company', quote: 'quote', invoice: 'invoice',
};
/** What each kind of record is called on screen, from its row x. */
const NAME_SQL: Record<WorkflowEntity, string> = {
  lead: 'crm_lead_name(x.name, x.first_name, x.last_name, x.salutation, x.company_name)', deal: 'x.name', contact: `crm_person_name(x.first_name, x.last_name, x.salutation)`, company: 'x.name', quote: 'x.invoice_number', invoice: 'x.invoice_number',
};
/** A company's own field. Its name means nothing once the field is removed, or in another company. */
const isCustom = (key: string) => /^custom\.cf_[0-9a-f]{10}(@time)?$/.test(key);
/** The state a state-based run (r) is in, by name; NULL for a step-by-step one. */
const STATE_NAME = `(SELECT x->>'name' FROM jsonb_array_elements(COALESCE(r.states_snapshot, '[]')) x WHERE x->>'id' = r.state) AS state_name`;
/** How many workflows one company may build (the "limit reached" state). */
export const WORKFLOW_LIMIT = 50;

/** What the checks refuse is the person's to fix, never a server error. */
function refusing<T>(check: () => T): T {
  try {
    return check();
  } catch (err) {
    throw err instanceof HttpException ? err : new BadRequestException(err instanceof Error ? err.message : String(err));
  }
}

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
            FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id ORDER BY p.position, p.name, s.position`),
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
      step_types: STEP_TYPES.map((t) => ({ type: t, label: STEP_LABELS[t], in_loop: canLoop(t) })),
      loop_blocks_max: LOOP_STEPS_MAX,
      start_modes: START_MODES,
      entities: WORKFLOW_ENTITIES,
      fields: Object.fromEntries(WORKFLOW_ENTITIES.map((e) => [e, [...FIELDS[e], ...customFields(custom.fields.filter((d) => d.entity === e), ctx.userId)].map((f) => (f.type === 'stage' ? { ...f, options: stages[e] ?? [] } : f))])),
      operators: OPERATORS,
      rules: [...RULES, ...TRIGGERS].filter((r) => r.kind === 'rule' && r.status === 'ready' && !EXCLUDED_RULE_TYPES.has(r.type)),
      people: people.rows,
    };
  }

  /** Every field of a kind of record, also a custom one kept private from this person: a colleague may have used it in a workflow. */
  private async fieldsOf(ctx: Ctx, entity: WorkflowEntity): Promise<FieldDef[]> {
    return [...FIELDS[entity], ...customFields(await this.cf.defs(ctx.tenantId, entity))];
  }

  /** `ready`: it is (to be) turned on, so every block must be able to run. One that is off can be saved half done. */
  private async validate(ctx: Ctx, entity: WorkflowEntity, body: Record<string, unknown>, kind: 'sequential' | 'states', ready: boolean) {
    const own = await this.fieldsOf(ctx, entity);
    const v = refusing(() => this.check(entity, body, own.map((f) => f.key), conditionKeys(own), kind, ready));
    const blocks = [...v.steps.map((s) => ({ s, where: '' })), ...v.states.flatMap((st) => st.steps.map((s) => ({ s, where: `“${st.name}”, ` })))];
    const known: Known = { fields: { [entity]: own }, people: [] };
    // A loop may go through another kind of record. What is in it reads those records, so whoever builds it must be able to see them as well.
    for (const { s } of blocks) {
      const over = s.type === 'loop' ? loopOver(s, entity) : entity;
      if (!isWorkflowEntity(over) || known.fields[over]) continue;
      await requireCan(this.db, ctx, ACCESS[over], 'read', `${called(s)} goes through ${MANY[over]}, which you do not have access to`);
      known.fields[over] = await this.fieldsOf(ctx, over);
    }
    if (!ready) return v;
    known.people = (await this.db.query(`SELECT id, COALESCE(full_name, email) AS name, status = 'active' AS active FROM tenant_members()`, [], ctx)).rows;
    const need = (where: string, problem: string | null) => {
      if (problem) throw new BadRequestException(`${where}: ${problem}. Or turn the workflow off to save it unfinished.`);
    };
    for (const { s, where } of blocks) need(`${where}${called(s)}`, problemIn(s, entity, known));
    for (const st of v.states) for (const b of st.buttons) need(`“${st.name}”, the button “${b.label}”`, leftIn(b.who, known));
    need('The person it acts as', leftIn(v.runAs, known));
    const values = (await this.db.query(`SELECT ${VALUE_COLS} FROM automation_values`, [], ctx)).rows as CompanyValue[];
    need('Starts only if', conditionProblem(v.startConditions, { values: this.usable(values, entity), fields: own }));
    for (const { s, where } of blocks) need(`${where}${called(s)}`, this.valuesIn(s, entity, known, values));
    for (const st of v.states) for (const b of st.buttons) need(`“${st.name}”, the button “${b.label}”`, this.valuesIn({ settings: { who: b.who } } as unknown as Step, entity, known, values));
    return v;
  }

  private usable(values: CompanyValue[], entity: WorkflowEntity) {
    return new Map(values.filter((x) => usableIn(x, entity)).map((x) => [x.id, x]));
  }

  /** Why a block cannot use the company's variables and constants in it (CRM-44), in words, or null. A loop's own blocks act on its records. */
  private valuesIn(step: Step, entity: WorkflowEntity, known: Known, all: CompanyValue[]): string | null {
    const values = this.usable(all, entity);
    const s = step.settings;
    if (step.type === 'loop') {
      const over = loopOver(step, entity) as WorkflowEntity;
      const inner = (Array.isArray(s.steps) ? (s.steps as Step[]) : []).map((x) => this.valuesIn(x, over, known, all)).find(Boolean);
      if (inner) return inner;
    }
    if (valueRefs({ ...s, steps: undefined }).some((id) => !values.has(id))) return 'a variable or constant it uses was deleted or cannot be used here: choose another';
    const check = { values, fields: known.fields[entity] ?? [], other: { modify_contact: FIELDS.contact, modify_company: FIELDS.company, modify_details: FIELDS.details } };
    if (step.type === 'condition') return conditionProblem((s.conditions ?? []) as Conditions, check);
    if (step.type === 'set_field') return settingsProblem('modify_item', [{ key: 'fields', label: 'Fields', type: 'fields' }], s, check);
    if (step.type === 'rule') return settingsProblem(String(s.rule_type ?? ''), RULES.find((r) => r.type === s.rule_type)?.settings ?? [], (s.settings ?? {}) as Record<string, unknown>, check);
    return null;
  }

  private check(entity: WorkflowEntity, body: Record<string, unknown>, fields: string[], checked: string[], kind: 'sequential' | 'states', ready: boolean) {
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 200) throw new BadRequestException('Give the workflow a name (1-200 characters)');
    const startMode = String(body.start_mode ?? '');
    if (!(START_MODES as readonly string[]).includes(startMode)) throw new BadRequestException('Choose when it starts');
    // A custom field that is gone, or is another company's, is kept while the workflow is off: so it can still be imported, opened and turned off.
    const conditions = (raw: unknown, where: string, used: boolean) => {
      const lost = (Array.isArray(raw) ? raw : []).flat().map((x) => String(x?.field ?? '')).filter((f) => isCustom(f) && !checked.includes(f));
      if (lost.length && used) throw new BadRequestException(`${where}: a field it checks is no longer there. Choose another, or turn the workflow off to save it unfinished.`);
      return cleanConditions(raw, [...checked, ...lost]);
    };
    const wanted = Array.isArray(body.start_fields) ? body.start_fields.map(String) : [];
    const startFields = wanted.filter((f) => fields.includes(f) || (!ready && isCustom(f)));
    // With none left it would start on every change, which nobody asked for.
    if (startMode === 'change' && wanted.length && !startFields.length) throw new BadRequestException('The field that starts it is no longer there. Choose again what starts it.');
    const startConditions = conditions(body.start_conditions, 'Starts only if', ready && startMode !== 'manual');
    const states: State[] = kind === 'states' ? validateStates(entity, body.states) : [];
    const steps: Step[] = kind === 'states' ? [] : validateSteps(entity, body.steps ?? []);
    for (const [s, where] of [...steps.map((x) => [x, ''] as const), ...states.flatMap((st) => st.steps.map((x) => [x, `“${st.name}”, `] as const))]) {
      if (s.type === 'goto' && kind !== 'states') throw new BadRequestException(`“${s.name}” only works in a workflow with states`);
      if (s.type === 'condition') s.settings = { ...s.settings, conditions: conditions(s.settings.conditions, `${where}${called(s)}`, ready) };
      // {{var.<name>}} is only recognised with these characters, so any other name would never be filled in.
      const key = s.type === 'set_variable' ? String(s.settings.key ?? '').trim() : '';
      if (key && !/^[A-Za-z0-9_-]{1,40}$/.test(key)) throw new BadRequestException(`${where}“${s.name}”: a variable's name can have English letters, numbers, - and _, for example budget_ok`);
      if (s.type === 'rule' && s.settings.rule_type) {
        const type = String(s.settings.rule_type);
        const d = RULES.find((r) => r.type === type && r.status === 'ready' && !EXCLUDED_RULE_TYPES.has(type));
        if (!d || !d.entities.includes(entity as any)) throw new BadRequestException(`${where}“${s.name}”: choose a rule that can run on ${MANY[entity]}`);
      }
    }
    const variables = Array.isArray(body.variables) ? body.variables.filter((v: any) => v && typeof v.key === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(v.key)).slice(0, 50) : [];
    const runAs = typeof body.run_as === 'string' && UUID.test(body.run_as) ? body.run_as : null;
    const description = typeof body.description === 'string' ? body.description.slice(0, 2000) : null;
    return { name, startMode, startFields, startConditions, steps, states, variables, runAs, description };
  }

  async create(ctx: Ctx, body: Record<string, unknown>) {
    const entity = entityOf(body.entity);
    await requireAutomation(this.db, ctx, entity, 'build workflows');
    await requireCan(this.db, ctx, ACCESS[entity], 'read', `You do not have access to ${MANY[entity]}`);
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
    const existing = await this.get(ctx, id);
    const entity = existing.entity as WorkflowEntity;
    await requireAutomation(this.db, ctx, entity, 'build workflows');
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
    await requireAutomation(this.db, ctx, (await this.get(ctx, id)).entity as WorkflowEntity, 'build workflows');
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
    if (body?.format !== 'crm-workflow') throw new BadRequestException('That is not a workflow file');
    const entity = entityOf(body.entity);
    await requireAutomation(this.db, ctx, entity, 'build workflows');
    await requireCan(this.db, ctx, ACCESS[entity], 'read', `You do not have access to ${MANY[entity]}`);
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

  /** Clears who and which pipeline was chosen in imported blocks, a loop's own blocks included, so the person importing the workflow chooses
   * them again. What a block compares with or writes into a field is no such choice: without it, the field would be emptied on the record. */
  private stripIds(steps: unknown): unknown[] {
    if (!Array.isArray(steps)) return [];
    const clear = (v: unknown): unknown => {
      if (typeof v === 'string' && UUID.test(v)) return null;
      if (Array.isArray(v)) return v.map(clear).filter((x) => x !== null);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clear(x)]));
      return v;
    };
    const chosen = (settings: unknown): Record<string, unknown> => {
      const s = (settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {}) as Record<string, unknown>;
      const out = clear(s) as Record<string, unknown>;
      for (const k of ['fields', 'conditions']) if (k in s) out[k] = s[k];
      if (Array.isArray(s.steps)) out.steps = this.stripIds(s.steps);
      // A "Run an automation rule" block keeps the rule's own settings one level down.
      if (s.settings) out.settings = chosen(s.settings);
      return out;
    };
    return steps.map((s) => (s && typeof s === 'object' ? { ...s, settings: chosen((s as Step).settings) } : s));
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
    const steps = await this.stepsOf(ctx, runs.map((r) => r.id));
    const buttons = new Map<string, { id: string; label: string; to: string }[]>();
    for (const r of runs) if (r.status === 'active' && r.state) buttons.set(r.id, await this.engine.buttonsFor(ctx.tenantId, r.id, ctx.userId, canEdit));
    return runs.map((r) => {
      const own = steps.filter((s) => s.run_id === r.id);
      return { ...r, buttons: buttons.get(r.id) ?? [], steps: own, waiting_on: own.find((s) => s.status === 'waiting')?.step_name ?? null };
    });
  }

  /** The blocks of these runs, in order: what each did or why it could not, who was asked, and through how many records a loop went. */
  private async stepsOf(ctx: Ctx, runs: string[]) {
    const steps = (await this.db.query(
      `SELECT id, run_id, step_index, step_type, step_name, state_name, status, message, error, run_at, finished_at,
              CASE WHEN jsonb_typeof(result->'rounds') = 'array' THEN jsonb_array_length(result->'rounds') END AS rounds
         FROM workflow_run_steps WHERE run_id = ANY($1::uuid[]) ORDER BY step_index`, [runs], ctx
    )).rows;
    const approvals = (await this.db.query(
      `SELECT a.run_step_id, a.status, a.comment, a.decided_at, COALESCE(m.full_name, m.email) AS name
         FROM workflow_approvals a JOIN workflow_run_steps s ON s.id = a.run_step_id LEFT JOIN tenant_members() m ON m.id = a.approver_id
        WHERE s.run_id = ANY($1::uuid[]) ORDER BY a.sequence`, [runs], ctx
    )).rows;
    return steps.map((s) => ({ ...s, approvals: approvals.filter((a) => a.run_step_id === s.id) }));
  }

  private async runRow(ctx: Ctx, runId: string) {
    const r = UUID.test(runId)
      ? (await this.db.query(`SELECT id, workflow_id, workflow_name, entity, record_id, status, cursor, stop_reason, started_at, finished_at, state, ${STATE_NAME} FROM workflow_runs r WHERE id = $1`, [runId], ctx)).rows[0]
      : null;
    if (!r) throw new NotFoundException('That run was not found');
    return r;
  }

  /** The names of these records, for as many as this person may see. */
  private async names(ctx: Ctx, entity: WorkflowEntity, ids: string[]): Promise<Map<string, string>> {
    const r = await this.db.query(`SELECT x.id, ${NAME_SQL[entity]} AS name FROM ${RECORD_TABLE[entity]} x WHERE x.id = ANY($1::uuid[])`, [ids], ctx);
    return new Map(r.rows.map((x) => [x.id as string, (x.name as string | null) ?? '']));
  }

  /** One run, block by block, for the Runs tab. What its blocks said is about the record, so it shows only to who may see that. */
  async run(ctx: Ctx, runId: string) {
    await requireRight(this.db, ctx, 'automation', 'see workflow runs');
    const r = await this.runRow(ctx, runId);
    const seen = (await this.names(ctx, r.entity, [r.record_id])).size > 0;
    const steps = await this.stepsOf(ctx, [runId]);
    return { ...r, seen, steps: seen ? steps : steps.map((s) => ({ ...s, message: null, error: null, approvals: [] })) };
  }

  /** What a loop did with each record. A record this person may not see, or that is in the recycle bin, is counted but not named, and what was said about it is left out. */
  async rounds(ctx: Ctx, runId: string, stepId: string) {
    const r = await this.runRow(ctx, runId);
    if (!(await this.names(ctx, r.entity, [r.record_id])).size && !(await hasRight(this.db, ctx, 'automation'))) throw new NotFoundException('That run was not found');
    const s = UUID.test(stepId) ? (await this.db.query(`SELECT result FROM workflow_run_steps WHERE id = $1 AND run_id = $2`, [stepId, runId], ctx)).rows[0] : null;
    const result = s?.result as LoopResult | null | undefined;
    if (!Array.isArray(result?.rounds)) throw new NotFoundException('That block did not go through any records');
    const names = await this.names(ctx, result.entity, result.rounds.map((x) => x.id));
    return {
      entity: result.entity,
      rounds: result.rounds.map((x) => (names.has(x.id) ? { ...x, name: names.get(x.id) } : { id: null, name: null, blocks: x.blocks.map((b) => ({ ...b, said: '' })) })),
    };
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
              CASE WHEN status = 'active' THEN (SELECT s.step_name FROM workflow_run_steps s WHERE s.run_id = r.id AND s.status = 'waiting' ORDER BY s.step_index LIMIT 1) END AS waiting_on,
              CASE entity ${WORKFLOW_ENTITIES.map((e) => `WHEN '${e}' THEN (SELECT ${NAME_SQL[e]} FROM ${RECORD_TABLE[e]} x WHERE x.id = r.record_id)`).join(' ')} END AS record_name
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
