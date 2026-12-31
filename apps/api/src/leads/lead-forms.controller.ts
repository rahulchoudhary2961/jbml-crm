import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { AuthGuard } from '../auth/auth.guard.js';
import { DatabaseService } from '../database/database.service.js';
import { requireRight } from '../common/access.js';
import { buildUpdate, normalizeLowercase, normalizePhone, pgToHttp } from '../common/db-helpers.js';
import { AssignmentRulesService } from '../assignment-rules/assignment-rules.service.js';
import { NotificationsService } from '../collab/notifications.service.js';

/** Web forms that create leads (CRM-01): everyone signed in may see their names (the list filters by them); changing them needs the CRM settings right. */
@Controller('lead-forms')
@UseGuards(AuthGuard)
export class LeadFormsController {
  constructor(private db: DatabaseService) {}

  private right(req: any) {
    return requireRight(this.db, { tenantId: req.tenantId, userId: req.userId }, 'crm_settings', 'manage web forms');
  }

  @Get()
  async list(@NestRequest() req: any) {
    const r = await this.db.query(
      // for_leads: the form makes leads, or made some before it was changed, so it is a choice in the lead list's filter.
      `SELECT f.id, f.key, f.name, f.thank_you, f.is_active, f.submissions, f.created_at,
              (f.target = 'lead' OR EXISTS (SELECT 1 FROM form_submissions s WHERE s.record_type = 'lead' AND s.form_id = f.id)) AS for_leads
         FROM lead_forms f ORDER BY f.created_at DESC`,
      [],
      { tenantId: req.tenantId }
    );
    return { forms: r.rows };
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: { name?: string; thank_you?: string }) {
    await this.right(req);
    const name = body?.name?.trim();
    if (!name) throw new BadRequestException('Give the form a name, e.g. "Website enquiry"');
    const r = await this.db.query(
      `INSERT INTO lead_forms (tenant_id, key, name, thank_you, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, key, name, thank_you, is_active, submissions, created_at`,
      [req.tenantId, randomBytes(12).toString('base64url'), name.slice(0, 120), body.thank_you?.trim() || null, req.userId],
      { tenantId: req.tenantId }
    );
    return r.rows[0];
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    await this.right(req);
    const { fields, values } = buildUpdate(body, ['name', 'thank_you', 'is_active']);
    if (fields.length === 0) throw new BadRequestException('Nothing to change');
    const r = await this.db.query(
      `UPDATE lead_forms SET ${fields.join(', ')} WHERE id = $1
       RETURNING id, key, name, thank_you, is_active, submissions, created_at`,
      [id, ...values],
      { tenantId: req.tenantId }
    );
    if (r.rows.length === 0) throw new NotFoundException('Form not found');
    return r.rows[0];
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    await this.right(req);
    const r = await this.db.query(`DELETE FROM lead_forms WHERE id = $1 RETURNING id`, [id], { tenantId: req.tenantId });
    if (r.rows.length === 0) throw new NotFoundException('Form not found');
    return { deleted: true };
  }
}

// Simple per-address limit for the public form: 10 submissions a minute.
const hits = new Map<string, number[]>();
function rateLimit(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 10) {
    throw new HttpException('Too many submissions. Please try again in a minute.', HttpStatus.TOO_MANY_REQUESTS);
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.clear();
}

/** The public side of a lead form: no sign-in. */
@Controller('public/forms')
export class PublicFormsController {
  private readonly log = new Logger(PublicFormsController.name);

  constructor(
    private db: DatabaseService,
    private rules: AssignmentRulesService,
    private notifications: NotificationsService
  ) {}

  @Get(':key')
  async info(@Param('key') key: string) {
    const r = await this.db.queryNoContext('SELECT company, form_name, thank_you FROM public_form_info($1)', [key]);
    if (r.rows.length === 0) throw new NotFoundException('This form is not available');
    return r.rows[0];
  }

