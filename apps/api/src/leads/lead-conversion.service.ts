import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { requireRight } from '../common/access.js';
import { closeDateRules } from '../deals/close-date.js';
import type { PoolClient } from 'pg';
import { fittingTemplate, readTemplates, startsWith } from '../crm-lists/detail-templates.service.js';
import { DatabaseService } from '../database/database.service.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { parseGstin } from '../common/gst.js';
import type { Point } from '../common/contact-points.js';
import { clientReach, companyMatches, contactMatches } from '../contacts/duplicates.js';
import { hasRight, requireCan, withCompanyWide, requirePipelineAdd } from '../common/access.js';
import { CustomFieldsService, requiredFields } from '../custom-fields/custom-fields.service.js';
import { missingRequired, requiredMessage } from '../deals/deals.service.js';
import { GONE } from './leads.service.js';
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
  /** Close the lead's open activities instead of moving them to the new record. */
  complete_activities?: boolean;
  deal_name?: string;
  deal_value_in_paise?: number;
  /** YYYY-MM-DD; needed when the pipeline's first stage requires it (CRM-06). */
  expected_close_date?: string;
  pipeline_id?: string;
  /** The person has seen the possible duplicates and still wants new records. */
  skip_duplicate_check?: boolean;
  /** Make the lead's custom fields on the new records when they do not have them (owner or admin only, ADM-13). */
  create_custom_fields?: boolean;
  /** Custom fields of the new records, typed in the convert form, by field code: they win over what the lead carries across. */
  contact_custom?: Record<string, unknown>;
  company_custom?: Record<string, unknown>;
  deal_custom?: Record<string, unknown>;
};

type NewKind = 'contact' | 'company' | 'deal';
const TYPED = { contact: 'contact_custom', company: 'company_custom', deal: 'deal_custom' } as const;

const LEAD_FIELDS = `id, name, email, phone, phone_normalized, email_lower, status, gstin, owner_id, source, notes,
                     company_name, title, website, city, state_code, expected_value, expected_value_manual, currency, contact_id, company_id,
                     salutation, first_name, last_name, address, source_description, visible_to_all, phones, emails, custom`;

