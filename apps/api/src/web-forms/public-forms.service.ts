import { BadRequestException, GoneException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { normalizeLowercase, normalizePhone, pgToHttp } from '../common/db-helpers.js';
import { ContactsService } from '../contacts/contacts.service.js';
import { CompaniesService } from '../contacts/companies.service.js';
import { DealsService } from '../deals/deals.service.js';
import { LeadsService } from '../leads/leads.service.js';
import { repeatPlace, type RepeatPlace, type RepeatScenario } from '../leads/repeat-scenario.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { InvoicesService } from '../invoices/invoices.service.js';
import { AssignmentRulesService } from '../assignment-rules/assignment-rules.service.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { CAPTCHA_VERIFIER, type CaptchaVerifier } from './recaptcha.js';
import { PublicFormsController as LegacyFormsController } from '../leads/lead-forms.controller.js';
import { ItemsService } from '../record-types/items.service.js';
import { mergeBody, mergeSubject, rupeeText } from '../email-templates/merge.js';
import { PersonalLinksService, prefillOf, type Personal } from './personal-links.service.js';
import { WebFormsService, UTM_NAMES } from './web-forms.service.js';
import { rateLimit } from './rate-limit.js';
import { sellerOfSetting } from '../common/sellers.js';
import { checkDetail, fittingTemplate } from '../crm-lists/detail-templates.service.js';
import { CATALOG, cleanStandard, isEmptyAnswer, matchKeys, resolveKey, visibleKeys, type FieldEntity, type FormField, type ResolvedField, type Target } from './form-fields.js';
import { consentHash, submissionText, type Answer, type ConsentRecord } from './submission-log.js';
import { mergePoints, type Point } from '../common/contact-points.js';

type Form = Record<string, any>;
type Payload = Record<FieldEntity, Record<string, any>>;
export type SubmitResult = {
  kind: string;
  record_type: 'lead' | 'deal' | 'quote' | 'contact' | 'company' | 'item';
  record_id: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  owner_id?: string | null;
  after: { action: string; message: string | null; redirect_url: string | null };
};
const Q = (tenantId: string) => ({ tenantId, system: true });
const empty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);
/**
 * Takes out the tags that have no value, each with the comma that only led to it: "How did we do, {{first_name}}?" opened without a
 * personal link reads "How did we do?". Tags with a value, and commas anywhere else, stay.
 */
const dropEmpty = (text: string, names: Record<string, string>) => {
  const none = (tag: string) => !names[tag.trim().toLowerCase()];
  return text
    .replace(/,[ \t]*\{\{([^{}]*)\}\}(?=[ \t]*([.!?]|$))/gm, (all, tag: string) => (none(tag) ? '' : all))
    .replace(/[ \t]*\{\{([^{}]*)\}\},(?=[ \t]*$)/gm, (all, tag: string) => (none(tag) ? '' : all));
};
const splitName = (full: string) => {
  const n = full.trim();
  return n.includes(' ') ? { first_name: n.replace(/ [^ ]+$/, '').slice(0, 100), last_name: n.replace(/^.* /, '').slice(0, 100) } : { first_name: n.slice(0, 100) };
};

/** The public side of web forms: what a visitor sees, and what happens to a submission (CRM-01). No sign-in; every query after the key lookup runs inside that company. */
@Injectable()
export class PublicFormsService {
  private readonly log = new Logger(PublicFormsService.name);

  constructor(
    private db: DatabaseService,
    private contacts: ContactsService,
    private companies: CompaniesService,
    private deals: DealsService,
    private leads: LeadsService,
    private invoices: InvoicesService,
    private rules: AssignmentRulesService,
    private notifications: NotificationsService,
    private webForms: WebFormsService,
    @Inject(CAPTCHA_VERIFIER) private captcha: CaptchaVerifier,
    private items: ItemsService,
    private links: PersonalLinksService
  ) {
    this.cfs = new CustomFieldsService(db);
  }
  private cfs: CustomFieldsService;

  /** The one lookup that works from a key alone; it names the company, and everything after runs under it. */
  private async load(key: string) {
    const r = await this.db.queryNoContext('SELECT tenant_id, company, form FROM public_form_config($1)', [String(key).slice(0, 100)]);
    if (!r.rows[0]) throw new NotFoundException('This form is not available');
    return { tenantId: r.rows[0].tenant_id as string, company: r.rows[0].company as string, form: r.rows[0].form as Form };
  }

  private siteKey(form: Form): string | null {
    if (!this.captcha.configured()) return null;
    return form.recaptcha_site_key || process.env.RECAPTCHA_SITE_KEY?.trim() || null;
  }

  private async resolve(tenantId: string, form: Form): Promise<ResolvedField[]> {
    const customs = await this.webForms.customs(tenantId, form.record_type_id);
    const out: ResolvedField[] = [];
    for (const f of (form.fields ?? []) as FormField[]) {
      // A field that became staff-only, or was deleted, drops out: the public never gets it.
      const d = resolveKey(f.key, form.target, customs);
      if (d) out.push({ ...f, ...d, label: f.label || d.label });
    }
    return out;
  }

  /** Closed by the company, or its record type was deleted and no other chosen yet. */
  private assertOpen(form: Form) {
    if (!form.is_active || (form.target === 'item' && !form.record_type_id)) throw new GoneException('This form is closed');
  }

