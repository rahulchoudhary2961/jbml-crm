import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { requireRight } from '../common/access.js';
import { cleanPan, parseGstin } from '../common/gst.js';
import { UUID } from '../common/list-sql.js';
import { NOTHING, cell } from '../common/sheet.js';
import { setColumns } from '../common/detail-sets.js';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId?: string };
export type DetailField = { code: string; label: string };
export type DetailTemplate = { id: string; name: string; fields: DetailField[]; is_active: boolean; sort: number; contact_default: boolean; company_default: boolean };
export const MAX_DETAIL_TEMPLATES = 30;
const MAX_FIELDS = 30;
const WHAT = 'change detail templates';

const matches = (re: RegExp, example: string) => (v: string) => {
  const t = v.toUpperCase().replace(/\s+/g, '');
  if (!re.test(t)) throw new BadRequestException(`is not right. It looks like ${example}`);
  return t;
};
/** The details we know. A template can rename one, and its value is still checked. Any other field takes plain text. */
export const KNOWN_DETAILS: Record<string, { label: string; check?: (v: string) => string | null }> = {
  legal_name: { label: 'Legal name' },
  trade_name: { label: 'Trade name' },
  proprietor_name: { label: "Proprietor's name" },
  authorised_person: { label: 'Authorised person' },
  gstin: { label: 'GSTIN', check: (v) => parseGstin(v).gstin },
  pan: { label: 'PAN', check: (v) => cleanPan(v) },
  cin: { label: 'CIN', check: matches(/^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/, 'U72900MH2015PTC123456') },
  llpin: { label: 'LLPIN', check: matches(/^[A-Z]{3}-\d{4}$/, 'AAB-1234') },
  tan: { label: 'TAN', check: matches(/^[A-Z]{4}\d{5}[A-Z]$/, 'MUMA12345B') },
  udyam: { label: 'Udyam number', check: matches(/^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/, 'UDYAM-MH-01-0001234') },
  iec: { label: 'Import export code', check: matches(/^[A-Z0-9]{10}$/, '0312345678') },
  registered_address: { label: 'Registered office' },
};
/** A company already has these of its own, so its form does not ask twice. */
const ON_COMPANY = ['gstin', 'pan'];
const COLS = 'id, name, fields, is_active, sort, contact_default, company_default';

/** Checks the details sent for a contact or a company against its template. Undefined when nothing was sent. */
export async function cleanDetails(
  db: DatabaseService,
  tenantId: string,
  kind: 'contact' | 'company',
  data: { detail_template_id?: unknown; details?: unknown },
  existing?: { detail_template_id: string | null; details: Record<string, string> | null },
  /** Read before, for a sheet with many rows. */
  templates?: DetailTemplate[]
): Promise<{ detail_template_id: string | null; details: Record<string, string> } | undefined> {
  if (data.detail_template_id === undefined && data.details === undefined) return undefined;
  const id = (data.detail_template_id === undefined ? existing?.detail_template_id : data.detail_template_id) || null;
  if (!id) return { detail_template_id: null, details: {} };
  if (typeof id !== 'string' || !UUID.test(id)) throw new BadRequestException('That detail template does not exist');
  const t = templates ? templates.find((x) => x.id === id) : (await db.query(`SELECT ${COLS} FROM detail_templates WHERE id = $1`, [id], { tenantId })).rows[0] as DetailTemplate | undefined;
  if (!t) throw new BadRequestException('That detail template does not exist');
  // A record keeps a template that was switched off later; nobody can newly choose it.
  if (!t.is_active && existing?.detail_template_id !== id) throw new BadRequestException(`The detail template “${t.name}” is switched off`);
  if (data.details !== undefined && data.details !== null && (typeof data.details !== 'object' || Array.isArray(data.details))) throw new BadRequestException('details must be the values by field');
  const sent = (data.details === undefined ? existing?.details : data.details) as Record<string, unknown> | null | undefined;
  return { detail_template_id: id, details: checkDetails(t, kind, sent) };
}

/** The values a template has a field for, each checked. */
function checkDetails(t: DetailTemplate, kind: 'contact' | 'company', sent: Record<string, unknown> | null | undefined): Record<string, string> {
  const details: Record<string, string> = {};
  for (const f of t.fields) {
    if (kind === 'company' && ON_COMPANY.includes(f.code)) continue;
    const raw = sent?.[f.code];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') throw new BadRequestException(`${f.label} must be text`);
    const v = checkDetail(f, raw);
    if (v) details[f.code] = v;
  }
  return details;
}

