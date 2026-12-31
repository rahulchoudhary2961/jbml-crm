import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { readTemplates } from '../crm-lists/detail-templates.service.js';
import { DatabaseService } from '../database/database.service.js';
import { requireRight } from '../common/access.js';
import { CAPTCHA_VERIFIER, type CaptchaVerifier } from './recaptcha.js';
import { FORM_TEMPLATES } from './form-templates.js';
import {
  ACCENTS, AFTER_ACTIONS, ANALYTICS_ID, CATALOG, DUPLICATE_MODES, ENTITIES_OF, SIDES, TARGETS, cleanFormFields, cleanRedirect, detailAsk, type Customs, publicCustom,
  type CustomDef, type FieldEntity, type FormField, type Target,
} from './form-fields.js';
import { consentHash } from './submission-log.js';

type Ctx = { tenantId: string; userId: string };
/** Most forms one company can have (the "limit reached" state). */
export const MAX_FORMS = 25;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The settings of migration 204; a copy of a form takes them all. */
const MORE = 'record_type_id, pipeline_id, seller, use_active_deal, title, fail_message, redirect_delay, analytics_id, field_style, shadow, border_sides, page_color';
const COLUMNS = `id, key, name, target, legacy, thank_you, is_active, submissions, duplicate_mode, fields, consent_required, consent_text, consent_version,
  hidden_names, queue, after_action, redirect_url, recaptcha_site_key, language, show_powered_by, theme, accent, intro, button_text, ${MORE}, created_at, updated_at`;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The list's two numbers: the share of viewers who sent the form in 14 days, and how those 14 days compare with the 14 before. */
export function formStats(f: { views_14: number; sent_14: number; sent_before: number; created_at: Date | string }) {
  const old = Date.now() - new Date(f.created_at).getTime() >= 28 * 86_400_000;
  return {
    conversion: f.views_14 ? Math.min(100, Math.round((f.sent_14 / f.views_14) * 100)) : null,
    trend: !old || f.sent_14 + f.sent_before === 0 ? 'collecting' : f.sent_14 > f.sent_before ? 'up' : f.sent_14 < f.sent_before ? 'down' : 'same',
  };
}
export const UTM_NAMES = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
/** The name in the address that holds a personal link's secret (personal-links.service.ts). It is never kept as a tag. */
export const PERSONAL_PARAM = 'personal';

/** The default fields of a new form, by what it creates. */
function starterFields(target: Target): FormField[] {
  const f = (key: string, label: string, required = false, hint = ''): FormField => ({ key, label, required, multiple: false, default: '', hint, show: null });
  const person = target === 'lead' ? 'lead' : 'contact';
  return [
    f(`${person}.name`, 'Your name', true),
    f(`${person}.phones`, 'Mobile number', false, '98765 43210'),
    f(`${person}.emails`, 'Email'),
    ...(target === 'lead' ? [f('lead.notes', 'How can we help?')] : target === 'deal' ? [f('deal.description', 'How can we help?')] : target === 'quote' ? [f('quote.notes', 'What do you need quoted?')] : []),
  ];
}

/** Managing web forms (Settings → Web forms): needs the "change other CRM settings" right, as the other CRM settings do. */
@Injectable()
export class WebFormsService {
  constructor(private db: DatabaseService, @Inject(CAPTCHA_VERIFIER) private captcha: CaptchaVerifier) {}

  private right(ctx: Ctx) {
    return requireRight(this.db, ctx, 'crm_settings', 'manage web forms');
  }

  private async mode(tenantId: string): Promise<'classic' | 'simple'> {
    return (await this.db.query(`SELECT crm_mode FROM crm_settings`, [], { tenantId })).rows[0]?.crm_mode ?? 'classic';
  }

  /** The company's custom fields, by kind of record; those of one of its own record types stand under "item" when its id is given. */
  async customs(tenantId: string, recordTypeId?: string | null): Promise<Customs> {
    const r = await this.db.query(`SELECT entity, code, label, type, options, visible_to, required_stages FROM custom_fields ORDER BY position, created_at`, [], { tenantId });
    const out: Customs = { details: await readTemplates({ query: (sql, p) => this.db.query(sql, p as any[], { tenantId }) }) };
    for (const row of r.rows) (out[(recordTypeId && row.entity === `type:${recordTypeId}` ? 'item' : row.entity) as FieldEntity] ??= []).push({ code: row.code, label: row.label, type: row.type, options: row.options ?? [], visible_to: row.visible_to, required: (row.required_stages ?? []).includes('*') });
    return out;
  }

