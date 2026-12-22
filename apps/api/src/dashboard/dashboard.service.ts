import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

export interface DashboardFilters {
  from?: string; // YYYY-MM-DD, IST
  to?: string; // YYYY-MM-DD, IST, inclusive
  pipeline_id?: string;
  owner_id?: string;
}

const day = (v: string | undefined, what: string) => {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new BadRequestException(`${what} must look like 2026-12-31`);
  return v;
};

/** Standard sales dashboard (CRM-17). Every number uses the same filters as the lists behind it. */
@Injectable()
export class DashboardService {
  constructor(private db: DatabaseService) {}

  private range(f: DashboardFilters) {
    // Default: this financial year so far (April to today, IST).
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const [y, m] = today.split('-').map(Number);
    const fyStart = `${m >= 4 ? y : y - 1}-04-01`;
    const from = day(f.from, 'from') ?? fyStart;
    const to = day(f.to, 'to') ?? today;
    if (from > to) throw new BadRequestException('"from" is after "to"');
    // Timestamps: [from 00:00 IST, to+1 00:00 IST)
    return { from, to, fromTs: `${from}T00:00:00+05:30`, toTs: `${to}T23:59:59.999+05:30` };
  }

  async getFullDashboard(tenantId: string, f: DashboardFilters = {}) {
    const r = this.range(f);
    const ctx = { tenantId };
    const owner = f.owner_id || null;
    const pipeline = f.pipeline_id || null;

    const [leads, leadStatus, leadSource, open, byStage, closed, invoiced, collected, outstanding, months, reps, funnel] = await Promise.all([
      this.db.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'converted')::int AS converted
         FROM leads WHERE created_at BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR owner_id = $3)`,
        [r.fromTs, r.toTs, owner], ctx),
      this.db.query(
        `SELECT l.status, COALESCE(s.name, l.status) AS name, count(*)::int AS n
         FROM leads l LEFT JOIN lead_stages s ON s.code = l.status
         WHERE l.created_at BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR l.owner_id = $3)
         GROUP BY l.status, s.name ORDER BY n DESC`, [r.fromTs, r.toTs, owner], ctx),
      this.db.query(
        `SELECT COALESCE(source, 'Not set') AS source, count(*)::int AS n FROM leads
         WHERE created_at BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR owner_id = $3)
         GROUP BY 1 ORDER BY n DESC LIMIT 10`, [r.fromTs, r.toTs, owner], ctx),
      // Open pipeline right now (not date-filtered: it is what is in the pipeline today).
      this.db.query(
        `SELECT count(*)::int AS n, COALESCE(sum(crm_deal_inr(value, currency, status, status_updated_at)), 0)::bigint AS value,
                COALESCE(sum(round(crm_deal_inr(value, currency, status, status_updated_at) * win_probability / 100.0)), 0)::bigint AS weighted
         FROM deals WHERE status = 'open' AND ($1::uuid IS NULL OR pipeline_id = $1) AND ($2::uuid IS NULL OR owner_id = $2)`,
        [pipeline, owner], ctx),
      this.db.query(
        `SELECT p.name AS pipeline, s.name AS stage, s.position, count(d.id)::int AS n, COALESCE(sum(crm_deal_inr(d.value, d.currency, d.status, d.status_updated_at)), 0)::bigint AS value
         FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
         LEFT JOIN deals d ON d.stage_id = s.id AND d.status = 'open' AND ($2::uuid IS NULL OR d.owner_id = $2)
         WHERE ($1::uuid IS NULL OR p.id = $1)
         GROUP BY p.name, p.is_default, s.name, s.position ORDER BY p.is_default DESC, p.name, s.position`,
        [pipeline, owner], ctx),
      this.db.query(
        `SELECT count(*) FILTER (WHERE status = 'won')::int AS won, count(*) FILTER (WHERE status = 'lost')::int AS lost,
                COALESCE(sum(crm_deal_inr(value, currency, status, status_updated_at)) FILTER (WHERE status = 'won'), 0)::bigint AS won_value
         FROM deals WHERE status IN ('won', 'lost') AND status_updated_at BETWEEN $1 AND $2
           AND ($3::uuid IS NULL OR pipeline_id = $3) AND ($4::uuid IS NULL OR owner_id = $4)`,
        [r.fromTs, r.toTs, pipeline, owner], ctx),
      this.db.query(
        `SELECT count(*)::int AS n, COALESCE(sum(total_in_paise), 0)::bigint AS total, COALESCE(sum(total_tax_in_paise), 0)::bigint AS tax
         FROM invoices WHERE invoice_type = 'invoice' AND status <> 'cancelled' AND invoice_date BETWEEN $1 AND $2
           AND ($3::uuid IS NULL OR owner_id = $3)`,
        [r.from, r.to, owner], ctx),
      this.db.query(
        `SELECT COALESCE(sum(p.amount_in_paise), 0)::bigint AS total, count(*)::int AS n
         FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
         WHERE p.paid_at BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR i.owner_id = $3)`,
        [r.fromTs, r.toTs, owner], ctx),
      this.db.query(
        `SELECT count(*)::int AS n, COALESCE(sum(total_in_paise - paid_amount_in_paise), 0)::bigint AS total,
                count(*) FILTER (WHERE due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS overdue_n,
                COALESCE(sum(total_in_paise - paid_amount_in_paise) FILTER (WHERE due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date), 0)::bigint AS overdue
         FROM invoices WHERE invoice_type = 'invoice' AND status <> 'cancelled' AND payment_status <> 'paid'
           AND ($1::uuid IS NULL OR owner_id = $1)`,
        [owner], ctx),
      // Revenue by month in the range: invoiced (by invoice date) and collected (by payment date).
      this.db.query(
        `WITH m AS (
           SELECT to_char(gs, 'YYYY-MM') AS month FROM generate_series(date_trunc('month', $1::date), $2::date, interval '1 month') gs
         )
         SELECT m.month,
           (SELECT COALESCE(sum(total_in_paise), 0) FROM invoices i WHERE i.invoice_type = 'invoice' AND i.status <> 'cancelled'
              AND to_char(i.invoice_date, 'YYYY-MM') = m.month AND ($3::uuid IS NULL OR i.owner_id = $3))::bigint AS invoiced,
           (SELECT COALESCE(sum(p.amount_in_paise), 0) FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
              WHERE to_char(p.paid_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = m.month AND ($3::uuid IS NULL OR i.owner_id = $3))::bigint AS collected
         FROM m ORDER BY m.month`,
        [r.from, r.to, owner], ctx),
      // Revenue by rep (CRM-17): invoiced and deals won, per owner.
      this.db.query(
        `SELECT o.owner_id,
           COALESCE((SELECT sum(total_in_paise) FROM invoices i WHERE i.owner_id = o.owner_id AND i.invoice_type = 'invoice'
                       AND i.status <> 'cancelled' AND i.invoice_date BETWEEN $1 AND $2), 0)::bigint AS invoiced,
           COALESCE((SELECT sum(crm_deal_inr(d.value, d.currency, d.status, d.status_updated_at)) FROM deals d WHERE d.owner_id = o.owner_id AND d.status = 'won'
                       AND d.status_updated_at BETWEEN $3 AND $4), 0)::bigint AS won_value,
           (SELECT count(*) FROM deals d WHERE d.owner_id = o.owner_id AND d.status = 'won' AND d.status_updated_at BETWEEN $3 AND $4)::int AS won,
           (SELECT count(*) FROM deals d WHERE d.owner_id = o.owner_id AND d.status = 'open')::int AS open
         FROM (SELECT DISTINCT owner_id FROM deals WHERE owner_id IS NOT NULL
               UNION SELECT DISTINCT owner_id FROM invoices WHERE owner_id IS NOT NULL) o
         ORDER BY invoiced DESC, won_value DESC`,
        [r.from, r.to, r.fromTs, r.toTs], ctx),
      this.db.query(
        `SELECT
           (SELECT count(*) FROM leads WHERE created_at BETWEEN $1 AND $2)::int AS leads,
           (SELECT count(*) FROM contacts WHERE created_at BETWEEN $1 AND $2)::int AS contacts,
           (SELECT count(*) FROM deals WHERE created_at BETWEEN $1 AND $2)::int AS deals,
           (SELECT count(*) FROM invoices WHERE invoice_type = 'invoice' AND status <> 'cancelled' AND created_at BETWEEN $1 AND $2)::int AS invoices`,
        [r.fromTs, r.toTs], ctx),
    ]);

    const l = leads.rows[0];
    const c = closed.rows[0];
    return {
      range: { from: r.from, to: r.to },
      leads: {
        total: l.total,
        converted: l.converted,
        conversion_rate_percent: l.total ? Math.round((l.converted / l.total) * 100) : 0,
        by_status: leadStatus.rows,
        by_source: leadSource.rows,
      },
      deals: {
        open: open.rows[0].n,
        open_value_in_paise: Number(open.rows[0].value),
        weighted_value_in_paise: Number(open.rows[0].weighted),
        won: c.won,
        lost: c.lost,
        won_value_in_paise: Number(c.won_value),
        win_rate_percent: c.won + c.lost ? Math.round((c.won / (c.won + c.lost)) * 100) : null,
        by_stage: byStage.rows.map((s) => ({ ...s, value: Number(s.value) })),
      },
      revenue: {
        invoiced_in_paise: Number(invoiced.rows[0].total),
        invoice_count: invoiced.rows[0].n,
        gst_in_paise: Number(invoiced.rows[0].tax),
        collected_in_paise: Number(collected.rows[0].total),
        outstanding_in_paise: Number(outstanding.rows[0].total),
        outstanding_count: outstanding.rows[0].n,
        overdue_in_paise: Number(outstanding.rows[0].overdue),
        overdue_count: outstanding.rows[0].overdue_n,
        by_month: months.rows.map((m) => ({ month: m.month, invoiced: Number(m.invoiced), collected: Number(m.collected) })),
        by_rep: reps.rows.map((x) => ({ ...x, invoiced: Number(x.invoiced), won_value: Number(x.won_value) })),
      },
      funnel: funnel.rows[0],
      generated_at: new Date().toISOString(),
    };
  }

  // Smaller views kept for existing callers.
  async getLeadsMetrics(tenantId: string) {
    return (await this.getFullDashboard(tenantId)).leads;
  }
  async getDealsMetrics(tenantId: string) {
    return (await this.getFullDashboard(tenantId)).deals;
  }
  async getContactsMetrics(tenantId: string) {
    const r = await this.db.query(
      `SELECT (SELECT count(*) FROM contacts)::int AS total_contacts,
              (SELECT count(*) FROM contacts WHERE company_id IS NOT NULL)::int AS contacts_with_company,
              (SELECT count(*) FROM companies)::int AS total_companies`,
      [],
      { tenantId }
    );
    return r.rows[0];
  }
  async getRevenueMetrics(tenantId: string) {
    return (await this.getFullDashboard(tenantId)).revenue;
  }
  async getConversionFunnel(tenantId: string) {
    return (await this.getFullDashboard(tenantId)).funnel;
  }
}
