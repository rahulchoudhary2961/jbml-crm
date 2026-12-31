import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { closeDateRules } from './close-date.js';
import { lineAmounts } from '../common/gst.js';
import { lockDocument } from '../invoices/status-rules.js';
import { focusSql } from '../common/focus.js';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { bucketSql, counterSql } from '../common/counters.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { bulkObservers, type ObserverMode } from '../collab/observers.js';
import { STAGE_COLORS } from '../leads/lead-stages.service.js';
import { moveToBin, showDeleted } from '../common/recycle.js';
import { asSystem, canEditSql, companyWide, hasRight, refuseEdit, requireCan, requirePipelineAdd, withCompanyWide } from '../common/access.js';
import { CF_CODE, UUID } from '../common/list-sql.js';
import { cleanDealQuery, dealCalendarDay, dealOrder, dealWhere, DEAL_COUNTER_SQL, DEAL_COUNTERS } from './deal-query.js';
import { CustomFieldsService, canSee, requiredLabels } from '../custom-fields/custom-fields.service.js';
import { CurrenciesService } from '../currencies/currencies.service.js';
import { copyLinesToDeal, dealLinesSql, linesTotal } from '../record-products/record-products.service.js';

type Ctx = { tenantId: string; userId?: string };

type FinalStage = { name?: string; color?: string | null };

/** Fields a stage can require before a deal may enter it (CRM-06). */
export const REQUIRABLE = ['value', 'expected_close_date', 'contact_id', 'owner_id'] as const;
const REQUIRABLE_LABEL: Record<string, string> = {
  value: 'deal value',
  expected_close_date: 'expected close date',
  contact_id: 'contact',
  owner_id: 'owner',
};
/** Required fields of a stage that this deal leaves empty (CRM-06). */
export function missingRequired(required: readonly string[] | null | undefined, deal: Record<string, unknown>): string[] {
  return (required ?? []).filter((f) => deal[f] === null || deal[f] === undefined || deal[f] === '' || (f === 'value' && !Number(deal[f])));
}
export function requiredMessage(missing: string[], stageName: string) {
  return `Fill in the ${missing.map((f) => REQUIRABLE_LABEL[f] ?? f).join(' and ')} before moving the deal to “${stageName}”.`;
}
const DEFAULT_STAGES = [
  ['New', 10],
  ['Qualified', 25],
  ['Proposal sent', 50],
  ['Negotiation', 75],
] as const;
/** A deal's value in paise as totals and reports count it (CRM-42): another currency at the rate of the day it closed, or today's while open. */
export const DEAL_INR = (a = 'd') => `crm_deal_inr(${a}.value, ${a}.currency, ${a}.status, ${a}.status_updated_at)`;
const DEAL_COLUMNS = `d.id, d.name, d.description, d.pipeline_id, d.stage_id, d.value, d.currency, ${DEAL_INR()} AS value_inr, d.win_probability,
  d.start_date, d.expected_close_date, d.owner_id, d.contact_id, d.status, d.lost_reason, d.lost_stage_id,
  (SELECT ls.name FROM pipeline_lost_stages ls WHERE ls.id = d.lost_stage_id) AS lost_stage_name, d.created_at, d.updated_at,
  d.status_updated_at, d.source, d.deal_type, d.lead_id, crm_person_name(c.first_name, c.last_name, c.salutation) AS contact_name, concat_ws(' ', c.first_name, c.last_name) AS contact_full_name,
  COALESCE(d.company_id, c.company_id) AS company_id, co.name AS company_name, co.gstin AS company_gstin,
  COALESCE(c.phone, c.phone_normalized) AS contact_phone, c.email AS contact_email, d.custom, d.repeat_kind, d.attention_at`;
/** The counters (CRM-32) as flags on each open deal, worked out by the server so the board's chips and filters agree with each other and with the company's window. */
const DEAL_COUNTER = counterSql('deal', 'd');
const DEAL_BUCKET = bucketSql('deal', 'd');
const DEAL_FLAGS = `d.todo_deadlines[1] AS next_deadline, ${DEAL_BUCKET.expr} AS deadline_bucket, ${DEAL_COUNTER.incoming} AS has_incoming, ${DEAL_COUNTER.current} AS is_current, ${DEAL_COUNTER.overdue} AS is_overdue, ${DEAL_COUNTER.idle} AS is_idle`;
/** A deal's further contacts (CRM-06), in order; the first contact is the deal's own contact_id. Only those the person may see. */
const EXTRA_CONTACTS = `(SELECT COALESCE(json_agg(json_build_object('id', x.id, 'name', crm_person_name(x.first_name, x.last_name, x.salutation), 'phone', COALESCE(x.phone, x.phone_normalized), 'email', x.email)
    ORDER BY dc.position, x.first_name), '[]') FROM deal_contacts dc JOIN contacts x ON x.id = dc.contact_id WHERE dc.deal_id = d.id) AS extra_contacts`;
/** A deal's company is its own (like an opportunity's account); older deals fall back to the contact's. */
const DEAL_FROM = `deals d LEFT JOIN contacts c ON c.id = d.contact_id
  LEFT JOIN companies co ON co.id = COALESCE(d.company_id, c.company_id)`;

function cleanName(v: unknown, what = 'Name'): string {
  if (typeof v !== 'string' || !v.trim()) throw new BadRequestException(`${what} is required`);
  return v.trim().slice(0, 200);
}
function cleanValue(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new BadRequestException('Deal value must be a whole number of paise, 0 or more');
  return n;
}
function cleanProbability(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100) throw new BadRequestException('Win probability must be 0 to 100');
  return n;
}
function cleanDate(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new BadRequestException('Dates must look like 2026-12-31');
  return v;
}

@Injectable()
export class DealsService {
  private cf: CustomFieldsService;