  /** What the builder needs: the mode, the fields each kind of form can ask, the people for the queue, and whether reCAPTCHA is set up. */
  async meta(ctx: Ctx) {
    await this.right(ctx);
    const [mode, customs, people, types, pipelines] = await Promise.all([
      this.mode(ctx.tenantId),
      this.customs(ctx.tenantId),
      this.db.query(
        `SELECT m.id, COALESCE(m.full_name, m.email) AS name, m.status, a.away_until::text AS away_until
           FROM tenant_members() m LEFT JOIN member_away a ON a.user_id = m.id AND a.tenant_id = $1 WHERE m.status = 'active' ORDER BY COALESCE(m.full_name, m.email)`,
        [ctx.tenantId], ctx),
      this.db.query(`SELECT id, name, link_contacts, link_companies FROM crm_record_types ORDER BY position, name`, [], ctx),
      this.db.query(`SELECT id, name FROM pipelines ORDER BY is_default DESC, created_at`, [], ctx),
    ]);
    const ask = (e: string, list: CustomDef[] = []) => list.filter(publicCustom).map((d) => ({ key: `${e}.custom.${d.code}`, label: d.label, type: d.type, options: d.options, custom: true }));
    const must = (e: string, list: CustomDef[] = []) => list.filter((d) => d.required).map((d) => ({ key: `${e}.custom.${d.code}`, label: d.label, can_ask: publicCustom(d) }));
    const catalog = Object.fromEntries(
      (Object.keys(CATALOG) as FieldEntity[]).map((e) => [
        e,
        [
          ...Object.entries(CATALOG[e]).map(([code, s]) => ({ key: `${e}.${code}`, label: s.label, type: s.type, options: [] as { code: string; label: string }[], custom: false })),
          ...detailAsk(e, customs.details).map((d) => ({ key: `${e}.detail.${d.code}`, label: d.label, type: d.type, options: d.options, custom: false })),
          ...ask(e, customs[e]),
        ],
      ])
    );
    // Custom fields staff must fill on every save (ADM-13). A form without one still works, but its records lack the value, so the
    // builder names them. can_ask: whether a visitor may be asked at all.
    const required_custom = Object.fromEntries(
      (Object.keys(CATALOG) as FieldEntity[]).map((e) => [e, must(e, customs[e])])
    );
    const targets = TARGETS.filter((t) => !(t === 'lead' && mode === 'simple') && !(t === 'item' && !types.rows.length));
    return {
      crm_mode: mode,
      targets,
      templates: FORM_TEMPLATES.filter((t) => t.targets.some((x) => targets.includes(x))).map((t) => ({ id: t.id, name: t.name, about: t.about, target: t.targets.find((x) => targets.includes(x)) })),
      pipelines: pipelines.rows,
      // Each of the company's own record types has fields of its own (CRM-47).
      record_types: types.rows.map((t) => {
        const defs = (customs as unknown as Record<string, CustomDef[] | undefined>)[`type:${t.id}`];
        return { ...t, fields: ask('item', defs), required_custom: must('item', defs) };
      }),
      entities_of: ENTITIES_OF,
      catalog,
      required_custom,
      people: people.rows,
      accents: ACCENTS,
      recaptcha_configured: this.captcha.configured(),
      max_forms: MAX_FORMS,
    };
  }

  async list(ctx: Ctx) {
    await this.right(ctx);
    const r = await this.db.query(`SELECT ${COLUMNS}, active_changed_at,
        (SELECT COALESCE(full_name, email) FROM tenant_members() m WHERE m.id = lead_forms.active_changed_by) AS active_changed_by_name, s.*
      FROM lead_forms LEFT JOIN LATERAL (
        SELECT COALESCE(sum(views) FILTER (WHERE age < 14), 0)::int AS views_14, COALESCE(sum(submissions) FILTER (WHERE age < 14), 0)::int AS sent_14,
               COALESCE(sum(submissions) FILTER (WHERE age >= 14), 0)::int AS sent_before
          FROM (SELECT views, submissions, (now() AT TIME ZONE 'Asia/Kolkata')::date - day AS age FROM form_days WHERE form_id = lead_forms.id) d WHERE age < 28
      ) s ON true ORDER BY created_at DESC`, [], ctx);
    return { forms: r.rows.map((f) => ({ ...f, ...formStats(f) })), max_forms: MAX_FORMS, recaptcha_configured: this.captcha.configured() };
  }

