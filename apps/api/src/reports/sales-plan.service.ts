import { BadRequestException, Injectable } from '@nestjs/common';
import { hasRight, requireRight, type Right } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { optionalUuid } from './period.js';

type Who = { tenantId: string; userId: string };
const MONTHS = { month: 1, quarter: 3, half: 6, year: 12 } as const;
export type PlanPeriod = keyof typeof MONTHS;
export type PlanBy = 'person' | 'pipeline' | 'company';
export interface PlanLine {
  /** The person or pipeline; null for the whole company. */
  id: string | null;
  name: string;
  target_in_paise: number;
  target_deals: number | null;
  actual_in_paise: number;
  actual_deals: number;
}
const DAY = /^\d{4}-(0[1-9]|1[0-2])-01$/;
const todayIst = (now: Date) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);

/** The first day of the period a date falls in. Half-years and years belong to the financial year, which starts in April. */
export function planStart(period: PlanPeriod, day: string): string {
  const y = Number(day.slice(0, 4));
  const sinceApril = (Number(day.slice(5, 7)) + 8) % 12;
  const first = sinceApril - (sinceApril % MONTHS[period]);
  const april = Number(day.slice(5, 7)) >= 4 ? y : y - 1;
  return new Date(Date.UTC(april, 3 + first, 1)).toISOString().slice(0, 10);
}

/** The sales plan by period and by person, pipeline or company (CRM-43). What was won is counted as the asking person may see it. */
@Injectable()
export class SalesPlanService {
  constructor(private db: DatabaseService) {}

  private read(q: { period?: unknown; start?: unknown; by?: unknown }, now: Date) {
    const period = (q.period ?? 'month') as PlanPeriod;
    if (typeof period !== 'string' || !Object.hasOwn(MONTHS, period)) throw new BadRequestException('period must be month, quarter, half or year');
    const by = (q.by ?? 'person') as PlanBy;
    if (!['person', 'pipeline', 'company'].includes(by)) throw new BadRequestException('by must be person, pipeline or company');
    const start = q.start === undefined || q.start === '' ? planStart(period, todayIst(now)) : q.start;
    if (typeof start !== 'string' || !DAY.test(start) || planStart(period, start) !== start) throw new BadRequestException(`start must be the first day of a ${period === 'half' ? 'half-year' : period}, like ${planStart(period, todayIst(now))}`);
    return { period, by, start };
  }

