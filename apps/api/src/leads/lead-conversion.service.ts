import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { InvoicesService } from '../invoices/invoices.service.js';

@Injectable()
export class LeadConversionService {
  constructor(
    private db: DatabaseService,
    private invoices: InvoicesService,
  ) {}

  private async getLeadOrThrow(client: PoolClient, leadId: string) {
    const result = await client.query(
      `SELECT id, name, email, phone_normalized, email_lower, status FROM leads WHERE id = $1`,
      [leadId]
    );
    if (result.rows.length === 0) {
      throw new NotFoundException('Lead not found');
    }
    return result.rows[0];
  }

  async convertLeadToContact(
    tenantId: string,
    leadId: string,
    data: {
      company_id?: string;
      company_name?: string;
      create_company?: boolean;
    } = {}
  ) {
    // One transaction: a failure part-way never leaves a stray company or contact behind.
    return this.db.transaction(async (client) => {
      const lead = await this.getLeadOrThrow(client, leadId);
      const [firstName, ...lastNameParts] = String(lead.name).trim().split(/\s+/);
      const lastName = lastNameParts.join(' ') || null;

      let companyId = data?.company_id || null;
      if (companyId && (await client.query(`SELECT 1 FROM companies WHERE id = $1`, [companyId])).rows.length === 0) {
        throw new BadRequestException('That company does not exist');
      }
      if (data?.create_company && data.company_name?.trim()) {
        const companyResult = await client.query(
          `INSERT INTO companies (tenant_id, name) VALUES ($1, $2) RETURNING id`,
          [tenantId, data.company_name.trim()]
        );
        companyId = companyResult.rows[0].id;
      }

      const contactResult = await client.query(
        `INSERT INTO contacts (tenant_id, company_id, first_name, last_name, email,
                               phone_normalized, email_lower, is_primary)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true)
         RETURNING id, first_name, last_name, email, company_id`,
        [
          tenantId,
          companyId,
          firstName,
          lastName,
          lead.email || null,
          lead.phone_normalized || null,
          lead.email_lower || null,
        ]
      );

      await client.query(
        `UPDATE leads SET status = 'converted', status_updated_at = now(), updated_at = now()
         WHERE id = $1`,
        [leadId]
      );

      return { contact: contactResult.rows[0], company_id: companyId };
    }, { tenantId });
  }

