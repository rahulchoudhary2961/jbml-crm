import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId?: string };

/** Fields a stage can require before a deal may enter it (CRM-06). */
export const REQUIRABLE = ['value', 'expected_close_date', 'contact_id', 'owner_id'] as const;
const REQUIRABLE_LABEL: Record<string, string> = {
  value: 'deal value',
  expected_close_date: 'expected close date',
  contact_id: 'contact',
  owner_id: 'owner',
};
const DEFAULT_STAGES = [
  ['New', 10],
  ['Qualified', 25],
  ['Proposal sent', 50],
  ['Negotiation', 75],
] as const;
const DEAL_COLUMNS = `d.id, d.name, d.description, d.pipeline_id, d.stage_id, d.value, d.win_probability,
  d.expected_close_date, d.owner_id, d.contact_id, d.status, d.lost_reason, d.created_at, d.updated_at,
  d.status_updated_at, c.first_name || COALESCE(' ' || c.last_name, '') AS contact_name, c.company_id,
  co.name AS company_name, c.phone_normalized AS contact_phone, c.email AS contact_email`;
const DEAL_FROM = `deals d LEFT JOIN contacts c ON c.id = d.contact_id LEFT JOIN companies co ON co.id = c.company_id`;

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
  constructor(private db: DatabaseService) {}

  private async log(client: PoolClient, ctx: Ctx, dealId: string, type: string, oldV: unknown, newV: unknown, body?: string) {
    await client.query(
      `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, user_id, body)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [ctx.tenantId, dealId, type, oldV == null ? null : String(oldV as string), newV == null ? null : String(newV as string), ctx.userId ?? null, body ?? null]
    );
  }

  private async assertVisible(client: PoolClient, table: 'contacts' | 'pipelines', id: string | null | undefined, what: string) {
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

  // ---- Pipelines and stages ----

  async getPipelines(tenantId: string) {
    const result = await this.db.query(
      `SELECT p.id, p.name, p.is_default,
              (SELECT count(*)::int FROM deals d WHERE d.pipeline_id = p.id AND d.status = 'open') AS open_deals
       FROM pipelines p ORDER BY p.is_default DESC, p.name`,
      [],
      { tenantId }
    );
    return result.rows;
  }

  async getPipelineWithStages(tenantId: string, pipelineId: string) {
    const result = await this.db.query(
      `SELECT p.id, p.name, p.is_default,
              COALESCE(json_agg(json_build_object('id', s.id, 'name', s.name, 'position', s.position,
                       'win_probability', s.win_probability, 'required_fields', s.required_fields)
                       ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL), '[]') AS stages
       FROM pipelines p LEFT JOIN pipeline_stages s ON p.id = s.pipeline_id
       WHERE p.id = $1 GROUP BY p.id, p.name, p.is_default`,
      [pipelineId],
      { tenantId }
    );
    return result.rows[0] || null;
  }

  async createPipeline(ctx: Ctx, body: { name?: string }) {
    const name = cleanName(body?.name, 'Pipeline name');
    return this.db.transaction(async (client) => {
      // Plan limit (PRD "Plans, pricing and limits"): Free 1, Start 2, Standard 10.
      const plan = (await client.query(`SELECT plan FROM tenants WHERE id = $1`, [ctx.tenantId])).rows[0]?.plan ?? 'free';
      const limit = ({ free: 1, start: 2, standard: 10 } as Record<string, number>)[plan];
      const count = (await client.query(`SELECT count(*)::int AS n FROM pipelines`)).rows[0].n;
      if (limit !== undefined && count >= limit) {
        throw new HttpException(
          { statusCode: 402, limit: true, message: `Your plan allows ${limit} pipeline${limit === 1 ? '' : 's'}. Upgrade to add more.` },
          HttpStatus.PAYMENT_REQUIRED
        );
      }
      const p = await client.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, $2, false) RETURNING id`, [ctx.tenantId, name]);
      for (const [i, [stage, prob]] of DEFAULT_STAGES.entries()) {
        await client.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability) VALUES ($1, $2, $3, $4)`, [p.rows[0].id, stage, i + 1, prob]);
      }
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
      const deals = await client.query(`SELECT count(*)::int AS n FROM deals WHERE pipeline_id = $1`, [pipelineId]);
      if (deals.rows[0].n > 0) throw new BadRequestException('Move or delete the deals in this pipeline first');
      const total = await client.query(`SELECT count(*)::int AS n FROM pipelines`);
      if (total.rows[0].n <= 1) throw new BadRequestException('You need at least one pipeline');
      const r = await client.query(`DELETE FROM pipelines WHERE id = $1 RETURNING is_default`, [pipelineId]);
      if (r.rows.length === 0) throw new NotFoundException('Pipeline not found');
      if (r.rows[0].is_default) {
        await client.query(`UPDATE pipelines SET is_default = true WHERE id = (SELECT id FROM pipelines ORDER BY created_at LIMIT 1)`);
      }
      return { deleted: true };
    }, ctx);
  }

  /** Replaces a pipeline's stages in one go: names, order, probability, required fields (CRM-06). */
  async saveStages(
    ctx: Ctx,
    pipelineId: string,
    body: { stages?: { id?: string; name?: string; win_probability?: number; required_fields?: string[] }[] }
  ) {
    const stages = Array.isArray(body?.stages) ? body.stages : [];
    if (stages.length === 0) throw new BadRequestException('A pipeline needs at least one stage');
    if (stages.length > 20) throw new BadRequestException('At most 20 stages');
    await this.db.transaction(async (client) => {
      await this.assertVisible(client, 'pipelines', pipelineId, 'pipeline');
      const existing = (await client.query(`SELECT id FROM pipeline_stages WHERE pipeline_id = $1`, [pipelineId])).rows.map((r) => r.id as string);
      const keep: string[] = [];
      for (const [i, s] of stages.entries()) {
        const name = cleanName(s.name, 'Stage name');
        const prob = s.win_probability === undefined ? null : cleanProbability(s.win_probability);
        const req = (Array.isArray(s.required_fields) ? s.required_fields : []).filter((f) => (REQUIRABLE as readonly string[]).includes(f));
        if (s.id && existing.includes(s.id)) {
          await client.query(
            `UPDATE pipeline_stages SET name = $2, position = $3, win_probability = $4, required_fields = $5 WHERE id = $1`,
            [s.id, name, i + 1, prob, JSON.stringify(req)]
          );
          keep.push(s.id);
        } else {
          const r = await client.query(
            `INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [pipelineId, name, i + 1, prob, JSON.stringify(req)]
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
    }, ctx);
    return this.getPipelineWithStages(ctx.tenantId, pipelineId);
  }

  // ---- Deals ----

  async getDealsByPipeline(tenantId: string, pipelineId: string, status = 'open') {
    const statuses = status === 'all' ? ['open', 'won', 'lost'] : [status];
    const result = await this.db.query(
      `SELECT ${DEAL_COLUMNS} FROM ${DEAL_FROM}
       WHERE d.pipeline_id = $1 AND d.status = ANY($2::text[])
       ORDER BY d.updated_at DESC`,
      [pipelineId, statuses],
      { tenantId }
    );
    return result.rows;
  }

  private async checkRequired(client: PoolClient, stageId: string | null, deal: Record<string, unknown>) {
    if (!stageId) return;
    const stage = await client.query(`SELECT name, required_fields FROM pipeline_stages WHERE id = $1`, [stageId]);
    const required: string[] = stage.rows[0]?.required_fields ?? [];
    const missing = required.filter((f) => deal[f] === null || deal[f] === undefined || deal[f] === '' || (f === 'value' && !deal[f]));
    if (missing.length) {
      throw new BadRequestException(
        `Fill in the ${missing.map((f) => REQUIRABLE_LABEL[f] ?? f).join(' and ')} before moving the deal to “${stage.rows[0].name}”.`
      );
    }
  }

  async createDeal(
    ctx: Ctx,
    data: { name?: string; pipeline_id?: string; stage_id?: string; value?: number; win_probability?: number; owner_id?: string; expected_close_date?: string; contact_id?: string; description?: string }
  ) {
    const name = cleanName(data?.name, 'Deal name');
    if (!data.pipeline_id) throw new BadRequestException('pipeline_id is required');
    const value = cleanValue(data.value);
    const close = cleanDate(data.expected_close_date);
    return this.db
      .transaction(async (client) => {
        await this.assertVisible(client, 'pipelines', data.pipeline_id, 'pipeline');
        await this.assertVisible(client, 'contacts', data.contact_id, 'contact');
        await this.assertActive(client, data.owner_id);
        let stage = data.stage_id
          ? (await client.query(`SELECT id, win_probability FROM pipeline_stages WHERE id = $1 AND pipeline_id = $2`, [data.stage_id, data.pipeline_id])).rows[0]
          : (await client.query(`SELECT id, win_probability FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position LIMIT 1`, [data.pipeline_id])).rows[0];
        if (data.stage_id && !stage) throw new BadRequestException('That stage is not in this pipeline');
        stage = stage ?? { id: null, win_probability: 0 };
        const owner = data.owner_id || ctx.userId || null;
        await this.checkRequired(client, stage.id, { value, expected_close_date: close, contact_id: data.contact_id ?? null, owner_id: owner });
        const r = await client.query(
          `INSERT INTO deals (tenant_id, name, description, pipeline_id, stage_id, value, win_probability, owner_id,
                              expected_close_date, contact_id, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'open') RETURNING id`,
          [
            ctx.tenantId, name, data.description?.trim() || null, data.pipeline_id, stage.id, value,
            data.win_probability !== undefined ? cleanProbability(data.win_probability) : stage.win_probability ?? 0,
            owner, close, data.contact_id || null,
          ]
        );
        await this.log(client, ctx, r.rows[0].id, 'created', null, name);
        return r.rows[0].id as string;
      }, ctx)
      .then((id) => this.getDeal(ctx.tenantId, id));
  }

  async getDeal(tenantId: string, dealId: string) {
    const result = await this.db.query(`SELECT ${DEAL_COLUMNS} FROM ${DEAL_FROM} WHERE d.id = $1`, [dealId], { tenantId });
    return result.rows[0] || null;
  }

  /** Deal page timeline (CRM-07): activities, notes, tasks and quotes/invoices, newest first. */
  async getTimeline(tenantId: string, dealId: string) {
    const deal = await this.getDeal(tenantId, dealId);
    if (!deal) throw new NotFoundException('Deal not found');
    const [acts, tasks, invoices] = await Promise.all([
      this.db.query(
        `SELECT a.id, a.activity_type, a.old_value, a.new_value, a.body, a.user_id, a.created_at,
                os.name AS old_stage, ns.name AS new_stage
         FROM deal_activities a
         LEFT JOIN pipeline_stages os ON a.activity_type = 'stage_change' AND os.id::text = a.old_value
         LEFT JOIN pipeline_stages ns ON a.activity_type = 'stage_change' AND ns.id::text = a.new_value
         WHERE a.deal_id = $1 ORDER BY a.created_at DESC LIMIT 300`,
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
    ]);
    return { deal, activities: acts.rows, tasks: tasks.rows, invoices: invoices.rows };
  }

  async updateDeal(
    ctx: Ctx,
    dealId: string,
    data: Partial<{ name: string; description: string; stage_id: string; value: number; win_probability: number; owner_id: string; expected_close_date: string; contact_id: string; status: string; lost_reason: string }>
  ) {
    const allowed = ['name', 'description', 'stage_id', 'value', 'win_probability', 'owner_id', 'expected_close_date', 'contact_id', 'status', 'lost_reason'];
    const unknown = Object.keys(data ?? {}).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);

    return this.db
      .transaction(async (client) => {
        const cur = (await client.query(`SELECT * FROM deals WHERE id = $1 FOR UPDATE`, [dealId])).rows[0];
        if (!cur) throw new NotFoundException('Deal not found');
        const next: Record<string, unknown> = {};
        if (data.name !== undefined) next.name = cleanName(data.name, 'Deal name');
        if (data.description !== undefined) next.description = data.description?.trim() || null;
        if (data.value !== undefined) next.value = cleanValue(data.value);
        if (data.win_probability !== undefined) next.win_probability = cleanProbability(data.win_probability);
        if (data.expected_close_date !== undefined) next.expected_close_date = cleanDate(data.expected_close_date);
        if (data.owner_id !== undefined) {
          await this.assertActive(client, data.owner_id);
          next.owner_id = data.owner_id || null;
        }
        if (data.contact_id !== undefined) {
          await this.assertVisible(client, 'contacts', data.contact_id, 'contact');
          next.contact_id = data.contact_id || null;
        }
        if (data.stage_id !== undefined && data.stage_id !== cur.stage_id) {
          const stage = (await client.query(`SELECT id, win_probability FROM pipeline_stages WHERE id = $1 AND pipeline_id = $2`, [data.stage_id, cur.pipeline_id])).rows[0];
          if (!stage) throw new BadRequestException('That stage is not in this pipeline');
          next.stage_id = stage.id;
          if (data.win_probability === undefined && stage.win_probability !== null) next.win_probability = stage.win_probability;
          if (cur.status !== 'open' && data.status === undefined) next.status = 'open';
        }
        if (data.status !== undefined) {
          if (!['open', 'won', 'lost'].includes(data.status)) throw new BadRequestException('Status must be open, won or lost');
          next.status = data.status;
          if (data.status === 'won') next.win_probability = 100;
          if (data.status === 'lost') {
            next.win_probability = 0;
            next.lost_reason = data.lost_reason?.trim() || null;
          }
          if (data.status === 'open') next.lost_reason = null;
        } else if (data.lost_reason !== undefined) {
          next.lost_reason = data.lost_reason?.trim() || null;
        }

        const merged = { ...cur, ...next };
        if (next.stage_id) await this.checkRequired(client, next.stage_id as string, merged);

        const changed = Object.entries(next).filter(([k, v]) => JSON.stringify(cur[k] ?? null) !== JSON.stringify(v ?? null));
        if (changed.length === 0) return dealId;
        const sets = changed.map(([k], i) => `${k} = $${i + 2}`);
        if (changed.some(([k]) => k === 'status')) sets.push('status_updated_at = now()');
        await client.query(`UPDATE deals SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [dealId, ...changed.map(([, v]) => v)]);

        // Every change is logged (CRM-06 "Every move is logged").
        const typeOf: Record<string, string> = {
          stage_id: 'stage_change', value: 'value_change', owner_id: 'owner_change', status: 'status_change',
          expected_close_date: 'close_date_change', win_probability: 'probability_change', name: 'renamed', contact_id: 'contact_change',
        };
        for (const [k, v] of changed) {
          if (typeOf[k]) await this.log(client, ctx, dealId, typeOf[k], cur[k] instanceof Date ? (cur[k] as Date).toISOString().slice(0, 10) : cur[k], v, k === 'status' && v === 'lost' ? (next.lost_reason as string | undefined) : undefined);
        }
        return dealId;
      }, ctx)
      .then((id) => this.getDeal(ctx.tenantId, id));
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

  async deleteDeal(tenantId: string, dealId: string) {
    const result = await this.db.query(`DELETE FROM deals WHERE id = $1 RETURNING id`, [dealId], { tenantId });
    return result.rows.length > 0;
  }
}