  async get(who: Who, query: { period?: unknown; start?: unknown; by?: unknown }, now: Date = new Date()) {
    const { period, by, start } = this.read(query ?? {}, now);
    const canSet = await hasRight(this.db, who, 'sales_plan');
    const canView = canSet || (await hasRight(this.db, who, 'sales_plan_view' as Right));
    const end = new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)) - 1 + MONTHS[period], 1)).toISOString().slice(0, 10);
    const head = { period, by, start, end, can_set: canSet, can_view: canView };
    // Without the right to see the plan, a person has their own line and nothing about pipelines or the company.
    if (!canView && by !== 'person') return { ...head, rows: [] as PlanLine[] };
    const subject = by === 'person' ? 'owner_id' : by === 'pipeline' ? 'pipeline_id' : 'NULL::uuid';
    const lines = {
      person: `SELECT m.id, COALESCE(m.full_name, m.email) AS name, 0 AS pos FROM tenant_members() m WHERE m.status = 'active' AND ($4 OR m.id = $5::uuid)`,
      pipeline: `SELECT p.id, p.name, p.position AS pos FROM pipelines p WHERE $4 AND $5::uuid IS NOT NULL`,
      company: `SELECT NULL::uuid AS id, 'Whole company' AS name, 0 AS pos WHERE $4 AND $5::uuid IS NOT NULL`,
    }[by];
    const target = { person: 't.user_id = s.id', pipeline: 't.pipeline_id = s.id', company: 't.user_id IS NULL AND t.pipeline_id IS NULL' }[by];
    const rows = (
      await this.db.query(
        `WITH won AS (
           SELECT ${subject} AS id, COALESCE(sum(crm_deal_inr(value, currency, status, status_updated_at)), 0)::bigint AS value, count(*)::int AS n
             FROM deals
            WHERE deleted_at IS NULL AND status = 'won'
              AND status_updated_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND status_updated_at < ($2::date::timestamp AT TIME ZONE 'Asia/Kolkata')
            GROUP BY 1),
              s AS (${lines})
         SELECT s.id, s.name, COALESCE(t.target_in_paise, 0)::bigint AS target_in_paise, t.target_deals, COALESCE(w.value, 0)::bigint AS actual_in_paise, COALESCE(w.n, 0)::int AS actual_deals
           FROM s
           LEFT JOIN sales_targets t ON t.period = $3 AND t.starts_on = $1::date AND ${target}
           LEFT JOIN won w ON w.id IS NOT DISTINCT FROM s.id
          ORDER BY s.pos, s.name`,
        [start, end, period, canView, who.userId],
        who
      )
    ).rows.map((r) => ({ ...r, target_in_paise: Number(r.target_in_paise), actual_in_paise: Number(r.actual_in_paise) })) as PlanLine[];
    return { ...head, rows };
  }

  /** Sets targets for one period. A line with no amount and no count removes the target. */
  async set(who: Who, body: { period?: unknown; start?: unknown; by?: unknown; targets?: { id?: string | null; amount_in_paise?: number; deals?: number | null }[] }, now: Date = new Date()) {
    await requireRight(this.db, who, 'sales_plan', 'set the sales plan');
    if (body?.start === undefined) throw new BadRequestException('Say which period the targets are for');
    const { period, by, start } = this.read(body, now);
    const targets = Array.isArray(body.targets) ? body.targets : [];
    if (targets.length === 0 || targets.length > 500) throw new BadRequestException('Send between 1 and 500 targets');
    const seen = new Set<string>();
    const lines = targets.map((t) => {
      const id = by === 'company' ? null : (optionalUuid(t?.id ?? undefined, 'id') ?? null);
      if (by !== 'company' && !id) throw new BadRequestException(`Choose a ${by} for each target`);
      if (seen.has(id ?? '')) throw new BadRequestException(`A ${by} can only appear once`);
      seen.add(id ?? '');
      const amount = t.amount_in_paise ?? 0;
      if (!Number.isInteger(amount) || amount < 0 || amount > 100_000_000_000_000) throw new BadRequestException('The target must be a rupee amount from 0 upwards');
      const deals = t.deals ?? null;
      if (deals !== null && (!Number.isInteger(deals) || deals < 0 || deals > 100000)) throw new BadRequestException('The number of deals must be a whole number from 0 upwards');
      return { id, amount, deals };
    });
    await this.db.transaction(async (client) => {
      const ids = lines.map((l) => l.id);
      if (by !== 'company') {
        const ok = await client.query(by === 'person' ? `SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[]) AND status = 'active'` : `SELECT id FROM pipelines WHERE id = ANY($1::uuid[])`, [ids]);
        if (ok.rows.length !== ids.length) throw new BadRequestException(by === 'person' ? 'Targets can only be set for active members of this company' : 'Choose pipelines from the list');
      }
      const user = by === 'person' ? 'x.id' : 'NULL::uuid';
      const pipeline = by === 'pipeline' ? 'x.id' : 'NULL::uuid';
      const keep = lines.filter((l) => l.amount > 0 || l.deals !== null);
      const drop = lines.filter((l) => !keep.includes(l));
      if (drop.length) await client.query(`DELETE FROM sales_targets t USING unnest($3::uuid[]) AS x(id) WHERE t.period = $1 AND t.starts_on = $2::date AND t.user_id IS NOT DISTINCT FROM ${user} AND t.pipeline_id IS NOT DISTINCT FROM ${pipeline}`, [period, start, drop.map((l) => l.id)]);
      if (keep.length) {
        await client.query(
          `INSERT INTO sales_targets (tenant_id, period, starts_on, user_id, pipeline_id, target_in_paise, target_deals, updated_by)
           SELECT $1, $2, $3::date, ${user}, ${pipeline}, x.amount, x.deals, $4 FROM unnest($5::uuid[], $6::bigint[], $7::int[]) AS x(id, amount, deals)
           ON CONFLICT ON CONSTRAINT sales_targets_subject_period DO UPDATE
             SET target_in_paise = EXCLUDED.target_in_paise, target_deals = EXCLUDED.target_deals, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [who.tenantId, period, start, who.userId, keep.map((l) => l.id), keep.map((l) => l.amount), keep.map((l) => l.deals)]
        );
      }
    }, who);
    return this.get(who, { period, by, start }, now);
  }
}