  /** What the page needs to draw the form. With the secret of a personal link it also greets the client and fills in their name. */
  async info(key: string, token?: unknown, ip = 'unknown') {
    const { tenantId, company, form } = await this.load(key);
    this.assertOpen(form);
    const fields = await this.resolve(tenantId, form);
    let personal: Personal | null = null;
    if (token) {
      rateLimit(`personal:${ip}`, 30);
      if (!form.legacy) personal = await this.links.find(tenantId, form.id, token);
    }
    const names: Record<string, string> = personal?.names ?? {};
    await this.count(tenantId, form.id, 'views');
    return {
      company,
      form_name: form.name,
      title: form.title ? mergeSubject(dropEmpty(form.title, names), names).text || null : null,
      intro: form.intro ? mergeBody(dropEmpty(form.intro, names), names).text || null : null,
      personal: !!personal,
      prefill: personal ? prefillOf(personal, fields.map((f) => f.key)) : {},
      fail_message: form.fail_message,
      redirect_delay: form.after_action === 'redirect' ? form.redirect_delay : 0,
      analytics_id: form.analytics_id,
      field_style: form.field_style,
      shadow: form.shadow,
      border_sides: form.border_sides,
      page_color: form.page_color,
      thank_you: form.thank_you,
      button_text: form.button_text,
      language: form.language,
      theme: form.theme,
      accent: form.accent,
      show_powered_by: form.show_powered_by,
      after_action: form.after_action,
      redirect_url: form.after_action === 'redirect' ? form.redirect_url : null,
      hidden_names: [...UTM_NAMES, ...(form.hidden_names ?? [])],
      recaptcha_site_key: this.siteKey(form),
      consent: form.consent_required && form.consent_text ? { text: form.consent_text, hash: consentHash(form.consent_text) } : null,
      fields: fields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required, multiple: f.multiple, default: f.default, hint: f.hint, hint_on_focus: f.hint_on_focus === true, autocomplete: f.autocomplete, show: f.show, options: f.options })),
    };
  }

  private after(form: Form) {
    return { action: form.after_action as string, message: (form.thank_you as string) ?? null, redirect_url: form.after_action === 'redirect' ? (form.redirect_url as string) : null };
  }

  /** A submission. `values` are the answers by field key; the old four-field body (name, email, phone, message) still works. */
  async submit(key: string, body: Record<string, any>, ip = 'unknown'): Promise<SubmitResult | { received: true }> {
    const { tenantId, form } = await this.load(key);
    this.assertOpen(form);
    // "website" is a hidden field people never see; bots fill it in.
    if (body?.website) return { received: true };
    rateLimit(`${ip}:${key}`);
    if (this.siteKey(form)) {
      if (!(await this.captcha.verify(String(body?.captcha ?? ''), ip))) throw new BadRequestException('Please tick “I am not a robot” and try again.');
    }
    try {
      const done = form.legacy ? await this.legacy(tenantId, form, body, ip) : await this.run(tenantId, form, body);
      await this.count(tenantId, form.id, 'submissions');
      return done;
    } catch (err) {
      throw pgToHttp(err);
    }
  }

  /** One more viewer or submission today, for the list of forms. A number that cannot be written never stops a visitor. */
  private async count(tenantId: string, formId: string, what: 'views' | 'submissions') {
    await this.db
      .query(
        `INSERT INTO form_days (tenant_id, form_id, day, ${what}) VALUES ($1, $2, (now() AT TIME ZONE 'Asia/Kolkata')::date, 1)
         ON CONFLICT (form_id, day) DO UPDATE SET ${what} = form_days.${what} + 1`,
        [tenantId, formId], Q(tenantId))
      .catch((err) => console.error('Web form count failed:', err instanceof Error ? err.message : err));
  }

  // ---- Old forms: the four classic fields, through the original handler and public_form_submit exactly as before ----

  private async legacy(tenantId: string, form: Form, body: Record<string, any>, ip: string): Promise<{ received: true; after: SubmitResult['after'] }> {
    const v = (body?.values ?? {}) as Record<string, any>;
    const first = (x: unknown) => String(Array.isArray(x) ? (x[0] ?? '') : (x ?? ''));
    const old = {
      ...body,
      name: body?.name ?? first(v['lead.name']),
      email: body?.email ?? first(v['lead.emails']),
      phone: body?.phone ?? first(v['lead.phones']),
      message: body?.message ?? first(v['lead.notes']),
      ...((body?.hidden && typeof body.hidden === 'object') ? body.hidden : {}),
    };
    if (await this.legacyRepeat(tenantId, form, old)) return { received: true, after: this.after(form) };
    await new LegacyFormsController(this.db, this.rules, this.notifications).submit({ headers: {}, ip }, form.key, old);
    return { received: true, after: this.after(form) };
  }

  /**
   * An old form while the company chose one of the two other ways to treat a known client (repeat-scenario.ts): the enquiry goes where that
   * says. False when it is to become an ordinary new lead, or a new setting is not in play; then the original handler does it all, and
   * for these cases it links the lead to nobody.
   */
  private async legacyRepeat(tenantId: string, form: Form, old: Record<string, any>): Promise<boolean> {
    const s = await this.settings(tenantId);
    if (s.crmMode !== 'classic' || s.repeatSales || s.scenario === 'open') return false;
    const given = (k: string, max: number) => String(old[k] ?? '').trim().slice(0, max);
    const [name, phone, email, message] = [given('name', 200), given('phone', 50), given('email', 254), given('message', 2000)];
    const key = normalizePhone(phone);
    // Anything the original handler would refuse, it refuses.
    if (!name || (!phone && !email) || (phone && !key) || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return false;
    const place = await repeatPlace(this.db, tenantId, { phones: key ? [key] : [], emails: email ? [email.toLowerCase()] : [] }, s.scenario);
    if (!place) return false;
    const answers = ([['lead.name', 'Name', name], ['lead.phones', 'Phone', phone], ['lead.emails', 'Email', email], ['lead.notes', 'Message', message]] as const).filter(([, , v]) => v).map(([k, label, value]) => ({ key: k, label, value }));
    const hidden = Object.fromEntries(UTM_NAMES.map((n) => [n, given(n, 200)]).filter(([, v]) => v));
    const c: Ctx = { tenantId, form, dup: 'settings', ...s, source: `Web form: ${form.name}`.slice(0, 200), customs: {} as Ctx['customs'], hidden, consent: null, answers, personal: null };
    await this.keep(c, await this.addEnquiry(c, place, name));
    return true;
  }

  private async settings(tenantId: string): Promise<{ crmMode: string; repeatSales: boolean; scenario: RepeatScenario }> {
    const s = (await this.db.query(`SELECT crm_mode, repeat_sales, repeat_scenario FROM crm_settings`, [], Q(tenantId))).rows[0] ?? {};
    return { crmMode: s.crm_mode ?? 'classic', repeatSales: s.repeat_sales ?? true, scenario: s.repeat_scenario ?? 'open' };
  }

  /** Counts the submission and keeps it, as it was sent. */
  private async keep(c: Ctx, result: SubmitResult) {
    await this.db.query(`UPDATE lead_forms SET submissions = submissions + 1 WHERE id = $1 AND tenant_id = $2`, [c.form.id, c.tenantId], Q(c.tenantId));
    await this.db.query(
      `INSERT INTO form_submissions (tenant_id, form_id, form_name, record_type, record_id, outcome, answers, hidden, consent) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [c.tenantId, c.form.id, c.form.name, result.record_type, result.record_id, result.kind, JSON.stringify(c.answers), JSON.stringify(c.hidden), c.consent ? JSON.stringify(c.consent) : null], Q(c.tenantId));
  }

  // ---- New forms ----

  private async run(tenantId: string, form: Form, body: Record<string, any>): Promise<SubmitResult> {
    const { crmMode, repeatSales, scenario } = await this.settings(tenantId);
    const dup: string = form.duplicate_mode;
    const fields = await this.resolve(tenantId, form);
    const customs = await this.webForms.customs(tenantId, form.record_type_id);
    // Sent from a personal link: the answers belong to that client, whatever name or number was typed.
    const personal = body?.personal ? await this.links.find(tenantId, form.id, body.personal) : null;

    // What the visitor answered, with the form's defaults for anything not sent.
    const sent = (body?.values && typeof body.values === 'object' ? body.values : {}) as Record<string, unknown>;
    const raw: Record<string, unknown> = {};
    for (const f of fields) raw[f.key] = sent[f.key] !== undefined ? sent[f.key] : f.default ? (f.multiple ? [f.default] : f.default) : undefined;
    // A field the rules hide is ignored whatever was sent.
    const shown = visibleKeys(fields, raw);

    const payload: Payload = { lead: {}, contact: {}, company: {}, deal: {}, quote: {}, item: {} };
    const customRaw: Partial<Record<FieldEntity, Record<string, unknown>>> = {};
    const answers: Answer[] = [];
    let pointsAsked = false;
    let pointsGiven = false;
    for (const f of fields) {
      if (!shown.has(f.key)) continue;
      const r = raw[f.key];
      const missing = f.type === 'boolean' ? r !== true && f.required : isEmptyAnswer(r);
      if (f.type === 'phones' || f.type === 'emails') pointsAsked = true;
      if (f.custom) {
        if (!isEmptyAnswer(r) || f.type === 'boolean') {
          if (f.type === 'boolean' && r !== true && r !== false && r !== 'true' && r !== 'false') { if (f.required) throw new BadRequestException(`${f.label} is required`); continue; }
          (customRaw[f.entity] ??= {})[f.code] = f.type === 'boolean' ? r === true || r === 'true' : r;
          answers.push({ key: f.key, label: f.label, value: this.show(f, r) });
        } else if (f.required) throw new BadRequestException(`${f.label} is required`);
        continue;
      }
      if (missing) {
        if (f.required) throw new BadRequestException(`${f.label} is required`);
        continue;
      }
      const clean = f.detail ? this.detail(f, r) : cleanStandard(f, r);
      if (clean === undefined) {
        if (f.required) throw new BadRequestException(`${f.label} is required`);
        continue;
      }
      if (f.type === 'phones' || f.type === 'emails') pointsGiven = true;
      if (f.detail && f.code === 'kind') payload[f.entity].detail_template_id = clean;
      else if (f.detail) payload[f.entity].details = { ...payload[f.entity].details, [f.code]: clean };
      else payload[f.entity][f.code] = clean;
      answers.push({ key: f.key, label: f.label, value: this.show(f, clean) });
    }
    if (pointsAsked && !pointsGiven && !personal) throw new BadRequestException('Please give a mobile number or an email so we can reply.');
    // Custom answers are checked by the company's own rules; a staff-only field is refused here whatever the page sent.
    for (const e of Object.keys(customRaw) as FieldEntity[]) {
      try {
        payload[e].custom = (await this.cf().clean({ tenantId }, e === 'item' ? `type:${form.record_type_id}` : e, customRaw[e], {})).custom;
      } catch (err) {
        if ((err as { status?: number }).status === 403) throw new BadRequestException('One of the answers is not accepted by this form');
        throw err;
      }
    }

    // Consent (India's DPDP Act): the exact text shown, its fingerprint, and the time it was given.
    let consent: ConsentRecord | null = null;
    if (form.consent_required) {
      const hash = consentHash(form.consent_text ?? '');
      if (body?.consent !== true) throw new BadRequestException('Please tick the box to agree before sending.');
      if (body?.consent_hash !== undefined && body.consent_hash !== hash) throw new BadRequestException('This form was updated. Please reload the page and try again.');
      consent = { text: form.consent_text, hash, version: form.consent_version, ticked: true, at: new Date().toISOString() };
    }

    // Tags from the page address: the campaign tags and any names the form lists.
    const hiddenIn = (body?.hidden && typeof body.hidden === 'object' ? body.hidden : body) as Record<string, unknown>;
    const hidden: Record<string, string> = {};
    for (const n of [...UTM_NAMES, ...(form.hidden_names ?? [])]) {
      const v = typeof hiddenIn?.[n] === 'string' ? (hiddenIn[n] as string).trim().slice(0, 200) : '';
      if (v) hidden[n] = v;
    }

    const source = `Web form: ${form.name}`.slice(0, 200);
    const target: Target = form.target === 'lead' && crmMode === 'simple' ? 'deal' : form.target;
    const ctx: Ctx = { tenantId, form, dup, repeatSales, scenario, source, customs, hidden, consent, answers, crmMode, personal };
    const asDeal = form.target === 'lead' ? this.leadAsDeal(payload) : payload;
    const result =
      personal?.deal && (target === 'lead' || target === 'deal') ? await this.ontoDeal(ctx, asDeal, personal.deal)
      : target === 'lead' ? await this.forLead(ctx, payload)
      : target === 'deal' ? await this.forDeal(ctx, asDeal)
      : target === 'client' ? await this.forClient(ctx, payload)
      : target === 'item' ? await this.forItem(ctx, payload)
      : await this.forQuote(ctx, payload);

    await this.keep(ctx, result);
    return { ...result, after: this.after(form) };
  }

  private cf() {
    return this.cfs;
  }

  /** One of the client's legal details (CRM-08), checked as on the client's own form. */
  private detail(f: ResolvedField, r: unknown): string | undefined {
    const v = String(Array.isArray(r) ? (r[0] ?? '') : r).trim();
    if (f.code !== 'kind') return checkDetail({ code: f.code, label: f.label }, v) ?? undefined;
    if (v && !f.options.some((o) => o.code === v)) throw new BadRequestException(`${f.label}: choose one from the list`);
    return v || undefined;
  }

  /**
   * A client's kind and details from the answers. An answer that the kind of client has no field for stays on the timeline only: a visitor
   * cannot be asked to put that right.
   */
  private legal(c: Ctx, kind: 'contact' | 'company', data: Record<string, any>, has?: { detail_template_id: string | null; details: Record<string, string> | null }) {
    const all = c.customs.details ?? [];
    const sent = (data.details ?? {}) as Record<string, string>;
    const t = all.find((x) => x.id === (has?.detail_template_id ?? data.detail_template_id)) ?? fittingTemplate(all, kind, Object.keys(sent));
    return { detail_template_id: t?.id ?? null, details: Object.fromEntries(Object.entries(sent).filter(([code]) => t?.fields.some((x) => x.code === code))) };
  }

  /** An answer as people read it in the timeline. */
  private show(f: ResolvedField, v: unknown): string {
    if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v.map((p: Point) => p.value).join(', ');
    if (f.type === 'money') return typeof v === 'number' ? `₹${(v / 100).toLocaleString('en-IN')}` : `₹${String(v)}`;
    if (f.type === 'boolean') return v === true || v === 'true' ? 'Yes' : 'No';
    const label = (c: unknown) => f.options.find((o) => o.code === c)?.label ?? String(c);
    if (Array.isArray(v)) return v.map(label).join(', ');
    return f.type === 'list' ? label(v) : String(v);
  }

  /** Without leads, a lead form's answers fill the contact and the deal instead. */
  private leadAsDeal(p: Payload): Payload {
    const L = p.lead;
    const contact: Record<string, any> = {};
    for (const k of ['first_name', 'last_name', 'salutation', 'title', 'phones', 'emails']) if (L[k] !== undefined) contact[k] = L[k];
    if (L.name && !contact.first_name) Object.assign(contact, splitName(L.name));
    if (L.address) contact.billing_address = L.address;
    // With no company on the form, the GSTIN is the person's own.
    if (L.gstin) contact.details = { gstin: L.gstin };
    return { lead: {}, contact, company: {}, deal: L.notes ? { description: L.notes } : {}, quote: {}, item: {} };
  }

  // ---- Owners ----

  /** The next person in the form's queue who is an active member and not away today (IST); null when there is nobody. */
  async pickOwner(tenantId: string, form: Form): Promise<string | null> {
    const queue = (form.queue ?? []) as string[];
    if (!queue.length) return null;
    return this.db.transaction(async (client) => {
      const ok = (await client.query(
        `SELECT m.id FROM tenant_members() m
          WHERE m.status = 'active' AND m.id = ANY($1::uuid[])
            AND NOT EXISTS (SELECT 1 FROM member_away a WHERE a.tenant_id = $2 AND a.user_id = m.id AND a.away_until >= (now() AT TIME ZONE 'Asia/Kolkata')::date)`,
        [queue, tenantId])).rows.map((r) => r.id as string);
      const eligible = queue.filter((u) => ok.includes(u));
      if (!eligible.length) return null;
      const cur = (await client.query(`SELECT queue_cursor FROM lead_forms WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [form.id, tenantId])).rows[0]?.queue_cursor ?? 0;
      await client.query(`UPDATE lead_forms SET queue_cursor = $3 WHERE id = $1 AND tenant_id = $2`, [form.id, tenantId, (cur + 1) % 1_000_000]);
      return eligible[cur % eligible.length];
    }, Q(tenantId));
  }

  private async notifyOwner(c: Ctx, owner: string | null, type: string, title: string, link: string) {
    if (!owner) return;
    await this.notifications.notify({ tenantId: c.tenantId }, [owner], { type, title, link }).catch((e) => this.log.error(`Could not tell the owner: ${e instanceof Error ? e.message : e}`));
  }

  // ---- Finding and changing records already there ----

  private async findContact(tenantId: string, phones: Point[], emails: Point[]): Promise<{ id: string; company_id: string | null } | null> {
    const m = matchKeys(phones, emails);
    if (!m.phones.length && !m.emails.length) return null;
    const r = await this.db.query(
      `SELECT c.id, c.company_id FROM contacts c
        WHERE c.tenant_id = $1 AND c.deleted_at IS NULL
          AND c.id IN (SELECT k.contact_id FROM contact_point_keys k WHERE k.tenant_id = $1 AND ((k.kind = 'phone' AND k.key = ANY($2::text[])) OR (k.kind = 'email' AND k.key = ANY($3::text[]))))
        ORDER BY c.updated_at DESC, c.id LIMIT 1`, [tenantId, m.phones, m.emails], Q(tenantId));
    return r.rows[0] ?? null;
  }
  private async findLead(tenantId: string, phones: Point[], emails: Point[]): Promise<string | null> {
    const m = matchKeys(phones, emails);
    if (!m.phones.length && !m.emails.length) return null;
    const r = await this.db.query(
      `SELECT l.id FROM leads l
        WHERE l.tenant_id = $1 AND l.deleted_at IS NULL
          AND l.id IN (SELECT k.lead_id FROM lead_point_keys k WHERE k.tenant_id = $1 AND ((k.kind = 'phone' AND k.key = ANY($2::text[])) OR (k.kind = 'email' AND k.key = ANY($3::text[]))))
        ORDER BY l.updated_at DESC, l.id LIMIT 1`, [tenantId, m.phones, m.emails], Q(tenantId));
    return r.rows[0]?.id ?? null;
  }
  private async openDeal(tenantId: string, contactId: string | null, companyId: string | null, newest = false): Promise<{ id: string; owner_id: string | null } | null> {
    if (!contactId && !companyId) return null;
    const r = await this.db.query(
      `SELECT d.id, d.owner_id FROM deals d WHERE d.tenant_id = $1 AND d.deleted_at IS NULL AND d.status = 'open'
          AND (d.contact_id = $2 OR ($3::uuid IS NOT NULL AND d.company_id = $3)) ORDER BY ${newest ? 'd.created_at' : 'd.updated_at'} DESC, d.id LIMIT 1`, [tenantId, contactId, companyId], Q(tenantId));
    return r.rows[0] ?? null;
  }
  private async openLead(tenantId: string, contactId: string | null, companyId: string | null): Promise<{ id: string; owner_id: string | null } | null> {
    if (!contactId && !companyId) return null;
    const r = await this.db.query(
      `SELECT l.id, l.owner_id FROM leads l WHERE l.tenant_id = $1 AND l.deleted_at IS NULL
          AND (l.contact_id = $2 OR ($3::uuid IS NOT NULL AND l.company_id = $3))
          AND l.status IN (SELECT s.code FROM lead_stages s WHERE s.tenant_id = $1 AND s.semantic = 'open') ORDER BY l.updated_at DESC, l.id LIMIT 1`, [tenantId, contactId, companyId], Q(tenantId));
    return r.rows[0] ?? null;
  }

  /**
   * Updates a record from a submission. Merge fills only the fields that are empty and leaves filled ones alone; replace sets every
   * submitted field. Either way a phone or an email the record does not have yet is added after its own ones: none is ever taken away. Returns what changed, for the timeline.
   */
  async patch(tenantId: string, table: 'leads' | 'contacts' | 'companies' | 'deals', id: string, entity: FieldEntity, data: Record<string, any>, how: 'merge' | 'replace', c?: Ctx): Promise<string[]> {
    const row = (await this.db.query(`SELECT * FROM ${table} WHERE id = $1 AND tenant_id = $2`, [id, tenantId], Q(tenantId))).rows[0];
    if (!row) return [];
    const sets: string[] = [];
    const vals: unknown[] = [id, tenantId];
    const changes: string[] = [];
    const put = (col: string, v: unknown) => sets.push(`${col} = $${vals.push(v)}`);
    const label = (code: string) => CATALOG[entity][code]?.label ?? code;
    const money = (code: string) => CATALOG[entity][code]?.type === 'money';
    const read = (code: string, v: unknown) => (money(code) ? rupeeText(v) : String(v).slice(0, 80));
    for (const [code, v] of Object.entries(data)) {
      if (code === 'custom' || code === 'details' || code === 'detail_template_id' || code === 'name' && entity === 'contact') continue;
      if (code === 'phones' || code === 'emails') {
        const cur = (row[code] ?? []) as Point[];
        const pts = mergePoints([cur, v as Point[]], code === 'phones' ? 'phone' : 'email');
        if (JSON.stringify(cur.map((p) => p.value)) === JSON.stringify(pts.map((p) => p.value))) continue;
        const [pc, nc, kc] = code === 'phones' ? ['phone', 'phone_normalized', 'phones'] : ['email', 'email_lower', 'emails'];
        put(kc, JSON.stringify(pts));
        put(pc, pts[0]?.value ?? null);
        put(nc, code === 'phones' ? normalizePhone(pts[0]?.value) : normalizeLowercase(pts[0]?.value));
        changes.push(`${label(code)}: ${cur.map((p) => p.value).join(', ') || 'empty'} → ${pts.map((p) => p.value).join(', ')}`);
        continue;
      }
      if (!(code in row)) continue;
      // An amount of nothing is an empty one.
      const none = empty(row[code]) || (money(code) && Number(row[code]) === 0);
      if (how === 'merge' && !none) continue;
      if (String(row[code] ?? '') === String(v)) continue;
      put(code, v);
      // An amount someone gives stays, instead of following the product lines.
      if (table === 'deals' && code === 'value') put('value_manual', true);
      changes.push(`${label(code)}: ${none ? 'empty' : read(code, row[code])} → ${read(code, v)}`);
      if (code === 'gstin' && table !== 'deals') {
        const st = String(v).slice(0, 2);
        if (!row.state_code || how === 'replace') put('state_code', st);
        if (table === 'companies' && (!row.pan || how === 'replace')) put('pan', String(v).slice(2, 12));
      }
    }
    if (c && (entity === 'contact' || entity === 'company') && (data.details || data.detail_template_id)) {
      // A client that has a kind keeps it, unless the form replaces and asks for another that has room for every detail filled in.
      const asked = how === 'replace' ? (c.customs.details ?? []).find((x) => x.id === data.detail_template_id) : undefined;
      const own = asked && Object.keys((row.details ?? {}) as object).every((k) => asked.fields.some((f) => f.code === k)) ? null : (row.detail_template_id as string | null);
      const got = this.legal(c, entity, data, { detail_template_id: own, details: row.details });
      const t = (c.customs.details ?? []).find((x) => x.id === got.detail_template_id);
      const old = (row.details ?? {}) as Record<string, string>;
      const next = Object.fromEntries((t?.fields ?? []).map((f) => [f.code, how === 'merge' ? old[f.code] || got.details[f.code] : got.details[f.code] || old[f.code]]).filter(([, v]) => v)) as Record<string, string>;
      if (got.detail_template_id && got.detail_template_id !== row.detail_template_id) put('detail_template_id', got.detail_template_id);
      if (t && JSON.stringify(Object.entries(next).sort()) !== JSON.stringify(Object.entries(old).sort())) {
        put('details', JSON.stringify(next));
        for (const f of t.fields) if ((next[f.code] ?? '') !== (old[f.code] ?? '')) changes.push(`${f.label}: ${old[f.code] || 'empty'} → ${next[f.code] ?? 'empty'}`);
      }
    }
    if (data.custom) {
      const next = { ...row.custom } as Record<string, unknown>;
      let changed = false;
      for (const [c, v] of Object.entries(data.custom as Record<string, unknown>)) {
        if (how === 'merge' && !empty(next[c])) continue;
        if (JSON.stringify(next[c]) === JSON.stringify(v)) continue;
        next[c] = v;
        changed = true;
        changes.push(`${c}: ${empty(row.custom?.[c]) ? 'empty' : 'changed'}`);
      }
      if (changed) put('custom', JSON.stringify(next));
    }
    if (sets.length) await this.db.query(`UPDATE ${table} SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND tenant_id = $2`, vals, Q(tenantId));
    return changes;
  }

  // ---- The timeline: the whole submission, once, on the record it touched ----

  private text(c: Ctx, outcome: string, changes?: string[]) {
    return submissionText({ formName: c.form.name, outcome, answers: c.answers, hidden: c.hidden, consent: c.consent, at: new Date(), changes });
  }
  private async logOn(c: Ctx, type: SubmitResult['record_type'], id: string, outcome: string, changes?: string[]) {
    const body = this.text(c, outcome, changes);
    if (type === 'lead') await this.db.query(`INSERT INTO lead_activities (tenant_id, lead_id, activity_type, new_value, body) VALUES ($1, $2, 'enquiry', $3, $4)`, [c.tenantId, id, c.source, body], Q(c.tenantId));
    else if (type === 'deal') await this.db.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, body) VALUES ($1, $2, 'enquiry', $3, $4)`, [c.tenantId, id, c.source, body], Q(c.tenantId));
    else {
      const col = { contact: 'contact_id', company: 'company_id', quote: 'invoice_id', item: 'item_id' }[type];
      await this.db.query(`INSERT INTO crm_history (tenant_id, ${col}, kind, body) VALUES ($1, $2, 'note', $3)`, [c.tenantId, id, body], Q(c.tenantId));
    }
  }

  /** The record's owner while still in the company, else the company's owner. */
  private async answerable(tenantId: string, owner: string | null): Promise<string | undefined> {
    return (await this.db.query(
      `SELECT id FROM tenant_members() WHERE status = 'active' AND ($1::uuid IS NULL OR id = $1) ORDER BY ($1::uuid IS NOT NULL) DESC, (role = 'owner') DESC, id LIMIT 1`, [owner], Q(tenantId))).rows[0]?.id
      ?? (await this.db.query(`SELECT id FROM tenant_members() WHERE status = 'active' ORDER BY (role = 'owner') DESC, id LIMIT 1`, [], Q(tenantId))).rows[0]?.id;
  }

  /** An incoming enquiry item for the owner, as a repeat enquiry on an open deal or lead makes. */
  private async incoming(c: Ctx, type: 'deal' | 'lead', id: string, owner: string | null, who: string) {
    const resp = await this.answerable(c.tenantId, owner);
    if (!resp) return null;
    await this.db.query(
      `INSERT INTO crm_activities (tenant_id, ${type}_id, kind, incoming_kind, subject, description, responsible_id) VALUES ($1, $2, 'incoming', 'enquiry', $3, $4, $5)`,
      [c.tenantId, id, `New enquiry from ${who}`.slice(0, 200), `Web form “${c.form.name}”`, resp], Q(c.tenantId));
    await this.db.query(`UPDATE ${type}s SET updated_at = now() WHERE id = $1 AND tenant_id = $2`, [id, c.tenantId], Q(c.tenantId));
    return resp as string;
  }

  private who(p: Payload) {
    const n = p.lead.name ?? p.contact.name ?? [p.lead.first_name ?? p.contact.first_name, p.lead.last_name ?? p.contact.last_name].filter(Boolean).join(' ') ?? p.company.name;
    return String(n || p.company.name || 'a visitor').slice(0, 100);
  }

  /** An enquiry that goes onto a record already there: into its timeline, with an incoming item on a lead or deal, and its owner is told. */
  private async addEnquiry(c: Ctx, place: RepeatPlace, who: string): Promise<SubmitResult> {
    const { type, id } = place;
    const link = { deal: `/deals/${id}`, lead: `/leads?open=${id}`, contact: `/contacts?open=${id}`, company: `/contacts?company=${id}` }[type];
    const owner = type === 'deal' || type === 'lead' ? await this.incoming(c, type, id, place.owner_id, who) : await this.answerable(c.tenantId, place.owner_id);
    await this.logOn(c, type, id, type === 'deal' ? 'added to this open deal as an enquiry' : `added to this ${type} as an enquiry`);
    await this.notifyOwner(c, owner ?? place.owner_id, `${type}_enquiry`, `New enquiry from ${who} on your ${type}`, link);
    return { kind: `${type}_enquiry`, record_type: type, record_id: id, ...(place.contact_id ? { contact_id: place.contact_id } : {}), after: { action: '', message: null, redirect_url: null } };
  }

  // ---- Leads ----

  private async forLead(c: Ctx, p: Payload): Promise<SubmitResult> {
    const L = p.lead;
    const who = this.who(p);
    const done = (kind: string, id: string, extra: Partial<SubmitResult> = {}): SubmitResult => ({ kind, record_type: 'lead', record_id: id, after: { action: '', message: null, redirect_url: null }, ...extra });
    // Replace and merge work on the lead that has the same phone or email.
    if (c.dup === 'replace' || c.dup === 'merge') {
      const id = await this.findLead(c.tenantId, L.phones ?? [], L.emails ?? []);
      if (id) {
        const changes = await this.patch(c.tenantId, 'leads', id, 'lead', L, c.dup);
        await this.logOn(c, 'lead', id, c.dup === 'merge' ? 'merged into this lead (empty fields filled)' : 'replaced fields on this lead', changes);
        return done(c.dup === 'merge' ? 'lead_merged' : 'lead_replaced', id);
      }
    }
    let contactId: string | null = null;
    let companyId: string | null = null;
    // Repeat leads are off and the company chose one of the two other ways to treat a known client (CRM-30).
    if (!c.personal && c.dup === 'settings' && !c.repeatSales && c.scenario !== 'open') {
      const place = await repeatPlace(this.db, c.tenantId, matchKeys(L.phones ?? [], L.emails ?? []), c.scenario);
      if (place) return this.addEnquiry(c, place, who);
    } else if (c.dup === 'settings' || c.dup === 'open_deal' || c.personal) {
      const known = c.personal ? { id: c.personal.contactId, company_id: c.personal.companyId } : await this.findContact(c.tenantId, L.phones ?? [], L.emails ?? []);
      const repeat = c.dup === 'open_deal' ? false : c.dup === 'settings' ? c.repeatSales : true;
      if (known) {
        companyId = known.company_id;
        if (!repeat) {
          const d = await this.openDeal(c.tenantId, known.id, companyId);
          if (d) return this.addEnquiry(c, { type: 'deal', id: d.id, owner_id: d.owner_id, contact_id: known.id, company_id: null }, who);
          const l = await this.openLead(c.tenantId, known.id, companyId);
          if (l) return this.addEnquiry(c, { type: 'lead', id: l.id, owner_id: l.owner_id, contact_id: known.id, company_id: null }, who);
        } else contactId = known.id;
      }
    }
    const owner = await this.pickOwner(c.tenantId, c.form);
    const data: Record<string, any> = { ...L, source: c.source, ...(owner ? { owner_id: owner } : {}) };
    if (!data.name && !data.first_name) data.name = who;
    if (contactId) { data.contact_id = contactId; data.company_id = companyId ?? undefined; }
    for (const n of UTM_NAMES) if (c.hidden[n]) data[n] = c.hidden[n];
    this.hiddenIntoCustom(c, 'lead', data);
    const lead = await this.leads.createLead(c.tenantId, data);
    await this.db.query(`INSERT INTO lead_activities (tenant_id, lead_id, activity_type, new_value) VALUES ($1, $2, 'created', $3)`, [c.tenantId, lead.id, c.source], Q(c.tenantId));
    await this.logOn(c, 'lead', lead.id, contactId ? 'created this lead (known client)' : 'created this lead');
    if (owner) {
      await this.db.query(`INSERT INTO lead_activities (tenant_id, lead_id, activity_type, new_value, body) VALUES ($1, $2, 'owner_change', $3, $4)`, [c.tenantId, lead.id, owner, `By the queue of the form “${c.form.name}”`], Q(c.tenantId));
      await this.notifyOwner(c, owner, 'lead_assigned', `New lead for you: ${lead.name ?? who} (form “${c.form.name}”)`, `/leads?open=${lead.id}`);
    } else await this.rules.assignLead(c.tenantId, lead.id, 'Web form').catch(() => undefined);
    return done(contactId ? 'repeat_lead' : 'lead', lead.id, { owner_id: owner });
  }

  /** Campaign tags that match a text custom field of the record (by code) also go into that field. */
  private hiddenIntoCustom(c: Ctx, entity: FieldEntity, data: Record<string, any>) {
    for (const [n, v] of Object.entries(c.hidden)) {
      const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      const d = (c.customs[entity] ?? []).find((x) => (x.code === n || slug(x.label) === n) && x.type === 'text' && !x.visible_to);
      if (d) data.custom = { ...data.custom, [d.code]: v.slice(0, 500) };
    }
  }

  // ---- The client of a deal or a quote ----

  private async client(c: Ctx, p: Payload) {
    const C = { ...p.contact };
    if (C.name) { Object.assign(C, C.first_name ? {} : splitName(C.name)); delete C.name; }
    const K = p.company;
    const out = { contactId: null as string | null, companyId: null as string | null, known: false, knownCompany: false, touched: [] as { type: 'contact' | 'company'; id: string; changes: string[]; outcome: string }[] };
    const how = c.dup === 'merge' || c.dup === 'replace' ? c.dup : null;
    const hasPoints = !!(C.phones?.length || C.emails?.length);
    if (!C.first_name && (C.last_name || hasPoints) && K.name) C.first_name = K.name.slice(0, 100);
    const found = c.personal ? { id: c.personal.contactId, company_id: c.personal.companyId } : c.dup === 'allow' ? null : await this.findContact(c.tenantId, C.phones ?? [], C.emails ?? []);
    // A company is matched by its GSTIN, else it is the matched person's company.
    let companyId: string | null = null;
    if (c.dup !== 'allow' && K.gstin) {
      companyId = (await this.db.query(`SELECT id FROM companies WHERE tenant_id = $1 AND deleted_at IS NULL AND gstin = $2 ORDER BY updated_at DESC LIMIT 1`, [c.tenantId, K.gstin], Q(c.tenantId))).rows[0]?.id ?? null;
    }
    if (!companyId && found?.company_id) companyId = found.company_id;
    out.knownCompany = !!companyId;
    const hasCompanyData = Object.keys(K).length > 0;
    if (companyId) {
      if (how && hasCompanyData) out.touched.push({ type: 'company', id: companyId, changes: await this.patch(c.tenantId, 'companies', companyId, 'company', K, how, c), outcome: how === 'merge' ? 'merged into this company (empty fields filled)' : 'replaced fields on this company' });
    } else if (K.name) {
      const created = await this.companies.createCompany(c.tenantId, { ...K, ...this.legal(c, 'company', K) }, undefined);
      companyId = created.id;
      out.touched.push({ type: 'company', id: companyId!, changes: [], outcome: 'created this company' });
    }
    if (found) {
      out.known = true;
      out.contactId = found.id;
      if (how) {
        const data = { ...C, ...(companyId && !found.company_id ? { company_id: companyId } : {}) };
        out.touched.push({ type: 'contact', id: found.id, changes: await this.patch(c.tenantId, 'contacts', found.id, 'contact', data, how, c), outcome: how === 'merge' ? 'merged into this contact (empty fields filled)' : 'replaced fields on this contact' });
      }
    } else if (C.first_name) {
      const data: Record<string, any> = { ...C, ...this.legal(c, 'contact', C), source: c.source, company_id: companyId ?? undefined };
      this.hiddenIntoCustom(c, 'contact', data);
      const created = await this.contacts.createContact(c.tenantId, data, undefined);
      out.contactId = created.id;
      out.touched.push({ type: 'contact', id: created.id, changes: [], outcome: 'created this contact' });
    }
    out.companyId = companyId;
    return out;
  }

  private async logClient(c: Ctx, cl: Awaited<ReturnType<PublicFormsService['client']>>, skipType?: string) {
    for (const t of cl.touched) if (t.type !== skipType) await this.logOn(c, t.type, t.id, t.outcome, t.changes);
  }

  /** The person or the queue's next one, for a client made here; one the CRM knew keeps its owner. */
  private async giveClient(c: Ctx, cl: Awaited<ReturnType<PublicFormsService['client']>>, owner: string | null) {
    for (const [table, id, known] of [['contacts', cl.contactId, cl.known], ['companies', cl.companyId, cl.knownCompany]] as const) {
      if (owner && id && !known) await this.db.query(`UPDATE ${table} SET owner_id = $3 WHERE id = $1 AND tenant_id = $2`, [id, c.tenantId, owner], Q(c.tenantId));
    }
  }

  // ---- Only the client ----

  /** The contact, the company or both, and nothing else. Someone the CRM knows gets the answers on their timeline whatever the duplicate setting. */
  private async forClient(c: Ctx, p: Payload): Promise<SubmitResult> {
    const who = this.who(p);
    const cl = await this.client(c, p);
    const type = cl.contactId ? 'contact' : 'company';
    const id = cl.contactId ?? cl.companyId;
    if (!id) throw new BadRequestException('Please give your name so we know who to reply to.');
    const known = cl.contactId ? cl.known : cl.knownCompany;
    const picked = known ? null : await this.pickOwner(c.tenantId, c.form);
    await this.giveClient(c, cl, picked);
    await this.logClient(c, cl);
    if (!cl.touched.some((t) => t.type === type)) await this.logOn(c, type, id, `added to this ${type}`);
    if (c.personal?.deal) await this.logOn(c, 'deal', c.personal.deal.id, 'answered from the personal link of this deal');
    const owner = picked ?? (await this.db.query(`SELECT owner_id FROM ${type === 'contact' ? 'contacts' : 'companies'} WHERE id = $1 AND tenant_id = $2`, [id, c.tenantId], Q(c.tenantId))).rows[0]?.owner_id ?? null;
    await this.notifyOwner(c, owner, `${type}_enquiry`, known ? `${who} sent the form “${c.form.name}”` : `New ${type} for you: ${who} (form “${c.form.name}”)`, type === 'contact' ? `/contacts?open=${id}` : `/contacts?company=${id}`);
    const kind = known ? `${type}_${c.dup === 'merge' ? 'merged' : c.dup === 'replace' ? 'replaced' : 'enquiry'}` : type;
    return { kind, record_type: type, record_id: id, contact_id: cl.contactId, company_id: cl.companyId, owner_id: owner, after: { action: '', message: null, redirect_url: null } };
  }

  // ---- An item of one of the company's own record types ----

  /** Always a new item, linked to its client when the form asks for one. */
  private async forItem(c: Ctx, p: Payload): Promise<SubmitResult> {
    const who = this.who(p);
    const asked = c.personal || Object.keys(p.contact).length > 0 || Object.keys(p.company).length > 0;
    const cl = asked ? await this.client(c, p) : null;
    const type = (await this.db.query(`SELECT name, link_contacts, link_companies, link_deals FROM crm_record_types WHERE id = $1`, [c.form.record_type_id], Q(c.tenantId))).rows[0];
    if (!type) throw new GoneException('This form is closed');
    const owner = await this.pickOwner(c.tenantId, c.form);
    const links = [
      cl?.contactId && type.link_contacts ? { kind: 'contact', id: cl.contactId } : null,
      cl?.companyId && type.link_companies ? { kind: 'company', id: cl.companyId } : null,
      c.personal?.deal && type.link_deals ? { kind: 'deal', id: c.personal.deal.id } : null,
    ].filter(Boolean);
    const data: Record<string, any> = { title: p.item.title ?? `${c.form.name}: ${who}`.slice(0, 200), owner_id: owner, links, ...(p.item.custom ? { custom: p.item.custom } : {}), ...(p.item.amount !== undefined ? { amount_in_paise: p.item.amount } : {}) };
    this.hiddenIntoCustom(c, 'item', data);
    const item = await this.items.create({ tenantId: c.tenantId }, c.form.record_type_id, data);
    await this.logOn(c, 'item', item.id, 'created this item');
    if (c.personal?.deal) await this.logOn(c, 'deal', c.personal.deal.id, `answered from the personal link of this deal (made “${data.title}” in ${type.name})`);
    if (cl) {
      await this.giveClient(c, cl, owner);
      await this.logClient(c, cl);
    }
    await this.notifyOwner(c, owner, 'item_assigned', `New item for you in ${type.name}: ${data.title} (form “${c.form.name}”)`, `/records/item/${item.id}`);
    return { kind: 'item', record_type: 'item', record_id: item.id, contact_id: cl?.contactId ?? null, company_id: cl?.companyId ?? null, owner_id: owner, after: { action: '', message: null, redirect_url: null } };
  }

  // ---- Deals ----

  /** The answers go onto a deal already there: its fields by the form's duplicate setting (only empty ones unless it says replace), and the whole submission on its timeline. */
  private async ontoDeal(c: Ctx, p: Payload, deal: { id: string; owner_id: string | null }, client?: Awaited<ReturnType<PublicFormsService['client']>>): Promise<SubmitResult> {
    const cl = client ?? (await this.client(c, p));
    const who = this.who(p);
    const changes = await this.patch(c.tenantId, 'deals', deal.id, 'deal', p.deal, c.dup === 'replace' ? 'replace' : 'merge');
    const owner = await this.incoming(c, 'deal', deal.id, deal.owner_id, who);
    await this.logOn(c, 'deal', deal.id, c.personal ? 'answered from a personal link, saved on this deal' : 'added to this active deal', changes);
    await this.notifyOwner(c, owner ?? deal.owner_id, 'deal_enquiry', `New answer from ${who} on your deal (form “${c.form.name}”)`, `/deals/${deal.id}`);
    await this.logClient(c, cl);
    return { kind: 'deal_enquiry', record_type: 'deal', record_id: deal.id, contact_id: cl.contactId, company_id: cl.companyId, after: { action: '', message: null, redirect_url: null } };
  }

  private async forDeal(c: Ctx, p: Payload): Promise<SubmitResult> {
    const who = this.who(p);
    const cl = await this.client(c, p);
    if (!cl.contactId && !cl.companyId) throw new BadRequestException('Please give your name so we know who to reply to.');
    // "Use an active deal, don't create a new one": a choice next to replace and merge. The deal made last takes the answers.
    if (c.form.use_active_deal && (c.dup === 'replace' || c.dup === 'merge') && (cl.known || cl.knownCompany)) {
      const d = await this.openDeal(c.tenantId, cl.known ? cl.contactId : null, cl.knownCompany ? cl.companyId : null, true);
      if (d) return this.ontoDeal(c, p, d, cl);
    }
    const repeat = c.dup === 'open_deal' ? false : c.repeatSales;
    if (cl.known && !repeat && (c.dup === 'settings' || c.dup === 'open_deal')) {
      const d = await this.openDeal(c.tenantId, cl.contactId, cl.companyId);
      if (d) {
        const owner = await this.incoming(c, 'deal', d.id, d.owner_id, who);
        await this.logOn(c, 'deal', d.id, 'added to this open deal as an enquiry');
        await this.notifyOwner(c, owner ?? d.owner_id, 'deal_enquiry', `New enquiry from ${who} on your deal`, `/deals/${d.id}`);
        await this.logClient(c, cl);
        return { kind: 'deal_enquiry', record_type: 'deal', record_id: d.id, contact_id: cl.contactId, company_id: cl.companyId, after: { action: '', message: null, redirect_url: null } };
      }
    }
    const pipe = (await this.db.query(
      `SELECT p.id AS pipeline_id, s.id AS stage_id FROM pipelines p JOIN pipeline_stages s ON s.pipeline_id = p.id WHERE p.tenant_id = $1 ORDER BY (p.id = $2) DESC NULLS LAST, p.is_default DESC, p.created_at, s.position LIMIT 1`, [c.tenantId, c.form.pipeline_id ?? null], Q(c.tenantId))).rows[0];
    if (!pipe) throw new BadRequestException('This form cannot take enquiries yet. Please contact the company another way.');
    const owner = await this.pickOwner(c.tenantId, c.form);
    const D = p.deal;
    const data: Record<string, any> = {
      ...D, name: D.name ?? `Enquiry from ${who}`.slice(0, 200), pipeline_id: pipe.pipeline_id, stage_id: pipe.stage_id,
      contact_id: cl.contactId ?? undefined, company_id: cl.companyId ?? undefined, source: c.source, ...(owner ? { owner_id: owner } : {}),
    };
    this.hiddenIntoCustom(c, 'deal', data);
    const deal = await this.deals.createDeal({ tenantId: c.tenantId } as any, data);
    const kind = cl.known ? 'repeat_deal' : 'deal';
    await this.logOn(c, 'deal', deal.id, 'created this deal' + (cl.known ? ' (known client)' : ''));
    await this.logClient(c, cl);
    if (owner) await this.notifyOwner(c, owner, 'deal_assigned', `New deal for you: ${deal.name} (form “${c.form.name}”)`, `/deals/${deal.id}`);
    else await this.rules.assignDeal(c.tenantId, deal.id, 'Web form').catch(() => undefined);
    return { kind, record_type: 'deal', record_id: deal.id, contact_id: cl.contactId, company_id: cl.companyId, owner_id: owner, after: { action: '', message: null, redirect_url: null } };
  }

  // ---- Quotes ----

  private async forQuote(c: Ctx, p: Payload): Promise<SubmitResult> {
    const cl = await this.client(c, p);
    if (!cl.contactId && !cl.companyId) throw new BadRequestException('Please give your name or your company name so we can prepare the quote.');
    const owner = await this.pickOwner(c.tenantId, c.form);
    const open = c.personal?.deal ?? (c.dup === 'open_deal' ? await this.openDeal(c.tenantId, cl.contactId, cl.companyId) : null);
    const Qd = p.quote;
    const data: Record<string, any> = { ...Qd, invoice_type: 'quote', contact_id: cl.contactId ?? undefined, company_id: cl.companyId ?? undefined, deal_id: open?.id, from_deal: false, ...(owner ? { owner_id: owner } : {}) };
    // The form's own seller (CRM-11). One that is gone or switched off since gives way to the default: the client's request is not lost.
    const seller = sellerOfSetting(c.form.seller);
    if (seller === null || (seller && (await this.db.query(`SELECT 1 FROM own_companies WHERE id = $1 AND is_active`, [seller], Q(c.tenantId))).rows[0])) data.own_company_id = seller;
    this.hiddenIntoCustom(c, 'quote', data);
    const inv = await this.invoices.createInvoice(c.tenantId, data as any);
    await this.logOn(c, 'quote', inv.id, open ? 'created this quote on the client’s open deal' : 'created this quote');
    await this.logClient(c, cl);
    if (owner) await this.notifyOwner(c, owner, 'quote_assigned', `New quote request for you: ${inv.invoice_number ?? 'a quote'} (form “${c.form.name}”)`, '/invoices');
    return { kind: 'quote', record_type: 'quote', record_id: inv.id, contact_id: cl.contactId, company_id: cl.companyId, owner_id: owner, after: { action: '', message: null, redirect_url: null } };
  }
}

type Ctx = {
  tenantId: string; form: Form; dup: string; repeatSales: boolean; scenario: RepeatScenario; source: string; crmMode: string;
  customs: Awaited<ReturnType<WebFormsService['customs']>>; hidden: Record<string, string>; consent: ConsentRecord | null; answers: Answer[]; personal: Personal | null;
};