  async convertLeadToDeal(
    tenantId: string,
    leadId: string,
    data: {
      contact_id?: string;
      pipeline_id?: string;
      deal_name?: string;
      deal_value_in_paise?: number;
    } = {}
  ) {
    return this.db.transaction(async (client) => {
      const lead = await this.getLeadOrThrow(client, leadId);
      for (const [table, id] of [['contacts', data?.contact_id], ['pipelines', data?.pipeline_id]] as const) {
        if (id && (await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rows.length === 0) {
          throw new BadRequestException(`That ${table === 'contacts' ? 'contact' : 'pipeline'} does not exist`);
        }
      }

      let pipelineId = data?.pipeline_id;
      if (!pipelineId) {
        const defaultPipeline = await client.query(
          `SELECT id FROM pipelines WHERE tenant_id = $1
           ORDER BY is_default DESC, created_at LIMIT 1`,
          [tenantId]
        );
        pipelineId = defaultPipeline.rows[0]?.id;
      }
      if (!pipelineId) {
        throw new BadRequestException('No sales pipeline exists for this company yet');
      }

      const stagesResult = await client.query(
        `SELECT id FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position ASC LIMIT 1`,
        [pipelineId]
      );

      const dealResult = await client.query(
        `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, value, contact_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'open')
         RETURNING id, name, value, stage_id, status, contact_id`,
        [
          tenantId,
          pipelineId,
          stagesResult.rows[0]?.id ?? null,
          data?.deal_name || `Deal from ${lead.name}`,
          data?.deal_value_in_paise ?? 0,
          data?.contact_id || null,
        ]
      );

      await client.query(
        `UPDATE leads SET status = 'converted', status_updated_at = now(), updated_at = now()
         WHERE id = $1`,
        [leadId]
      );

      return dealResult.rows[0];
    }, { tenantId });
  }

  async convertLeadToQuote(
    tenantId: string,
    leadId: string,
    data: {
      contact_id?: string;
      deal_id?: string;
    } = {}
  ) {
    await this.db.transaction((client) => this.getLeadOrThrow(client, leadId), { tenantId });

    return this.invoices.createInvoice(tenantId, {
      invoice_type: 'quote',
      contact_id: data?.contact_id,
      deal_id: data?.deal_id,
    });
  }

  /**
   * One step (CRM-05): the lead becomes a contact, optionally a company and a deal,
   * all in one transaction. Tasks linked to the lead move to the deal (or contact),
   * so nothing from the lead's history is lost.
   */
  async convertLead(
    tenantId: string,
    leadId: string,
    data: {
      company_id?: string;
      company_name?: string;
      create_deal?: boolean;
      deal_name?: string;
      deal_value_in_paise?: number;
      pipeline_id?: string;
    } = {}
  ) {
    if (data?.deal_value_in_paise !== undefined && (!Number.isInteger(data.deal_value_in_paise) || data.deal_value_in_paise < 0)) {
      throw new BadRequestException('Deal value must be a whole number of paise, 0 or more');
    }
    return this.db.transaction(async (client) => {
      const lead = await this.getLeadOrThrow(client, leadId);
      if (lead.status === 'converted') throw new BadRequestException('This lead was already converted');
      const full = (await client.query(`SELECT owner_id, gstin FROM leads WHERE id = $1`, [leadId])).rows[0];

      let companyId = data?.company_id || null;
      if (companyId && (await client.query(`SELECT 1 FROM companies WHERE id = $1`, [companyId])).rows.length === 0) {
        throw new BadRequestException('That company does not exist');
      }
      if (!companyId && data?.company_name?.trim()) {
        companyId = (
          await client.query(
            `INSERT INTO companies (tenant_id, name, gstin) VALUES ($1, $2, $3) RETURNING id`,
            [tenantId, data.company_name.trim(), full.gstin ?? null]
          )
        ).rows[0].id;
      }

      const [firstName, ...rest] = String(lead.name).trim().split(/s+/);
      const contact = (
        await client.query(
          `INSERT INTO contacts (tenant_id, company_id, first_name, last_name, email, phone_normalized, email_lower, is_primary)
           VALUES ($1, $2, $3, $4, $5, $6, $7, true)
           RETURNING id, first_name, last_name, email, company_id`,
          [tenantId, companyId, firstName, rest.join(' ') || null, lead.email || null, lead.phone_normalized || null, lead.email_lower || null]
        )
      ).rows[0];

      let deal = null;
      if (data?.create_deal !== false) {
        let pipelineId = data?.pipeline_id;
        if (pipelineId && (await client.query(`SELECT 1 FROM pipelines WHERE id = $1`, [pipelineId])).rows.length === 0) {
          throw new BadRequestException('That pipeline does not exist');
        }
        if (!pipelineId) {
          pipelineId = (
            await client.query(`SELECT id FROM pipelines WHERE tenant_id = $1 ORDER BY is_default DESC, created_at LIMIT 1`, [tenantId])
          ).rows[0]?.id;
        }
        if (!pipelineId) throw new BadRequestException('No sales pipeline exists for this company yet');
        const stage = (
          await client.query(`SELECT id FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position LIMIT 1`, [pipelineId])
        ).rows[0];
        deal = (
          await client.query(
            `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, value, contact_id, owner_id, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')
             RETURNING id, name, value, stage_id, status, contact_id`,
            [tenantId, pipelineId, stage?.id ?? null, data?.deal_name?.trim() || `Deal from ${lead.name}`, data?.deal_value_in_paise ?? 0, contact.id, full.owner_id ?? null]
          )
        ).rows[0];
      }

      // The lead's tasks follow it to the deal (or the contact when there is no deal).
      await client.query(
        `UPDATE tasks SET related_type = $2, related_id = $3, updated_at = now()
         WHERE related_type = 'lead' AND related_id = $1`,
        [leadId, deal ? 'deal' : 'contact', deal ? deal.id : contact.id]
      );
      await client.query(
        `UPDATE leads SET status = 'converted', status_updated_at = now(), updated_at = now() WHERE id = $1`,
        [leadId]
      );
      return { contact, company_id: companyId, deal };
    }, { tenantId });
  }

  async getLeadConversionStatus(tenantId: string, leadId: string) {
    return this.db.transaction(async (client) => {
      const lead = await this.getLeadOrThrow(client, leadId);

      // The contact created from this lead carries the lead's email or phone.
      let contact: { id: string } | undefined;
      if (lead.email_lower || lead.phone_normalized) {
        const contactResult = await client.query(
          `SELECT id FROM contacts
           WHERE ($1::text IS NOT NULL AND email_lower = $1)
              OR ($2::text IS NOT NULL AND phone_normalized = $2)
           ORDER BY created_at DESC LIMIT 1`,
          [lead.email_lower || null, lead.phone_normalized || null]
        );
        contact = contactResult.rows[0];
      }

      let dealId: string | null = null;
      if (contact) {
        const dealResult = await client.query(
          `SELECT id FROM deals WHERE contact_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [contact.id]
        );
        dealId = dealResult.rows[0]?.id ?? null;
      }

      return {
        lead_id: leadId,
        status: lead.status,
        has_contact: !!contact,
        contact_id: contact?.id ?? null,
        has_deal: !!dealId,
        deal_id: dealId,
      };
    }, { tenantId });
  }
}
