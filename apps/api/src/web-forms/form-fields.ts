import { BadRequestException } from '@nestjs/common';
import { cleanPoints, type Point } from '../common/contact-points.js';
import { KIND_COLUMN, detailColumns, type DetailTemplate } from '../crm-lists/detail-templates.service.js';
import { normalizePhone } from '../common/db-helpers.js';
import { cleanPan, parseGstin } from '../common/gst.js';

/**
 * What a web form can create (CRM-01): a lead; a deal with its client; a quote with its client; only the client (a contact, a company or
 * both); or an item of one of the company's own record types, with its client when the form asks for one.
 */
export const TARGETS = ['lead', 'deal', 'quote', 'client', 'item'] as const;
export type Target = (typeof TARGETS)[number];
export const DUPLICATE_MODES = ['settings', 'allow', 'replace', 'merge', 'open_deal'] as const;
export type DuplicateMode = (typeof DUPLICATE_MODES)[number];
export const AFTER_ACTIONS = ['message', 'redirect', 'reset'] as const;
/** The colour is a name from the list, or a code like #1A56DB. */
export const ACCENTS = ['blue', 'green', 'orange', 'red', 'purple', 'slate'] as const;
export const MAX_FIELDS = 40;

/** The kinds of record a field can belong to. A deal form also fills in its client (contact and company). */
export type FieldEntity = 'lead' | 'contact' | 'company' | 'deal' | 'quote' | 'item';
export const ENTITIES_OF: Record<Target, FieldEntity[]> = {
  lead: ['lead'],
  deal: ['contact', 'company', 'deal'],
  quote: ['contact', 'company', 'quote'],
  client: ['contact', 'company'],
  item: ['contact', 'company', 'item'],
};
/** The Google Analytics measurement ID, and nothing else: the page builds the only script it loads from this. */
export const ANALYTICS_ID = /^G-[A-Z0-9]{4,15}$/;
export const SIDES = ['top', 'right', 'bottom', 'left'] as const;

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
  item: {
    title: { label: 'Title', type: 'text', max: 200 },
    amount: { label: 'Amount (₹)', type: 'money' },
  },
};

/** A custom field of the company, as the form builder offers it. */
export type CustomDef = { code: string; label: string; type: string; options: { code: string; label: string }[]; visible_to: string[] | null; required?: boolean };
/** The company's custom fields by record, and its detail templates (CRM-08). */
export type Customs = Partial<Record<FieldEntity, CustomDef[]>> & { details?: DetailTemplate[] };

/** The legal details a form can ask of a contact or a company: the kind of client, and each detail its templates in use have. */
export function detailAsk(entity: FieldEntity, templates: DetailTemplate[] = []): { code: string; label: string; type: FType; options: { code: string; label: string }[] }[] {
  const on = templates.filter((t) => t.is_active);
  if ((entity !== 'contact' && entity !== 'company') || !on.length) return [];
  return [
    { code: 'kind', label: KIND_COLUMN, type: 'list', options: on.map((t) => ({ code: t.id, label: t.name })) },
    ...detailColumns(on, entity).map((c) => ({ code: c.code, label: c.label, type: 'text' as const, options: [] })),
  ];
}
const CUSTOM_TYPE: Record<string, FType | null> = {
  text: 'text', address: 'longtext', url: 'url', number: 'number', money: 'money', date: 'date', datetime: 'datetime',
  boolean: 'boolean', list: 'list', multilist: 'multilist', person: null, record: null,
};
/** Whether a custom field may be asked on a public form: open to everyone, and not a link to a person or record. */
export const publicCustom = (d: Pick<CustomDef, 'type' | 'visible_to'>) => !d.visible_to && !!CUSTOM_TYPE[d.type];

export const SHOW_OPS = ['is', 'is_not', 'filled', 'contains', 'not_contains'] as const;
export type ShowOp = (typeof SHOW_OPS)[number];
export type ShowCondition = { field: string; op: ShowOp; value?: string };
/** One field's rule: show or hide it when all, or any, of the conditions are met. Rules saved earlier are a single condition that shows the field. */
export type ShowRules = { action: 'show' | 'hide'; match: 'all' | 'any'; rules: ShowCondition[] };
export type ShowRule = ShowCondition | ShowRules;
export const MAX_CONDITIONS = 10;
export const rulesOf = (show: ShowRule): ShowRules => ('rules' in show ? show : { action: 'show', match: 'all', rules: [show] });
export type FormField = {
  key: string; label: string; required: boolean; multiple: boolean; default: string; hint: string; show: ShowRule | null;
  /** The hint shows only while the field has the focus or the pointer. */
  hint_on_focus?: boolean;
  /** true: the browser and this form fill it in from last time; false: never; not set: as the browser does for phones and emails. */
  autocomplete?: boolean;
};
/** A field as the form uses it: its settings plus what kind of answer it takes. */
export type ResolvedField = FormField & { /** One of the client's legal details (CRM-08), or "kind" for the kind of client. */ detail?: boolean; entity: FieldEntity; code: string; custom: boolean; type: FType; options: { code: string; label: string }[] };

