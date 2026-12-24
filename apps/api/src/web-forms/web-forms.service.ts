import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { DatabaseService } from '../database/database.service.js';
import { requireRight } from '../common/access.js';
import { CAPTCHA_VERIFIER, type CaptchaVerifier } from './recaptcha.js';
import {
  ACCENTS, AFTER_ACTIONS, CATALOG, DUPLICATE_MODES, ENTITIES_OF, TARGETS, cleanFormFields, cleanRedirect, publicCustom,
  type CustomDef, type FieldEntity, type FormField, type Target,
} from './form-fields.js';
import { consentHash } from './submission-log.js';

type Ctx = { tenantId: string; userId: string };
/** Most forms one company can have (the "limit reached" state). */
export const MAX_FORMS = 25;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = `id, key, name, target, legacy, thank_you, is_active, submissions, duplicate_mode, fields, consent_required, consent_text, consent_version,
  hidden_names, queue, after_action, redirect_url, recaptcha_site_key, language, show_powered_by, theme, accent, intro, button_text, created_at, updated_at`;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const UTM_NAMES = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];

/** The default fields of a new form, by what it creates. */
function starterFields(target: Target): FormField[] {
  const f = (key: string, label: string, required = false, hint = ''): FormField => ({ key, label, required, multiple: false, default: '', hint, show: null });
  const person = target === 'lead' ? 'lead' : 'contact';
  return [
    f(`${person}.name`, 'Your name', true),
    f(`${person}.phones`, 'Mobile number', false, '98765 43210'),
    f(`${person}.emails`, 'Email'),
    target === 'lead' ? f('lead.notes', 'How can we help?') : target === 'deal' ? f('deal.description', 'How can we help?') : f('quote.notes', 'What do you need quoted?'),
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

  /** The company's custom fields a visitor may be asked, by kind of record. Staff-only fields are not included. */
  async customs(tenantId: string): Promise<Partial<Record<FieldEntity, CustomDef[]>>> {
    const r = await this.db.query(`SELECT entity, code, label, type, options, visible_to, required_stages FROM custom_fields ORDER BY position, created_at`, [], { tenantId });
    const out: Partial<Record<FieldEntity, CustomDef[]>> = {};
    for (const row of r.rows) (out[row.entity as FieldEntity] ??= []).push({ code: row.code, label: row.label, type: row.type, options: row.options ?? [], visible_to: row.visible_to, required: (row.required_stages ?? []).includes('*') });
    return out;
  }

  /** What the builder needs: the mode, the fields each kind of form can ask, the people for the queue, and whether reCAPTCHA is set up. */
  async meta(ctx: Ctx) {
    await this.right(ctx);
    const [mode, customs, people] = await Promise.all([
      this.mode(ctx.tenantId),
      this.customs(ctx.tenantId),
      this.db.query(
        `SELECT m.id, COALESCE(m.full_name, m.email) AS name, m.status, a.away_until::text AS away_until
           FROM tenant_members() m LEFT JOIN member_away a ON a.user_id = m.id AND a.tenant_id = $1 WHERE m.status = 'active' ORDER BY COALESCE(m.full_name, m.email)`,
        [ctx.tenantId], ctx),
    ]);
    const catalog = Object.fromEntries(
      (Object.keys(CATALOG) as FieldEntity[]).map((e) => [
        e,
        [
          ...Object.entries(CATALOG[e]).map(([code, s]) => ({ key: `${e}.${code}`, label: s.label, type: s.type, options: [] as { code: string; label: string }[], custom: false })),
          ...(customs[e] ?? []).filter(publicCustom).map((d) => ({ key: `${e}.custom.${d.code}`, label: d.label, type: d.type, options: d.options, custom: true })),
        ],
      ])
    );
    // Custom fields staff must fill on every save (ADM-13). A form without one still works, but its records lack the value, so the
    // builder names them. can_ask: whether a visitor may be asked at all.
    const required_custom = Object.fromEntries(
      (Object.keys(CATALOG) as FieldEntity[]).map((e) => [e, (customs[e] ?? []).filter((d) => d.required).map((d) => ({ key: `${e}.custom.${d.code}`, label: d.label, can_ask: publicCustom(d) }))])
    );
    return {
      crm_mode: mode,
      targets: TARGETS.filter((t) => !(t === 'lead' && mode === 'simple')),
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
    const r = await this.db.query(`SELECT ${COLUMNS} FROM lead_forms ORDER BY created_at DESC`, [], ctx);
    return { forms: r.rows, max_forms: MAX_FORMS, recaptcha_configured: this.captcha.configured() };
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

  async create(ctx: Ctx, body: { name?: unknown; target?: unknown }) {
    await this.right(ctx);
    const name = text(body?.name, 120);
    if (!name) throw new BadRequestException('Give the form a name, e.g. "Website enquiry"');
    await this.assertRoom(ctx);
    const mode = await this.mode(ctx.tenantId);
    let target = (TARGETS as readonly string[]).includes(body?.target as string) ? (body.target as Target) : mode === 'simple' ? 'deal' : 'lead';
    if (target === 'lead' && mode === 'simple') target = 'deal';
    const r = await this.db.query(
      `INSERT INTO lead_forms (tenant_id, key, name, target, fields, legacy, created_by, consent_text)
       VALUES ($1, $2, $3, $4, $5, false, $6, $7) RETURNING ${COLUMNS}`,
      [ctx.tenantId, randomBytes(12).toString('base64url'), name, target, JSON.stringify(starterFields(target)), ctx.userId,
       'I agree that my details may be stored and used to contact me about my enquiry. I can ask for them to be removed at any time.'],
      ctx
    );
    return r.rows[0];
  }

  async duplicate(ctx: Ctx, id: string) {
    const f = await this.get(ctx, id);
    await this.assertRoom(ctx);
    const r = await this.db.query(
      `INSERT INTO lead_forms (tenant_id, key, name, target, fields, legacy, created_by, thank_you, duplicate_mode, consent_required, consent_text, consent_version, hidden_names,
                               queue, after_action, redirect_url, recaptcha_site_key, language, show_powered_by, theme, accent, intro, button_text, is_active)
       SELECT tenant_id, $2, left($3 || ' (copy)', 120), target, fields, false, $4, thank_you, duplicate_mode, consent_required, consent_text, consent_version, hidden_names,
              queue, after_action, redirect_url, recaptcha_site_key, language, show_powered_by, theme, accent, intro, button_text, false
         FROM lead_forms WHERE id = $1 RETURNING ${COLUMNS}`,
      [f.id, randomBytes(12).toString('base64url'), f.name, ctx.userId],
      ctx
    );
    return r.rows[0];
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
      if (!(TARGETS as readonly string[]).includes(body.target)) throw new BadRequestException('A form creates a lead, a deal with its client, or a quote with its client');
      if (body.target === 'lead' && mode === 'simple') throw new BadRequestException('Leads are turned off for this company. Let the form create a deal with its contact.');
      set.target = body.target;
    }
    if (body.name !== undefined) {
      const name = text(body.name, 120);
      if (!name) throw new BadRequestException('Give the form a name');
      set.name = name;
    }
    // Saving fields or the target moves a form out of the old four-field behaviour, for good.
    if (body.fields !== undefined || body.target !== undefined) {
      set.fields = JSON.stringify(cleanFormFields(body.fields ?? form.fields, target, await this.customs(ctx.tenantId)));
      set.legacy = false;
    }
    if (body.duplicate_mode !== undefined) {
      if (!(DUPLICATE_MODES as readonly string[]).includes(body.duplicate_mode)) throw new BadRequestException('Choose how to treat duplicates');
      set.duplicate_mode = body.duplicate_mode;
      set.legacy = false;
    }
    for (const k of ['is_active', 'show_powered_by', 'consent_required'] as const) {
      if (body[k] !== undefined) {
        if (typeof body[k] !== 'boolean') throw new BadRequestException('Yes or no answers must be true or false');
        set[k] = body[k];
      }
    }
    if (body.thank_you !== undefined) set.thank_you = text(body.thank_you, 1000) || null;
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
      set.hidden_names = names.filter((n) => !UTM_NAMES.includes(n));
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
