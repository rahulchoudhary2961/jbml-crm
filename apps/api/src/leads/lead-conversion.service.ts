import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { parseGstin } from '../common/gst.js';
import { emailNorms, phoneNorms, type Point } from '../common/contact-points.js';
import { hasRight, requireCan, withCompanyWide, requirePipelineAdd } from '../common/access.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { missingRequired, requiredMessage } from '../deals/deals.service.js';
import { moveLinesToDeal } from '../record-products/record-products.service.js';

type Ctx = { tenantId: string; userId?: string };

export type ConvertInput = {
  /** Use this existing contact instead of creating one. */
  contact_id?: string;
  /** Use this existing company instead of creating one. */
  company_id?: string;
  /** Name for a new company; defaults to the lead's company name. Empty string means no company. */
  company_name?: string;
  /** Make a contact from the lead (default true). Turn off to convert to a company or deal only. */
  create_contact?: boolean;
  /** Make a company from the lead's company name (default true when it has one). */
  create_company?: boolean;
  create_deal?: boolean;
  deal_name?: string;
  deal_value_in_paise?: number;
  /** YYYY-MM-DD; needed when the pipeline's first stage requires it (CRM-06). */
  expected_close_date?: string;
  pipeline_id?: string;
  /** The person has seen the possible duplicates and still wants new records. */
  skip_duplicate_check?: boolean;
  /** Make the lead's custom fields on the new records when they do not have them (owner or admin only, ADM-13). */
  create_custom_fields?: boolean;
};

const LEAD_FIELDS = `id, name, email, phone, phone_normalized, email_lower, status, gstin, owner_id, source, notes,
                     company_name, title, website, city, state_code, expected_value, expected_value_manual, currency, contact_id, company_id,
                     salutation, first_name, last_name, address, source_description, visible_to_all, phones, emails, custom`;

function splitName(name: string): { first_name: string; last_name: string | null } {
  const [first, ...rest] = String(name).trim().split(/\s+/);
  return { first_name: first, last_name: rest.join(' ') || null };
}

/**
 * Lead conversion (CRM-05), modelled on how mature CRMs do it: show prefilled values,
 * warn about people and companies that already exist and let the user reuse them,
 * create everything in one transaction, carry every lead field across, link the
 * lead to what it became, and move the lead's history (notes, tasks) to the deal.
 */
@Injectable()
export class LeadConversionService {
  private cf: CustomFieldsService;

