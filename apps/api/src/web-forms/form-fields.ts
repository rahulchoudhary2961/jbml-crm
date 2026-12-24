import { BadRequestException } from '@nestjs/common';
import { cleanPoints, type Point } from '../common/contact-points.js';
import { normalizePhone } from '../common/db-helpers.js';
import { cleanPan, parseGstin } from '../common/gst.js';

/** What a web form can create (CRM-01): a lead; a deal with its client; a quote with its client. */
export const TARGETS = ['lead', 'deal', 'quote'] as const;
export type Target = (typeof TARGETS)[number];
export const DUPLICATE_MODES = ['settings', 'allow', 'replace', 'merge', 'open_deal'] as const;
export type DuplicateMode = (typeof DUPLICATE_MODES)[number];
export const AFTER_ACTIONS = ['message', 'redirect', 'reset'] as const;
export const ACCENTS = ['blue', 'green', 'orange', 'red', 'purple', 'slate'] as const;
export const MAX_FIELDS = 40;

/** The kinds of record a field can belong to. A deal form also fills in its client (contact and company). */
export type FieldEntity = 'lead' | 'contact' | 'company' | 'deal' | 'quote';
export const ENTITIES_OF: Record<Target, FieldEntity[]> = {
  lead: ['lead'],
  deal: ['contact', 'company', 'deal'],
  quote: ['contact', 'company', 'quote'],
};

export type FType = 'text' | 'longtext' | 'phones' | 'emails' | 'gstin' | 'pan' | 'money' | 'number' | 'date' | 'datetime' | 'boolean' | 'list' | 'multilist' | 'url';
export type StdField = { label: string; type: FType; max?: number };

/**
 * The standard fields a visitor may fill, by record. Anything staff decide (owner, status, visibility, links to other records,
 * stage) is left out on purpose: a public form never sets them. Money is asked in rupees.
 */
export const CATALOG: Record<FieldEntity, Record<string, StdField>> = {
  lead: {
    name: { label: 'Full name', type: 'text', max: 200 },
    first_name: { label: 'First name', type: 'text', max: 100 },
    last_name: { label: 'Last name', type: 'text', max: 100 },
    salutation: { label: 'Salutation', type: 'text', max: 50 },
    phones: { label: 'Mobile number', type: 'phones' },
    emails: { label: 'Email', type: 'emails' },
    company_name: { label: 'Company', type: 'text', max: 200 },
    title: { label: 'Job title', type: 'text', max: 100 },
    address: { label: 'Address', type: 'longtext', max: 500 },
    city: { label: 'City', type: 'text', max: 100 },
    website: { label: 'Website', type: 'url' },
    source_description: { label: 'Where did you hear of us?', type: 'text', max: 500 },
    gstin: { label: 'GSTIN', type: 'gstin' },
    expected_value: { label: 'Budget (₹)', type: 'money' },
    notes: { label: 'How can we help?', type: 'longtext', max: 2000 },
  },
  contact: {
    name: { label: 'Full name', type: 'text', max: 200 },
    first_name: { label: 'First name', type: 'text', max: 100 },
    last_name: { label: 'Last name', type: 'text', max: 100 },
    salutation: { label: 'Salutation', type: 'text', max: 50 },
    title: { label: 'Job title', type: 'text', max: 100 },
    phones: { label: 'Mobile number', type: 'phones' },
    emails: { label: 'Email', type: 'emails' },
    billing_address: { label: 'Billing address', type: 'longtext', max: 500 },
    shipping_address: { label: 'Shipping address', type: 'longtext', max: 500 },
  },
  company: {
    name: { label: 'Company name', type: 'text', max: 200 },
    gstin: { label: 'GSTIN', type: 'gstin' },
    pan: { label: 'PAN', type: 'pan' },
    phone: { label: 'Company phone', type: 'text', max: 30 },
    website: { label: 'Website', type: 'url' },
    industry: { label: 'Industry', type: 'text', max: 50 },
    employee_count: { label: 'Employees', type: 'number' },
    billing_address: { label: 'Billing address', type: 'longtext', max: 500 },
    shipping_address: { label: 'Shipping address', type: 'longtext', max: 500 },
  },
  deal: {
    name: { label: 'Deal name', type: 'text', max: 200 },
    value: { label: 'Budget (₹)', type: 'money' },
    expected_close_date: { label: 'Needed by', type: 'date' },
    description: { label: 'Details', type: 'longtext', max: 2000 },
  },
  quote: {
    notes: { label: 'Notes for the quote', type: 'longtext', max: 2000 },
  },
};

