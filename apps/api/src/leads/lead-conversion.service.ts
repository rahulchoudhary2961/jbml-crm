import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class LeadConversionService {
  constructor(private db: DatabaseService) {}

  async convertLeadToContact(
    tenantId: string,
    leadId: string,
    data: {
      company_id?: string;
      company_name?: string;
      create_company?: boolean;
    }
  ) {
    const leadResult = await this.db.query(
      `SELECT id, name, email, phone_normalized, email_lower FROM leads WHERE id = $1`,
      [leadId],
      { tenantId }
    );

    if (leadResult.rows.length === 0) {
      throw new Error('Lead not found');
    }

    const lead = leadResult.rows[0];
    const [firstName, ...lastNameParts] = lead.name.split(' ');
    const lastName = lastNameParts.join(' ') || '';

    let companyId = data.company_id;

    if (data.create_company && data.company_name) {
      const companyResult = await this.db.query(
        `INSERT INTO companies (tenant_id, name) VALUES ($1, $2)
         RETURNING id`,
        [tenantId, data.company_name],
        { tenantId }
      );
      companyId = companyResult.rows[0].id;
    }

    const contactResult = await this.db.query(
      `INSERT INTO contacts (tenant_id, company_id, first_name, last_name, email,
                             phone_normalized, email_lower, is_primary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true)
       RETURNING id, first_name, last_name, email, company_id`,
      [
        tenantId,
        companyId || null,
        firstName,
        lastName,
        lead.email || null,
        lead.phone_normalized || null,
        lead.email_lower || null,
      ],
      { tenantId }
    );

    await this.db.query(
      `UPDATE leads SET status = $1, updated_at = now() WHERE id = $2`,
      ['converted', leadId],
      { tenantId }
    );

    return {
      contact: contactResult.rows[0],
      company_id: companyId,
    };
  }

  async convertLeadToDeal(
    tenantId: string,
    leadId: string,
    data: {
      contact_id: string;
      pipeline_id?: string;
      deal_name?: string;
      deal_value_in_paise?: number;
    }
  ) {
    const leadResult = await this.db.query(
      `SELECT id, name FROM leads WHERE id = $1`,
      [leadId],
      { tenantId }
    );

    if (leadResult.rows.length === 0) {
      throw new Error('Lead not found');
    }

    const lead = leadResult.rows[0];

    let pipelineId = data.pipeline_id;
    if (!pipelineId) {
      const defaultPipeline = await this.db.query(
        `SELECT id FROM pipelines WHERE tenant_id = $1 AND is_default = true LIMIT 1`,
        [tenantId],
        { tenantId }
      );
      pipelineId = defaultPipeline.rows[0]?.id;
    }

    const stagesResult = await this.db.query(
      `SELECT id FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position ASC LIMIT 1`,
      [pipelineId],
      { tenantId }
    );

    const firstStageId = stagesResult.rows[0]?.id;

    const dealResult = await this.db.query(
      `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, value,
                         contact_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'active')
       RETURNING id, name, value, stage_id, status`,
      [
        tenantId,
        pipelineId,
        firstStageId,
        data.deal_name || `Deal from ${lead.name}`,
        data.deal_value_in_paise || 0,
        data.contact_id,
      ],
      { tenantId }
    );

    await this.db.query(
      `UPDATE leads SET status = $1, updated_at = now() WHERE id = $2`,
      ['converted', leadId],
      { tenantId }
    );

    return dealResult.rows[0];
  }

  async convertLeadToQuote(
    tenantId: string,
    leadId: string,
    data: {
      contact_id: string;
      deal_id?: string;
    }
  ) {
    const leadResult = await this.db.query(
      `SELECT id, name FROM leads WHERE id = $1`,
      [leadId],
      { tenantId }
    );

    if (leadResult.rows.length === 0) {
      throw new Error('Lead not found');
    }

    const lead = leadResult.rows[0];
    const fy = new Date().getMonth() < 3
      ? new Date().getFullYear() - 1
      : new Date().getFullYear();
    const nextNumber = await this.db.query(
      `SELECT COALESCE(MAX(CAST(SPLIT_PART(invoice_number, '/', 2) AS INTEGER)), 0) + 1 as num
       FROM invoices WHERE tenant_id = $1 AND financial_year = $2 AND invoice_type = 'quote'`,
      [tenantId, fy],
      { tenantId }
    );
    const nextNum = nextNumber.rows[0]?.num || 1;
    const invoiceNumber = `${fy}-${fy % 100}/${String(nextNum).padStart(5, '0')}`;

    const quoteResult = await this.db.query(
      `INSERT INTO invoices (tenant_id, contact_id, deal_id, invoice_type, invoice_number,
                             financial_year, status, subtotal_in_paise, total_in_paise)
       VALUES ($1, $2, $3, 'quote', $4, $5, 'draft', 0, 0)
       RETURNING id, invoice_number, invoice_type, status`,
      [tenantId, data.contact_id, data.deal_id || null, invoiceNumber, fy],
      { tenantId }
    );

    return quoteResult.rows[0];
  }

  async getLeadConversionStatus(tenantId: string, leadId: string) {
    const leadResult = await this.db.query(
      `SELECT id, status, name FROM leads WHERE id = $1`,
      [leadId],
      { tenantId }
    );

    if (leadResult.rows.length === 0) {
      return null;
    }

    const lead = leadResult.rows[0];

    const contactResult = await this.db.query(
      `SELECT id, company_id FROM contacts WHERE first_name LIKE $1 OR email_lower = $2 LIMIT 1`,
      [lead.name.split(' ')[0] + '%', lead.email_lower || null],
      { tenantId }
    );

    const dealResult = await this.db.query(
      `SELECT id FROM deals WHERE contact_id IN
       (SELECT id FROM contacts WHERE company_id IN
        (SELECT company_id FROM contacts WHERE id = $1)) LIMIT 1`,
      [contactResult.rows[0]?.id || null],
      { tenantId }
    );

    return {
      lead_id: leadId,
      status: lead.status,
      has_contact: contactResult.rows.length > 0,
      contact_id: contactResult.rows[0]?.id || null,
      has_deal: dealResult.rows.length > 0,
      deal_id: dealResult.rows[0]?.id || null,
    };
  }
}