/** A lead's GSTIN passed the format check when it was typed; an older or imported one may not. */
function validGstin(v: unknown): string | null {
  try {
    return parseGstin(v).gstin;
  } catch {
    return null;
  }
}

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

  /**
   * Contacts and companies that look like the lead: same phone, email, GSTIN or company name. The whole company is checked, as when a lead
   * is added; of a record outside the person's role they are told only that it exists and who has it (`hidden`).
   */
  private async matches(client: PoolClient, lead: Record<string, any>, companyName?: string | null) {
    const reach = clientReach(client);
    // Any of the lead's numbers or emails matches any of a contact's or a company's (CRM-28).
    const phones = ((lead.phones ?? []) as Point[]).map((p) => p.value);
    const emails = ((lead.emails ?? []) as Point[]).map((p) => p.value);
    const people = await contactMatches(reach, { phones, emails });
    const firms = await companyMatches(reach, { gstin: lead.gstin, name: companyName ?? lead.company_name, phones, emails });
    const contacts = people.ids.length
      ? (
          await client.query(
            `SELECT p.id, p.first_name, p.last_name, p.email, p.phone, p.phone_normalized, p.title, p.company_id, c.name AS company_name
             FROM contacts p LEFT JOIN companies c ON c.id = p.company_id
             WHERE p.id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], p.id)`,
            [people.ids]
          )
        ).rows
      : [];
    const companies = firms.ids.length
      ? (await client.query(`SELECT id, name, gstin, state_code, phone, email FROM companies WHERE id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], id)`, [firms.ids])).rows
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
      companies.unshift(...(await client.query(`SELECT id, name, gstin, state_code, phone, email FROM companies WHERE id = $1`, [lead.company_id])).rows);
    } else if (lead.company_id) {
      companies.sort((a: { id: string }, b: { id: string }) => (a.id === lead.company_id ? -1 : b.id === lead.company_id ? 1 : 0));
    }
    // The client a repeat lead already names is not a duplicate of itself.
    return { contacts, companies, hidden: { contacts: people.hidden.filter((h) => h.id !== lead.contact_id), companies: firms.hidden.filter((h) => h.id !== lead.company_id) } };
  }

  private async defaultPipeline(client: PoolClient) {
    // Each pipeline with the fields its first stage requires, so the convert form can ask for them.
    const pipelines = (
      await client.query(
        `SELECT p.id, p.name, p.is_default,
                (SELECT s.id FROM pipeline_stages s WHERE s.pipeline_id = p.id ORDER BY s.position LIMIT 1) AS first_stage_id,
                COALESCE((SELECT s.required_fields FROM pipeline_stages s WHERE s.pipeline_id = p.id ORDER BY s.position LIMIT 1), '[]'::jsonb) AS first_stage_required
         FROM pipelines p ORDER BY p.position, p.name`
      )
    ).rows;
    return { pipelines, default_id: ((pipelines.find((p) => p.is_default) ?? pipelines[0])?.id as string | undefined) ?? null };
  }

  /** What the convert form starts with, and what already exists (GET /leads/:id/convert-preview). */
  async preview(tenantId: string, leadId: string, userId?: string) {
    return this.db.transaction(async (client) => {
      const lead = await this.lead(client, leadId);
      const { pipelines, default_id } = await this.defaultPipeline(client);
      const ctx = { tenantId, userId };
      const kinds = ['contact', 'company', 'deal'] as const;
      const carried = {} as Record<NewKind, { custom: Record<string, unknown>; unmatched: string[] }>;
      for (const to of kinds) carried[to] = await this.cf.copy(ctx, 'lead', to, (lead.custom ?? {}) as Record<string, unknown>, { q: client });
      // Required custom fields a new record of each kind would still lack, so the form asks for them before it converts (CRM-05, ADM-13).
      const lacks = async (to: NewKind, stageId: string | null) => requiredFields(await this.cf.defs(tenantId, to, client), carried[to].custom, stageId, userId).map((d) => d.code);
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
        missing: {
          contact: await lacks('contact', null),
          company: await lacks('company', null),
          // By pipeline: a deal starts at its pipeline's first stage, which may require more.
          deal: Object.fromEntries(await this.eachInTurn(pipelines as { id: string; first_stage_id: string | null }[], async (p) => [p.id, await lacks('deal', p.first_stage_id)] as const)),
        },
        // Custom fields the lead has values in that a new record of each kind has no field for (ADM-13).
        custom_unmatched: { contact: carried.contact.unmatched, company: carried.company.unmatched, deal: carried.deal.unmatched },
      };
    }, { tenantId });
  }

  /** Runs one after another: a transaction's connection takes one query at a time. */
  private async eachInTurn<T, R>(list: T[], fn: (x: T) => Promise<R>): Promise<R[]> {
    const out: R[] = [];
    for (const x of list) out.push(await fn(x));
    return out;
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
        // Records outside the person's role stop it too, when a new one of that kind would be made beside them.
        const hidden = {
          contacts: data.create_contact !== false ? found.hidden.contacts : [],
          companies: !data.company_id && companyName && data.create_company !== false ? found.hidden.companies : [],
        };
        const seen = found.contacts.length || companyClash.length;
        if (seen || hidden.contacts.length || hidden.companies.length) {
          const owners = [...new Set([...hidden.contacts, ...hidden.companies].map((h) => h.owner_name).filter(Boolean))];
          throw new ConflictException({
            statusCode: 409,
            message: seen
              ? 'This person or company may already be in your CRM. Choose an existing record or create new ones.'
              : `This person or company may already be in your CRM, ${owners.length ? `with ${owners.join(' and ')}. Ask them first` : 'in a record your role does not show. Ask an admin'}, or create new records anyway.`,
            duplicates: { contacts: found.contacts, companies: companyClash },
            hidden,
          });
        }
      }

      // The lead's custom fields follow it onto each new record, matched by name and type (ADM-13).
      if (data.create_custom_fields && !(await hasRight(this.db, ctx, 'fields'))) {
        throw new ForbiddenException('You do not have permission to create custom fields. Ask the owner or an admin.');
      }
      /** A new record's custom values: what the lead carries across, then what was typed in the form. */
      const customOf = async (to: NewKind) => {
        const carried = (await this.cf.copy(ctx, 'lead', to, (lead.custom ?? {}) as Record<string, unknown>, { create: !!data.create_custom_fields, q: client })).custom;
        return (await this.cf.clean(ctx, to, data[TYPED[to]] ?? undefined, { existing: carried, q: client })).custom;
      };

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

      // The deal's pipeline, stage and amount are worked out first, because every new record is checked before any is made.
      let plan: { pipelineId: string; stage: Record<string, any> | undefined; owner: string | null; value: number } | null = null;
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
        // The person converting owns the deal when the lead had no owner, as when creating a deal.
        plan = { pipelineId, stage, owner: lead.owner_id ?? ctx.userId ?? null, value: data.deal_value_in_paise ?? lead.expected_value ?? 0 };
      }
      const newCompany = !companyId && !!companyName && data.create_company !== false;
      const newContact = !existing && data.create_contact !== false;
      const custom: Partial<Record<NewKind, Record<string, unknown>>> = {};
      if (newCompany) custom.company = await customOf('company');
      if (newContact) custom.contact = await customOf('contact');
      if (plan) custom.deal = await customOf('deal');
      const expectedClose = closeDate ?? (plan ? (await closeDateRules(client)).planned : null);
      await this.checkRequired(client, ctx, custom, plan && {
        stage: plan.stage,
        values: { value: plan.value, expected_close_date: expectedClose, contact_id: existing || newContact || (repeat && lead.contact_id) ? 'yes' : null, owner_id: plan.owner },
      });

      // A new client starts with the company's usual kind of details (CRM-08), as on the form.
      const templates = newCompany || newContact ? await readTemplates(client) : [];
      if (newCompany) {
        // A lead's GSTIN passed the format check; an unknown state code just leaves the state empty.
        let gstin: string | null = lead.gstin ?? null;
        let state: string | null = null;
        try {
          ({ gstin, state } = parseGstin(lead.gstin));
        } catch {
          state = null;
        }
        // The lead's numbers and emails belong to the person. Without a contact they go to the company, or they would stay behind on the lead.
        const onCompany = !existing && data.create_contact === false;
        companyId = (
          await client.query(
            `INSERT INTO companies (tenant_id, name, gstin, state_code, pan, website, custom, phones, emails, detail_template_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
            [
              ctx.tenantId, companyName.slice(0, 200), gstin, state ?? lead.state_code ?? null, gstin ? gstin.slice(2, 12) : null, lead.website, JSON.stringify(custom.company),
              JSON.stringify(onCompany ? (lead.phones ?? []) : []), JSON.stringify(onCompany ? (lead.emails ?? []) : []),
              startsWith(templates, 'company')?.id ?? null,
            ]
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
      } else if (newContact) {
        // The lead's name parts, every phone and email with its type, and where it came from all carry over (CRM-28).
        const parts = lead.first_name ? { first_name: lead.first_name as string, last_name: (lead.last_name as string | null) ?? null } : splitName(lead.name);
        // With no company to have it, the lead's GSTIN is the person's own: a sole proprietor.
        const own = companyId ? null : validGstin(lead.gstin);
        const kind = fittingTemplate(templates, 'contact', own ? ['gstin'] : []);
        const details = own && kind?.fields.some((f) => f.code === 'gstin') ? { gstin: own } : {};
        contact = (
          await client.query(
            `INSERT INTO contacts (tenant_id, company_id, salutation, first_name, last_name, phones, emails,
                                   title, state_code, is_primary, source, source_description, visible_to_all, custom, detail_template_id, details)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
             RETURNING id, first_name, last_name, email, company_id`,
            [
              ctx.tenantId, companyId, lead.salutation, parts.first_name.slice(0, 100), parts.last_name,
              JSON.stringify(lead.phones ?? []), JSON.stringify(lead.emails ?? []),
              lead.title, lead.state_code ?? own?.slice(0, 2) ?? null,
              // First person at a new company is its main contact.
              companyCreated,
              lead.source, lead.source_description, lead.visible_to_all ?? true,
              JSON.stringify(custom.contact),
              kind?.id ?? null, JSON.stringify(details),
            ]
          )
        ).rows[0];
      }

      if (repeat && lead.contact_id) contact = { id: lead.contact_id };

      // Deal: carries the value, source, owner and notes of the lead.
      let deal: Record<string, any> | null = null;
      if (plan) {
        const { pipelineId, stage, owner, value } = plan;
        const name = data.deal_name?.trim() || (companyName ? `${companyName} deal` : `Deal with ${lead.name}`);
        deal = (
          await client.query(
            `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, value, win_probability, contact_id, company_id,
                                owner_id, source, lead_id, expected_close_date, status, custom, currency)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'open', $13, $14)
             RETURNING id, name, value, stage_id, status, contact_id, company_id`,
            [
              ctx.tenantId, pipelineId, stage?.id ?? null, name.slice(0, 200),
              value, stage?.win_probability ?? 0,
              contact?.id ?? null, companyId, owner, lead.source, leadId, expectedClose, JSON.stringify(custom.deal),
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
      // All of them when this conversion asks for it, otherwise the kinds the company's CRM settings name. An unanswered enquiry always stays open.
      const closing: string[] = data.complete_activities
        ? ['call', 'meeting', 'todo', 'email']
        : (await client.query(`SELECT close_on_convert FROM crm_settings`)).rows[0]?.close_on_convert ?? [];
      if (closing.length) {
        await withCompanyWide(client, () =>
          client.query(`UPDATE crm_activities SET completed_at = now(), completed_by = $2, updated_at = now() WHERE lead_id = $1 AND completed_at IS NULL AND kind = ANY($3::text[])`, [leadId, ctx.userId ?? null, closing])
        );
      }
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
   * The same check as adding each record by hand (CRM-05, ADM-13): custom fields required on every save, or at the deal's first stage, and
   * the stage's standard fields. Everything that is missing is named at once, and nothing has been made yet. A record that already
   * exists is only linked, so it is not checked again.
   */
  private async checkRequired(
    client: PoolClient,
    ctx: Ctx,
    custom: Partial<Record<NewKind, Record<string, unknown>>>,
    deal: { stage: Record<string, any> | undefined; values: Record<string, unknown> } | null
  ) {
    const labels = async (to: NewKind, stageId: string | null) => requiredFields(await this.cf.defs(ctx.tenantId, to, client), custom[to], stageId, ctx.userId).map((d) => d.label);
    const parts: string[] = [];
    for (const to of ['contact', 'company'] as const) {
      const lacks = custom[to] ? await labels(to, null) : [];
      if (lacks.length) parts.push(`the ${lacks.join(' and ')} of the new ${to}`);
    }
    if (deal) {
      const lacks = [...missingRequired(deal.stage?.required_fields, deal.values), ...(await labels('deal', (deal.stage?.id as string | undefined) ?? null))];
      if (lacks.length) parts.push(requiredMessage(lacks, String(deal.stage?.name ?? 'New')).replace(/^Fill in /, '').replace(/ before moving the deal to .*$/, ' of the new deal'));
    }
    if (parts.length) throw new BadRequestException(`Fill in ${parts.join(', and ')}.`);
  }

  /**
   * Convert many leads with the same choices (Bitrix24 batch conversion, crm-modules.md §2.5). Each lead is its own
   * transaction, so one that cannot convert (already converted, may be a duplicate, stage needs a value) is skipped
   * and named while the rest go through.
   */
  async convertMany(ctx: Ctx, ids: string[], options: ConvertInput & { client?: 'contact' | 'company' | 'both' } = {}) {
    if (ids.length === 0) throw new BadRequestException('Select at least one lead');
    if (ids.length > 200) throw new BadRequestException('Convert at most 200 leads at a time');
    const client = options?.client;
    if (client !== undefined && !['contact', 'company', 'both'].includes(client)) throw new BadRequestException('client must be contact, company or both');
    const found = (await this.db.query(`SELECT id, name, company_name FROM leads WHERE id = ANY($1::uuid[])`, [ids], { tenantId: ctx.tenantId })).rows;
    const names = new Map<string, string>(found.map((r) => [r.id, r.name]));
    // A lead that names no company can only become a contact, whatever was chosen.
    const hasCompany = new Set(found.filter((r) => String(r.company_name ?? '').trim()).map((r) => r.id));
    const choice: ConvertInput = {
      create_deal: options?.create_deal,
      create_contact: options?.create_contact,
      create_company: options?.create_company,
      pipeline_id: options?.pipeline_id,
      complete_activities: options?.complete_activities === true,
    };
    const converted: string[] = [];
    const skipped: { id: string; name: string; reason: string }[] = [];
    for (const id of ids) {
      try {
        const who = client === undefined ? {} : {
          create_company: client !== 'contact',
          create_contact: client !== 'company' || !hasCompany.has(id),
        };
        await this.convertLead(ctx, id, { ...choice, ...who });
        converted.push(id);
      } catch (err) {
        const reason = err instanceof ConflictException ? 'May already be in your CRM. Convert it on its own to choose.' : err instanceof Error ? err.message : 'Could not convert';
        skipped.push(names.has(id) ? { id, name: names.get(id)!, reason } : { id, ...GONE });
      }
    }
    return { converted: converted.length, skipped };
  }

  /**
   * Every lead still being worked on, for switching the company to work without leads (CRM-38). Counted company-wide, so the
   * number is the true one; converting each still checks what the person may do with it.
   */
  async activeLeadIds(req: { tenantId: string; userId: string; role?: string }) {
    await requireRight(this.db, req, 'crm_settings', 'change CRM settings');
    const r = await this.db.query(
      `SELECT l.id FROM leads l JOIN lead_stages s ON s.tenant_id = l.tenant_id AND s.code = l.status
        WHERE l.tenant_id = $1 AND s.semantic = 'open' ORDER BY l.created_at, l.id`,
      [req.tenantId],
      { tenantId: req.tenantId, system: true }
    );
    return { ids: r.rows.map((x) => x.id as string), total: r.rows.length };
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
