import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { canAutomate, canEditSql, hasRight, requireAutomation, requireCan, requireRight } from '../common/access.js';
import { BUILTIN } from '../documents/builtin-templates.js';
import { CustomFieldsService, type AnyEntity } from '../custom-fields/custom-fields.service.js';
import { customFields, typeFields } from './custom.js';
import { ENTITIES, FIELDS, RULES, TRIGGERS, TRIGGER_COMMON, defOf, withDefaults, type AutoEntity, type FieldDef } from './catalogue.js';
import { OPERATORS, cleanConditions, conditionKeys, describeConditions, meets, type Conditions } from './conditions.js';
import { VALUE_COLS, bindConditions, conditionProblem, refOf, settingsProblem, usableIn, valueRefs, valuesFor, type CompanyValue, type Overlay } from './company-values.js';
import { fillSettings, inr } from './values.js';
import { cannotGo } from './portable.js';
import { TEST_LOGS_KEPT } from './test-logs.service.js';
import { recordIds } from '../common/bulk.js';
import { companyTime } from './company-time.js';
import { AutomationEngine } from './engine.js';
import { loadRecord, pipelineOf, related, stageOf, stagesOf, TABLE, type Q } from './records.js';
import { cleanTiming, describeTiming, dueAt, istLabel, istParts, type Timing } from './timing.js';
import type { X } from './executors.js';