  async get(ctx: Ctx, id: string) {
    await this.right(ctx);
    if (!UUID.test(id)) throw new NotFoundException('Form not found');
    const r = await this.db.query(`SELECT ${COLUMNS} FROM lead_forms WHERE id = $1`, [id], ctx);
    if (!r.rows[0]) throw new NotFoundException('Form not found');
    return r.rows[0];
  }

  private async assertRoom(ctx: Ctx) {
    const n = (await this.db.query(`SELECT count(*)::int AS n FROM lead_forms`, [], ctx)).rows[0].n as number;
    if (n >= MAX_FORMS) throw Object.assign(new BadRequestException(`You have ${MAX_FORMS} forms, the most a company can have. Delete one you no longer use.`), { limit: true });
  }

  /** One of the company's own record types, for a form that makes its items. */
  private async recordType(ctx: Ctx, id: unknown) {
    const t = typeof id === 'string' && UUID.test(id) ? (await this.db.query(`SELECT id, name, link_contacts, link_companies FROM crm_record_types WHERE id = $1`, [id], ctx)).rows[0] : null;
    if (!t) throw new BadRequestException('Choose the record type this form makes items of');
    return t as { id: string; name: string; link_contacts: boolean; link_companies: boolean };
  }

  async create(ctx: Ctx, body: { name?: unknown; target?: unknown; record_type_id?: unknown; template?: unknown }) {
    await this.right(ctx);
    const name = text(body?.name, 120);
    if (!name) throw new BadRequestException('Give the form a name, e.g. "Website enquiry"');
    await this.assertRoom(ctx);
    const mode = await this.mode(ctx.tenantId);
    let target = (TARGETS as readonly string[]).includes(body?.target as string) ? (body.target as Target) : mode === 'simple' ? 'deal' : 'lead';
    if (target === 'lead' && mode === 'simple') target = 'deal';
    let fields = starterFields(target);
    let s: (typeof FORM_TEMPLATES)[number]['settings'] = {};
    if (body?.template !== undefined && body.template !== null && body.template !== '') {
      const t = FORM_TEMPLATES.find((x) => x.id === body.template);
      if (!t) throw new BadRequestException('Choose one of the ready-made forms');
      target = t.targets.find((x) => !(x === 'lead' && mode === 'simple')) ?? 'deal';
      fields = t.fields(target);
      s = t.settings;
    }
    let typeId: string | null = null;
    if (target === 'item') {
      const type = await this.recordType(ctx, body?.record_type_id);
      typeId = type.id;
      fields = [{ ...fields[0], key: 'item.title', label: 'What is it about?' }, ...(type.link_contacts ? fields : [])];
    }
    const r = await this.db.query(
      `INSERT INTO lead_forms (tenant_id, key, name, target, fields, legacy, created_by, consent_text, record_type_id, title, intro, button_text, thank_you, after_action, duplicate_mode)
       VALUES ($1, $2, $3, $4, $5, false, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING ${COLUMNS}`,
      [ctx.tenantId, randomBytes(12).toString('base64url'), name, target, JSON.stringify(cleanFormFields(fields, target, {})), ctx.userId,
       'I agree that my details may be stored and used to contact me about my enquiry. I can ask for them to be removed at any time.',
       typeId, s.title ?? null, s.intro ?? null, s.button_text ?? null, s.thank_you ?? null, s.after_action ?? 'message', s.duplicate_mode ?? 'settings'],
      ctx
    );
    return r.rows[0];
  }