export function splitKey(key: string): { entity: FieldEntity; code: string; custom: boolean; detail: boolean } | null {
  const m = /^(lead|contact|company|deal|quote|item)\.(custom\.|detail\.)?([A-Za-z0-9_]{1,60})$/.exec(key);
  return m ? { entity: m[1] as FieldEntity, code: m[3], custom: m[2] === 'custom.', detail: m[2] === 'detail.' } : null;
}

/** Looks a field key up in the catalogue and the company's custom fields; null when it cannot be on this kind of form. */
export function resolveKey(key: string, target: Target, customs: Customs): Omit<ResolvedField, keyof FormField> & { label: string } | null {
  const k = splitKey(key);
  if (!k || !ENTITIES_OF[target].includes(k.entity)) return null;
  if (k.detail) {
    const d = detailAsk(k.entity, customs.details).find((x) => x.code === k.code);
    return d ? { entity: k.entity, code: k.code, custom: false, detail: true, type: d.type, options: d.options, label: d.label } : null;
  }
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
export function cleanFormFields(raw: unknown, target: Target, customs: Customs): FormField[] {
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
    const before = [...seen].slice(0, -1);
    const name = text(r.label, 120) || def.label;
    const condition = (c: any): ShowCondition => {
      const op = c?.op;
      if (!(SHOW_OPS as readonly string[]).includes(op)) throw new BadRequestException('A show rule must say is, is not, is filled, contains or does not contain');
      if (!before.includes(c.field)) throw new BadRequestException(`“${name}” can only depend on a field above it`);
      const value = text(c.value, 200);
      if ((op === 'contains' || op === 'not_contains') && !value) throw new BadRequestException(`Enter what the answer must ${op === 'contains' ? '' : 'not '}contain for “${name}”`);
      return { field: c.field, op, ...(op === 'filled' ? {} : { value }) };
    };
    let show: ShowRule | null = null;
    if (r.show && Array.isArray(r.show.rules)) {
      if (!['show', 'hide'].includes(r.show.action) || !['all', 'any'].includes(r.show.match)) throw new BadRequestException('A show rule must show or hide the field when all or any of its conditions are met');
      if (r.show.rules.length > MAX_CONDITIONS) throw new BadRequestException(`A field can have at most ${MAX_CONDITIONS} conditions`);
      const rules = r.show.rules.map(condition);
      if (rules.length) show = { action: r.show.action, match: r.show.match, rules };
    } else if (r.show) show = condition(r.show);
    return {
      key,
      label: name,
      required: r.required === true,
      multiple: multi && r.multiple === true,
      default: text(r.default, 500),
      hint: text(r.hint, 300),
      show,
      ...(r.hint_on_focus === true ? { hint_on_focus: true } : {}),
      ...(typeof r.autocomplete === 'boolean' ? { autocomplete: r.autocomplete } : {}),
    };
  });
  const has = (k: string) => seen.has(k);
  if (target === 'lead' && !has('lead.name') && !has('lead.first_name')) throw new BadRequestException('A lead form needs a name field');
  const client = has('contact.name') || has('contact.first_name') || has('company.name');
  if (target === 'item' && !client && !has('item.title')) throw new BadRequestException('Add a title, a contact name or a company name, so the new item can be told apart');
  if (target !== 'lead' && target !== 'item' && !client) throw new BadRequestException('Add a contact name or a company name: the form creates the client');
  return out;
}

/** Whether an answer counts as filled. */
export const isEmptyAnswer = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.every((x) => x === '' || x === null || x === undefined)) || (Array.isArray(v) && v.length === 0);

type Asked = Pick<FormField, 'key' | 'show'> & { type?: string; options?: { code: string; label: string }[] };

/** Whether one condition is met. "Contains" ignores capitals, and on a list it looks at the choice as people read it. */
function met(c: ShowCondition, dep: Asked | undefined, answer: unknown): boolean {
  const filled = dep?.type === 'boolean' ? answer === true || answer === 'true' : !isEmptyAnswer(answer);
  if (c.op === 'filled') return filled;
  const list = (Array.isArray(answer) ? answer : [answer]).map((x) => (x === undefined || x === null ? '' : String(x)));
  const wanted = c.value ?? '';
  if (c.op === 'is' || c.op === 'is_not') {
    const same = list.includes(wanted) || (dep?.type === 'boolean' && wanted === 'false' && !filled);
    return c.op === 'is' ? same : !same;
  }
  const read = list.map((x) => (dep?.options?.find((o) => o.code === x)?.label ?? x).toLowerCase());
  const has = wanted !== '' && (read.some((x) => x.includes(wanted.toLowerCase())) || (!!dep?.options?.length && list.includes(wanted)));
  return c.op === 'contains' ? has : !has;
}

/** The fields shown for these answers, in order. A field that is hidden counts as not answered for the rules below it. The page has the same rule in lib/web-forms.ts. */
export function visibleKeys(fields: Asked[], answers: Record<string, unknown>): Set<string> {
  const shown = new Set<string>();
  const byKey = new Map(fields.map((f) => [f.key, f]));
  for (const f of fields) {
    if (!f.show) { shown.add(f.key); continue; }
    const { action, match, rules } = rulesOf(f.show);
    const one = (c: ShowCondition) => met(c, byKey.get(c.field), shown.has(c.field) ? answers[c.field] : undefined);
    const ok = match === 'any' ? rules.some(one) : rules.every(one);
    if (ok === (action === 'show')) shown.add(f.key);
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