  @Post(':key')
  async submit(
    @Req() req: any,
    @Param('key') key: string,
    @Body() body: { name?: string; email?: string; phone?: string; message?: string; website?: string; utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_content?: string; utm_term?: string }
  ) {
    // "website" is a hidden field people never see; bots fill it in.
    if (body?.website) return { received: true };
    rateLimit(`${req.headers['x-forwarded-for'] ?? req.ip}:${key}`);
    const name = String(body?.name ?? '').trim();
    const email = String(body?.email ?? '').trim();
    const phone = String(body?.phone ?? '').trim();
    if (!name) throw new BadRequestException('Please enter your name');
    if (!email && !phone) throw new BadRequestException('Please enter a phone number or an email');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Please enter a valid email');
    if (phone && !normalizePhone(phone)) throw new BadRequestException('Please enter a 10-digit mobile number');

    try {
      const r = await this.db.queryNoContext(
        'SELECT out_lead_id, out_tenant_id, out_kind, out_deal_id, out_owner_id FROM public_form_submit($1, $2, $3, $4, $5, $6, $7)',
        [key, name, email, phone, normalizePhone(phone), normalizeLowercase(email), String(body?.message ?? '')]
      );
      const { out_lead_id: leadId, out_tenant_id: tenantId, out_kind: kind, out_deal_id: dealId, out_owner_id: ownerId } = r.rows[0];
      await this.keepSubmission(tenantId, key, kind, leadId, dealId, { name, phone, email, message: String(body?.message ?? '').trim().slice(0, 2000) }, body as Record<string, unknown>);
      // A known client's enquiry added to their open deal or lead (CRM-30, repeat sales off): its owner is told.
      if (kind === 'deal_enquiry' || kind === 'lead_enquiry') {
        await this.notifications
          .notify(
            { tenantId },
            [ownerId],
            kind === 'deal_enquiry'
              ? { type: 'deal_enquiry', title: `New enquiry from ${name} on your deal`, link: `/deals/${dealId}` }
              : { type: 'lead_enquiry', title: `New enquiry from ${name} on your lead`, link: `/leads?open=${leadId}` }
          )
          .catch((err) => this.log.error(`Could not tell the owner about an enquiry: ${err instanceof Error ? err.message : err}`));
        return { received: true };
      }
      // Without leads (CRM-38) the enquiry is a deal with a contact: it gets an owner from the rules, as a lead would.
      if (kind === 'deal' || kind === 'repeat_deal') {
        // The database function made this deal: it gets the company's usual close date like any other new one.
        await this.db
          .query(
            `UPDATE deals d SET expected_close_date = (now() AT TIME ZONE 'Asia/Kolkata')::date + s.deal_cycle_days
               FROM crm_settings s WHERE d.id = $1 AND s.tenant_id = d.tenant_id AND s.deal_cycle_days IS NOT NULL AND d.expected_close_date IS NULL`,
            [dealId],
            { tenantId, system: true }
          )
          .catch((err) => this.log.error(`Could not date the new deal: ${err instanceof Error ? err.message : err}`));
        await this.rules.assignDeal(tenantId, dealId, 'Web form').catch((err) => this.log.error(`Could not assign the new deal: ${err instanceof Error ? err.message : err}`));
        return { received: true };
      }
      // The lead's timeline starts with where it came from (CRM-20); a known client makes it a repeat lead.
      const origin = kind === 'repeat_lead' ? 'Web form (repeat lead: known client)' : 'Web form';
      await this.db
        .query(`INSERT INTO lead_activities (tenant_id, lead_id, activity_type, new_value) VALUES ($1, $2, 'created', $3)`, [tenantId, leadId, origin], { tenantId, system: true })
        .catch(() => undefined);
      // The campaign link's UTM tags (a form page opened from an ad or a mailing) go on the new lead.
      const utm = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'].map((k) => String((body as Record<string, unknown>)?.[k] ?? '').trim().slice(0, 200) || null);
      if (utm.some(Boolean)) {
        await this.db
          .query(`UPDATE leads SET utm_source = $2, utm_medium = $3, utm_campaign = $4, utm_content = $5, utm_term = $6 WHERE id = $1`, [leadId, ...utm], { tenantId, system: true })
          .catch(() => undefined);
      }
      // New web leads get an owner straight away (CRM-04).
      await this.rules.assignLead(tenantId, leadId, 'Web form').catch(() => undefined);
      return { received: true };
    } catch (err) {
      throw pgToHttp(err);
    }
  }

  /**
   * Records which form the enquiry came through, as the newer forms do: the lead list filters by it, and the "form submitted" trigger
   * starts from it. The enquiry itself is saved by now, so a failure here is logged and never shown to the visitor.
   */
  private async keepSubmission(tenantId: string, key: string, kind: string, leadId: string | null, dealId: string | null, given: Record<string, string>, body: Record<string, unknown>) {
    const labels: Record<string, [string, string]> = { name: ['lead.name', 'Name'], phone: ['lead.phones', 'Phone'], email: ['lead.emails', 'Email'], message: ['lead.notes', 'Message'] };
    const answers = Object.entries(given).filter(([, v]) => v).map(([k, value]) => ({ key: labels[k][0], label: labels[k][1], value }));
    const tags = Object.fromEntries(
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'].map((k) => [k, String(body?.[k] ?? '').trim().slice(0, 200)]).filter(([, v]) => v)
    );
    await this.db
      .query(
        `INSERT INTO form_submissions (tenant_id, form_id, form_name, record_type, record_id, outcome, answers, hidden)
         SELECT $1, f.id, f.name, $3, $4, $5, $6, $7 FROM lead_forms f WHERE f.key = $2`,
        [tenantId, key, leadId ? 'lead' : 'deal', leadId ?? dealId, kind, JSON.stringify(answers), JSON.stringify(tags)],
        { tenantId, system: true }
      )
      .catch((err) => this.log.error(`Could not record a form submission: ${err instanceof Error ? err.message : err}`));
  }
}