type Ctx = { tenantId: string; userId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Rules and triggers one stage can hold (the "limit reached" state). */
export const STAGE_LIMIT = 30;
// 'item' is checked separately (crm_item_levels, per record type), not through requireCan: this value is never read for it.
const ACCESS: Record<AutoEntity, 'lead' | 'deal' | 'quote' | 'invoice'> = { lead: 'lead', deal: 'deal', quote: 'quote', invoice: 'invoice', item: 'deal' };
/** A deal's sub-group is a pipeline, an item's is its own record type (113): which table "pipeline_id" is checked against. */
const GROUP_TABLE: Partial<Record<AutoEntity, string>> = { deal: 'pipelines', item: 'crm_record_types' };

function entityOf(v: unknown): AutoEntity {
  if (typeof v !== 'string' || !(ENTITIES as readonly string[]).includes(v)) throw new BadRequestException('Choose leads, deals, quotes, invoices or a record type');
  return v as AutoEntity;
}

const RULE_COLS = `r.id, r.entity, r.pipeline_id, r.stage, r.kind, r.type, r.name, r.position, r.with_previous, r.settings, r.timing, r.conditions, r.run_as, r.enabled,
  r.updated_at, (SELECT COALESCE(m.full_name, m.email) FROM tenant_members() m WHERE m.id = r.run_as) AS run_as_name`;

/**
 * Managing automation (CRM-44, CRM-45): the rules and triggers on each stage, moving and copying them, the Automation tab on a record,
 * company working hours, and test mode. Changing rules needs the "Manage automation rules" right; working hours and test mode need
 * "Change other CRM settings", as in Bitrix24.
 */
@Injectable()
export class AutomationService {
  private cf: CustomFieldsService;

  constructor(private db: DatabaseService, private engine: AutomationEngine) {
    this.cf = new CustomFieldsService(db);
  }

  /** A kind of record's own fields and its custom ones; an item's are those of its record type (CRM-47). `shown` leaves out the
   * fields kept private from this person (what they may be shown); without it, everything a rule may already use. */
  private async fieldsOf(ctx: Ctx, entity: AutoEntity, typeId: string | null, shown = false): Promise<FieldDef[]> {
    const defs = await this.cf.defs(ctx.tenantId, (entity === 'item' ? typeFields(typeId ?? '') : entity) as AnyEntity);
    return [...FIELDS[entity], ...customFields(defs, shown ? ctx.userId : undefined)];
  }

  /** The level the person has on one record type, read from crm_item_levels (109/113): item automation's access check,
   * parallel to requireCan/crm_deal_levels for leads, deals and documents. */
  private async itemLevel(ctx: Ctx, typeId: string, action: 'read' | 'edit' = 'read'): Promise<string> {
    return (await this.db.query(`SELECT crm_item_level($1, $2) AS level`, [typeId, action], ctx)).rows[0].level as string;
  }

  // ---- reading -------------------------------------------------------------------------------------------------------------------

  /** The catalogue, the fields rules can read, and the pickers' lists. */
  async catalogue(ctx: Ctx) {
    const [people, pipelines, leadStages, docStages, products, templates, forms, custom, recordTypes, values] = await Promise.all([
      this.db.query(`SELECT id, COALESCE(full_name, email) AS name, role FROM tenant_members() WHERE status = 'active' ORDER BY 2`, [], ctx),
      this.db.query(
        `SELECT p.id, p.name, p.is_default, p.won_name, p.lost_name,
                (SELECT COALESCE(json_agg(json_build_object('key', l.id, 'name', l.name) ORDER BY l.position), '[]') FROM pipeline_lost_stages l WHERE l.pipeline_id = p.id) AS lost_stages,
                COALESCE(json_agg(json_build_object('key', s.id, 'name', s.name) ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL), '[]') AS stages
           FROM pipelines p LEFT JOIN pipeline_stages s ON s.pipeline_id = p.id GROUP BY p.id ORDER BY p.position, p.name`,
        [],
        ctx
      ),
      this.db.query(`SELECT code AS key, name, semantic FROM lead_stages ORDER BY position`, [], ctx),
      this.db.query(`SELECT id::text AS key, name, semantic, kind FROM document_stages ORDER BY kind, position`, [], ctx),
      this.db.query(`SELECT id, name, price_in_paise FROM products WHERE is_active ORDER BY name LIMIT 300`, [], ctx),
      this.db.query(`SELECT id::text AS key, name, record_type FROM document_templates ORDER BY lower(name)`, [], ctx),
      this.db.query(`SELECT id, name FROM lead_forms ORDER BY name`, [], ctx),
      this.db.query(`SELECT entity, code, label, type, options, visible_to FROM custom_fields ORDER BY entity, position, created_at`, [], ctx),
      // Record types (CRM-47): for the "record_type" setting (spa_create/spa_get) and for picking which type's board to open.
      this.db.query(
        `SELECT t.id, t.name, COALESCE(json_agg(json_build_object('key', s.id, 'name', s.name) ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL), '[]') AS stages
           FROM crm_record_types t LEFT JOIN crm_record_type_stages s ON s.record_type_id = t.id GROUP BY t.id ORDER BY t.position, t.name`,
        [],
        ctx
      ),
      // Which variables and constants there are, for the pickers. What they hold is on their own page.
      this.db.query(`SELECT id, kind, name, type, multiple, visibility, record_type_id, description FROM automation_values ORDER BY lower(name)`, [], ctx),
    ]);
    const customBy = (e: string) => customFields(custom.rows.filter((c) => c.entity === e), ctx.userId);
    return {
      rules: RULES,
      triggers: TRIGGERS,
      trigger_common: TRIGGER_COMMON,
      operators: OPERATORS,
      fields: {
        ...Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [k, [...v, ...customBy(k)]])),
        // Each record type has its own fields.
        ...Object.fromEntries(recordTypes.rows.map((t) => [typeFields(t.id), [...FIELDS.item, ...customBy(typeFields(t.id))]])),
      },
      people: people.rows,
      pipelines: pipelines.rows.map(({ won_name, lost_name, lost_stages, ...p }) => ({
        ...p,
        stages: [...p.stages, { key: 'won', name: won_name, final: true }, { key: 'lost', name: lost_name, final: true }, ...lost_stages.map((s: object) => ({ ...s, final: true }))],
      })),
      stages: { lead: leadStages.rows, quote: docStages.rows.filter((s) => s.kind === 'quote'), invoice: docStages.rows.filter((s) => s.kind === 'invoice') },
      products: products.rows,
      templates: [...BUILTIN.map((t) => ({ key: t.key, name: t.name, record_type: t.recordType })), ...templates.rows],
      forms: forms.rows,
      record_types: recordTypes.rows,
      values: values.rows,
      stage_limit: STAGE_LIMIT,
    };
  }

  /** One kind of record's stages with their rules and triggers, as the automation screen shows them. For 'item' (CRM-47),
   * pipelineRaw is the record type's id, and access follows that type's own permissions (crm_item_levels), not crm_level. */
  async board(ctx: Ctx, entityRaw: unknown, pipelineRaw?: unknown) {
    const entity = entityOf(entityRaw);
    let pipelineId: string | null = null;
    if (entity === 'deal') {
      await requireCan(this.db, ctx, ACCESS[entity], 'read', `You do not have access to ${entity}s`);
      pipelineId = typeof pipelineRaw === 'string' && UUID.test(pipelineRaw) ? pipelineRaw : (await this.db.query(`SELECT id FROM pipelines ORDER BY is_default DESC, name LIMIT 1`, [], ctx)).rows[0]?.id ?? null;
      if (!pipelineId) throw new NotFoundException('There is no deal pipeline yet');
      if (!(await this.db.query(`SELECT 1 FROM pipelines WHERE id = $1`, [pipelineId], ctx)).rows.length) throw new NotFoundException('Pipeline not found');
    } else if (entity === 'item') {
      pipelineId = typeof pipelineRaw === 'string' && UUID.test(pipelineRaw) ? pipelineRaw : null;
      if (!pipelineId) throw new BadRequestException('Choose a record type');
      if (!(await this.db.query(`SELECT 1 FROM crm_record_types WHERE id = $1`, [pipelineId], ctx)).rows.length) throw new NotFoundException('Record type not found');
      if ((await this.itemLevel(ctx, pipelineId)) === 'none') throw new ForbiddenException('You do not have access to this record type');
    } else {
      await requireCan(this.db, ctx, ACCESS[entity], 'read', `You do not have access to ${entity === 'quote' ? 'quotes' : `${entity}s`}`);
    }
    const fields = await this.fieldsOf(ctx, entity, pipelineId, true);
    return this.db.transaction(async (c) => {
      const stages = await stagesOf(c, entity, pipelineId);
      const items = (await c.query(`SELECT ${RULE_COLS} FROM automation_rules r WHERE r.entity = $1 AND r.pipeline_id IS NOT DISTINCT FROM $2::uuid ORDER BY r.kind DESC, r.position, r.created_at`, [entity, pipelineId])).rows;
      const label = (f: string) => fields.find((x) => x.key === f)?.label.toLowerCase() ?? 'a removed or private field';
      const names = new Map<string, string>([
        ...stages.map((s) => [s.key, s.name] as [string, string]),
        ...(await c.query(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()`)).rows.map((p) => [p.id, p.name] as [string, string]),
        ...(await c.query(`SELECT id, name FROM automation_values WHERE id = ANY($1::uuid[])`, [valueRefs(items.map((i) => i.conditions))])).rows.map((p) => [p.id, p.name] as [string, string]),
      ]);
      const show = (f: string, v: unknown): string => {
        const ref = refOf(v);
        if (ref) return names.has(ref) ? `“${names.get(ref)}”` : 'a deleted variable';
        const own = typeof v === 'string' ? /^\{\{\s*record\.(.+?)\s*\}\}$/.exec(v) : null;
        if (own) return `“${label(own[1])}”`;
        const def = fields.find((x) => x.key === f);
        if (def?.type === 'money') return inr(v);
        if (def?.type === 'bool') return String(v) === 'true' ? 'yes' : 'no';
        return def?.options?.find((o) => o.id === String(v))?.name ?? names.get(String(v)) ?? String(v);
      };
      return {
        entity,
        pipeline_id: pipelineId,
        stages,
        items: items.map((r) => ({ ...r, timing_text: r.kind === 'rule' ? describeTiming(r.timing as Timing, label) : null, conditions_text: describeConditions(r.conditions as Conditions, label, show) })),
        can_edit: await canAutomate(this.db, ctx, entity, pipelineId),
        can_test: entity === 'deal' && (await hasRight(this.db, ctx, 'crm_settings')),
      };
    }, ctx);
  }

  // ---- saving --------------------------------------------------------------------------------------------------------------------

  /** The variables and constants that can be used on this kind of record. */
  private async usable(c: Q, entity: AutoEntity, groupId: string | null): Promise<Map<string, CompanyValue>> {
    const rows = (await c.query(`SELECT ${VALUE_COLS} FROM automation_values`)).rows as CompanyValue[];
    return new Map(rows.filter((v) => usableIn(v, entity, entity === 'item' ? groupId : null)).map((v) => [v.id, v]));
  }

  /** Checks one rule or trigger as the screen sends it. */
  private clean(entity: AutoEntity, stageKeys: Set<string>, raw: Record<string, any>, fields: FieldDef[], members: Set<string>, values: Map<string, CompanyValue>) {
    const kind = raw?.kind === 'trigger' ? 'trigger' : 'rule';
    const def = defOf(kind, String(raw?.type ?? ''));
    if (!def) throw new BadRequestException('That rule is not in the catalogue');
    const name = (typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : def.label).slice(0, 200);
    if (def.status === 'provider') throw new BadRequestException(`“${def.label}” needs a provider (email, SMS, WhatsApp, calls, e-signature or payments), which is not set up yet`);
    if (def.status === 'coming') throw new BadRequestException(`“${def.label}” comes with custom record types`);
    if (def.status === 'unavailable') throw new BadRequestException(`“${def.label}”: ${def.note ?? 'not available yet'}`);
    if (!def.entities.includes(entity)) throw new BadRequestException(`“${def.label}” is not available for ${entity === 'quote' ? 'quotes' : `${entity}s`}`);
    const stage = String(raw.stage ?? '');
    if (!stageKeys.has(stage)) throw new BadRequestException(`“${name}”: that stage no longer exists`);
    const fail = (m: string): never => {
      throw new BadRequestException(`“${name}”: ${m}`);
    };
    let timing: Timing = { kind: 'now' };
    let conditions: Conditions = [];
    try {
      if (kind === 'rule') timing = cleanTiming(raw.timing, fields.filter((f) => f.type === 'date' || f.type === 'datetime').map((f) => f.key));
      conditions = cleanConditions(raw.conditions, conditionKeys(fields));
    } catch (e) {
      fail((e as Error).message);
    }
    if (raw.type === 'pause' && timing.kind === 'now') fail('set how long to pause in “When”');
    const runAs = raw.run_as ? String(raw.run_as) : null;
    if (runAs && !members.has(runAs)) fail('the person it acts as must be an active member');
    const settings = raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings) ? { ...raw.settings } : {};
    if (JSON.stringify(settings).length > 20000) fail('the settings are too long');
    for (const s of [...def.settings, ...(kind === 'trigger' ? TRIGGER_COMMON : [])]) {
      const v = settings[s.key];
      const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (s.type === 'fields' && (typeof v !== 'object' || !Object.keys(v as object).length));
      if (s.required && empty) fail(`fill in “${s.label}”`);
      if (s.type === 'select' && !empty && s.options && !s.options.some((o) => o.value === v)) fail(`choose a value for “${s.label}”`);
    }
    const known = { values, fields, other: { modify_contact: FIELDS.contact, modify_company: FIELDS.company, modify_details: FIELDS.details } };
    const problem = conditionProblem(conditions, known) ?? (kind === 'rule' ? settingsProblem(def.type, def.settings, settings, known) : null);
    if (problem) fail(problem);
    return {
      id: typeof raw.id === 'string' && UUID.test(raw.id) ? raw.id : null,
      stage, kind, type: def.type, name, with_previous: kind === 'rule' && raw.with_previous === true, settings, timing, conditions, run_as: runAs, enabled: raw.enabled !== false,
    };
  }

  /** Checks one rule for a stage of this kind of record (this pipeline, this record type). Throws in plain words. */
  async check(c: Q, ctx: Ctx, entity: AutoEntity, groupId: string | null, raw: Record<string, any>) {
    const stages = new Set((await stagesOf(c, entity, groupId)).map((s) => s.key));
    const members = new Set((await c.query(`SELECT id FROM tenant_members() WHERE status = 'active'`)).rows.map((r) => r.id as string));
    return this.clean(entity, stages, raw, await this.fieldsOf(ctx, entity, groupId), members, await this.usable(c, entity, groupId));
  }

  /**
   * Saves a whole board (one kind of record, one pipeline for deals): the screen edits rules locally and saves them together, as
   * Bitrix24's robot designer does. Rules left out are deleted; the order in the list is the order on each stage. `loaded`: the ids that
   * were on the board when it was opened. One added since (a tunnel, by someone else) is then kept, and one deleted since stays deleted.
   */
  async save(ctx: Ctx, body: { entity?: unknown; pipeline_id?: unknown; items?: unknown; loaded?: unknown }) {
    const entity = entityOf(body?.entity);
    let items = Array.isArray(body?.items) ? (body.items as Record<string, any>[]) : null;
    if (!items) throw new BadRequestException('Send the rules');
    const loaded = Array.isArray(body.loaded) ? body.loaded.filter((x): x is string => typeof x === 'string' && UUID.test(x)) : null;
    const pipelineId = entity === 'deal' || entity === 'item' ? String(body.pipeline_id ?? '') : null;
    if ((entity === 'deal' || entity === 'item') && !UUID.test(pipelineId!)) throw new BadRequestException(entity === 'item' ? 'Choose a record type' : 'Choose a pipeline');
    await requireAutomation(this.db, ctx, entity, 'manage automation rules', pipelineId);
    const fields = await this.fieldsOf(ctx, entity, pipelineId);
    await this.db.transaction(async (c) => {
      if (pipelineId && !(await c.query(`SELECT 1 FROM ${GROUP_TABLE[entity]} WHERE id = $1`, [pipelineId])).rows.length) throw new NotFoundException(entity === 'item' ? 'Record type not found' : 'Pipeline not found');
      const stageKeys = new Set((await stagesOf(c, entity, pipelineId)).map((s) => s.key));
      const members = new Set((await c.query(`SELECT id FROM tenant_members() WHERE status = 'active'`)).rows.map((r) => r.id as string));
      const values = await this.usable(c, entity, pipelineId);
      const now = (await c.query(`SELECT id, stage, kind FROM automation_rules WHERE entity = $1 AND pipeline_id IS NOT DISTINCT FROM $2::uuid ORDER BY position, created_at FOR UPDATE`, [entity, pipelineId])).rows as { id: string; stage: string; kind: string }[];
      const existing = new Set(now.map((r) => r.id));
      if (loaded) items = items!.filter((i) => !loaded.includes(i?.id) || existing.has(i.id));
      const clean = items!.map((raw) => this.clean(entity, stageKeys, raw, fields, members, values));
      // Added since the board was opened, so the person saving has not seen them.
      const unseen = loaded ? now.filter((r) => !loaded.includes(r.id) && !clean.some((x) => x.id === r.id)) : [];
      const per = new Map<string, number>();
      for (const r of unseen) per.set(r.stage, (per.get(r.stage) ?? 0) + 1);
      for (const r of clean) per.set(r.stage, (per.get(r.stage) ?? 0) + 1);
      if ([...per.values()].some((n) => n > STAGE_LIMIT)) {
        throw new HttpException({ statusCode: 402, limit: true, message: `A stage can hold up to ${STAGE_LIMIT} rules and triggers. Remove some to add more.` }, HttpStatus.PAYMENT_REQUIRED);
      }
      const keep = [...clean.filter((r) => r.id && existing.has(r.id)).map((r) => r.id as string), ...unseen.map((r) => r.id)];
      await c.query(`DELETE FROM automation_rules WHERE entity = $1 AND pipeline_id IS NOT DISTINCT FROM $2::uuid AND NOT (id = ANY($3::uuid[]))`, [entity, pipelineId, keep]);
      const pos = new Map<string, number>();
      for (const r of clean) {
        const key = `${r.stage}:${r.kind}`;
        const p = pos.get(key) ?? 0;
        pos.set(key, p + 1);
        const vals = [r.stage, r.kind, r.type, r.name, p, r.with_previous, JSON.stringify(r.settings), JSON.stringify(r.timing), JSON.stringify(r.conditions), r.run_as, r.enabled, ctx.userId];
        if (r.id && existing.has(r.id)) {
          await c.query(
            `UPDATE automation_rules SET stage = $2, kind = $3, type = $4, name = $5, position = $6, with_previous = $7, settings = $8, timing = $9, conditions = $10, run_as = $11, enabled = $12,
                    updated_by = $13, updated_at = CASE WHEN (stage, type, name, position, with_previous, settings, timing, conditions, run_as, enabled) IS DISTINCT FROM ($2, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11::uuid, $12) THEN now() ELSE updated_at END
              WHERE id = $1`,
            [r.id, ...vals]
          );
        } else {
          await c.query(
            `INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, position, with_previous, settings, timing, conditions, run_as, enabled, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)`,
            [ctx.tenantId, entity, pipelineId, ...vals]
          );
        }
      }
      // Those added meanwhile go after the ones just saved, in their own order: none of them ends up between two rules that belong together.
      for (const r of unseen) {
        const key = `${r.stage}:${r.kind}`;
        const p = pos.get(key) ?? 0;
        pos.set(key, p + 1);
        await c.query(`UPDATE automation_rules SET position = $2 WHERE id = $1`, [r.id, p]);
      }
    }, ctx);
    return this.board(ctx, entity, pipelineId ?? undefined);
  }

  /**
   * Moves or copies chosen rules to another stage (of another pipeline for deals, or of another kind of record). Returns what undo needs.
   * Only between saved boards: the screen refuses while there are unsaved changes. Rules that would not work on the other kind of record
   * stay where they are and are named with the reason.
   */
  async transfer(ctx: Ctx, body: { ids?: unknown; mode?: unknown; to_pipeline_id?: unknown; to_stage?: unknown; entity?: unknown; to_entity?: unknown }) {
    const source = entityOf(body?.entity);
    const entity = body.to_entity === undefined ? source : entityOf(body.to_entity);
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)))] : [];
    if (!ids.length) throw new BadRequestException('Select at least one rule');
    const mode = body.mode === 'copy' ? 'copy' : 'move';
    const toPipeline = entity === 'deal' || entity === 'item' ? String(body.to_pipeline_id ?? '') : null;
    const toStage = String(body.to_stage ?? '');
    if (toPipeline !== null && !UUID.test(toPipeline)) throw new BadRequestException(entity === 'item' ? 'Choose a record type' : 'Choose a pipeline');
    // Both ends: rules of one record type can be moved to another, and each has its own permission.
    await requireAutomation(this.db, ctx, entity, 'manage automation rules', toPipeline);
    if (source === 'item' || source !== entity) await this.requireForRules(ctx, ids);
    const fields = await this.fieldsOf(ctx, entity, toPipeline);
    return this.db.transaction(async (c) => {
      if (toPipeline && !(await c.query(`SELECT 1 FROM ${GROUP_TABLE[entity]} WHERE id = $1`, [toPipeline])).rows.length) throw new NotFoundException(entity === 'item' ? 'Record type not found' : 'Pipeline not found');
      if (!(await stagesOf(c, entity, toPipeline)).some((s) => s.key === toStage)) throw new BadRequestException('Choose a stage to move them to');
      const chosen = (await c.query(`SELECT * FROM automation_rules WHERE id = ANY($1::uuid[]) AND entity = $2 ORDER BY kind, position FOR UPDATE`, [ids, source])).rows;
      if (chosen.length !== ids.length) throw new NotFoundException('Some of those rules no longer exist. Reload and try again.');
      const skipped: { id: string; name: string; reason: string }[] = [];
      const rows: typeof chosen = [];
      for (const r of chosen) {
        // Another kind of record, or another record type: other stages and fields.
        const other = source !== entity || (entity === 'item' && r.pipeline_id !== toPipeline);
        let reason = other ? cannotGo(r, entity, fields) : null;
        if (other && !reason) {
          try {
            await this.check(c, ctx, entity, toPipeline, { ...r, stage: toStage });
          } catch (err) {
            reason = (err as Error).message.replace(`“${r.name}”: `, '');
          }
        }
        if (reason) skipped.push({ id: r.id, name: r.name, reason });
        else rows.push(r);
      }
      if (!rows.length) throw new BadRequestException(skipped.length === 1 ? `“${skipped[0].name}” cannot go there: ${skipped[0].reason}` : `None of these rules can go there. ${skipped.slice(0, 5).map((s) => `“${s.name}”: ${s.reason}`).join('. ')}`);
      const count = (await c.query(`SELECT count(*)::int AS n FROM automation_rules WHERE entity = $1 AND pipeline_id IS NOT DISTINCT FROM $2::uuid AND stage = $3 AND NOT (id = ANY($4::uuid[]))`, [entity, toPipeline, toStage, ids])).rows[0].n;
      if (count + rows.length > STAGE_LIMIT) throw new HttpException({ statusCode: 402, limit: true, message: `A stage can hold up to ${STAGE_LIMIT} rules and triggers.` }, HttpStatus.PAYMENT_REQUIRED);
      const next = async (kind: string) => (await c.query(`SELECT COALESCE(max(position) + 1, 0)::int AS p FROM automation_rules WHERE entity = $1 AND pipeline_id IS NOT DISTINCT FROM $2::uuid AND stage = $3 AND kind = $4`, [entity, toPipeline, toStage, kind])).rows[0].p as number;
      if (mode === 'move') {
        const before = rows.map((r) => ({ id: r.id, entity: source, pipeline_id: r.pipeline_id, stage: r.stage, position: r.position }));
        for (const r of rows) {
          await c.query(`UPDATE automation_rules SET entity = $6, pipeline_id = $2, stage = $3, position = $4, updated_by = $5, updated_at = now() WHERE id = $1`, [r.id, toPipeline, toStage, await next(r.kind), ctx.userId, entity]);
        }
        return { mode, moved: rows.length, skipped, undo: { mode: 'move', before } };
      }
      const created: string[] = [];
      for (const r of rows) {
        const id = (await c.query(
          `INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, position, with_previous, settings, timing, conditions, run_as, enabled, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15) RETURNING id`,
          [ctx.tenantId, entity, toPipeline, toStage, r.kind, r.type, r.name, await next(r.kind), r.with_previous, JSON.stringify(r.settings), JSON.stringify(r.timing), JSON.stringify(r.conditions), r.run_as, r.enabled, ctx.userId]
        )).rows[0].id as string;
        created.push(id);
      }
      return { mode, copied: created.length, skipped, undo: { mode: 'copy', created } };
    }, ctx);
  }

  /** The person may manage the automation these rules belong to. Rules that are gone are left to the caller. */
  private async requireForRules(ctx: Ctx, ids: unknown[]) {
    const known = ids.filter((x): x is string => typeof x === 'string' && UUID.test(x));
    const groups = (await this.db.query(`SELECT DISTINCT entity, pipeline_id FROM automation_rules WHERE id = ANY($1::uuid[])`, [known], ctx)).rows;
    for (const g of groups) await requireAutomation(this.db, ctx, g.entity as AutoEntity, 'manage automation rules', g.pipeline_id as string | null);
  }

  async undoTransfer(ctx: Ctx, body: { undo?: any }) {
    const u = body?.undo;
    await this.requireForRules(ctx, u?.mode === 'copy' && Array.isArray(u.created) ? u.created : u?.mode === 'move' && Array.isArray(u.before) ? u.before.map((b: any) => b?.id) : []);
    await this.db.transaction(async (c) => {
      if (u?.mode === 'copy' && Array.isArray(u.created)) {
        await c.query(`DELETE FROM automation_rules WHERE id = ANY($1::uuid[])`, [u.created.filter((x: unknown) => typeof x === 'string' && UUID.test(x))]);
      } else if (u?.mode === 'move' && Array.isArray(u.before)) {
        // Where they go back to comes from the browser, so it is checked like any other move.
        const allowed = new Map<string, Set<string>>();
        for (const b of u.before) {
          if (!UUID.test(String(b?.id))) continue;
          const now = (await c.query(`SELECT entity, kind, type FROM automation_rules WHERE id = $1 FOR UPDATE`, [b.id])).rows[0];
          if (!now) continue;
          const entity = b.entity === undefined ? (now.entity as AutoEntity) : entityOf(b.entity);
          const group = entity === 'deal' || entity === 'item' ? String(b.pipeline_id ?? '') : null;
          if (group !== null && !UUID.test(group)) throw new BadRequestException('Nothing to undo');
          const key = `${entity}:${group ?? ''}`;
          if (!allowed.has(key)) {
            await requireAutomation(this.db, ctx, entity, 'manage automation rules', group);
            allowed.set(key, new Set((await stagesOf(c, entity, group)).map((s) => s.key)));
          }
          if (!allowed.get(key)!.has(String(b.stage)) || !defOf(now.kind, now.type)?.entities.includes(entity)) throw new BadRequestException('The stage they came from is no longer there');
          await c.query(`UPDATE automation_rules SET entity = $5, pipeline_id = $2, stage = $3, position = $4, updated_at = now() WHERE id = $1`, [b.id, group, String(b.stage), Number(b.position) || 0, entity]);
        }
      } else throw new BadRequestException('Nothing to undo');
    }, ctx);
    return { undone: true };
  }

  // ---- a record's Automation tab -------------------------------------------------------------------------------------------------

  async forRecord(ctx: Ctx, entityRaw: unknown, recordId: string) {
    const entity = entityOf(entityRaw);
    if (!UUID.test(recordId)) throw new NotFoundException('Record not found');
    return this.db.transaction(async (c) => {
      const rec = await loadRecord(c, entity, recordId);
      if (!rec) throw new NotFoundException('Record not found');
      const stages = await stagesOf(c, entity, pipelineOf(entity, rec));
      const stageName = (k: string | null) => stages.find((s) => s.key === k)?.name ?? (k ? 'A stage that was removed' : null);
      const runs = (await c.query(
        `SELECT r.id, r.stage, r.source, r.status, r.stop_reason, r.started_at, r.finished_at,
                COALESCE(json_agg(json_build_object('id', s.id, 'rule_id', s.rule_id, 'rule_name', s.rule_name, 'rule_type', s.rule_type, 'status', s.status, 'run_at', s.run_at,
                  'message', s.message, 'error', s.error, 'finished_at', s.finished_at, 'run_as_name', (SELECT COALESCE(m.full_name, m.email) FROM tenant_members() m WHERE m.id = s.run_as))
                  ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL), '[]') AS steps
           FROM automation_runs r LEFT JOIN automation_steps s ON s.run_id = r.id
          WHERE r.entity = $1 AND r.record_id = $2 GROUP BY r.id ORDER BY r.created_at DESC LIMIT 30`,
        [entity, recordId]
      )).rows;
      // The current stage's rules that have not run on this visit yet.
      const here = stageOf(entity, rec);
      const current = runs.find((r) => r.source === 'stage' && r.stage === here);
      const seen = new Set((current?.steps ?? []).map((s: any) => s.rule_id));
      const notRun = (await c.query(`SELECT id, name, type FROM automation_rules WHERE entity = $1 AND kind = 'rule' AND stage = $2 AND pipeline_id IS NOT DISTINCT FROM $3::uuid AND enabled ORDER BY position`,
        [entity, here, pipelineOf(entity, rec)])).rows.filter((r) => !seen.has(r.id));
      const canEdit = (await c.query(`SELECT ${canEditSql(TABLE[entity], 'x')} AS ok FROM ${TABLE[entity]} x WHERE x.id = $1`, [recordId])).rows[0]?.ok === true;
      return {
        stage: here,
        stage_name: stageName(here),
        runs: runs.map((r) => ({ ...r, stage_name: stageName(r.stage) })),
        not_run: notRun,
        can_stop: canEdit && runs.some((r) => r.status === 'active'),
        can_restart: canEdit && (current?.steps?.length > 0 || notRun.length > 0),
      };
    }, ctx);
  }

  /** "Stop remaining rules" on one record: needs the right to change it. */
  async stop(ctx: Ctx, entityRaw: unknown, recordId: string) {
    const entity = entityOf(entityRaw);
    if (!UUID.test(recordId)) throw new NotFoundException('Record not found');
    const who = await this.db.transaction(async (c) => {
      const r = (await c.query(`SELECT ${canEditSql(TABLE[entity], 'x')} AS ok FROM ${TABLE[entity]} x WHERE x.id = $1`, [recordId])).rows[0];
      if (!r) throw new NotFoundException('Record not found');
      if (!r.ok) throw new ForbiddenException('You can see this record but your role does not let you change it, so you cannot stop its rules.');
      return (await c.query(`SELECT COALESCE(full_name, email) AS n FROM tenant_members() WHERE id = $1`, [ctx.userId])).rows[0]?.n ?? 'someone';
    }, ctx);
    const stopped = await this.engine.stopRecord(ctx.tenantId, recordId, `Stopped by ${who}`);
    return { stopped, ...(await this.forRecord(ctx, entity, recordId)) };
  }

  /** The records a restart is about, when it is for everything a list's filters match. */
  async restartIds(ctx: Ctx, body: Record<string, any>): Promise<string[]> {
    const entity = entityOf(body?.entity);
    return recordIds(body, (f) => {
      const x = this.engine.exec;
      if (entity === 'lead') return x.leads.idsMatching(ctx, f);
      if (entity === 'deal') return x.deals.idsMatching(ctx, f);
      if (entity !== 'item') return x.invoices.idsMatching(ctx, { ...f, type: entity });
      if (!UUID.test(String(body.record_type_id ?? ''))) throw new BadRequestException('Choose a record type');
      return x.items.idsMatching(ctx, String(body.record_type_id), f);
    });
  }

  /**
   * "Restart automation rules" (CRM-44) for chosen records: the rules of the stage each is on run again from the first, and what was still
   * waiting stops. For people who may change the record. Those left alone come back with their name and why.
   */
  async restart(ctx: Ctx, body: Record<string, any>) {
    const entity = entityOf(body?.entity);
    const ids = await this.restartIds(ctx, body);
    const table = TABLE[entity];
    const name = entity === 'item' ? 'x.title' : entity === 'quote' || entity === 'invoice' ? 'x.invoice_number' : 'x.name';
    const kind = entity === 'quote' || entity === 'invoice' ? `AND x.invoice_type = '${entity}'` : '';
    const { rows, by, live } = await this.db.transaction(async (c) => ({
      rows: (await c.query(`SELECT x.*, ${name} AS shown_name, ${canEditSql(table, 'x')} AS may FROM ${table} x WHERE x.id = ANY($1::uuid[]) AND x.deleted_at IS NULL ${kind}`, [ids])).rows,
      by: ((await c.query(`SELECT COALESCE(full_name, email) AS n FROM tenant_members() WHERE id = $1`, [ctx.userId])).rows[0]?.n as string | undefined) ?? 'someone',
      live: new Set((await c.query(`SELECT DISTINCT pipeline_id, stage FROM automation_rules WHERE entity = $1 AND kind = 'rule' AND enabled`, [entity])).rows.map((r) => `${r.pipeline_id ?? ''}:${r.stage}`)),
    }), ctx);
    const found = new Map(rows.map((r) => [r.id as string, r]));
    const skipped: { id: string; name: string; reason: string }[] = [];
    const go: { id: string; stage: string }[] = [];
    for (const id of ids) {
      const r = found.get(id);
      const stage = r ? stageOf(entity, r) : null;
      if (!r) skipped.push({ id, name: 'A record you cannot see', reason: 'It is gone, or you do not have access to it' });
      else if (!r.may) skipped.push({ id, name: r.shown_name ?? 'No name', reason: 'You cannot change this one' });
      else if (!stage || !live.has(`${pipelineOf(entity, r) ?? ''}:${stage}`)) skipped.push({ id, name: r.shown_name ?? 'No name', reason: 'Its stage has no rules' });
      else go.push({ id, stage });
    }
    await this.engine.restart(ctx.tenantId, entity, go, by);
    return { done: go.length, skipped };
  }

  // ---- working hours -------------------------------------------------------------------------------------------------------------

  async workSchedule(ctx: Ctx) {
    const t = await companyTime({ query: (sql, p = []) => this.db.query(sql, p as any[], ctx) });
    const off = (await this.db.query(`SELECT day::text AS day, name FROM crm_days_off ORDER BY day`, [], ctx)).rows;
    return { ...t.schedule, days_off: off, can_edit: await hasRight(this.db, ctx, 'crm_settings') };
  }

  async saveWorkSchedule(ctx: Ctx, body: { days?: unknown; start?: unknown; end?: unknown; days_off?: unknown }) {
    await requireRight(this.db, ctx, 'crm_settings', 'change CRM settings');
    const days = Array.isArray(body?.days) ? [...new Set(body.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort() : [];
    if (!days.length) throw new BadRequestException('Choose at least one working day');
    const time = /^([01]\d|2[0-3]):[0-5]\d$/;
    const start = String(body.start ?? '');
    const end = String(body.end ?? '');
    if (!time.test(start) || !time.test(end)) throw new BadRequestException('Times look like 10:00');
    if (start >= end) throw new BadRequestException('The working day must end after it starts');
    const off = Array.isArray(body.days_off) ? (body.days_off as Record<string, unknown>[]) : [];
    if (off.length > 366) throw new BadRequestException('At most 366 days off');
    const clean = off.map((d) => {
      const day = String(d?.day ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw new BadRequestException('A day off looks like 2027-01-26');
      return { day, name: String(d?.name ?? '').trim().slice(0, 100) };
    });
    await this.db.transaction(async (c) => {
      await c.query(
        `INSERT INTO crm_work_schedule (tenant_id, days, start_time, end_time) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id) DO UPDATE SET days = EXCLUDED.days, start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, updated_at = now()`,
        [ctx.tenantId, days, start, end]
      );
      await c.query(`DELETE FROM crm_days_off`);
      for (const d of clean) await c.query(`INSERT INTO crm_days_off (tenant_id, day, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [ctx.tenantId, d.day, d.name]);
    }, ctx);
    return this.workSchedule(ctx);
  }

  // ---- test mode -----------------------------------------------------------------------------------------------------------------

  /**
   * Test mode (deals only, as Bitrix24; needs "Change other CRM settings"): runs a pipeline's rules on a sample deal and logs every
   * step, without touching any record. Each rule checks what it would check for real (its person, stages, products, templates) and says
   * what it would do; a "Change stage" rule carries the test on into that stage's rules. Waiting rules and delays are shown, not waited.
   */
  async test(ctx: Ctx, body: { deal_id?: unknown; stage?: unknown }) {
    await requireRight(this.db, ctx, 'crm_settings', 'use test mode');
    const dealId = String(body?.deal_id ?? '');
    if (!UUID.test(dealId)) throw new BadRequestException('Choose a sample deal');
    const deal = await this.db.transaction((c) => loadRecord(c, 'deal', dealId), ctx);
    if (!deal) throw new NotFoundException('Deal not found');
    const record = { ...deal };
    const now = new Date();
    const log: { stage: string; rule?: string; status: 'stage' | 'would_run' | 'skipped' | 'failed' | 'waiting'; text: string; when?: string }[] = [];
    const q: Q = { query: (sql, p = []) => this.db.query(sql, p as any[], { tenantId: ctx.tenantId, system: true }) };
    const stages = await stagesOf(q, 'deal', deal.pipeline_id);
    const time = await companyTime(q);
    let stage = typeof body.stage === 'string' && stages.some((s) => s.key === body.stage) ? (body.stage as string) : stageOf('deal', deal)!;
    const results: Record<string, Record<string, unknown>> = {};
    const overlay: Overlay = new Map();
    for (let hop = 0; hop < 10; hop++) {
      const st = stages.find((s) => s.key === stage);
      log.push({ stage, status: 'stage', text: `The deal enters “${st?.name ?? stage}”` });
      const rules = (await q.query(`SELECT * FROM automation_rules WHERE tenant_id = $1 AND entity = 'deal' AND kind = 'rule' AND enabled AND pipeline_id = $2 AND stage = $3 ORDER BY position`, [ctx.tenantId, deal.pipeline_id, stage])).rows;
      if (!rules.length) log.push({ stage, status: 'skipped', text: 'No rules on this stage' });
      let next: string | null = null;
      let base = now;
      for (const r of rules) {
        const def = defOf('rule', r.type)!;
        const due = dueAt(r.timing as Timing, { base, record, schedule: time.schedule, daysOff: time.daysOff });
        const when = 'error' in due ? undefined : due.at.getTime() <= now.getTime() ? 'At once' : istLabel(due.at);
        if ('error' in due) {
          log.push({ stage, rule: r.name, status: 'failed', text: due.error });
          continue;
        }
        if (!meets(await bindConditions(q, r.conditions as Conditions, record, 'deal', null, overlay), record, due.at)) {
          log.push({ stage, rule: r.name, status: 'skipped', text: 'Its conditions would not be met', when });
          continue;
        }
        if (r.type === 'wait_deal_stage') {
          log.push({ stage, rule: r.name, status: 'waiting', text: 'Would wait for the deal to reach the chosen stage; the rules after it wait too', when });
          break;
        }
        const runAs = r.run_as ?? record.owner_id;
        if (!runAs) {
          log.push({ stage, rule: r.name, status: 'failed', text: 'Nobody to act as: the deal has no owner and the rule has no “on behalf of” person' });
          continue;
        }
        const rel = await related(q, record);
        const raw = withDefaults(def, r.settings);
        const scope = { record, ...rel, ...(await valuesFor(q, raw, 'deal', null, overlay)), stage: st ?? null, result: results, today: istParts(due.at).date };
        const x: X = {
          tenantId: ctx.tenantId, userId: runAs, entity: 'deal', recordId: dealId, record, ruleId: r.id, runId: null, now: due.at, test: true,
          s: fillSettings(raw, scope) as Record<string, any>, raw, scope, overlay,
          schedule: time.schedule, daysOff: time.daysOff,
        };
        try {
          const out = await this.engine.exec.run(r.type, x);
          if (out.result) results[r.id] = out.result;
          log.push({ stage, rule: r.name, status: out.skipped ? 'skipped' : 'would_run', text: out.message, when });
          if (!r.with_previous) base = due.at;
          if (out.stop) {
            if (r.type === 'change_stage' && x.s.stage) next = String(x.s.stage);
            else log.push({ stage, status: 'skipped', text: 'The rest of this stage’s rules would stop here' });
            break;
          }
        } catch (err) {
          log.push({ stage, rule: r.name, status: 'failed', text: err instanceof Error ? err.message : String(err), when });
        }
      }
      if (!next || next === stage) break;
      const to = stages.find((s) => s.key === next);
      record.status = to?.semantic ?? 'open';
      record.lost_stage_id = record.status === 'lost' && next !== 'lost' ? next : null;
      if (record.status === 'open') record.stage_id = next;
      stage = next;
    }
    const logId = await this.db.transaction(async (c) => {
      const pipeline = (await c.query(`SELECT name FROM pipelines WHERE id = $1`, [deal.pipeline_id])).rows[0]?.name ?? 'A pipeline';
      const id = (await c.query(
        `INSERT INTO automation_test_logs (tenant_id, name, pipeline_id, pipeline_name, deal_id, deal_name, steps, errors, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [ctx.tenantId, `Test on ${istLabel(now)}`, deal.pipeline_id, pipeline, deal.id, deal.name, JSON.stringify(log), log.filter((l) => l.status === 'failed').length, ctx.userId]
      )).rows[0].id as string;
      await c.query(`DELETE FROM automation_test_logs WHERE id IN (SELECT id FROM automation_test_logs ORDER BY created_at DESC, id OFFSET ${TEST_LOGS_KEPT})`);
      return id;
    }, ctx);
    return { deal: { id: deal.id, name: deal.name }, steps: log, changed_nothing: true, log_id: logId };
  }
}

export type { PoolClient };
