import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { canAutomate, requireAutomation, requireCan } from '../common/access.js';
import { AutomationService, STAGE_LIMIT } from './automation.service.js';
import type { Q } from './records.js';

type Ctx = { tenantId: string; userId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row = { id: string; pipeline_id: string; stage: string; name: string; settings: Record<string, unknown>; conditions: unknown; timing: unknown; run_as: string | null; enabled: boolean; with_previous: boolean };

/**
 * Pipelines and the tunnels between them on one page (CRM-36). A tunnel is a "Tunnel to another pipeline" rule on the stage it starts
 * from, so this page and the rules board always show the same ones.
 */
@Injectable()
export class TunnelsService {
  constructor(private db: DatabaseService, private automation: AutomationService) {}

  async list(ctx: Ctx) {
    await requireCan(this.db, ctx, 'deal', 'read', 'You do not have access to deals');
    const [pipelines, rules] = await Promise.all([
      this.db.query(
        `SELECT p.id, p.name, p.is_default, p.won_name, p.lost_name,
                (SELECT COALESCE(json_agg(json_build_object('key', ls.id, 'name', ls.name) ORDER BY ls.position), '[]') FROM pipeline_lost_stages ls WHERE ls.pipeline_id = p.id) AS lost_stages, COALESCE(json_agg(json_build_object('key', s.id, 'name', s.name) ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL), '[]') AS stages
           FROM pipelines p LEFT JOIN pipeline_stages s ON s.pipeline_id = p.id GROUP BY p.id ORDER BY p.is_default DESC, p.name`, [], ctx),
      this.db.query(`SELECT id, pipeline_id, stage, name, settings, conditions, enabled FROM automation_rules WHERE entity = 'deal' AND kind = 'rule' AND type = 'tunnel' ORDER BY position, created_at`, [], ctx),
    ]);
    type Stage = { key: string; name: string; final?: boolean };
    const all = pipelines.rows as { id: string; name: string; is_default: boolean; won_name: string; lost_name: string; lost_stages: Stage[]; stages: Stage[] }[];
    // The final stages under their own names, a pipeline's further lost ones too (180).
    const finals = (p: (typeof all)[number]): Stage[] => [{ key: 'won', name: p.won_name }, { key: 'lost', name: p.lost_name }, ...p.lost_stages].map((s) => ({ ...s, final: true }));
    return {
      pipelines: all.map((p) => ({ id: p.id, name: p.name, is_default: p.is_default, stages: [...p.stages, ...finals(p)] })),
      tunnels: (rules.rows as Row[]).map((r) => {
        const to = all.find((p) => p.id === r.settings.pipeline_id);
        const stage = (r.settings.stage as string | null) || null;
        const from = all.find((p) => p.id === r.pipeline_id);
        return {
          id: r.id, name: r.name, enabled: r.enabled, conditional: Array.isArray(r.conditions) && r.conditions.length > 0,
          from_pipeline_id: r.pipeline_id, from_stage: r.stage, to_pipeline_id: (r.settings.pipeline_id as string) ?? null, to_stage: stage,
          mode: r.settings.mode === 'move' ? 'move' : 'copy', deal_name: (r.settings.name as string) ?? '', owner: (r.settings.owner as string) ?? null,
          // Its stage or pipeline was deleted since: said here, because the rule itself only fails when a deal comes by.
          problem: !to ? 'The pipeline it leads to was deleted' : to.id === r.pipeline_id ? 'It leads back to its own pipeline' : stage && !to.stages.some((s) => s.key === stage) ? 'The stage it leads to was deleted'
            : !to.stages.length ? 'The pipeline it leads to has no stages' : !(from && [...from.stages, ...finals(from)].some((s) => s.key === r.stage)) ? 'The stage it starts from was deleted' : null,
        };
      }),
      can_edit: await canAutomate(this.db, ctx, 'deal'),
      stage_limit: STAGE_LIMIT,
    };
  }

  /** Where it goes: a stage (or the first one) of another pipeline. A deal arrives open, so not won or lost. */
  private async target(c: Q, from: string, settings: Record<string, unknown>) {
    const to = String(settings.pipeline_id ?? '');
    if (!UUID.test(to) || !(await c.query(`SELECT 1 FROM pipelines WHERE id = $1`, [to])).rows.length) throw new BadRequestException('Choose the pipeline the tunnel leads to');
    if (to === from) throw new BadRequestException('A tunnel leads to another pipeline');
    const stage = settings.stage;
    if (stage ? !UUID.test(String(stage as string)) || !(await c.query(`SELECT 1 FROM pipeline_stages WHERE id = $1 AND pipeline_id = $2`, [stage, to])).rows.length : !(await c.query(`SELECT 1 FROM pipeline_stages WHERE pipeline_id = $1`, [to])).rows.length) {
      throw new BadRequestException('Choose a stage of the pipeline it leads to');
    }
  }

  private settings(body: Record<string, unknown>, old: Record<string, unknown> = {}): Record<string, unknown> {
    const next = { ...old };
    if (body.to_pipeline_id !== undefined) next.pipeline_id = body.to_pipeline_id;
    if (body.to_stage !== undefined) next.stage = body.to_stage || null;
    if (body.mode !== undefined) next.mode = body.mode;
    // Left empty they are not kept at all: the copy then takes the deal's own name and owner, as always.
    for (const [from, key] of [['deal_name', 'name'], ['owner', 'owner']] as const) {
      if (body[from] === undefined) continue;
      if (body[from]) next[key] = body[from];
      else delete next[key];
    }
    return next;
  }

  /** The end of a stage's rules, when there is room for one more. */
  private async last(c: Q, pipelineId: string, stage: string): Promise<number> {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`automation-stage:${pipelineId}:${stage}`]);
    const r = (await c.query(`SELECT count(*)::int AS n, COALESCE(max(position) FILTER (WHERE kind = 'rule') + 1, 0)::int AS p FROM automation_rules WHERE entity = 'deal' AND pipeline_id = $1 AND stage = $2`, [pipelineId, stage])).rows[0];
    if (r.n >= STAGE_LIMIT) throw new HttpException({ statusCode: 402, limit: true, message: `A stage can hold up to ${STAGE_LIMIT} rules and triggers. Remove some to add more.` }, HttpStatus.PAYMENT_REQUIRED);
    return r.p as number;
  }

  async create(ctx: Ctx, body: Record<string, unknown>) {
    await requireAutomation(this.db, ctx, 'deal', 'manage automation rules');
    const from = String((body.from_pipeline_id as string | undefined) ?? '');
    if (!UUID.test(from)) throw new BadRequestException('Choose the pipeline the tunnel starts from');
    const id = await this.db.transaction(async (c) => {
      const settings = this.settings(body, { mode: 'copy' });
      await this.target(c, from, settings);
      const r = await this.automation.check(c, ctx, 'deal', from, { kind: 'rule', type: 'tunnel', name: body.name, stage: body.from_stage, settings });
      const position = await this.last(c, from, r.stage);
      return (await c.query(
        `INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name, position, settings, created_by, updated_by) VALUES ($1, 'deal', $2, $3, 'rule', 'tunnel', $4, $5, $6, $7, $7) RETURNING id`,
        [ctx.tenantId, from, r.stage, r.name, position, JSON.stringify(r.settings), ctx.userId]
      )).rows[0].id as string;
    }, ctx);
    return { id, ...(await this.list(ctx)) };
  }

  private async row(c: Q, id: string): Promise<Row> {
    const r = UUID.test(id) ? (await c.query(`SELECT * FROM automation_rules WHERE id = $1 AND entity = 'deal' AND kind = 'rule' AND type = 'tunnel' FOR UPDATE`, [id])).rows[0] : null;
    if (!r) throw new NotFoundException('That tunnel no longer exists. Reload and try again.');
    return r as Row;
  }

  /** Changes what is sent; its timing, conditions and place on the board stay as set on the rules board. */
  async update(ctx: Ctx, id: string, body: Record<string, unknown>) {
    await requireAutomation(this.db, ctx, 'deal', 'manage automation rules');
    await this.db.transaction(async (c) => {
      const old = await this.row(c, id);
      const from = String((body.from_pipeline_id as string | undefined) ?? old.pipeline_id);
      if (!UUID.test(from)) throw new BadRequestException('Choose the pipeline the tunnel starts from');
      const settings = this.settings(body, old.settings);
      await this.target(c, from, settings);
      const r = await this.automation.check(c, ctx, 'deal', from, { ...old, kind: 'rule', type: 'tunnel', name: body.name ?? old.name, stage: body.from_stage ?? old.stage, settings, enabled: body.enabled ?? old.enabled });
      const moved = from !== old.pipeline_id || r.stage !== old.stage;
      const position = moved ? await this.last(c, from, r.stage) : null;
      await c.query(
        `UPDATE automation_rules SET pipeline_id = $2, stage = $3, name = $4, settings = $5, enabled = $6, position = COALESCE($7, position), with_previous = CASE WHEN $7::int IS NULL THEN with_previous ELSE false END, updated_by = $8, updated_at = now() WHERE id = $1`,
        [id, from, r.stage, r.name, JSON.stringify(r.settings), r.enabled, position, ctx.userId]
      );
    }, ctx);
    return this.list(ctx);
  }

  async remove(ctx: Ctx, id: string) {
    await requireAutomation(this.db, ctx, 'deal', 'manage automation rules');
    await this.db.transaction(async (c) => {
      await this.row(c, id);
      await c.query(`DELETE FROM automation_rules WHERE id = $1`, [id]);
    }, ctx);
    return this.list(ctx);
  }
}