/** A custom field of the company, as the form builder offers it. */
export type CustomDef = { code: string; label: string; type: string; options: { code: string; label: string }[]; visible_to: string[] | null; required?: boolean };
const CUSTOM_TYPE: Record<string, FType | null> = {
  text: 'text', address: 'longtext', url: 'url', number: 'number', money: 'money', date: 'date', datetime: 'datetime',
  boolean: 'boolean', list: 'list', multilist: 'multilist', person: null, record: null,
};
/** Whether a custom field may be asked on a public form: open to everyone, and not a link to a person or record. */
export const publicCustom = (d: Pick<CustomDef, 'type' | 'visible_to'>) => !d.visible_to && !!CUSTOM_TYPE[d.type];

export type ShowRule = { field: string; op: 'is' | 'is_not' | 'filled'; value?: string };
export type FormField = { key: string; label: string; required: boolean; multiple: boolean; default: string; hint: string; show: ShowRule | null };
/** A field as the form uses it: its settings plus what kind of answer it takes. */
export type ResolvedField = FormField & { entity: FieldEntity; code: string; custom: boolean; type: FType; options: { code: string; label: string }[] };

export function splitKey(key: string): { entity: FieldEntity; code: string; custom: boolean } | null {
  const m = /^(lead|contact|company|deal|quote)\.(custom\.)?([A-Za-z0-9_]{1,60})$/.exec(key);
  return m ? { entity: m[1] as FieldEntity, code: m[3], custom: !!m[2] } : null;
}

/** Looks a field key up in the catalogue and the company's custom fields; null when it cannot be on this kind of form. */
export function resolveKey(key: string, target: Target, customs: Partial<Record<FieldEntity, CustomDef[]>>): Omit<ResolvedField, keyof FormField> & { label: string } | null {
  const k = splitKey(key);
  if (!k || !ENTITIES_OF[target].includes(k.entity)) return null;
  if (!k.custom) {
    const s = CATALOG[k.entity][k.code];
    return s ? { entity: k.entity, code: k.code, custom: false, type: s.type, options: [], label: s.label } : null;
  }
  const d = (customs[k.entity] ?? []).find((x) => x.code === k.code);
  if (!d || !publicCustom(d)) return null;
  return { entity: k.entity, code: k.code, custom: true, type: CUSTOM_TYPE[d.type]!, options: d.options ?? [], label: d.label };
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Checks the fields the admin set up: known fields only (never a staff-only one), each once, a show rule only on an earlier field,
 * and the fields every record needs. Returns them clean.
 */
export function cleanFormFields(raw: unknown, target: Target, customs: Partial<Record<FieldEntity, CustomDef[]>>): FormField[] {
  if (!Array.isArray(raw)) throw new BadRequestException('Send the fields as a list');
  if (raw.length === 0) throw new BadRequestException('Add at least one field');
  if (raw.length > MAX_FIELDS) throw new BadRequestException(`A form can have at most ${MAX_FIELDS} fields`);
  const seen = new Set<string>();
  const out: FormField[] = raw.map((r: any) => {
    const key = typeof r?.key === 'string' ? r.key : '';
    const def = resolveKey(key, target, customs);
    if (!def) throw new BadRequestException(`“${key || 'A field'}” cannot be on this form. It may be staff-only, or not part of what this form creates.`);
    if (seen.has(key)) throw new BadRequestException(`“${def.label}” is on the form twice`);
    seen.add(key);
    const multi = def.type === 'phones' || def.type === 'emails' || def.type === 'multilist';
    let show: ShowRule | null = null;
    if (r.show) {
      const op = r.show.op;
      if (!['is', 'is_not', 'filled'].includes(op)) throw new BadRequestException('A show rule must say is, is not or is filled');
      const before = [...seen].slice(0, -1);
      if (!before.includes(r.show.field)) throw new BadRequestException(`“${text(r.label, 120) || def.label}” can only depend on a field above it`);
      show = { field: r.show.field, op, ...(op === 'filled' ? {} : { value: text(r.show.value, 200) }) };
    }
    return {
      key,
      label: text(r.label, 120) || def.label,
      required: r.required === true,
      multiple: multi && r.multiple === true,
      default: text(r.default, 500),
      hint: text(r.hint, 300),
      show,
    };
  });
  const has = (k: string) => seen.has(k);
  if (target === 'lead' && !has('lead.name') && !has('lead.first_name')) throw new BadRequestException('A lead form needs a name field');
  if (target !== 'lead' && !has('contact.name') && !has('contact.first_name') && !has('company.name')) throw new BadRequestException('Add a contact name or a company name: the form creates the client');
  return out;
}

/** Whether an answer counts as filled. */
export const isEmptyAnswer = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.every((x) => x === '' || x === null || x === undefined)) || (Array.isArray(v) && v.length === 0);