  constructor(
    private db: DatabaseService,
    private notifications: NotificationsService,
    cf?: CustomFieldsService
  ) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  private async lead(client: PoolClient, leadId: string, lock = false) {
    const r = await client.query(`SELECT ${LEAD_FIELDS} FROM leads WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [leadId]);
    if (r.rows.length === 0) throw new NotFoundException('Lead not found');
    return r.rows[0];
  }

  /** Contacts and companies that look like the lead (same phone, email, GSTIN or company name). */
  private async matches(client: PoolClient, lead: Record<string, any>, companyName?: string | null) {
    // Any of the lead's numbers or emails matches any of a contact's (CRM-28).
    const phoneKeys = phoneNorms((lead.phones ?? []) as Point[]);
    const emailKeys = emailNorms((lead.emails ?? []) as Point[]);
    const contacts = phoneKeys.length || emailKeys.length
      ? (
          await client.query(
            `SELECT p.id, p.first_name, p.last_name, p.email, p.phone, p.phone_normalized, p.title, p.company_id, c.name AS company_name
             FROM contacts p LEFT JOIN companies c ON c.id = p.company_id
             WHERE p.id IN (SELECT contact_id FROM contact_point_keys WHERE kind = 'phone' AND key = ANY($1::text[])
                            UNION SELECT contact_id FROM contact_point_keys WHERE kind = 'email' AND key = ANY($2::text[]))
             ORDER BY p.created_at DESC LIMIT 10`,
            [phoneKeys, emailKeys]
          )
        ).rows
      : [];
    const name = (companyName ?? lead.company_name ?? '').trim();
    const companies = lead.gstin || name
      ? (
          await client.query(
            `SELECT id, name, gstin, state_code FROM companies
             WHERE ($1::text IS NOT NULL AND gstin = $1) OR ($2::text <> '' AND lower(name) = lower($2))
             ORDER BY created_at DESC LIMIT 10`,
            [lead.gstin, name]
          )
        ).rows
      : [];
    // The client chosen on the lead (CRM-28) comes first, so the form preselects it.
    if (lead.contact_id && !contacts.some((c: { id: string }) => c.id === lead.contact_id)) {
      const linked = (
        await client.query(
          `SELECT p.id, p.first_name, p.last_name, p.email, p.phone, p.phone_normalized, p.title, p.company_id, c.name AS company_name
           FROM contacts p LEFT JOIN companies c ON c.id = p.company_id WHERE p.id = $1`,
          [lead.contact_id]
        )
      ).rows;
      contacts.unshift(...linked);
    } else if (lead.contact_id) {
      contacts.sort((a: { id: string }, b: { id: string }) => (a.id === lead.contact_id ? -1 : b.id === lead.contact_id ? 1 : 0));
    }
    if (lead.company_id && !companies.some((c: { id: string }) => c.id === lead.company_id)) {
      companies.unshift(...(await client.query(`SELECT id, name, gstin, state_code FROM companies WHERE id = $1`, [lead.company_id])).rows);
    } else if (lead.company_id) {
      companies.sort((a: { id: string }, b: { id: string }) => (a.id === lead.company_id ? -1 : b.id === lead.company_id ? 1 : 0));
    }
    return { contacts, companies };
  }

  private async defaultPipeline(client: PoolClient) {
    // Each pipeline with the fields its first stage requires, so the convert form can ask for them.
    const pipelines = (
      await client.query(
        `SELECT p.id, p.name, p.is_default,
                COALESCE((SELECT s.required_fields FROM pipeline_stages s WHERE s.pipeline_id = p.id ORDER BY s.position LIMIT 1), '[]'::jsonb) AS first_stage_required
         FROM pipelines p ORDER BY p.is_default DESC, p.name`
      )
    ).rows;
    return { pipelines, default_id: (pipelines[0]?.id as string | undefined) ?? null };
  }

  /** What the convert form starts with, and what already exists (GET /leads/:id/convert-preview). */
  async preview(tenantId: string, leadId: string, userId?: string) {
    return this.db.transaction(async (client) => {
      const lead = await this.lead(client, leadId);
      const { pipelines, default_id } = await this.defaultPipeline(client);
      const company = lead.company_name || lead.gstin
        ? { name: lead.company_name ?? '', gstin: lead.gstin, state_code: lead.state_code, website: lead.website, city: lead.city }
        : null;
      return {
        lead_id: lead.id,
        status: lead.status,
        values: {
          contact: { first_name: lead.first_name ?? splitName(lead.name).first_name, last_name: lead.last_name ?? splitName(lead.name).last_name, salutation: lead.salutation, email: lead.email, phone: lead.phone, title: lead.title, state_code: lead.state_code },
          company,
          deal: {
            name: lead.company_name ? `${lead.company_name} deal` : `Deal with ${lead.name}`,
            value: lead.expected_value,
            currency: lead.currency ?? 'INR',
            source: lead.source,
            pipeline_id: default_id,
          },
        },
        matches: await this.matches(client, lead),
        pipelines,
        // Custom fields the lead has values in that a new record of each kind has no field for (ADM-13).
        custom_unmatched: Object.keys(lead.custom ?? {}).length
          ? {
              contact: (await this.cf.copy({ tenantId, userId }, 'lead', 'contact', lead.custom, { q: client })).unmatched,
              company: (await this.cf.copy({ tenantId, userId }, 'lead', 'company', lead.custom, { q: client })).unmatched,
              deal: (await this.cf.copy({ tenantId, userId }, 'lead', 'deal', lead.custom, { q: client })).unmatched,
            }
          : { contact: [], company: [], deal: [] },
      };
    }, { tenantId });
  }

  /** One step (CRM-05): contact, company and deal in one transaction. */
  async convertLead(ctx: Ctx, leadId: string, data: ConvertInput = {}) {
    data = data ?? {};
    if (data.deal_value_in_paise !== undefined && data.deal_value_in_paise !== null &&
        (!Number.isInteger(data.deal_value_in_paise) || data.deal_value_in_paise < 0)) {
      throw new BadRequestException('Deal value must be a whole number of paise, 0 or more');
    }
    const closeDate = data.expected_close_date ? String(data.expected_close_date) : null;
    if (closeDate && !/^\d{4}-\d{2}-\d{2}$/.test(closeDate)) throw new BadRequestException('Dates must look like 2026-12-31');
    const result = await this.db.transaction(async (client) => {
      const lead = await this.lead(client, leadId, true);
      if (lead.status === 'converted') throw new BadRequestException('This lead was already converted');
      // The lead's history is copied onto the deal as notes, by the people who wrote them: not new comments that put the deal in focus (CRM-32).
      await client.query(`SELECT set_config('app.skip_attention', 'on', true)`);
      // A repeat lead (CRM-30) belongs to a client already in the CRM, so it converts only into a deal for that
      // client, as in Bitrix24. The client may be outside this person's role; the deal still links to it.
      const repeat = !!(lead.contact_id || lead.company_id);
      if (repeat) {
        if (data.create_deal === false) throw new BadRequestException('A repeat lead converts only into a deal, because its client is already in your CRM');
        data = { ...data, contact_id: undefined, company_id: undefined, create_contact: false, create_company: false, skip_duplicate_check: true };
      }

      const companyName = String((data.company_name !== undefined ? data.company_name : lead.company_name) ?? '').trim();
      // Something must come out of it: a contact, a company or a deal (Bitrix24 offers the same combinations, §2.0).
      if (data.create_contact === false && data.create_deal === false && !data.contact_id && !data.company_id && !(companyName && data.create_company !== false)) {
        throw new BadRequestException('Choose at least one of contact, company or deal to create');
      }
      // Converting adds records, so it needs the right to add each kind it creates (ADM-05).
      if (data.create_contact !== false && !data.contact_id) await requireCan(this.db, ctx, 'contact', 'add');
      if (!data.company_id && !data.contact_id && companyName && data.create_company !== false) await requireCan(this.db, ctx, 'company', 'add');
      if (data.create_deal !== false) await requireCan(this.db, ctx, 'deal', 'add');

      // Like a duplicate check on save: stop and show what exists, unless the user chose.
      if (!data.skip_duplicate_check && !data.contact_id) {
        const found = await this.matches(client, lead, companyName);
        const companyClash = !data.company_id && companyName ? found.companies : [];
        if (found.contacts.length || companyClash.length) {
          throw new ConflictException({
            statusCode: 409,
            message: 'This person or company may already be in your CRM. Choose an existing record or create new ones.',
            duplicates: { contacts: found.contacts, companies: companyClash },
          });
        }
      }

      // The lead's custom fields follow it onto each new record, matched by name and type (ADM-13).
      if (data.create_custom_fields && !(await hasRight(this.db, ctx, 'fields'))) {
        throw new ForbiddenException('You do not have permission to create custom fields. Ask the owner or an admin.');
      }
      const copyTo = async (to: 'contact' | 'company' | 'deal') =>
        JSON.stringify((await this.cf.copy(ctx, 'lead', to, (lead.custom ?? {}) as Record<string, unknown>, { create: !!data.create_custom_fields, q: client })).custom);

      // Company: an existing one, or a new one with everything the lead knows about it.
      let companyId: string | null = repeat ? ((lead.company_id as string | null) ?? null) : data.company_id || null;
      let companyCreated = false;
      if (companyId && !repeat) {
        if ((await client.query(`SELECT 1 FROM companies WHERE id = $1`, [companyId])).rows.length === 0) {
          throw new BadRequestException('That company does not exist');
        }
      }

      // Contact: an existing one (keeps its data, gains the company if it had none), or a new one.
      let contact: Record<string, any> | null = null;
      let existing: Record<string, any> | null = null;
      if (data.contact_id) {
        // Any contact the person may see can be linked, so this does not lock it for editing.
        existing = (await client.query(`SELECT id, first_name, last_name, email, company_id FROM contacts WHERE id = $1`, [data.contact_id])).rows[0] ?? null;
        if (!existing) throw new BadRequestException('That contact does not exist');
        if (!companyId && existing.company_id && data.company_name === undefined) companyId = existing.company_id;
      }
      if (!companyId && companyName && data.create_company !== false) {
        // A lead's GSTIN passed the format check; an unknown state code just leaves the state empty.
        let gstin: string | null = lead.gstin ?? null;
        let state: string | null = null;
        try {
          ({ gstin, state } = parseGstin(lead.gstin));
        } catch {
          state = null;
        }
        companyId = (
          await client.query(
            `INSERT INTO companies (tenant_id, name, gstin, state_code, pan, website, custom)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [ctx.tenantId, companyName.slice(0, 200), gstin, state ?? lead.state_code ?? null, gstin ? gstin.slice(2, 12) : null, lead.website, await copyTo('company')]
          )
        ).rows[0].id;
        companyCreated = true;
      }
      if (existing) {
        // It gains the company only if it had none, and only when the person may change it; otherwise it is linked as it is.
        const gained = companyId && !existing.company_id
          ? (await client.query(`UPDATE contacts SET company_id = $2, updated_at = now() WHERE id = $1 RETURNING id, first_name, last_name, email, company_id`, [existing.id, companyId])).rows[0]
          : undefined;
        contact = gained ?? existing;
      } else if (data.create_contact !== false) {
        // The lead's name parts, every phone and email with its type, and where it came from all carry over (CRM-28).
        const parts = lead.first_name ? { first_name: lead.first_name as string, last_name: (lead.last_name as string | null) ?? null } : splitName(lead.name);
        contact = (
          await client.query(
            `INSERT INTO contacts (tenant_id, company_id, salutation, first_name, last_name, phones, emails,
                                   title, state_code, is_primary, source, source_description, visible_to_all, custom)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
             RETURNING id, first_name, last_name, email, company_id`,
            [
              ctx.tenantId, companyId, lead.salutation, parts.first_name.slice(0, 100), parts.last_name,
              JSON.stringify(lead.phones ?? []), JSON.stringify(lead.emails ?? []),
              lead.title, lead.state_code,
              // First person at a new company is its main contact.
              companyCreated,
              lead.source, lead.source_description, lead.visible_to_all ?? true,
              await copyTo('contact'),
            ]
          )
        ).rows[0];
      }

      if (repeat && lead.contact_id) contact = { id: lead.contact_id };

      // Deal: carries the value, source, owner and notes of the lead.
      let deal: Record<string, any> | null = null;
      if (data.create_deal !== false) {
        let pipelineId = data.pipeline_id;
        if (pipelineId && (await client.query(`SELECT 1 FROM pipelines WHERE id = $1`, [pipelineId])).rows.length === 0) {
          throw new BadRequestException('That pipeline does not exist');
        }
        pipelineId ??= (await this.defaultPipeline(client)).default_id ?? undefined;
        if (!pipelineId) throw new BadRequestException('No sales pipeline exists for this company yet');
        // The converting person must be allowed to add deals to this pipeline (CRM-36).
        await requirePipelineAdd(this.db, ctx, pipelineId);
        const stage = (
          await client.query(`SELECT id, name, win_probability, required_fields FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position LIMIT 1`, [pipelineId])
        ).rows[0];
        const name = data.deal_name?.trim() || (companyName ? `${companyName} deal` : `Deal with ${lead.name}`);
        // The person converting owns the deal when the lead had no owner, as when creating a deal.
        const owner = lead.owner_id ?? ctx.userId ?? null;
        const value = data.deal_value_in_paise ?? lead.expected_value ?? 0;
        // The first stage's required fields apply here too; the whole conversion stops otherwise.
        const missing = missingRequired(stage?.required_fields, { value, expected_close_date: closeDate, contact_id: contact?.id ?? null, owner_id: owner });
        if (missing.length) throw new BadRequestException(requiredMessage(missing, stage.name));
        deal = (
          await client.query(
            `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, value, win_probability, contact_id, company_id,
                                owner_id, source, lead_id, expected_close_date, status, custom, currency)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'open', $13, $14)
             RETURNING id, name, value, stage_id, status, contact_id, company_id`,
            [
              ctx.tenantId, pipelineId, stage?.id ?? null, name.slice(0, 200),
              value, stage?.win_probability ?? 0,
              contact?.id ?? null, companyId, owner, lead.source, leadId, closeDate, await copyTo('deal'),
              // The deal keeps the lead's currency (CRM-42), so its amount and moved product lines mean the same.
              lead.currency ?? 'INR',
            ]
          )
        ).rows[0];
        const log = (type: string, body: string | null, newValue: string | null = null) =>
          client.query(
            `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, user_id, body) VALUES ($1, $2, $3, $4, $5, $6)`,
            [ctx.tenantId, deal!.id, type, newValue, ctx.userId ?? null, body]
          );
        // The lead's product lines (CRM-09) move to the deal; the lead keeps none. The deal's amount is their total unless it was typed.
        await moveLinesToDeal(client, leadId, deal!.id, lead.expected_value_manual === true, data.deal_value_in_paise !== undefined && data.deal_value_in_paise !== null, ctx as { tenantId: string; userId?: string });
        // Every deal's timeline starts with how it came to be (CRM-06, CRM-07).
        await log('created', `Converted from lead ${lead.name}${lead.source ? ` (source: ${lead.source})` : ''}`, name);
        if (lead.notes) await log('note', `Notes from the lead:\n${lead.notes}`);
      }

      // The lead's history moves on: tasks to the deal, or to the contact when there is no deal.
      await client.query(
        `UPDATE tasks SET related_type = $2, related_id = $3, updated_at = now()
         WHERE related_type = 'lead' AND related_id = $1`,
        [leadId, deal ? 'deal' : contact ? 'contact' : 'company', deal ? deal.id : contact ? contact.id : companyId]
      );
      // Open activities (CRM-31) follow it too; finished ones stay on the lead as its history.
      const moveTo = deal ? (['deal_id', deal.id] as const) : contact ? (['contact_id', contact.id] as const) : companyId ? (['company_id', companyId] as const) : null;
      if (moveTo) {
        const moved = await withCompanyWide(client, () =>
          client.query(`UPDATE crm_activities SET lead_id = NULL, ${moveTo[0]} = $2, updated_at = now() WHERE lead_id = $1 AND completed_at IS NULL`, [leadId, moveTo[1]])
        );
        if (deal && moved.rowCount) {
          await client.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, user_id, body) VALUES ($1, $2, 'activity', $3, $4)`, [
            ctx.tenantId, deal.id, ctx.userId ?? null, `${moved.rowCount} open activit${moved.rowCount === 1 ? 'y' : 'ies'} moved here from the lead`,
          ]);
        }
      }
      await client.query(
        `INSERT INTO lead_activities (tenant_id, lead_id, activity_type, old_value, new_value, user_id, body)
         VALUES ($1, $2, 'converted', $3, 'converted', $4, $5)`,
        [ctx.tenantId, leadId, lead.status, ctx.userId ?? null, `Became ${[contact && !repeat && 'a contact', companyCreated && 'a company', deal && `the deal ${deal.name}`].filter(Boolean).join(', ') || 'a link to an existing company'}`]
      );
      if (deal) {
        // The lead's history moves to the deal's timeline (CRM-05): one line per entry, oldest first.
        await client.query(
          `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, user_id, body, created_at)
           SELECT a.tenant_id, $2, 'note', a.user_id,
                  'Lead history: ' || CASE a.activity_type
                    WHEN 'created' THEN 'lead added' || COALESCE(' from ' || a.new_value, '')
                    WHEN 'status_change' THEN 'status changed from ' || COALESCE(os.name, a.old_value, '?') || ' to ' || COALESCE(ns.name, a.new_value, '?') || COALESCE(' (' || a.body || ')', '')
                    WHEN 'owner_change' THEN 'owner changed' || COALESCE(' (' || a.body || ')', '')
                    WHEN 'merged' THEN COALESCE(a.body, 'merged with another lead')
                    WHEN 'note' THEN 'note: ' || COALESCE(a.body, '')
                    WHEN 'enquiry' THEN 'new enquiry' || COALESCE(' from ' || a.new_value, '') || COALESCE(': ' || a.body, '')
                    ELSE COALESCE(a.body, 'edited') END,
                  a.created_at
           FROM lead_activities a
           LEFT JOIN lead_stages os ON a.activity_type = 'status_change' AND os.code = a.old_value
           LEFT JOIN lead_stages ns ON a.activity_type = 'status_change' AND ns.code = a.new_value
           WHERE a.lead_id = $1 AND a.activity_type <> 'converted' ORDER BY a.created_at`,
          [leadId, deal.id]
        );
      }
      await client.query(
        `UPDATE leads SET status = 'converted', status_updated_at = now(), converted_at = now(),
                          converted_contact_id = $2, converted_company_id = $3, converted_deal_id = $4, updated_at = now()
         WHERE id = $1`,
        [leadId, contact?.id ?? null, companyId, deal?.id ?? null]
      );
      if (deal && lead.owner_id && lead.owner_id !== ctx.userId) {
        await this.notifications.notify(ctx, [lead.owner_id], { type: 'deal_assigned', title: `Deal given to you: ${deal.name}`, link: `/deals/${deal.id}` }, client);
      }
      return { contact, company_id: companyId, company_created: companyCreated, deal };
    }, ctx);
    return result;
  }

  /**
   * Convert many leads with the same choices (Bitrix24 batch conversion, crm-modules.md §2.5). Each lead is its own
   * transaction, so one that cannot convert (already converted, may be a duplicate, stage needs a value) is skipped
   * and named while the rest go through.
   */
  async convertMany(ctx: Ctx, ids: string[], options: ConvertInput = {}) {
    if (ids.length === 0) throw new BadRequestException('Select at least one lead');
    if (ids.length > 200) throw new BadRequestException('Convert at most 200 leads at a time');
    const names = new Map<string, string>(
      (await this.db.query(`SELECT id, name FROM leads WHERE id = ANY($1::uuid[])`, [ids], { tenantId: ctx.tenantId })).rows.map((r) => [r.id, r.name])
    );
    const choice: ConvertInput = {
      create_deal: options?.create_deal,
      create_contact: options?.create_contact,
      create_company: options?.create_company,
      pipeline_id: options?.pipeline_id,
    };
    const converted: string[] = [];
    const skipped: { id: string; name: string; reason: string }[] = [];
    for (const id of ids) {
      try {
        await this.convertLead(ctx, id, choice);
        converted.push(id);
      } catch (err) {
        const reason = err instanceof ConflictException ? 'May already be in your CRM. Convert it on its own to choose.' : err instanceof Error ? err.message : 'Could not convert';
        skipped.push({ id, name: names.get(id) ?? id, reason });
      }
    }
    return { converted: converted.length, skipped };
  }

  /** What a converted lead became, read from the links stored at conversion. */
  async getLeadConversionStatus(tenantId: string, leadId: string) {
    const r = await this.db.query(
      `SELECT id, status, converted_at, converted_contact_id, converted_company_id, converted_deal_id FROM leads WHERE id = $1`,
      [leadId],
      { tenantId }
    );
    const lead = r.rows[0];
    if (!lead) throw new NotFoundException('Lead not found');
    return {
      lead_id: lead.id,
      status: lead.status,
      converted_at: lead.converted_at,
      contact_id: lead.converted_contact_id,
      company_id: lead.converted_company_id,
      deal_id: lead.converted_deal_id,
    };
  }
}