/** One value, checked for its format when it is one we know. Null when it is empty. */
export function checkDetail(f: DetailField, raw: string): string | null {
  const v = raw.replaceAll('\0', '').trim();
  if (!v) return null;
  if (v.length > 500) throw new BadRequestException(`${f.label} is too long (at most 500 characters)`);
  const known = Object.hasOwn(KNOWN_DETAILS, f.code) ? KNOWN_DETAILS[f.code] : undefined;
  try {
    return known?.check?.(v) ?? v;
  } catch (err) {
    const why = err instanceof Error ? err.message : 'is not right';
    throw new BadRequestException(why.startsWith('is not') ? `${f.label} ${why}` : why);
  }
}

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
export const readTemplates = async (q: Q) => (await q.query(`SELECT ${COLS} FROM detail_templates ORDER BY sort, lower(name)`)).rows as DetailTemplate[];
/** The headings of a sheet: the kind of client, and one column a detail. "Details:" keeps them apart from every other column. */
export const KIND_COLUMN = 'Kind of client';
export type DetailColumn = DetailField & { heading: string };

/** Every detail a client of this kind can have, once, in the templates' order. The same field on two templates is one column. */
export function detailColumns(templates: DetailTemplate[], kind: 'contact' | 'company'): DetailColumn[] {
  const out: DetailColumn[] = [];
  for (const t of templates)
    for (const f of t.fields) {
      if ((kind === 'company' && ON_COMPANY.includes(f.code)) || out.some((c) => c.code === f.code)) continue;
      // Two fields of the company's own can have one name.
      const same = out.some((c) => c.label.toLowerCase() === f.label.toLowerCase());
      out.push({ ...f, heading: `Details: ${f.label}${same ? ` (${t.name})` : ''}` });
    }
  return out;
}

/** The template a new client starts with. */
export const startsWith = (templates: DetailTemplate[], kind: 'contact' | 'company') => templates.find((t) => t.is_active && (kind === 'contact' ? t.contact_default : t.company_default));

/** The template that fits these details best: the one a new client starts with when it has them all, else the first that has the most. */
export function fittingTemplate(templates: DetailTemplate[], kind: 'contact' | 'company', codes: string[]): DetailTemplate | undefined {
  const start = startsWith(templates, kind);
  const has = (t: DetailTemplate) => codes.filter((c) => t.fields.some((f) => f.code === c)).length;
  let best = start;
  for (const t of templates) if (t.is_active && has(t) > (best ? has(best) : 0)) best = t;
  return best;
}

/** The details in one row of a sheet. A column is "detail:" and the field's code; what does not fit the kind of client is said, not dropped. */
export function sheetDetails(templates: DetailTemplate[], kind: 'contact' | 'company', row: Record<string, unknown> | undefined): { detail_template_id: string | null; details: Record<string, string> } {
  const sent: Record<string, string> = {};
  for (const c of detailColumns(templates, kind)) {
    const v = cell(row?.[`detail:${c.code}`]);
    if (v && !NOTHING.test(v)) sent[c.code] = v;
  }
  const asked = cell(row?.kind_of_client);
  const t = asked ? templates.find((x) => x.is_active && x.name.toLowerCase() === asked.toLowerCase()) : fittingTemplate(templates, kind, Object.keys(sent));
  if (asked && !t) throw new BadRequestException(`${KIND_COLUMN}: there is no “${asked.slice(0, 60)}” in your detail templates`);
  const lost = detailColumns(templates, kind).find((c) => sent[c.code] && !t?.fields.some((f) => f.code === c.code));
  if (lost) throw new BadRequestException(t ? `${lost.label} is not one of the details of “${t.name}”. Write another kind of client, or leave it empty` : `Write the kind of client for ${lost.label}`);
  return { detail_template_id: t?.id ?? null, details: t ? checkDetails(t, kind, sent) : {} };
}

/** Detail templates (CRM-08): the legal details asked of each kind of client. Everyone reads them; the "CRM settings" right changes them. */
@Injectable()
export class DetailTemplatesService {
  constructor(private db: DatabaseService) {}

  async list(ctx: Ctx) {
    const r = await this.db.query(`SELECT ${COLS} FROM detail_templates ORDER BY sort, lower(name)`, [], ctx);
    const templates = r.rows as DetailTemplate[];
    return {
      templates,
      // The columns of an import file, as an export heads them.
      sheet: { kind: KIND_COLUMN, contact: detailColumns(templates, 'contact'), company: detailColumns(templates, 'company'), set: setColumns(templates) },
      known: Object.entries(KNOWN_DETAILS).map(([code, k]) => ({ code, label: k.label })),
      on_company: ON_COMPANY,
      max: MAX_DETAIL_TEMPLATES,
      max_fields: MAX_FIELDS,
    };
  }