  async duplicate(ctx: Ctx, id: string) {
    const f = await this.get(ctx, id);
    await this.assertRoom(ctx);
    const r = await this.db.query(
      `INSERT INTO lead_forms (tenant_id, key, name, target, fields, legacy, created_by, thank_you, duplicate_mode, consent_required, consent_text, consent_version, hidden_names,
                               queue, after_action, redirect_url, recaptcha_site_key, language, show_powered_by, theme, accent, intro, button_text, ${MORE}, is_active)
       SELECT tenant_id, $2, left($3 || ' (copy)', 120), target, fields, false, $4, thank_you, duplicate_mode, consent_required, consent_text, consent_version, hidden_names,
              queue, after_action, redirect_url, recaptcha_site_key, language, show_powered_by, theme, accent, intro, button_text, ${MORE}, false
         FROM lead_forms WHERE id = $1 RETURNING ${COLUMNS}`,
      [f.id, randomBytes(12).toString('base64url'), f.name, ctx.userId],
      ctx
    );
    return r.rows[0];
  }

  /** Viewers and counts start again. What people sent, and the records it made, stay (CRM-01). */
  async resetCounters(ctx: Ctx, id: string) {
    await this.get(ctx, id);
    await this.db.transaction(async (client) => {
      await client.query(`DELETE FROM form_days WHERE form_id = $1`, [id]);
      await client.query(`UPDATE lead_forms SET submissions = 0 WHERE id = $1`, [id]);
    }, ctx);
    return { reset: true };
  }

