import { BadRequestException, Injectable } from '@nestjs/common';
import { hasRight, requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { LEAD_SOURCE } from './funnels.service.js';
import { optionalUuid, parsePeriod } from './period.js';

type Who = { tenantId: string; userId: string };

export interface PersonRow {
  owner_id: string | null;
  leads_new: number;
  leads_converted: number;
  leads_lost: number;
  deals_new: number;
  deals_won: number;
  deals_won_value_in_paise: number;
  deals_lost: number;
  activities_created: number;
  activities_completed: number;
  activities_overdue: number;
}

export interface PlanRow {
  user_id: string;
  month: string;
  target_in_paise: number;
  target_deals: number | null;
  actual_in_paise: number;
  actual_deals: number;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthIst = (now: Date) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 7);

/** Reports per person and the sales plan (CRM-43). Every query runs as the asking person, so their role's scope decides what counts. */
@Injectable()
export class ReportsService {
  constructor(private db: DatabaseService) {}

  /**
   * Leads, deals and activities per responsible person in the period.
   * Leads: new (created), converted and lost (moved or added there: the same source as the lead funnel, so the two agree). Deals: new (created), won and lost
   * (closed in the period, by the date the status last changed, with the value won). Activities: created, completed in the
   * period, and open ones that are overdue right now.
   */
  async people(who: Who, q: { from?: string; to?: string; owner_id?: string }, now: Date = new Date()): Promise<{ period: { from: string; to: string }; rows: PersonRow[] }> {
    const p = parsePeriod(q.from, q.to, now);
    const owner = optionalUuid(q.owner_id, 'owner_id');
    const sql = `
      WITH ${LEAD_SOURCE},
      l_new AS (
        SELECT owner_id, count(*)::int AS n FROM leads
         WHERE deleted_at IS NULL AND created_at >= $1 AND created_at < $2 GROUP BY owner_id),
      l_closed AS (
        SELECT r.owner_id, f.sem, count(DISTINCT f.rec)::int AS n FROM fin f JOIN recs r ON r.id = f.rec
         WHERE f.at >= $1 AND f.at < $2 GROUP BY r.owner_id, f.sem),
      l_conv AS (SELECT owner_id, n FROM l_closed WHERE sem = 'won'),
      l_lost AS (SELECT owner_id, n FROM l_closed WHERE sem = 'lost'),
      d_new AS (
        SELECT owner_id, count(*)::int AS n FROM deals
         WHERE deleted_at IS NULL AND created_at >= $1 AND created_at < $2 GROUP BY owner_id),
      d_closed AS (
        SELECT owner_id, status, count(*)::int AS n, COALESCE(sum(crm_deal_inr(value, currency, status, status_updated_at)), 0)::bigint AS value FROM deals
         WHERE deleted_at IS NULL AND status IN ('won', 'lost') AND status_updated_at >= $1 AND status_updated_at < $2
         GROUP BY owner_id, status),
      a_new AS (SELECT responsible_id AS owner_id, count(*)::int AS n FROM crm_activities WHERE created_at >= $1 AND created_at < $2 GROUP BY 1),
      a_done AS (SELECT responsible_id AS owner_id, count(*)::int AS n FROM crm_activities WHERE completed_at >= $1 AND completed_at < $2 GROUP BY 1),
      a_over AS (
        SELECT responsible_id AS owner_id, count(*)::int AS n FROM crm_activities
         WHERE completed_at IS NULL AND kind <> 'incoming' AND deadline < now() GROUP BY 1),
      keys AS (
        SELECT owner_id FROM l_new UNION SELECT owner_id FROM l_conv UNION SELECT owner_id FROM l_lost UNION SELECT owner_id FROM d_new
        UNION SELECT owner_id FROM d_closed UNION SELECT owner_id FROM a_new UNION SELECT owner_id FROM a_done UNION SELECT owner_id FROM a_over)
      SELECT k.owner_id,
             COALESCE(ln.n, 0) AS leads_new, COALESCE(lc.n, 0) AS leads_converted, COALESCE(ll.n, 0) AS leads_lost,
             COALESCE(dn.n, 0) AS deals_new,
             COALESCE((SELECT n FROM d_closed c WHERE c.owner_id IS NOT DISTINCT FROM k.owner_id AND c.status = 'won'), 0) AS deals_won,
             COALESCE((SELECT value FROM d_closed c WHERE c.owner_id IS NOT DISTINCT FROM k.owner_id AND c.status = 'won'), 0)::bigint AS deals_won_value_in_paise,
             COALESCE((SELECT n FROM d_closed c WHERE c.owner_id IS NOT DISTINCT FROM k.owner_id AND c.status = 'lost'), 0) AS deals_lost,
             COALESCE(an.n, 0) AS activities_created, COALESCE(ad.n, 0) AS activities_completed, COALESCE(ao.n, 0) AS activities_overdue
        FROM keys k
        LEFT JOIN l_new ln ON ln.owner_id IS NOT DISTINCT FROM k.owner_id
        LEFT JOIN l_conv lc ON lc.owner_id IS NOT DISTINCT FROM k.owner_id
        LEFT JOIN l_lost ll ON ll.owner_id IS NOT DISTINCT FROM k.owner_id
        LEFT JOIN d_new dn ON dn.owner_id IS NOT DISTINCT FROM k.owner_id
        LEFT JOIN a_new an ON an.owner_id IS NOT DISTINCT FROM k.owner_id
        LEFT JOIN a_done ad ON ad.owner_id IS NOT DISTINCT FROM k.owner_id
        LEFT JOIN a_over ao ON ao.owner_id IS NOT DISTINCT FROM k.owner_id
       WHERE ($3::uuid IS NULL OR k.owner_id = $3)
       ORDER BY deals_won_value_in_paise DESC, leads_new DESC, k.owner_id`;
    const rows = (await this.db.query(sql, [p.fromTs, p.toTs, owner], who)).rows.map((r) => ({ ...r, deals_won_value_in_paise: Number(r.deals_won_value_in_paise) })) as PersonRow[];
    return { period: { from: p.from, to: p.to }, rows };
  }

  /**
   * Targets and what was won, per person and month (IST). The actual is the value and number of deals won, by the month the
   * deal's status last changed to won. People without the sales plan right see only their own line.
   */
  async salesPlan(who: Who, q: { from?: string; to?: string; month?: string }, now: Date = new Date()) {
    const from = q.month ?? q.from ?? monthIst(now);
    const to = q.month ?? q.to ?? from;
    for (const [v, what] of [[from, 'from'], [to, 'to']] as const) if (!MONTH.test(v)) throw new BadRequestException(`${what} must be a month like 2026-04`);
    if (from > to) throw new BadRequestException('"from" is after "to"');
    const first = `${from}-01`;
    const last = `${to}-01`;
    const spanMonths = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5)) + 1;
    if (spanMonths > 24) throw new BadRequestException('Choose at most 24 months');
    const canSet = await hasRight(this.db, who, 'sales_plan');
    // Seeing everyone's plan is a right of its own; whoever may set it may see it.
    const canView = await hasRight(this.db, who, 'sales_plan_view');
    const rows = (
      await this.db.query(
        `WITH months AS (SELECT to_char(g, 'YYYY-MM-DD') AS month, g AS first_day FROM generate_series($1::date, $2::date, interval '1 month') g),
              won AS (
                SELECT owner_id, to_char(status_updated_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-01') AS month,
                       COALESCE(sum(crm_deal_inr(value, currency, status, status_updated_at)), 0)::bigint AS value, count(*)::int AS n
                  FROM deals
                 WHERE deleted_at IS NULL AND status = 'won' AND owner_id IS NOT NULL
                   AND status_updated_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND status_updated_at < ((($2::date + interval '1 month')::timestamp) AT TIME ZONE 'Asia/Kolkata')
                 GROUP BY 1, 2)
         SELECT m.id AS user_id, mo.month, COALESCE(t.target_in_paise, 0)::bigint AS target_in_paise, t.target_deals,
                COALESCE(w.value, 0)::bigint AS actual_in_paise, COALESCE(w.n, 0)::int AS actual_deals
           FROM tenant_members() m CROSS JOIN months mo
           LEFT JOIN sales_targets t ON t.user_id = m.id AND t.period = 'month' AND t.starts_on = mo.first_day::date
           LEFT JOIN won w ON w.owner_id = m.id AND w.month = mo.month
          WHERE m.status = 'active' AND ($3 OR m.id = $4::uuid)
          ORDER BY mo.month, COALESCE(m.full_name, m.email)`,
        [first, last, canView, who.userId],
        who
      )
    ).rows.map((r) => ({ ...r, month: String(r.month).slice(0, 7), target_in_paise: Number(r.target_in_paise), actual_in_paise: Number(r.actual_in_paise) })) as PlanRow[];
    return { from, to, can_set: canSet, can_view: canView, rows };
  }

  /** Sets targets for one month. A line with no amount and no count removes the target. */
  async saveTargets(who: Who, body: { month?: string; targets?: { user_id?: string; amount_in_paise?: number; deals?: number | null }[] }) {
    await requireRight(this.db, who, 'sales_plan', 'set the sales plan');
    const month = body?.month ?? '';
    if (!MONTH.test(month)) throw new BadRequestException('month must look like 2026-04');
    const targets = Array.isArray(body?.targets) ? body.targets : [];
    if (targets.length === 0 || targets.length > 500) throw new BadRequestException('Send between 1 and 500 targets');
    const seen = new Set<string>();
    const lines = targets.map((t) => {
      const id = optionalUuid(t?.user_id, 'user_id');
      if (!id) throw new BadRequestException('Choose a person for each target');
      if (seen.has(id)) throw new BadRequestException('A person can only appear once');
      seen.add(id);
      const amount = t.amount_in_paise ?? 0;
      if (!Number.isInteger(amount) || amount < 0 || amount > 100_000_000_000_000) throw new BadRequestException('The target must be a rupee amount from 0 upwards');
      const deals = t.deals ?? null;
      if (deals !== null && (!Number.isInteger(deals) || deals < 0 || deals > 100000)) throw new BadRequestException('The number of deals must be a whole number from 0 upwards');
      return { id, amount, deals };
    });
    await this.db.transaction(async (client) => {
      const ids = lines.map((l) => l.id);
      const ok = await client.query(`SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[]) AND status = 'active'`, [ids]);
      if (ok.rows.length !== ids.length) throw new BadRequestException('Targets can only be set for active members of this company');
      const keep = lines.filter((l) => l.amount > 0 || l.deals !== null);
      const drop = lines.filter((l) => !(l.amount > 0 || l.deals !== null)).map((l) => l.id);
      if (drop.length) await client.query(`DELETE FROM sales_targets WHERE period = 'month' AND starts_on = $1::date AND user_id = ANY($2::uuid[])`, [`${month}-01`, drop]);
      if (keep.length) {
        await client.query(
          `INSERT INTO sales_targets (tenant_id, user_id, starts_on, target_in_paise, target_deals, updated_by)
           SELECT $1, x.id, $2::date, x.amount, x.deals, $3 FROM unnest($4::uuid[], $5::bigint[], $6::int[]) AS x(id, amount, deals)
           ON CONFLICT ON CONSTRAINT sales_targets_subject_period DO UPDATE
             SET target_in_paise = EXCLUDED.target_in_paise, target_deals = EXCLUDED.target_deals, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [who.tenantId, `${month}-01`, who.userId, keep.map((l) => l.id), keep.map((l) => l.amount), keep.map((l) => l.deals)]
        );
      }
    }, who);
    return this.salesPlan(who, { month });
  }
}