  private clean(b: Record<string, unknown>, cur?: DetailTemplate) {
    const name = b.name === undefined && cur ? cur.name : typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > 60) throw new BadRequestException('Give the template a name of up to 60 characters');
    let fields = cur?.fields ?? [];
    if (b.fields !== undefined || !cur) {
      if (!Array.isArray(b.fields) || !b.fields.length) throw new BadRequestException('Add at least one field');
      if (b.fields.length > MAX_FIELDS) throw new BadRequestException(`A template can have up to ${MAX_FIELDS} fields`);
      const codes = new Set<string>();
      const labels = new Set<string>();
      fields = b.fields.map((x) => {
        const f = x as { code?: unknown; label?: unknown } | null;
        const label = typeof f?.label === 'string' ? f.label.trim().replace(/\s+/g, ' ') : '';
        if (!label || label.length > 60) throw new BadRequestException('Every field needs a name of up to 60 characters');
        // A field of the company's own has no code yet: it gets one that never changes, so renaming it keeps what is filled in.
        const code = typeof f?.code === 'string' && (Object.hasOwn(KNOWN_DETAILS, f.code) || /^own_[0-9a-f]{10}$/.test(f.code)) ? f.code : `own_${randomBytes(5).toString('hex')}`;
        if (codes.has(code) || labels.has(label.toLowerCase())) throw new BadRequestException(`“${label}” is on the template twice`);
        codes.add(code);
        labels.add(label.toLowerCase());
        return { code, label };
      });
    }
    const flag = (k: 'is_active' | 'contact_default' | 'company_default', dflt: boolean) => {
      if (b[k] === undefined) return cur?.[k] ?? dflt;
      if (typeof b[k] !== 'boolean') throw new BadRequestException(`${k} must be true or false`);
      return b[k];
    };
    const sort = b.sort === undefined ? (cur?.sort ?? 500) : b.sort;
    if (!Number.isInteger(sort) || (sort as number) < 0 || (sort as number) > 100000) throw new BadRequestException('The sort order is a whole number from 0 to 100000');
    const active = flag('is_active', true);
    // One that is switched off is not what a new client starts with.
    return { name, fields, active, sort: sort as number, contact: active && flag('contact_default', false), company: active && flag('company_default', false) };
  }

  async save(ctx: Ctx, id: string | null, body: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    if (id !== null && !UUID.test(id)) throw new NotFoundException('Detail template not found');
    try {
      return await this.db.transaction(async (client) => {
        const all = (await client.query(`SELECT ${COLS} FROM detail_templates FOR UPDATE`)).rows as DetailTemplate[];
        const cur = id === null ? undefined : all.find((t) => t.id === id);
        if (id !== null && !cur) throw new NotFoundException('Detail template not found');
        if (id === null && all.length >= MAX_DETAIL_TEMPLATES) throw new BadRequestException(`You can have up to ${MAX_DETAIL_TEMPLATES} detail templates`);
        const c = this.clean(body ?? {}, cur);
        // There is one default of each: the new one takes over.
        if (c.contact) await client.query(`UPDATE detail_templates SET contact_default = false WHERE contact_default AND id IS DISTINCT FROM $1`, [id]);
        if (c.company) await client.query(`UPDATE detail_templates SET company_default = false WHERE company_default AND id IS DISTINCT FROM $1`, [id]);
        const values = [c.name, JSON.stringify(c.fields), c.active, c.sort, c.contact, c.company];
        const r = cur
          ? await client.query(`UPDATE detail_templates SET name = $2, fields = $3, is_active = $4, sort = $5, contact_default = $6, company_default = $7, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [id, ...values])
          : await client.query(`INSERT INTO detail_templates (tenant_id, name, fields, is_active, sort, contact_default, company_default) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLS}`, [ctx.tenantId, ...values]);
        return r.rows[0] as DetailTemplate;
      }, ctx);
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') throw new ConflictException('A detail template with this name already exists');
      throw err;
    }
  }

  async remove(ctx: Ctx, id: string) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    if (!UUID.test(id)) throw new NotFoundException('Detail template not found');
    // Counted over the whole company, also clients this person may not see and those in the recycle bin.
    const used = (await this.db.query(`SELECT detail_template_uses($1) AS n`, [id], ctx)).rows[0].n as number;
    if (used) throw new BadRequestException(`${used} ${used === 1 ? 'client uses' : 'clients use'} this template. Switch it off instead: they keep their details`);
    const r = await this.db.query(`DELETE FROM detail_templates WHERE id = $1 RETURNING id`, [id], ctx);
    if (!r.rows[0]) throw new NotFoundException('Detail template not found');
    return { deleted: true };
  }
}
