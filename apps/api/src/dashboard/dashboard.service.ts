import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class DashboardService {
  constructor(private db: DatabaseService) {}

  async getLeadsMetrics(tenantId: string) {
    const statusResult = await this.db.query(
      `SELECT status, COUNT(*) as count FROM leads
       WHERE tenant_id = $1 GROUP BY status`,
      [tenantId],
      { tenantId }
    );

    const sourceResult = await this.db.query(
      `SELECT source, COUNT(*) as count FROM leads
       WHERE tenant_id = $1 GROUP BY source`,
      [tenantId],
      { tenantId }
    );

    const totalResult = await this.db.query(
      `SELECT COUNT(*) as total,
              SUM(CASE WHEN status = 'converted' THEN 1 ELSE 0 END) as converted
       FROM leads WHERE tenant_id = $1`,
      [tenantId],
      { tenantId }
    );

    const total = parseInt(totalResult.rows[0]?.total || 0);
    const converted = parseInt(totalResult.rows[0]?.converted || 0);
    const conversionRate = total > 0 ? Math.round((converted / total) * 100) : 0;

    return {
      total,
      converted,
      conversion_rate_percent: conversionRate,
      by_status: statusResult.rows.reduce((acc, row) => {
        acc[row.status || 'unspecified'] = parseInt(row.count);
        return acc;
      }, {} as Record<string, number>),
      by_source: sourceResult.rows.reduce((acc, row) => {
        acc[row.source || 'unspecified'] = parseInt(row.count);
        return acc;
      }, {} as Record<string, number>),
    };
  }

  async getDealsMetrics(tenantId: string) {
    const stageResult = await this.db.query(
      `SELECT ps.name as stage, COUNT(d.id) as count,
              SUM(d.value) as value_in_paise
       FROM deals d
       JOIN pipeline_stages ps ON d.stage_id = ps.id
       WHERE d.tenant_id = $1
       GROUP BY ps.name, ps.position
       ORDER BY ps.position`,
      [tenantId],
      { tenantId }
    );

    const statusResult = await this.db.query(
      `SELECT status, COUNT(*) as count, SUM(value) as value_in_paise
       FROM deals WHERE tenant_id = $1
       GROUP BY status`,
      [tenantId],
      { tenantId }
    );

    const totalResult = await this.db.query(
      `SELECT COUNT(*) as total, SUM(value) as total_value_in_paise
       FROM deals WHERE tenant_id = $1`,
      [tenantId],
      { tenantId }
    );

    const total = parseInt(totalResult.rows[0]?.total || 0);
    const totalValue = parseInt(totalResult.rows[0]?.total_value_in_paise || 0);

    return {
      total,
      total_value_in_rupees: (totalValue / 100).toFixed(2),
      by_stage: stageResult.rows.map(row => ({
        stage: row.stage,
        count: parseInt(row.count),
        value_in_rupees: (parseInt(row.value_in_paise || 0) / 100).toFixed(2),
      })),
      by_status: statusResult.rows.reduce((acc, row) => {
        acc[row.status || 'unknown'] = {
          count: parseInt(row.count),
          value_in_rupees: (parseInt(row.value_in_paise || 0) / 100).toFixed(2),
        };
        return acc;
      }, {} as Record<string, any>),
    };
  }

  async getContactsMetrics(tenantId: string) {
    const totalResult = await this.db.query(
      `SELECT COUNT(*) as total FROM contacts WHERE tenant_id = $1`,
      [tenantId],
      { tenantId }
    );

    const withCompanyResult = await this.db.query(
      `SELECT COUNT(*) as total FROM contacts
       WHERE tenant_id = $1 AND company_id IS NOT NULL`,
      [tenantId],
      { tenantId }
    );

    const companyCountResult = await this.db.query(
      `SELECT COUNT(*) as total FROM companies WHERE tenant_id = $1`,
      [tenantId],
      { tenantId }
    );

    return {
      total_contacts: parseInt(totalResult.rows[0]?.total || 0),
      contacts_with_company: parseInt(withCompanyResult.rows[0]?.total || 0),
      total_companies: parseInt(companyCountResult.rows[0]?.total || 0),
    };
  }

  async getRevenueMetrics(tenantId: string) {
    const paidResult = await this.db.query(
      `SELECT SUM(total_in_paise) as total FROM invoices
       WHERE tenant_id = $1 AND invoice_type = 'invoice' AND payment_status = 'paid'`,
      [tenantId],
      { tenantId }
    );

    const pendingResult = await this.db.query(
      `SELECT SUM(total_in_paise - paid_amount_in_paise) as total FROM invoices
       WHERE tenant_id = $1 AND invoice_type = 'invoice' AND payment_status IN ('unpaid', 'partial')`,
      [tenantId],
      { tenantId }
    );

    const invoiceCountResult = await this.db.query(
      `SELECT COUNT(*) as total FROM invoices
       WHERE tenant_id = $1 AND invoice_type = 'invoice'`,
      [tenantId],
      { tenantId }
    );

    const paidAmount = parseInt(paidResult.rows[0]?.total || 0);
    const pendingAmount = parseInt(pendingResult.rows[0]?.total || 0);

    return {
      realized_revenue_in_rupees: (paidAmount / 100).toFixed(2),
      pending_revenue_in_rupees: (pendingAmount / 100).toFixed(2),
      total_invoiced_in_rupees: ((paidAmount + pendingAmount) / 100).toFixed(2),
      invoice_count: parseInt(invoiceCountResult.rows[0]?.total || 0),
    };
  }

  async getFullDashboard(tenantId: string) {
    const [leads, deals, contacts, revenue, funnel] = await Promise.all([
      this.getLeadsMetrics(tenantId),
      this.getDealsMetrics(tenantId),
      this.getContactsMetrics(tenantId),
      this.getRevenueMetrics(tenantId),
      this.getConversionFunnel(tenantId),
    ]);

    return {
      leads,
      deals,
      contacts,
      revenue,
      funnel,
      generated_at: new Date().toISOString(),
    };
  }

  async getConversionFunnel(tenantId: string) {
    const result = await this.db.query(
      `SELECT
        'leads' as stage, COUNT(*) as count FROM leads WHERE tenant_id = $1
       UNION ALL
       SELECT 'contacts', COUNT(*) FROM contacts WHERE tenant_id = $1
       UNION ALL
       SELECT 'deals', COUNT(*) FROM deals WHERE tenant_id = $1
       UNION ALL
       SELECT 'invoices', COUNT(*) FROM invoices
       WHERE tenant_id = $1 AND invoice_type = 'invoice'`,
      [tenantId],
      { tenantId }
    );

    return result.rows.reduce((acc, row) => {
      acc[row.stage] = parseInt(row.count);
      return acc;
    }, {} as Record<string, number>);
  }
}