/** The fields shown for these answers, in order. A field that is hidden counts as not answered for the rules below it. */
export function visibleKeys(fields: FormField[], answers: Record<string, unknown>): Set<string> {
  const shown = new Set<string>();
  for (const f of fields) {
    if (!f.show) { shown.add(f.key); continue; }
    const dep = shown.has(f.show.field) ? answers[f.show.field] : undefined;
    const list = (Array.isArray(dep) ? dep : [dep]).map((x) => (x === undefined || x === null ? '' : String(x)));
    const wanted = f.show.value ?? '';
    const ok = f.show.op === 'filled' ? !isEmptyAnswer(dep) : f.show.op === 'is' ? list.includes(wanted) : !list.includes(wanted);
    if (ok) shown.add(f.key);
  }
  return shown;
}

const asList = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);

/** One standard answer, checked for its kind exactly as the app's own forms do. Returns undefined for no answer. */
export function cleanStandard(def: ResolvedField, raw: unknown): unknown {
  const bad = (why: string) => new BadRequestException(`${def.label}: ${why}`);
  const single = () => (Array.isArray(raw) ? String(raw[0] ?? '') : raw === undefined || raw === null ? '' : String(raw)).trim();
  switch (def.type) {
    case 'phones':
    case 'emails': {
      const list = asList(raw).slice(0, def.multiple ? 10 : 1);
      if (!list.length) return undefined;
      const kind = def.type === 'phones' ? 'phone' : 'email';
      const points = cleanPoints(list.map((value) => ({ value, type: kind === 'phone' ? 'mobile' : 'work' })), kind, true);
      return points.length ? points : undefined;
    }
    case 'gstin': {
      const s = single();
      return s ? parseGstin(s).gstin : undefined;
    }
    case 'pan':
      return cleanPan(single()) ?? undefined;
    case 'money': {
      const s = single().replace(/[₹,\s]/g, '');
      if (!s) return undefined;
      const n = Math.round(Number(s) * 100);
      if (!Number.isFinite(n) || n < 0 || n > 1e13) throw bad('enter an amount in rupees');
      return n;
    }
    case 'number': {
      const s = single().replace(/[,\s]/g, '');
      if (!s) return undefined;
      const n = Number(s);
      if (!Number.isInteger(n) || n < 0 || n > 1e9) throw bad('enter a whole number');
      return n;
    }
    case 'date': {
      const s = single();
      if (!s) return undefined;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s) throw bad('enter a date like 2026-12-31');
      return s;
    }
    case 'url': {
      const s = single();
      if (!s) return undefined;
      if (s.length > 200 || !/^(https?:\/\/)?[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/i.test(s)) throw bad('enter a web address like example.in');
      return s;
    }
    default: {
      const s = single().slice(0, CATALOG[def.entity][def.code]?.max ?? 500);
      return s || undefined;
    }
  }
}

/** The phone and email keys a record matches on: +91 form for phones, lower case for emails. */
export const matchKeys = (phones: Point[] = [], emails: Point[] = []) => ({
  phones: [...new Set(phones.map((p) => normalizePhone(p.value)).filter((n): n is string => !!n))],
  emails: [...new Set(emails.map((p) => p.value.trim().toLowerCase()).filter(Boolean))],
});

/** A redirect address must be a web address (http or https). javascript: and the like are refused. */
export function cleanRedirect(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  const s = typeof v === 'string' ? v.trim() : '';
  let u: URL;
  try { u = new URL(s); } catch { throw new BadRequestException('Enter a full web address, like https://example.in/thanks'); }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || s.length > 500) throw new BadRequestException('The address must start with https:// or http://');
  return u.toString();
}