  /** Open, close or delete several forms at once. */
  async bulk(ctx: Ctx, body: { ids?: unknown; action?: unknown }) {
    await this.right(ctx);
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)))] : [];
    if (!ids.length || ids.length > MAX_FORMS) throw new BadRequestException('Choose the forms');
    const action = body?.action;
    if (action !== 'open' && action !== 'close' && action !== 'delete') throw new BadRequestException('action must be open, close or delete');
    const r = action === 'delete'
      ? await this.db.query(`DELETE FROM lead_forms WHERE id = ANY($1::uuid[]) RETURNING id`, [ids], ctx)
      : await this.db.query(`UPDATE lead_forms SET is_active = $2, active_changed_at = now(), active_changed_by = $3, updated_at = now() WHERE id = ANY($1::uuid[]) AND is_active <> $2 RETURNING id`, [ids, action === 'open', ctx.userId], ctx);
    return { changed: r.rows.length };
  }

  async remove(ctx: Ctx, id: string) {
    await this.right(ctx);
    if (!UUID.test(id)) throw new NotFoundException('Form not found');
    const r = await this.db.query(`DELETE FROM lead_forms WHERE id = $1 RETURNING id`, [id], ctx);
    if (!r.rows[0]) throw new NotFoundException('Form not found');
    return { deleted: true };
  }

  async update(ctx: Ctx, id: string, body: Record<string, any>) {
    const form = await this.get(ctx, id);
    const mode = await this.mode(ctx.tenantId);
    const set: Record<string, unknown> = {};
    const target: Target = body.target !== undefined ? body.target : form.target;
    if (body.target !== undefined) {
      if (!(TARGETS as readonly string[]).includes(body.target)) throw new BadRequestException('A form creates a lead, a deal, a quote, only the client, or an item of one of your record types');
      if (body.target === 'lead' && mode === 'simple') throw new BadRequestException('Leads are turned off for this company. Let the form create a deal with its contact.');
      set.target = body.target;
    }
    if (body.name !== undefined) {
      const name = text(body.name, 120);
      if (!name) throw new BadRequestException('Give the form a name');
      set.name = name;
    }
    let typeId: string | null = form.record_type_id;
    if (body.record_type_id !== undefined || (body.target !== undefined && target !== form.target)) {
      typeId = target === 'item' ? (await this.recordType(ctx, body.record_type_id ?? form.record_type_id)).id : null;
      set.record_type_id = typeId;
    }
    // Saving fields, the target or the record type moves a form out of the old four-field behaviour, for good.
    if (body.fields !== undefined || body.target !== undefined || (target === 'item' && set.record_type_id !== undefined)) {
      const fields = cleanFormFields(body.fields ?? form.fields, target, await this.customs(ctx.tenantId, typeId));
      if (target === 'item') {
        const type = await this.recordType(ctx, typeId);
        for (const [e, open, word] of [['contact', type.link_contacts, 'contacts'], ['company', type.link_companies, 'companies']] as const) {
          if (!open && fields.some((x) => x.key.startsWith(`${e}.`))) throw new BadRequestException(`${type.name} cannot be linked to ${word}. Take the ${e} fields off the form, or allow the link in the record type’s settings.`);
        }
      }
      set.fields = JSON.stringify(fields);
      set.legacy = false;
    }
    if (body.pipeline_id !== undefined) {
      const p = body.pipeline_id || null;
      if (p && !(UUID.test(p) && (await this.db.query(`SELECT 1 FROM pipelines WHERE id = $1`, [p], ctx)).rows.length)) throw new BadRequestException('Choose one of your pipelines');
      set.pipeline_id = p;
    }
    if (body.seller !== undefined) {
      const s = body.seller || null;
      if (s !== form.seller && s && s !== 'main' && !(typeof s === 'string' && UUID.test(s) && (await this.db.query(`SELECT 1 FROM own_companies WHERE id = $1 AND is_active`, [s], ctx)).rows.length)) throw new BadRequestException('Choose one of your companies');
      set.seller = s && s !== 'main' ? s.toLowerCase() : s;
    }
    if (body.duplicate_mode !== undefined) {
      if (!(DUPLICATE_MODES as readonly string[]).includes(body.duplicate_mode)) throw new BadRequestException('Choose how to treat duplicates');
      set.duplicate_mode = body.duplicate_mode;
      set.legacy = false;
    }
    for (const k of ['is_active', 'show_powered_by', 'consent_required', 'use_active_deal', 'shadow'] as const) {
      if (body[k] !== undefined) {
        if (typeof body[k] !== 'boolean') throw new BadRequestException('Yes or no answers must be true or false');
        set[k] = body[k];
      }
    }
    if (body.thank_you !== undefined) set.thank_you = text(body.thank_you, 1000) || null;
    if (body.fail_message !== undefined) set.fail_message = text(body.fail_message, 1000) || null;
    if (body.title !== undefined) set.title = text(body.title, 200).replace(/\s+/g, ' ') || null;
    if (body.redirect_delay !== undefined) {
      if (!Number.isInteger(body.redirect_delay) || body.redirect_delay < 0 || body.redirect_delay > 60) throw new BadRequestException('The pause is a whole number of seconds, up to 60');
      set.redirect_delay = body.redirect_delay;
    }
    if (body.analytics_id !== undefined) {
      const a = text(body.analytics_id, 60).toUpperCase();
      if (a && !ANALYTICS_ID.test(a)) throw new BadRequestException('Enter a Google Analytics measurement ID, like G-ABC1234567. Scripts and other codes are not accepted.');
      set.analytics_id = a || null;
    }
    if (body.intro !== undefined) set.intro = text(body.intro, 1000) || null;
    if (body.button_text !== undefined) set.button_text = text(body.button_text, 40) || null;
    if (body.consent_text !== undefined) {
      const t = text(body.consent_text, 2000);
      set.consent_text = t || null;
      if (t !== (form.consent_text ?? '')) set.consent_version = form.consent_version + 1;
    }
    const requires = (set.consent_required ?? form.consent_required) as boolean;
    const consentText = (set.consent_text !== undefined ? set.consent_text : form.consent_text) as string | null;
    if (requires && !consentText) throw new BadRequestException('Write the consent text people agree to');
    if (body.hidden_names !== undefined) {
      const names = [...new Set((Array.isArray(body.hidden_names) ? body.hidden_names : []).map((n: unknown) => text(n, 40).toLowerCase()).filter(Boolean))] as string[];
      if (names.length > 20) throw new BadRequestException('At most 20 extra page tags');
      for (const n of names) if (!/^[a-z][a-z0-9_]{0,39}$/.test(n)) throw new BadRequestException(`“${n}” is not a valid tag name. Use letters, digits and underscores.`);
      set.hidden_names = names.filter((n) => !UTM_NAMES.includes(n) && n !== PERSONAL_PARAM);
    }
    if (body.queue !== undefined) {
      const q = [...new Set(Array.isArray(body.queue) ? body.queue : [])] as string[];
      if (q.length > 30 || q.some((u) => !UUID.test(u))) throw new BadRequestException('Pick people from your team');
      const ok = (await this.db.query(`SELECT id FROM tenant_members() WHERE status = 'active' AND id = ANY($1::uuid[])`, [q], ctx)).rows.length;
      if (ok !== q.length) throw new BadRequestException('Everyone in the queue must be an active member of this company');
      set.queue = q;
    }
    if (body.after_action !== undefined) {
      if (!(AFTER_ACTIONS as readonly string[]).includes(body.after_action)) throw new BadRequestException('After sending, show a message, go to a page, or reset the form');
      set.after_action = body.after_action;
    }
    if (body.redirect_url !== undefined) set.redirect_url = cleanRedirect(body.redirect_url);
    if ((set.after_action ?? form.after_action) === 'redirect' && !(set.redirect_url !== undefined ? set.redirect_url : form.redirect_url)) throw new BadRequestException('Enter the page people go to after sending');
    if (body.recaptcha_site_key !== undefined) set.recaptcha_site_key = text(body.recaptcha_site_key, 200) || null;
    if (body.language !== undefined) {
      if (!['en', 'hi'].includes(body.language)) throw new BadRequestException('Choose English or Hindi');
      set.language = body.language;
    }
    if (body.theme !== undefined) {
      if (!['light', 'dark'].includes(body.theme)) throw new BadRequestException('Choose a light or dark look');
      set.theme = body.theme;
    }
    if (body.accent !== undefined) {
      if (!(ACCENTS as readonly string[]).includes(body.accent) && !/^#[0-9A-Fa-f]{6}$/.test(body.accent)) throw new BadRequestException('Choose a colour from the list, or a code like #1A56DB');
      set.accent = body.accent;
    }
    if (body.field_style !== undefined) {
      if (!['standard', 'modern'].includes(body.field_style)) throw new BadRequestException('Choose the standard or the modern field style');
      set.field_style = body.field_style;
    }
    if (body.border_sides !== undefined) {
      if (!Array.isArray(body.border_sides) || body.border_sides.some((s: unknown) => !(SIDES as readonly unknown[]).includes(s))) throw new BadRequestException('Borders go on the top, right, bottom or left');
      set.border_sides = SIDES.filter((s) => body.border_sides.includes(s));
    }
    if (body.page_color !== undefined) {
      if (body.page_color && !/^#[0-9A-Fa-f]{6}$/.test(body.page_color)) throw new BadRequestException('Enter the page colour as a code like #F5F5F5');
      set.page_color = body.page_color || null;
    }
    if (set.is_active !== undefined && set.is_active !== form.is_active) {
      set.active_changed_at = new Date().toISOString();
      set.active_changed_by = ctx.userId;
    }
    const keys = Object.keys(set);
    if (keys.length === 0) throw new BadRequestException('Nothing to change');
    const r = await this.db.query(
      `UPDATE lead_forms SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, ...keys.map((k) => set[k])], ctx);
    return r.rows[0];
  }

  /** "Away until" for a person: the form queue skips them through that date (IST). Empty clears it. */
  async setAway(ctx: Ctx, userId: string, until: unknown) {
    await this.right(ctx);
    if (!UUID.test(userId)) throw new BadRequestException('Pick a person from your team');
    if (!(await this.db.query(`SELECT 1 FROM tenant_members() WHERE id = $1`, [userId], ctx)).rows.length) throw new NotFoundException('Person not found');
    if (until === null || until === undefined || until === '') {
      await this.db.query(`DELETE FROM member_away WHERE user_id = $1`, [userId], ctx);
      return { user_id: userId, away_until: null };
    }
    if (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(until) || new Date(until).toISOString().slice(0, 10) !== until) throw new BadRequestException('Enter a date like 2026-12-31');
    await this.db.query(
      `INSERT INTO member_away (tenant_id, user_id, away_until) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET away_until = $3`,
      [ctx.tenantId, userId, until], ctx);
    return { user_id: userId, away_until: until };
  }

  /** The latest submissions of a form, for the builder. */
  async submissions(ctx: Ctx, id: string) {
    await this.right(ctx);
    if (!UUID.test(id)) throw new NotFoundException('Form not found');
    const r = await this.db.query(
      `SELECT id, record_type, record_id, outcome, created_at FROM form_submissions WHERE form_id = $1 ORDER BY created_at DESC LIMIT 20`, [id], ctx);
    return { submissions: r.rows };
  }
}
export { consentHash };
