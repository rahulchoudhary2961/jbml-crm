/**
 * Values in a rule's settings (CRM-44): constants as typed, or {{...}} placeholders filled when the rule runs from the record,
 * its contact, company and owner, and from earlier rules' results:
 *   {{record.name}}  {{record.custom.region}}  {{contact.first_name}}  {{company.name}}  {{owner.name}}  {{stage.name}}
 *   {{result.<rule id>.deal_id}}  {{today}}  {{variable.<id>}}  {{constant.<id>}}
 * A setting that is exactly one placeholder keeps the value's own type (a number, an id); inside text it becomes text.
 */
export type Scope = {
  record: Record<string, unknown>;
  contact?: Record<string, unknown> | null;
  company?: Record<string, unknown> | null;
  owner?: Record<string, unknown> | null;
  stage?: Record<string, unknown> | null;
  result: Record<string, Record<string, unknown>>;
  today: string;
  /** The company's own variables and constants (company-values.ts), by id, and the same in words for use inside text. */
  variable?: Record<string, unknown>;
  constant?: Record<string, unknown>;
  valueWords?: Record<string, string>;
  /** The record's custom values as people read them, by code: rupees, choice names, Yes / No. Used inside text. */
  shown?: Record<string, string>;
};

const TOKEN = /\{\{\s*([a-z_]+(?:\.[A-Za-z0-9_-]+)*)\s*\}\}/g;
const WHOLE = /^\{\{\s*([a-z_]+(?:\.[A-Za-z0-9_-]+)*)\s*\}\}$/;

export function lookup(scope: Scope, path: string): unknown {
  const [head, ...rest] = path.split('.');
  if (head === 'today') return scope.today;
  let cur: unknown = head === 'result' ? scope.result : (scope as unknown as Record<string, unknown>)[head];
  for (const k of rest) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

const asText = (v: unknown): string => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v as string));

/** Amounts are stored in paise; written into a text they read as rupees. */
export const MONEY = new Set(['value', 'expected_value', 'total_in_paise', 'price_in_paise', 'total_value', 'amount_total', 'amount_paid', 'amount_left']);
export const inr = (paise: unknown): string => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: Number(paise) % 100 ? 2 : 0 }).format(Number(paise) / 100);
const inText = (path: string, v: unknown, scope: Scope): string =>
  /^(variable|constant)\./.test(path) ? scope.valueWords?.[path.split('.')[1]] ?? '' : path.startsWith('record.custom.') ? scope.shown?.[path.slice(14)] ?? asText(v) : (MONEY.has(path.split('.').pop()!) && v !== null && v !== '' && Number.isFinite(Number(v)) ? inr(v) : asText(v));

/** Fills placeholders in words, also when the text is nothing but one: "₹1,000", not the paise it is kept in. */
export const fillText = (v: string, scope: Scope): string => v.replace(TOKEN, (_m, p: string) => inText(p, lookup(scope, p), scope));

/** Settings that people read: a message, a title. The others keep a lone placeholder's own type (an id, a number). */
const READ = new Set(['text', 'name', 'title', 'subject', 'description', 'comment']);
export const fillSettings = (settings: Record<string, unknown>, scope: Scope): Record<string, unknown> =>
  Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, READ.has(k) && typeof v === 'string' ? fillText(v, scope) : fill(v, scope)]));

/** Fills placeholders in one value, and in every string inside arrays and objects. */
export function fill(v: unknown, scope: Scope): unknown {
  if (typeof v === 'string') {
    const whole = WHOLE.exec(v);
    if (whole) return lookup(scope, whole[1]) ?? null;
    return fillText(v, scope);
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, scope));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, scope)]));
  return v;
}

/** The rule ids a setting reads results from, so the screen can warn when a rule reads a later one. */
export function resultRefs(v: unknown): string[] {
  const out = new Set<string>();
  const walk = (x: unknown) => {
    if (typeof x === 'string') {
      for (const m of x.matchAll(TOKEN)) if (m[1].startsWith('result.')) out.add(m[1].split('.')[1]);
    } else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  walk(v);
  return [...out];
}