  constructor(
    private db: DatabaseService,
    private notifications: NotificationsService,
    cf?: CustomFieldsService
  ) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  private async log(client: PoolClient, ctx: Ctx, dealId: string, type: string, oldV: unknown, newV: unknown, body?: string) {
    await client.query(
      `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, user_id, body)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [ctx.tenantId, dealId, type, oldV == null ? null : String(oldV as string), newV == null ? null : String(newV as string), ctx.userId ?? null, body ?? null]
    );
  }

  private async assertVisible(client: PoolClient, table: 'contacts' | 'pipelines' | 'companies', id: string | null | undefined, what: string) {
    if (!id) return;
    if ((await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rows.length === 0) {
      throw new BadRequestException(`That ${what} does not exist`);
    }
  }

  private async assertActive(client: PoolClient, userId: string | null | undefined) {
    if (!userId) return;
    const r = await client.query(`SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`, [userId]);
    if (r.rows.length === 0) throw new BadRequestException('The owner must be an active member of this company');
  }

  /** The contacts of a deal as sent: ids in order, each once. The first is the deal's contact. */
  private cleanContactIds(v: unknown): string[] {
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && UUID.test(x))) throw new BadRequestException('contact_ids must be a list of contacts');
    const ids = [...new Set(v as string[])];
    if (ids.length > 50) throw new BadRequestException('A deal can have at most 50 contacts');
    return ids;
  }

  /** Writes a deal's further contacts and says whether anything changed. Those the person cannot see stay: they were not on the list to keep. */
  private async saveExtraContacts(client: PoolClient, ctx: Ctx, dealId: string, first: string | null, ids: string[]): Promise<boolean> {
    for (const id of ids) if (id !== first) await this.assertVisible(client, 'contacts', id, 'contact');
    const seen = (await client.query(`SELECT dc.contact_id AS id FROM deal_contacts dc JOIN contacts c ON c.id = dc.contact_id WHERE dc.deal_id = $1 ORDER BY dc.position, c.first_name`, [dealId])).rows.map((r) => r.id as string);
    const next = ids.filter((id) => id !== first);
    if (seen.join() === next.join()) return false;
    await client.query(`DELETE FROM deal_contacts WHERE deal_id = $1 AND contact_id = ANY($2::uuid[])`, [dealId, seen]);
    if (next.length) {
      await client.query(`INSERT INTO deal_contacts (tenant_id, deal_id, contact_id, position) SELECT $1, $2, x.id, x.n FROM unnest($3::uuid[]) WITH ORDINALITY AS x(id, n) ON CONFLICT DO NOTHING`, [ctx.tenantId, dealId, next]);
    }
    return true;
  }

  // ---- Pipelines and stages ----

  /**
   * The company's pipelines, with what the asking person may do in each (CRM-36): read, add, edit and delete levels from their
   * roles' per-pipeline permissions. A pipeline they cannot read is left out, unless they manage pipelines.
   */
  async getPipelines(tenantId: string) {
    const lvl = (a: string) => `COALESCE((SELECT l.level FROM crm_deal_levels('${a}') l WHERE l.pipeline_id = p.id), 'none')`;
    const result = await this.db.query(
      `SELECT id, name, is_default, position, open_deals, json_build_object('read', read_level, 'add', add_level, 'edit', edit_level, 'delete', delete_level) AS access
         FROM (SELECT p.id, p.name, p.is_default, p.position,
                      (SELECT count(*)::int FROM deals d WHERE d.pipeline_id = p.id AND d.status = 'open') AS open_deals,
                      ${lvl('read')} AS read_level, ${lvl('add')} AS add_level, ${lvl('edit')} AS edit_level, ${lvl('delete')} AS delete_level
                 FROM pipelines p) p
        WHERE read_level <> 'none' OR crm_right('pipelines')
        ORDER BY position, name`,
      [],
      { tenantId }
    );
    return result.rows;
  }

  async getPipelineWithStages(tenantId: string, pipelineId: string) {
    const result = await this.db.query(
      `SELECT p.id, p.name, p.is_default, p.position,
              json_build_object('name', p.won_name, 'color', p.won_color) AS won, json_build_object('name', p.lost_name, 'color', p.lost_color) AS lost,
              (SELECT COALESCE(json_agg(json_build_object('id', ls.id, 'name', ls.name, 'color', ls.color, 'position', ls.position) ORDER BY ls.position), '[]')
                 FROM pipeline_lost_stages ls WHERE ls.pipeline_id = p.id) AS lost_stages,
              COALESCE(json_agg(json_build_object('id', s.id, 'name', s.name, 'position', s.position,
                       'win_probability', s.win_probability, 'required_fields', s.required_fields, 'color', s.color, 'default_name', s.default_name)
                       ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL), '[]') AS stages
       FROM pipelines p LEFT JOIN pipeline_stages s ON p.id = s.pipeline_id
       WHERE p.id = $1 GROUP BY p.id`,
      [pipelineId],
      { tenantId }
    );
    return result.rows[0] || null;
  }

  /** Plan limit (PRD "Plans, pricing and limits"): Free 1, Start 2, Standard 10. */
  private async assertPipelineRoom(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, tenantId: string) {
    const plan = (await client.query(`SELECT plan FROM tenants WHERE id = $1`, [tenantId])).rows[0]?.plan ?? 'free';
    const limit = ({ free: 1, start: 2, standard: 10 } as Record<string, number>)[plan];
    const count = (await client.query(`SELECT count(*)::int AS n FROM pipelines`)).rows[0].n;
    if (limit !== undefined && count >= limit) {
      throw new HttpException(
        { statusCode: 402, limit: true, message: `Your plan allows ${limit} pipeline${limit === 1 ? '' : 's'} and you have ${count}. Upgrade the plan to add more.` },
        HttpStatus.PAYMENT_REQUIRED
      );
    }
  }

  /**
   * Copies a pipeline with everything that makes it work (CRM-36): its stages (names, order, probability, required fields, colours, final
   * stages) and the custom fields required at one of them, the roles' permissions for it, and the company's form layout for it. Each of the
   * three can be left out: without the stages the copy starts with the usual ones. The copy starts with no deals and is not the default.
   */
  async copyPipeline(ctx: Ctx, sourceId: string, body: { name?: string; stages?: boolean; permissions?: boolean; layout?: boolean }) {
    const [withStages, withPermissions, withLayout] = [body?.stages !== false, body?.permissions !== false, body?.layout !== false];
    const id = await this.db.transaction(async (client) => {
      const src = (await client.query(`SELECT id, name FROM pipelines WHERE id = $1`, [sourceId])).rows[0];
      if (!src) throw new NotFoundException('Pipeline not found');
      const name = body?.name === undefined || body.name === '' ? `${src.name} (copy)`.slice(0, 100) : cleanName(body.name, 'Pipeline name');
      await this.assertPipelineRoom(client, ctx.tenantId);
      const created = (await client.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, $2, false) RETURNING id`, [ctx.tenantId, name])).rows[0].id as string;
      const stages = withStages ? (await client.query(`SELECT id, name, position, win_probability, required_fields, color, default_name FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position`, [sourceId])).rows : [];
      if (!withStages) await this.addDefaultStages(client, created);
      else {
        await client.query(
          `UPDATE pipelines c SET won_name = s.won_name, won_color = s.won_color, lost_name = s.lost_name, lost_color = s.lost_color FROM pipelines s WHERE c.id = $2 AND s.id = $1`,
          [sourceId, created]
        );
        await client.query(`INSERT INTO pipeline_lost_stages (pipeline_id, name, position, color) SELECT $2, name, position, color FROM pipeline_lost_stages WHERE pipeline_id = $1`, [sourceId, created]);
      }
      const idMap = new Map<string, string>();
      for (const st of stages) {
        const r = await client.query(
          `INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields, color, default_name) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [created, st.name, st.position, st.win_probability, JSON.stringify(st.required_fields ?? []), st.color, st.default_name]
        );
        idMap.set(st.id, r.rows[0].id);
      }
      if (withPermissions) {
        await client.query(
          `INSERT INTO crm_role_pipeline_permissions (role_id, tenant_id, pipeline_id, action, level)
           SELECT role_id, tenant_id, $2, action, level FROM crm_role_pipeline_permissions WHERE pipeline_id = $1`,
          [sourceId, created]
        );
        // The roles' rules for single stages, and for Won and Lost (137): they belong to the stages, so they need them.
        if (withStages) await client.query(`SELECT crm_copy_stage_permissions($1, $2)`, [sourceId, created]);
      }
      if (withLayout) await client.query(
        `INSERT INTO form_layouts (tenant_id, entity, pipeline_id, user_id, layout, allow_personal)
         SELECT tenant_id, entity, $2, NULL, layout, allow_personal FROM form_layouts WHERE entity IN ('deal', 'boxes:deal') AND pipeline_id = $1 AND user_id IS NULL`,
        [sourceId, created]
      );
      // A custom field required at a stage of the source is required at the copy's stage in the same place.
      for (const [from, to] of idMap) {
        await client.query(
          `UPDATE custom_fields SET required_stages = array_append(required_stages, $2::text) WHERE entity = 'deal' AND $1::text = ANY(required_stages) AND NOT ($2::text = ANY(required_stages))`,
          [from, to]
        );
      }
      return created;
    }, ctx);
    return this.getPipelineWithStages(ctx.tenantId, id);
  }

  private async addDefaultStages(client: PoolClient, pipelineId: string) {
    for (const [i, [stage, prob]] of DEFAULT_STAGES.entries()) {
      await client.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, default_name) VALUES ($1, $2, $3, $4, $5)`, [pipelineId, stage, i + 1, prob, stage]);
    }
  }

  /** The order pipelines are listed in, everywhere (CRM-36). Every pipeline of the company must be named once. */
  async orderPipelines(ctx: Ctx, ids: unknown) {
    const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)) : [];
    await this.db.transaction(async (client) => {
      const all = (await client.query(`SELECT id FROM pipelines FOR UPDATE`)).rows.map((r) => r.id as string);
      if (new Set(list).size !== list.length || list.length !== all.length || !all.every((id) => list.includes(id))) {
        throw new BadRequestException('The pipelines changed meanwhile. Open the list again and reorder it');
      }
      await client.query(`UPDATE pipelines p SET position = o.n, updated_at = now() FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, n) WHERE o.id = p.id`, [list]);
    }, ctx);
    return this.getPipelines(ctx.tenantId);
  }

  async createPipeline(ctx: Ctx, body: { name?: string }) {
    const name = cleanName(body?.name, 'Pipeline name');
    return this.db.transaction(async (client) => {
      await this.assertPipelineRoom(client, ctx.tenantId);
      const p = await client.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, $2, false) RETURNING id`, [ctx.tenantId, name]);
      await this.addDefaultStages(client, p.rows[0].id);
      return p.rows[0].id as string;
    }, ctx).then((id) => this.getPipelineWithStages(ctx.tenantId, id));
  }

  async updatePipeline(ctx: Ctx, pipelineId: string, body: { name?: string; is_default?: boolean }) {
    await this.db.transaction(async (client) => {
      if (body?.name !== undefined) {
        const r = await client.query(`UPDATE pipelines SET name = $2, updated_at = now() WHERE id = $1 RETURNING id`, [pipelineId, cleanName(body.name, 'Pipeline name')]);
        if (r.rows.length === 0) throw new NotFoundException('Pipeline not found');
      }
      if (body?.is_default === true) {
        await client.query(`UPDATE pipelines SET is_default = (id = $1)`, [pipelineId]);
      }
    }, ctx);
    const p = await this.getPipelineWithStages(ctx.tenantId, pipelineId);
    if (!p) throw new NotFoundException('Pipeline not found');
    return p;
  }

  async deletePipeline(ctx: Ctx, pipelineId: string) {
    return this.db.transaction(async (client) => {
      // Deals in the recycle bin still belong to the pipeline, so they count too.
      const p = (await client.query(`SELECT is_default FROM pipelines WHERE id = $1`, [pipelineId])).rows[0];
      if (!p) throw new NotFoundException('Pipeline not found');
      // The default pipeline is where new deals and leads land (CRM-36): make another pipeline the default first.
      if (p.is_default) throw new BadRequestException('The default pipeline cannot be deleted. Make another pipeline the default first.');
      await showDeleted(client);
      await companyWide(client);
      const deals = await client.query(`SELECT count(*) FILTER (WHERE deleted_at IS NULL)::int AS live, count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS binned FROM deals WHERE pipeline_id = $1`, [pipelineId]);
      if (deals.rows[0].live > 0) throw new BadRequestException('Move or delete the deals in this pipeline first');
      if (deals.rows[0].binned > 0) throw new BadRequestException(`${deals.rows[0].binned} deal${deals.rows[0].binned === 1 ? ' is' : 's are'} in the recycle bin and still belong to this pipeline. Restore or permanently delete ${deals.rows[0].binned === 1 ? 'it' : 'them'} first.`);
      // A schedule would vanish with its pipeline and quietly stop making deals (CRM-37).
      const recurring = (await client.query(`SELECT name FROM deal_recurring WHERE pipeline_id = $1 AND deleted_at IS NULL ORDER BY name`, [pipelineId])).rows;
      if (recurring.length) {
        const names = recurring.slice(0, 3).map((r) => `“${r.name}”`).join(', ');
        throw new BadRequestException(`${recurring.length === 1 ? 'A recurring deal makes' : `${recurring.length} recurring deals make`} deals in this pipeline (${names}${recurring.length > 3 ? '…' : ''}). Move or delete ${recurring.length === 1 ? 'it' : 'them'} first.`);
      }
      await client.query(`DELETE FROM pipelines WHERE id = $1`, [pipelineId]);
      return { deleted: true };
    }, ctx);
  }

  /**
   * Replaces a pipeline's stages in one go: names, order, probability, required fields, and its final stages (CRM-06): the won one, the main
   * lost one, and any further lost ones. A final stage left out of the body stays as it is.
   */
  async saveStages(
    ctx: Ctx,
    pipelineId: string,
    body: { stages?: { id?: string; name?: string; win_probability?: number; required_fields?: string[]; color?: string | null }[]; won?: FinalStage; lost?: FinalStage; lost_stages?: (FinalStage & { id?: string })[] }
  ) {
    const stages = Array.isArray(body?.stages) ? body.stages : [];
    if (stages.length === 0) throw new BadRequestException('A pipeline needs at least one stage');
    if (stages.length > 20) throw new BadRequestException('At most 20 stages');
    await this.db.transaction(async (client) => {
      // Deals in the recycle bin move out of a removed stage with the others.
      await showDeleted(client);
      await companyWide(client);
      await this.assertVisible(client, 'pipelines', pipelineId, 'pipeline');
      const existing = (await client.query(`SELECT id FROM pipeline_stages WHERE pipeline_id = $1`, [pipelineId])).rows.map((r) => r.id as string);
      const keep: string[] = [];
      for (const [i, s] of stages.entries()) {
        const name = cleanName(s.name, 'Stage name');
        const prob = s.win_probability === undefined ? null : cleanProbability(s.win_probability);
        const req = (Array.isArray(s.required_fields) ? s.required_fields : []).filter((f) => (REQUIRABLE as readonly string[]).includes(f));
        const color = s.color ? String(s.color) : null;
        if (color !== null && !(STAGE_COLORS as readonly string[]).includes(color)) throw new BadRequestException(`“${name}” has a colour that is not in the palette`);
        if (s.id && existing.includes(s.id)) {
          await client.query(
            `UPDATE pipeline_stages SET name = $2, position = $3, win_probability = $4, required_fields = $5, color = $6 WHERE id = $1`,
            [s.id, name, i + 1, prob, JSON.stringify(req), color]
          );
          keep.push(s.id);
        } else {
          const r = await client.query(
            `INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields, color) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [pipelineId, name, i + 1, prob, JSON.stringify(req), color]
          );
          keep.push(r.rows[0].id);
        }
      }
      const removed = existing.filter((id) => !keep.includes(id));
      if (removed.length) {
        // Deals in removed stages move to the first stage.
        await client.query(`UPDATE deals SET stage_id = $2, updated_at = now() WHERE stage_id = ANY($1::uuid[])`, [removed, keep[0]]);
        await client.query(`DELETE FROM pipeline_stages WHERE id = ANY($1::uuid[])`, [removed]);
      }
      await this.saveFinalStages(client, pipelineId, body);
    }, ctx);
    return this.getPipelineWithStages(ctx.tenantId, pipelineId);
  }

  private async saveFinalStages(client: PoolClient, pipelineId: string, body: { won?: FinalStage; lost?: FinalStage; lost_stages?: (FinalStage & { id?: string })[] }) {
    const clean = (s: FinalStage) => {
      const name = cleanName(s?.name, 'Stage name');
      const color = s?.color ? String(s.color) : null;
      if (color !== null && !(STAGE_COLORS as readonly string[]).includes(color)) throw new BadRequestException(`“${name}” has a colour that is not in the palette`);
      return { name, color };
    };
    for (const kind of ['won', 'lost'] as const) {
      if (!body[kind]) continue;
      const s = clean(body[kind]);
      await client.query(`UPDATE pipelines SET ${kind}_name = $2, ${kind}_color = $3, updated_at = now() WHERE id = $1`, [pipelineId, s.name, s.color]);
    }
    if (body.lost_stages === undefined) return;
    if (!Array.isArray(body.lost_stages) || body.lost_stages.length > 10) throw new BadRequestException('At most 10 further lost stages');
    const existing = (await client.query(`SELECT id FROM pipeline_lost_stages WHERE pipeline_id = $1`, [pipelineId])).rows.map((r) => r.id as string);
    const keep: string[] = [];
    for (const [i, raw] of body.lost_stages.entries()) {
      const s = clean(raw);
      if (raw.id && existing.includes(raw.id)) {
        await client.query(`UPDATE pipeline_lost_stages SET name = $2, color = $3, position = $4 WHERE id = $1`, [raw.id, s.name, s.color, i + 1]);
        keep.push(raw.id);
      } else await client.query(`INSERT INTO pipeline_lost_stages (pipeline_id, name, color, position) VALUES ($1, $2, $3, $4)`, [pipelineId, s.name, s.color, i + 1]);
    }
    const removed = existing.filter((id) => !keep.includes(id));
    // Their deals stay lost, in the main lost stage; written here and not left to the database, so role scope cannot get in the way.
    if (removed.length) {
      await client.query(`UPDATE deals SET lost_stage_id = NULL, updated_at = now() WHERE lost_stage_id = ANY($1::uuid[])`, [removed]);
      await client.query(`DELETE FROM pipeline_lost_stages WHERE id = ANY($1::uuid[])`, [removed]);
    }
  }

  /** What a final stage means for a deal: its status, and which lost stage. Null when the key is a working stage. */
  private async finalStage(client: PoolClient, pipelineId: string, key: unknown): Promise<{ status: 'won' | 'lost'; lost_stage_id: string | null; name: string } | null> {
    if (key === 'won' || key === 'lost') return { status: key, lost_stage_id: null, name: key === 'won' ? 'Won' : 'Lost' };
    if (typeof key !== 'string' || !UUID.test(key)) return null;
    const r = (await client.query(`SELECT id, name FROM pipeline_lost_stages WHERE id = $1 AND pipeline_id = $2`, [key, pipelineId])).rows[0];
    return r ? { status: 'lost', lost_stage_id: r.id as string, name: r.name as string } : null;
  }

  // ---- Deals ----

  // ---- The server-side deal list (CRM-34) -------------------------------------------------------------------------------------------
  // Everything the web list, board, Activities columns and calendar need, filtered, sorted and paged by the database: a pipeline can hold
  // any number of deals, and the browser only ever holds a page.

  private async defsFor(ctx: Ctx) {
    return (await this.cf.defs(ctx.tenantId, 'deal')).filter((d) => canSee(d, ctx.userId));
  }
  /** The deal tables with the owner's name to sort by. */
  private static readonly FROM = `${DEAL_FROM} LEFT JOIN (SELECT id, lower(COALESCE(full_name, email)) AS owner_sort FROM tenant_members()) om ON om.id = d.owner_id`;

  /** One filtered, sorted page of deals with the counts the chips and the footer show. */
  async list(ctx: Ctx, raw: Record<string, unknown>, paging: { skip?: number; take?: number ; max?: number } = {}) {
    const defs = await this.defsFor(ctx);
    const q = cleanDealQuery(raw, defs);
    // Pages of up to 200 for the screen; the export (CRM-34) asks for bigger ones so a long file takes few queries.
    const take = Math.min(Math.max(paging.take ?? 25, 1), paging.max ?? 200);
    const skip = Math.max(paging.skip ?? 0, 0);
    const params: unknown[] = [];
    const where = dealWhere(q, params, defs);
    const rows = await this.db.query(
      `SELECT ${DEAL_COLUMNS}, ${DEAL_FLAGS}, ${canEditSql('deals', 'd')} AS can_edit, count(*) OVER ()::int AS full_count FROM ${DealsService.FROM}
        WHERE ${where} ORDER BY ${dealOrder(q, defs)} LIMIT ${take} OFFSET ${skip}`,
      params,
      ctx
    );
    // A page past the end has no rows to carry the count: ask for it.
    let total: number = rows.rows[0]?.full_count ?? 0;
    if (rows.rows.length === 0 && skip > 0) {
      const p2: unknown[] = [];
      total = (await this.db.query(`SELECT count(*)::int AS n FROM ${DealsService.FROM} WHERE ${dealWhere(q, p2, defs)}`, p2, ctx)).rows[0].n;
    }
    // The chips count one person's deals: the person in the Owner filter, else the one asking. Choosing a chip sets the owner too.
    const counterOwner = q.owner && UUID.test(q.owner) ? q.owner : ctx.userId;
    const cp: unknown[] = [];
    const counters = (
      await this.db.query(
        `SELECT ${DEAL_COUNTERS.map((c) => `count(*) FILTER (WHERE ${DEAL_COUNTER_SQL[c]})::int AS "${c}"`).join(', ')}
           FROM ${DealsService.FROM} WHERE ${dealWhere({ ...q, owner: counterOwner }, cp, defs, 'counter')}`,
        cp,
        ctx
      )
    ).rows[0];
    // Totals of what is shown: only for roles that may see stage and pipeline totals.
    let sums: { value: number; weighted: number } | null = null;
    if (await hasRight(this.db, ctx, 'stage_totals')) {
      const sp: unknown[] = [];
      sums = (
        await this.db.query(
          `SELECT COALESCE(sum(${DEAL_INR()}), 0)::bigint AS value, COALESCE(sum(${DEAL_INR()} * d.win_probability / 100), 0)::bigint AS weighted
             FROM ${DealsService.FROM} WHERE ${dealWhere(q, sp, defs)}`,
          sp,
          ctx
        )
      ).rows[0];
    }
    // Deals in this pipeline and status before any other filter: "none yet" is not "none match".
    const ap: unknown[] = [];
    const allCount = (await this.db.query(`SELECT count(*)::int AS n FROM ${DealsService.FROM} WHERE ${dealWhere(cleanDealQuery({ pipeline_id: q.pipeline_id, status: q.status }, defs), ap, defs)}`, ap, ctx)).rows[0].n as number;
    return { deals: rows.rows.map(({ full_count: _c, ...d }) => d), total, all_count: allCount, counters, counters_for: counterOwner ?? null, sums };
  }

  /** The board: the first `take` open deals of every stage and each stage's real total, in one query. */
  async board(ctx: Ctx, raw: Record<string, unknown>, take = 25) {
    const defs = await this.defsFor(ctx);
    const q = cleanDealQuery({ ...raw, status: 'open' }, defs);
    if (!q.pipeline_id) throw new BadRequestException('pipeline_id is required');
    const n = Math.min(Math.max(Math.floor(take) || 25, 1), 200);
    const params: unknown[] = [];
    const where = dealWhere(q, params, defs);
    const r = await this.db.query(
      `SELECT x.* FROM (
         SELECT ${DEAL_COLUMNS}, ${DEAL_FLAGS},
                row_number() OVER (PARTITION BY d.stage_id ORDER BY ${focusSql('d', 'deal')} DESC NULLS LAST, d.updated_at DESC, d.id) AS rn,
                count(*) OVER (PARTITION BY d.stage_id)::int AS stage_total,
                sum(${DEAL_INR()}) OVER (PARTITION BY d.stage_id)::bigint AS stage_value
           FROM ${DealsService.FROM} WHERE ${where}
       ) x WHERE x.rn <= ${n} ORDER BY x.stage_id, x.rn`,
      params,
      ctx
    );
    const showValues = await hasRight(this.db, ctx, 'stage_totals');
    const stages: Record<string, { total: number; value: number | null; deals: Record<string, unknown>[] }> = {};
    for (const { rn: _rn, stage_total, stage_value, ...deal } of r.rows) {
      const key = (deal.stage_id as string | null) ?? 'none';
      const s = (stages[key] ??= { total: stage_total as number, value: showValues ? (stage_value as number) : null, deals: [] });
      s.deals.push(deal);
    }
    return { stages };
  }

  /** The Activities view in one query: every column's first cards and real total (CRM-33). */
  async columns(ctx: Ctx, raw: Record<string, unknown>, take = 25) {
    const defs = await this.defsFor(ctx);
    const q = cleanDealQuery({ ...raw, status: 'open', bucket: undefined }, defs);
    const n = Math.min(Math.max(Math.floor(take) || 25, 1), 200);
    const params: unknown[] = [];
    const where = dealWhere(q, params, defs);
    const r = await this.db.query(
      `SELECT x.* FROM (
         SELECT ${DEAL_COLUMNS}, ${DEAL_FLAGS},
                row_number() OVER (PARTITION BY ${DEAL_BUCKET.expr} ORDER BY d.todo_deadlines[1] NULLS LAST, d.created_at DESC, d.id) AS rn,
                count(*) OVER (PARTITION BY ${DEAL_BUCKET.expr})::int AS bucket_total
           FROM ${DealsService.FROM} WHERE ${where}
       ) x WHERE x.deadline_bucket IS NOT NULL AND x.rn <= ${n} ORDER BY x.deadline_bucket, x.rn`,
      params,
      ctx
    );
    const columns: Record<string, { total: number; deals: Record<string, unknown>[] }> = Object.fromEntries(['overdue', 'today', 'this_week', 'next_week', 'later', 'none'].map((b) => [b, { total: 0, deals: [] }]));
    for (const { rn: _rn, bucket_total, ...deal } of r.rows) {
      const col = columns[deal.deadline_bucket as string];
      col.total = bucket_total as number;
      col.deals.push(deal);
    }
    return { columns };
  }

  /** The Calendar view (CRM-33): deals placed on a day by a date field, a month at a time, with the list's filters. */
  async calendar(ctx: Ctx, raw: Record<string, unknown>) {
    const defs = await this.defsFor(ctx);
    const q = cleanDealQuery(raw, defs);
    if (!q.cal_field || !q.cal_from || !q.cal_to) throw new BadRequestException('cal_field, cal_from and cal_to are required');
    if (new Date(q.cal_to).getTime() - new Date(q.cal_from).getTime() > 62 * 24 * 3600 * 1000) throw new BadRequestException('Show at most about two months at a time');
    const day = dealCalendarDay(q.cal_field, defs)!;
    const params: unknown[] = [];
    const where = dealWhere(q, params, defs);
    const r = await this.db.query(
      `SELECT x.day::text AS day, count(*)::int AS total,
              jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'status', x.status) ORDER BY x.rn) FILTER (WHERE x.rn <= 4) AS items
         FROM (SELECT d.id, d.name, d.status, ${day} AS day, row_number() OVER (PARTITION BY ${day} ORDER BY lower(d.name), d.id) AS rn
                 FROM ${DealsService.FROM} WHERE ${where}) x
        GROUP BY x.day ORDER BY x.day`,
      params,
      ctx
    );
    return { days: r.rows, total: r.rows.reduce((n, x) => n + (x.total as number), 0) };
  }

  /** Ids of every deal matching the filters, for "apply to all N matching". */
  async idsMatching(ctx: Ctx, filter: Record<string, unknown>): Promise<string[]> {
    const defs = await this.defsFor(ctx);
    // A list skips a filter on a field that is gone (an old saved view still opens), but a change to many must never reach more than was asked for.
    if (Object.entries(filter ?? {}).some(([k, v]) => CF_CODE.test(k) && v && !defs.some((d) => d.code === k))) {
      throw new BadRequestException('One of the filters is on a field that no longer exists. Clear the filters and choose the records again');
    }
    const q = cleanDealQuery(filter, defs);
    const params: unknown[] = [];
    const r = await this.db.query(`SELECT d.id FROM ${DealsService.FROM} WHERE ${dealWhere(q, params, defs)} LIMIT 5001`, params, ctx);
    if (r.rows.length > 5000) throw new BadRequestException('That is more than 5,000 deals. Narrow the filters first.');
    return r.rows.map((x) => x.id as string);
  }

  /** repeat: 'deal' or 'enquiry' (CRM-30), 'new' for neither, or any. */
  async getDealsByPipeline(tenantId: string, pipelineId: string, status = 'open', repeat?: string) {
    const statuses = status === 'all' ? ['open', 'won', 'lost'] : [status];
    if (repeat && !['any', 'new', 'enquiry', 'deal'].includes(repeat)) throw new BadRequestException('repeat must be new, enquiry, deal or any');
    const params: unknown[] = [pipelineId, statuses];
    const repeatSql = !repeat || repeat === 'any' ? '' : repeat === 'new' ? ' AND d.repeat_kind IS NULL' : ` AND d.repeat_kind = $${params.push(repeat)}`;
    const result = await this.db.query(
      `SELECT ${DEAL_COLUMNS}, ${DEAL_FLAGS} FROM ${DEAL_FROM}
       WHERE d.pipeline_id = $1 AND d.status = ANY($2::text[])${repeatSql}
       ORDER BY ${focusSql('d', 'deal')} DESC NULLS LAST, d.updated_at DESC, d.id`,
      params,
      { tenantId }
    );
    return result.rows;
  }

  private async checkRequired(client: PoolClient, stageId: string | null, deal: Record<string, unknown>, ctx: Ctx) {
    if (!stageId) return;
    const stage = await client.query(`SELECT name, required_fields FROM pipeline_stages WHERE id = $1`, [stageId]);
    // Standard fields the stage requires, and custom fields required at this stage (ADM-13).
    const defs = await this.cf.defs(ctx.tenantId, 'deal', client);
    const missing = [...missingRequired(stage.rows[0]?.required_fields, deal), ...requiredLabels(defs, deal.custom as Record<string, unknown> | undefined, stageId, ctx.userId)];
    if (missing.length) throw new BadRequestException(requiredMessage(missing, stage.rows[0].name));
  }

  /** What a copy takes over from its original, read in one go so that its amount and its product lines agree. */
  private async copySource(client: PoolClient, id: string) {
    const d = (await client.query(`SELECT d.id, d.name, d.value, d.currency, d.value_manual, d.visible_to_all, ${dealLinesSql('d')} AS lines FROM deals d WHERE d.id = $1`, [id])).rows[0];
    if (!d) throw new BadRequestException('The deal to copy does not exist');
    const lines = d.lines as Record<string, unknown>[];
    const total = linesTotal(lines);
    // An amount with no products behind it was always set by hand.
    const manual: boolean = d.value_manual || (lines.length === 0 && Number(d.value ?? 0) > 0);
    return {
      id: d.id as string, name: d.name as string, currency: d.currency as string, visible: d.visible_to_all as boolean, lines, total, manual,
      value: (manual || !lines.length ? d.value : total) as number | null,
    };
  }

  /** A quote's items as product lines of a deal, with the total they give there (CRM-09). */
  private async quoteLines(client: PoolClient, quoteId: string) {
    const rows = (await client.query(
      `SELECT l.product_id, l.description AS name, l.unit, l.hsn_sac_code, l.quantity, l.unit_price_in_paise, l.discount_percent, l.gst_rate AS tax_rate,
              l.discount_in_paise, l.line_total_in_paise, p.purchase_price_in_paise
         FROM invoice_line_items l LEFT JOIN products p ON p.id = l.product_id WHERE l.invoice_id = $1 ORDER BY l.position, l.created_at, l.id`,
      [quoteId]
    )).rows as Record<string, unknown>[];
    const lines = rows.map((l) => ({ ...l, tax_in_paise: lineAmounts({ quantity: 1, unit_price_in_paise: Number(l.line_total_in_paise), tax_rate: Number(l.tax_rate) }).tax }));
    return { lines, total: linesTotal(lines) };
  }

  /** Whether a quote belongs to a deal that is not in the recycle bin. The person may not see that deal, so the whole company is looked at. */
  private async quoteHasDeal(client: PoolClient, dealId: string | null) {
    if (!dealId) return false;
    return (await withCompanyWide(client, () => client.query('SELECT 1 FROM deals WHERE id = $1 AND deleted_at IS NULL', [dealId]))).rows.length > 0;
  }

  /** What the form for a deal made from a quote starts with: the customer, a name and the amount. The items come along when it is saved. */
  async quoteStart(ctx: Ctx, quoteId: string) {
    if (!UUID.test(quoteId)) throw new NotFoundException('Quote not found');
    return this.db.transaction(async (client) => {
      const quote = (await client.query(
        `SELECT i.id, i.invoice_type, i.invoice_number, i.deal_id, i.contact_id, i.bill_to_name, i.bill_to_gstin, NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), '') AS contact_name, c.company_id
           FROM invoices i LEFT JOIN contacts c ON c.id = i.contact_id WHERE i.id = $1`, [quoteId])).rows[0];
      if (!quote || quote.invoice_type !== 'quote') throw new NotFoundException('Quote not found');
      if (await this.quoteHasDeal(client, quote.deal_id)) throw new BadRequestException('This quote already belongs to a deal');
      // A quote billed straight to a company keeps only what it printed: the company is found by its GSTIN, else by a name only one has.
      const firms = quote.contact_id
        ? (await client.query('SELECT id, name FROM companies WHERE id = $1', [quote.company_id])).rows
        : (await client.query('SELECT id, name FROM companies WHERE CASE WHEN $1::text IS NOT NULL THEN gstin = $1 ELSE lower(name) = lower($2::text) END LIMIT 2', [quote.bill_to_gstin, quote.bill_to_name])).rows;
      const { lines, total } = await this.quoteLines(client, quoteId);
      return {
        quote_id: quote.id as string,
        quote_number: quote.invoice_number as string,
        name: `${quote.bill_to_name ?? quote.contact_name ?? 'Deal'} · ${quote.invoice_number}`.slice(0, 200),
        contact: quote.contact_name ? { id: quote.contact_id as string, name: quote.contact_name as string } : null,
        company: firms.length === 1 ? (firms[0] as { id: string; name: string }) : null,
        items: lines.length,
        value: total,
      };
    }, ctx);
  }

  /** A quote as the source of a new deal. Making something from a record needs the right to change that record. */
  private async quoteSource(client: PoolClient, id: string, typed: number | null) {
    if (!UUID.test(String(id))) throw new BadRequestException('That quote does not exist');
    const doc = await lockDocument(client, id);
    if (!doc || doc.invoice_type !== 'quote') throw new BadRequestException('That quote does not exist');
    const quote = (await client.query('SELECT invoice_number, deal_id, visible_to_all FROM invoices WHERE id = $1', [id])).rows[0];
    if (await this.quoteHasDeal(client, quote.deal_id)) throw new BadRequestException('This quote already belongs to a deal');
    const { lines, total } = await this.quoteLines(client, id);
    // An amount other than the items' is the person's own, and stays when the products change.
    const manual = typed !== null && typed !== total;
    return { id, name: quote.invoice_number as string, currency: 'INR', visible: quote.visible_to_all !== false, lines, total, manual, value: manual || !lines.length ? typed : total };
  }

  /**
   * Adds a deal. With `copyOf` it is automation's copy of another deal (CRM-36, CRM-42): the amount, currency, product lines, "amount set by hand"
   * flag and visibility come from that deal, and the timeline links back to it. All of it is part of the creation, so automation and workflows
   * hear "created" and never "changed". Only the server passes `copyOf`; a request's body cannot.
   *
   * With `quote_id` the deal is made from that quote: it takes the quote's items and amount, and the quote (and any invoice made from it) belongs to it.
   */
  async createDeal(
    ctx: Ctx,
    data: { name?: string; pipeline_id?: string; stage_id?: string; value?: number; win_probability?: number; owner_id?: string; expected_close_date?: string; contact_id?: string; company_id?: string; source?: string; deal_type?: string; description?: string; custom?: Record<string, unknown>; currency?: string; start_date?: string; contact_ids?: string[]; quote_id?: string },
    copyOf?: string
  ) {
    const contactIds = data?.contact_ids === undefined ? null : this.cleanContactIds(data.contact_ids);
    if (contactIds) data = { ...data, contact_id: contactIds[0] };
    const start = cleanDate(data?.start_date);
    const name = cleanName(data?.name, 'Deal name');
    if (!data.pipeline_id) throw new BadRequestException('pipeline_id is required');
    const typed = cleanValue(data.value);
    const close = cleanDate(data.expected_close_date);
    await requireCan(this.db, ctx, 'deal', 'add');
    await requirePipelineAdd(this.db, ctx, data.pipeline_id);
    return this.db
      .transaction(async (client) => {
        await this.assertVisible(client, 'pipelines', data.pipeline_id, 'pipeline');
        await this.assertVisible(client, 'contacts', data.contact_id, 'contact');
        await this.assertVisible(client, 'companies', data.company_id, 'company');
        await this.assertActive(client, data.owner_id);
        // No company given: the deal is with the contact's company, if any.
        const companyId = data.company_id ||
          (data.contact_id ? (await client.query(`SELECT company_id FROM contacts WHERE id = $1`, [data.contact_id])).rows[0]?.company_id : null) ||
          null;
        let stage = data.stage_id
          ? (await client.query(`SELECT id, win_probability FROM pipeline_stages WHERE id = $1 AND pipeline_id = $2`, [data.stage_id, data.pipeline_id])).rows[0]
          : (await client.query(`SELECT id, win_probability FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position LIMIT 1`, [data.pipeline_id])).rows[0];
        if (data.stage_id && !stage) throw new BadRequestException('That stage is not in this pipeline');
        stage = stage ?? { id: null, win_probability: 0 };
        const owner = data.owner_id || ctx.userId || null;
        const source = copyOf ? await this.copySource(client, copyOf) : data.quote_id ? await this.quoteSource(client, data.quote_id, typed) : null;
        const value = source ? source.value : typed;
        // The deal's amount is in this currency's minor units (CRM-42); INR unless another of the company's currencies is chosen. A copy
        // keeps its original's currency, also one that is switched off for new deals by now.
        const currency = source ? source.currency : data.currency ? await CurrenciesService.assertUsable(client, data.currency) : 'INR';
        // No date given: the company's usual deal length gives one, before the stage's required fields are checked.
        const expected = close ?? (await closeDateRules(client)).planned;
        // Custom fields: checked, and those required on every save or at this stage must be filled (ADM-13).
        const customClean = await this.cf.clean(ctx, 'deal', data.custom ?? undefined, { enforce: true, stageKey: stage.id, q: client });
        await this.checkRequired(client, stage.id, { value, expected_close_date: expected, contact_id: data.contact_id ?? null, owner_id: owner, custom: customClean.custom }, ctx);
        // The person may give the deal to someone else, so the new row is written company-wide (the add right was checked above).
        const id = await withCompanyWide(client, async () => {
          // A copy says itself whether its amount was set by hand; the setting keeps the database from deciding that by the amount.
          if (source) await client.query(`SELECT set_config('app.products_sync', 'on', true)`);
          const r = await client.query(
            `INSERT INTO deals (tenant_id, name, description, pipeline_id, stage_id, value, win_probability, owner_id,
                                expected_close_date, contact_id, company_id, source, deal_type, status, custom, currency,
                                products_total_in_paise, products_count, value_manual, visible_to_all, start_date)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'open', $14, $15, $16, $17, $18, $19, $20) RETURNING id`,
            [
              ctx.tenantId, name, data.description?.trim() || null, data.pipeline_id, stage.id, value,
              data.win_probability !== undefined ? cleanProbability(data.win_probability) : stage.win_probability ?? 0,
              owner, expected, data.contact_id || null, companyId, data.source?.trim().slice(0, 200) || null,
              data.deal_type?.trim().slice(0, 50) || null,
              JSON.stringify(customClean.custom),
              currency,
              source?.total ?? 0, source?.lines.length ?? 0, source?.manual ?? false, source?.visible ?? true, start,
            ]
          );
          if (source) {
            await client.query(`SELECT set_config('app.products_sync', '', true)`);
            await copyLinesToDeal(client, ctx, r.rows[0].id, source.lines);
            if (copyOf) await client.query(
              `INSERT INTO deal_contacts (tenant_id, deal_id, contact_id, position) SELECT tenant_id, $2, contact_id, position FROM deal_contacts WHERE deal_id = $1 AND contact_id IS DISTINCT FROM $3`,
              [source.id, r.rows[0].id, data.contact_id || null]
            );
          }
          return r.rows[0].id as string;
        });
        if (contactIds && contactIds.length > 1) await this.saveExtraContacts(client, ctx, id, contactIds[0], contactIds);
        await this.log(client, ctx, id, 'created', null, name);
        if (source && !copyOf) {
          await client.query('UPDATE invoices SET deal_id = $2, updated_at = now() WHERE id = $1', [source.id, id]);
          await withCompanyWide(client, () => client.query('UPDATE invoices SET deal_id = $2 WHERE source_quote_id = $1 AND deal_id IS NULL', [source.id, id]));
          await this.log(client, ctx, id, 'activity', null, null, `Created from quote ${source.name}`);
        }
        if (source && copyOf) await this.log(client, ctx, id, 'copied', source.id, source.name, `Copied by automation from “${source.name.slice(0, 120)}”`);
        return id;
      }, ctx)
      // What the person just created is shown back to them even if they gave it to someone else.
      .then((id) => asSystem(() => this.getDeal(ctx.tenantId, id)));
  }

  async getDeal(tenantId: string, dealId: string) {
    const result = await this.db.query(`SELECT ${DEAL_COLUMNS}, ${EXTRA_CONTACTS} FROM ${DEAL_FROM} WHERE d.id = $1`, [dealId], { tenantId });
    return result.rows[0] || null;
  }

  /** Deal page timeline (CRM-07): activities, notes, tasks and quotes/invoices, newest first. */
  async getTimeline(tenantId: string, dealId: string) {
    const deal = await this.getDeal(tenantId, dealId);
    if (!deal) throw new NotFoundException('Deal not found');
    const [acts, tasks, invoices, original] = await Promise.all([
      this.db.query(
        `SELECT a.id, a.activity_type, a.old_value, a.new_value, a.body, a.user_id, a.created_at,
                os.name AS old_stage, ns.name AS new_stage
         FROM deal_activities a
         LEFT JOIN pipeline_stages os ON a.activity_type = 'stage_change' AND os.id::text = a.old_value
         LEFT JOIN pipeline_stages ns ON a.activity_type = 'stage_change' AND ns.id::text = a.new_value
         WHERE a.deal_id = $1 ORDER BY a.created_at DESC, a.activity_type = 'created' LIMIT 300`,
        [dealId],
        { tenantId }
      ),
      this.db.query(
        `SELECT id, number, title, status, responsible_id, deadline, created_at, completed_at
         FROM tasks WHERE related_type = 'deal' AND related_id = $1 ORDER BY created_at DESC`,
        [dealId],
        { tenantId }
      ),
      this.db.query(
        `SELECT id, invoice_number, invoice_type, status, total_in_paise, payment_status, created_at
         FROM invoices WHERE deal_id = $1 ORDER BY created_at DESC`,
        [dealId],
        { tenantId }
      ),
      // The deal this one was copied from (CRM-36), for people who may see that one.
      this.db.query(
        `SELECT d.id, d.name FROM deal_activities a JOIN deals d ON d.id = CASE WHEN a.activity_type = 'copied' THEN a.old_value::uuid END
          WHERE a.deal_id = $1 AND a.activity_type = 'copied' LIMIT 1`,
        [dealId],
        { tenantId }
      ),
    ]);
    return { deal, activities: acts.rows, tasks: tasks.rows, invoices: invoices.rows, copied_from: original.rows[0] ?? null };
  }

  async updateDeal(
    ctx: Ctx,
    dealId: string,
    data: Partial<{ name: string; description: string; stage_id: string; value: number; win_probability: number; owner_id: string; expected_close_date: string; contact_id: string; company_id: string; source: string; deal_type: string; status: string; lost_reason: string; custom: Record<string, unknown>; currency: string; start_date: string; contact_ids: string[] }>
  ) {
    const allowed = ['name', 'description', 'stage_id', 'value', 'win_probability', 'owner_id', 'expected_close_date', 'contact_id', 'company_id', 'source', 'deal_type', 'status', 'lost_reason', 'custom', 'currency', 'start_date', 'contact_ids'];
    const unknown = Object.keys(data ?? {}).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    let customChanged: string[] = [];
    // The whole list of contacts, the first one being the deal's contact (CRM-06).
    const contactIds = data?.contact_ids === undefined ? null : this.cleanContactIds(data.contact_ids);

    return this.db
      .transaction(async (client) => {
        const cur = (await client.query(`SELECT * FROM deals WHERE id = $1 FOR UPDATE`, [dealId])).rows[0];
        if (!cur) await refuseEdit(client, 'deals', dealId, 'deal');
        const next: Record<string, unknown> = {};
        if (contactIds) data = { ...data, contact_id: (contactIds[0] ?? null) as string };
        // Moving a deal to a final stage is winning or losing it (CRM-06): the same path as the Won and Lost buttons.
        const final = data.stage_id === undefined || data.stage_id === cur.stage_id ? null : await this.finalStage(client, cur.pipeline_id, data.stage_id);
        if (final) {
          const reason = data.lost_reason === undefined && final.status === 'lost' && cur.status === 'lost' ? cur.lost_reason : data.lost_reason;
          data = { ...data, stage_id: undefined, status: final.status, lost_reason: reason };
          next.lost_stage_id = final.lost_stage_id;
        }
        if (data.name !== undefined) next.name = cleanName(data.name, 'Deal name');
        if (data.description !== undefined) next.description = data.description?.trim() || null;
        if (data.value !== undefined) next.value = cleanValue(data.value);
        if (data.currency !== undefined && String(data.currency).toUpperCase() !== cur.currency) {
          // CRM-42. Product lines are priced in the deal's currency: change it while there are none (remove them, or keep the currency).
          if (Number(cur.products_count) > 0) throw new BadRequestException('This deal has product lines priced in ' + cur.currency + '. Remove them before changing the currency.');
          next.currency = await CurrenciesService.assertUsable(client, data.currency);
          // As in Bitrix24, the amount is converted at today's rate unless a new amount is sent with the currency.
          if (data.value === undefined && cur.value !== null) {
            next.value = Number((await client.query(`SELECT crm_convert($1::bigint, $2, $3, (now() AT TIME ZONE 'Asia/Kolkata')::date) AS v`, [cur.value, cur.currency, next.currency])).rows[0].v);
          }
        }
        if (data.win_probability !== undefined) next.win_probability = cleanProbability(data.win_probability);
        if (data.expected_close_date !== undefined) next.expected_close_date = cleanDate(data.expected_close_date);
        if (data.start_date !== undefined) next.start_date = cleanDate(data.start_date);
        if (data.owner_id !== undefined) {
          await this.assertActive(client, data.owner_id);
          next.owner_id = data.owner_id || null;
        }
        if (data.contact_id !== undefined) {
          // The contact it already has may be one this person cannot see: sending it back changes nothing.
          if (data.contact_id !== cur.contact_id) await this.assertVisible(client, 'contacts', data.contact_id, 'contact');
          next.contact_id = data.contact_id || null;
          // Picking a contact at another company moves the deal with them, unless a company is also sent.
          if (data.contact_id && data.contact_id !== cur.contact_id && data.company_id === undefined) {
            const co = (await client.query(`SELECT company_id FROM contacts WHERE id = $1`, [data.contact_id])).rows[0]?.company_id;
            if (co) next.company_id = co;
          }
        }
        if (data.company_id !== undefined) {
          await this.assertVisible(client, 'companies', data.company_id, 'company');
          next.company_id = data.company_id || null;
        }
        if (data.source !== undefined) next.source = data.source?.trim().slice(0, 200) || null;
        if (data.deal_type !== undefined) next.deal_type = data.deal_type?.trim().slice(0, 50) || null;
        if (data.custom !== undefined) {
          // Required fields apply to the stage the deal ends up in.
          const r = await this.cf.clean(ctx, 'deal', data.custom, { existing: cur.custom, enforce: true, stageKey: (data.stage_id ?? cur.stage_id) as string, q: client });
          next.custom = r.custom;
          customChanged = r.changed;
        }
        if (data.stage_id !== undefined && data.stage_id !== cur.stage_id) {
          const stage = (await client.query(`SELECT id, win_probability FROM pipeline_stages WHERE id = $1 AND pipeline_id = $2`, [data.stage_id, cur.pipeline_id])).rows[0];
          if (!stage) throw new BadRequestException('That stage is not in this pipeline');
          next.stage_id = stage.id;
          if (data.win_probability === undefined && stage.win_probability !== null) next.win_probability = stage.win_probability;
          if (cur.status !== 'open' && data.status === undefined) {
            next.status = 'open';
            next.lost_stage_id = null;
          }
        }
        if (data.status !== undefined) {
          if (!['open', 'won', 'lost'].includes(data.status)) throw new BadRequestException('Status must be open, won or lost');
          next.status = data.status;
          if (data.status === 'won') next.win_probability = 100;
          if (data.status === 'lost') {
            next.win_probability = 0;
            next.lost_reason = data.lost_reason?.trim() || null;
          }
          if (data.status !== 'lost') {
            next.lost_reason = null;
            next.lost_stage_id = null;
          }
        } else if (data.lost_reason !== undefined) {
          next.lost_reason = data.lost_reason?.trim() || null;
        }
        // Won or lost just now: dated today if the company asks for it, unless this same save chose another date.
        if ((next.status === 'won' || next.status === 'lost') && next.status !== cur.status &&
            (data.expected_close_date === undefined || (next.expected_close_date ?? null) === (cur.expected_close_date ?? null))) {
          const today = (await closeDateRules(client)).onFinish;
          if (today) next.expected_close_date = today;
        }

        const merged = { ...cur, ...next };
        if (next.stage_id) await this.checkRequired(client, next.stage_id as string, merged, ctx);

        const changed = Object.entries(next).filter(([k, v]) => JSON.stringify(cur[k] ?? null) !== JSON.stringify(v ?? null));
        const extraChanged = contactIds ? await this.saveExtraContacts(client, ctx, dealId, contactIds[0] ?? null, contactIds) : false;
        if (extraChanged) await this.log(client, ctx, dealId, 'contacts_change', null, null);
        if (changed.length === 0) {
          if (extraChanged) await client.query(`UPDATE deals SET updated_at = now() WHERE id = $1`, [dealId]);
          return dealId;
        }
        const sets = changed.map(([k], i) => `${k} = $${i + 2}`);
        if (changed.some(([k]) => k === 'status')) sets.push('status_updated_at = now()');
        // The deal was locked above under the person's scope; the change may hand it to a colleague, so it runs company-wide.
        await withCompanyWide(client, () => client.query(`UPDATE deals SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [dealId, ...changed.map(([, v]) => v)]));

        // Every change is logged (CRM-06 "Every move is logged").
        const typeOf: Record<string, string> = {
          stage_id: 'stage_change', value: 'value_change', owner_id: 'owner_change', status: 'status_change', currency: 'currency_change',
          expected_close_date: 'close_date_change', start_date: 'start_date_change', win_probability: 'probability_change', name: 'renamed', contact_id: 'contact_change', company_id: 'company_change',
        };
        if (next.owner_id && next.owner_id !== cur.owner_id) {
          await this.notifications.notify(ctx, [next.owner_id as string], { type: 'deal_assigned', title: `Deal given to you: ${merged.name}`, link: `/deals/${dealId}` }, client);
        }
        for (const [k, v] of changed) {
          if (typeOf[k]) await this.log(client, ctx, dealId, typeOf[k], cur[k] instanceof Date ? (cur[k] as Date).toISOString().slice(0, 10) : cur[k], v, k === 'status' && v === 'lost' ? (next.lost_reason as string | undefined) : undefined);
        }
        if (final && final.lost_stage_id && final.lost_stage_id !== cur.lost_stage_id) await this.log(client, ctx, dealId, 'lost_stage', cur.lost_stage_id, final.lost_stage_id, final.name);
        if (customChanged.length) await this.log(client, ctx, dealId, 'fields_change', null, null, customChanged.join(', '));
        return dealId;
      }, ctx)
      .then((id) => asSystem(() => this.getDeal(ctx.tenantId, id)));
  }

  /** A note or a logged call, meeting, email or WhatsApp message on the timeline. */
  async addActivity(ctx: Ctx, dealId: string, body: { type?: string; body?: string }) {
    const type = body?.type ?? 'note';
    if (!['note', 'call', 'meeting', 'email', 'whatsapp'].includes(type)) throw new BadRequestException('type must be note, call, meeting, email or whatsapp');
    const text = String(body?.body ?? '').trim();
    if (!text) throw new BadRequestException('Write something first');
    await this.db.transaction(async (client) => {
      if ((await client.query(`SELECT 1 FROM deals WHERE id = $1`, [dealId])).rows.length === 0) throw new NotFoundException('Deal not found');
      await this.log(client, ctx, dealId, type, null, null, text.slice(0, 5000));
      await client.query(`UPDATE deals SET updated_at = now() WHERE id = $1`, [dealId]);
    }, ctx);
    return this.getTimeline(ctx.tenantId, dealId);
  }

  /**
   * Bulk actions on the deal list (CRM-03): assign, move to a stage or to another pipeline, mark won/lost/open, delete.
   * A fixed number of queries whatever the count, so 500 deals finish well inside 10 seconds.
   * Every change is still logged per deal (CRM-06). Deals a stage would reject are skipped
   * and named, never half-moved.
   */
  async bulk(ctx: Ctx, body: { ids?: unknown; filter?: Record<string, unknown>; action?: string; owner_id?: string | null; stage_id?: string; pipeline_id?: string; status?: string; lost_reason?: string; visible_to_all?: unknown; user_ids?: unknown; mode?: ObserverMode }) {
    // Ticked rows, or every deal matching the list's filters ("all 1,200 matching").
    const ids = body?.filter && typeof body.filter === 'object' ? await this.idsMatching(ctx, body.filter) : Array.isArray(body?.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)))] : [];
    if (ids.length === 0) throw new BadRequestException('Select at least one deal');
    if (ids.length > 5000) throw new BadRequestException('Select at most 5,000 deals at a time');
    if (body.action === 'observers') {
      const { updated, skipped } = await bulkObservers(this.db, { tenantId: ctx.tenantId, userId: ctx.userId! }, 'deal', ids, body.user_ids, body.mode);
      return { updated, skipped };
    }
    if (!['assign', 'stage', 'pipeline', 'status', 'visibility', 'delete'].includes(body.action ?? '')) throw new BadRequestException('action must be assign, stage, pipeline, status, visibility, observers or delete');
    if (body.action === 'pipeline') {
      if (!body.pipeline_id || !UUID.test(body.pipeline_id)) throw new BadRequestException('Choose a pipeline');
      await requirePipelineAdd(this.db, ctx, body.pipeline_id);
    }
    if (body.action === 'visibility' && typeof body.visible_to_all !== 'boolean') throw new BadRequestException('Visible to everyone must be yes or no');

    return this.db.transaction(async (client) => {
      const logMany = async (type: string, rows: { id: string; old: unknown }[], newValue: unknown, text: string | null = null) => {
        if (rows.length === 0) return;
        await client.query(
          `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, user_id, body)
           SELECT $1, x.id, $2, x.old, $3, $4, $5 FROM unnest($6::uuid[], $7::text[]) AS x(id, old)`,
          [ctx.tenantId, type, newValue == null ? null : String(newValue as string), ctx.userId ?? null, text,
           rows.map((r) => r.id), rows.map((r) => (r.old == null ? null : String(r.old as string)))]
        );
      };
      const deals = (
        await client.query(
          `SELECT id, name, pipeline_id, stage_id, status, lost_stage_id, value, expected_close_date, contact_id, owner_id, custom
           FROM deals WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
          [ids]
        )
      ).rows as Record<string, any>[];
      const skipped: { id: string; name: string; reason: string }[] = [];

      if (body.action === 'delete') {
        const moved = await moveToBin(client, 'deals', deals.map((d) => d.id), ctx.userId);
        return { updated: moved.length, skipped };
      }

      if (body.action === 'visibility') {
        // The deals were locked above under the person's scope; hiding them can take them out of it.
        const done = await withCompanyWide(client, () => client.query(`UPDATE deals SET visible_to_all = $2, updated_at = now() WHERE id = ANY($1::uuid[]) AND visible_to_all <> $2 RETURNING id`, [deals.map((d) => d.id), body.visible_to_all]));
        return { updated: done.rows.length, skipped };
      }

      if (body.action === 'assign') {
        const owner = body.owner_id || null;
        await this.assertActive(client, owner);
        const change = deals.filter((d) => d.owner_id !== owner);
        // These deals were locked above under the person's scope; handing them over takes them out of reach.
        await withCompanyWide(client, () => client.query(`UPDATE deals SET owner_id = $2, updated_at = now() WHERE id = ANY($1::uuid[])`, [change.map((d) => d.id), owner]));
        await logMany('owner_change', change.map((d) => ({ id: d.id, old: d.owner_id })), owner);
        if (owner && owner !== ctx.userId && change.length) {
          await this.notifications.notify(
            ctx,
            [owner],
            { type: 'deal_assigned', title: change.length === 1 ? `Deal given to you: ${change[0].name}` : `${change.length} deals given to you`, link: change.length === 1 ? `/deals/${change[0].id}` : '/deals' },
            client
          );
        }
        return { updated: change.length, skipped };
      }

      // A final stage chosen as the stage to move to is winning or losing them.
      let lostStage: { id: string; name: string; pipeline_id: string } | null = null;
      if (body.action === 'stage' && (body.stage_id === 'won' || body.stage_id === 'lost')) body = { ...body, action: 'status', status: body.stage_id };
      else if (body.action === 'stage' && body.stage_id && UUID.test(body.stage_id)) {
        lostStage = (await client.query(`SELECT id, name, pipeline_id FROM pipeline_lost_stages WHERE id = $1`, [body.stage_id])).rows[0] ?? null;
        if (lostStage) body = { ...body, action: 'status', status: 'lost' };
      }

      if (body.action === 'stage' || body.action === 'pipeline') {
        const toPipeline = body.action === 'pipeline';
        if (body.stage_id ? !UUID.test(body.stage_id) : !toPipeline) throw new BadRequestException('Choose a stage');
        const stage = (
          await client.query(
            `SELECT id, pipeline_id, name, win_probability, required_fields FROM pipeline_stages
              WHERE ($1::uuid IS NULL OR id = $1) AND ($2::uuid IS NULL OR pipeline_id = $2) ORDER BY position LIMIT 1`,
            [body.stage_id || null, toPipeline ? body.pipeline_id : null]
          )
        ).rows[0];
        if (!stage) throw new BadRequestException(toPipeline ? 'That pipeline has no such stage' : 'That stage does not exist');
        const move: Record<string, any>[] = [];
        const bulkDefs = await this.cf.defs(ctx.tenantId, 'deal', client);
        for (const d of deals) {
          if (toPipeline && d.pipeline_id === stage.pipeline_id) {
            skipped.push({ id: d.id, name: d.name, reason: 'It is already in that pipeline' });
            continue;
          }
          if (!toPipeline && d.pipeline_id !== stage.pipeline_id) {
            skipped.push({ id: d.id, name: d.name, reason: 'It is in another pipeline' });
            continue;
          }
          if (d.stage_id === stage.id && d.status === 'open') continue;
          const missing = [...missingRequired(stage.required_fields, d), ...requiredLabels(bulkDefs, d.custom, stage.id, ctx.userId)];
          if (missing.length) {
            skipped.push({ id: d.id, name: d.name, reason: requiredMessage(missing, stage.name) });
            continue;
          }
          move.push(d);
        }
        // The deals were locked above under the person's scope; another pipeline can be one they may add to but not see.
        await withCompanyWide(client, () => client.query(
          `UPDATE deals SET pipeline_id = $4, stage_id = $2, win_probability = COALESCE($3, win_probability),
                  status_updated_at = CASE WHEN status <> 'open' THEN now() ELSE status_updated_at END,
                  status = 'open', lost_reason = NULL, updated_at = now()
           WHERE id = ANY($1::uuid[])`,
          [move.map((d) => d.id), stage.id, stage.win_probability, stage.pipeline_id]
        ));
        await logMany('stage_change', move.filter((d) => d.stage_id !== stage.id).map((d) => ({ id: d.id, old: d.stage_id })), stage.id, toPipeline ? 'Moved to another pipeline' : null);
        await logMany('status_change', move.filter((d) => d.status !== 'open').map((d) => ({ id: d.id, old: d.status })), 'open');
        return { updated: move.length, skipped };
      }

      // status
      const status = body.status;
      if (!['open', 'won', 'lost'].includes(status ?? '')) throw new BadRequestException('Status must be open, won or lost');
      const reason = status === 'lost' ? body.lost_reason?.trim().slice(0, 500) || null : null;
      if (lostStage) {
        for (const d of deals) if (d.pipeline_id !== lostStage.pipeline_id) skipped.push({ id: d.id, name: d.name, reason: 'It is in another pipeline' });
      }
      const here = deals.filter((d) => !lostStage || d.pipeline_id === lostStage.pipeline_id);
      const change = here.filter((d) => d.status !== status);
      // Already lost, in another lost stage: only the stage changes, not the day it was lost.
      const restaged = lostStage || body.stage_id === 'lost' ? here.filter((d) => d.status === 'lost' && status === 'lost' && d.lost_stage_id !== (lostStage?.id ?? null)) : [];
      if (restaged.length) await client.query(`UPDATE deals SET lost_stage_id = $2, lost_reason = COALESCE($3, lost_reason), updated_at = now() WHERE id = ANY($1::uuid[])`, [restaged.map((d) => d.id), lostStage?.id ?? null, reason]);
      await client.query(
        `UPDATE deals SET status = $2, status_updated_at = now(), lost_reason = $3, lost_stage_id = $4,
                win_probability = CASE $2 WHEN 'won' THEN 100 WHEN 'lost' THEN 0 ELSE
                  COALESCE((SELECT s.win_probability FROM pipeline_stages s WHERE s.id = deals.stage_id), win_probability) END,
                updated_at = now()
         WHERE id = ANY($1::uuid[])`,
        [change.map((d) => d.id), status, reason, lostStage?.id ?? null]
      );
      await logMany('status_change', change.map((d) => ({ id: d.id, old: d.status })), status, reason);
      const today = status === 'open' ? null : (await closeDateRules(client)).onFinish;
      const redated = today ? change.filter((d) => d.expected_close_date !== today) : [];
      if (redated.length) {
        await client.query(`UPDATE deals SET expected_close_date = $2 WHERE id = ANY($1::uuid[])`, [redated.map((d) => d.id), today]);
        await logMany('close_date_change', redated.map((d) => ({ id: d.id, old: d.expected_close_date })), today);
      }
      if (lostStage) await logMany('lost_stage', [...change, ...restaged].map((d) => ({ id: d.id, old: d.lost_stage_id })), lostStage.id, lostStage.name);
      return { updated: change.length + restaged.length, skipped };
    }, ctx);
  }

  /** Deleting moves a deal to the recycle bin for 30 days (CRM-29). */
  async deleteDeal(tenantId: string, dealId: string, userId?: string) {
    const moved = await this.db.transaction((client) => moveToBin(client, 'deals', [dealId], userId), { tenantId, userId });
    return moved.length > 0;
  }
}
