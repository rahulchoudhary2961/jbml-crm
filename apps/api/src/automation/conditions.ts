import { istParts } from './timing.js';

/**
 * Conditions on a rule or trigger (CRM-44): groups of conditions joined by AND, the groups joined by OR. That is "AND is checked
 * first", as Bitrix24 does it: "a AND b OR c" means "(a AND b) OR c". An empty list always passes.
 */
export const OPERATORS = {
  empty: 'is empty',
  not_empty: 'is not empty',
  eq: 'equals',
  ne: 'does not equal',
  in: 'is one of',
  not_in: 'is none of',
  contains: 'contains',
  not_contains: 'does not contain',
  gt: 'is greater than',
  lt: 'is less than',
  gte: 'is at least',
  lte: 'is at most',
  between: 'is between',
} as const;
export type Op = keyof typeof OPERATORS;
export type Condition = {
  field: string;
  op: Op;
  value?: unknown;
  value2?: unknown;
  /** Set when it runs, never saved: the variable or field it compares with was empty, so it is not met. */
  nothing?: boolean;
};
export type Conditions = Condition[][];

/** The time of day in India when the rule runs, as a condition field. */
export const TIME_FIELD = '$time';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The clock time in India of a "date and time" field: "created_at@time". */
export const CLOCK = '@time';
export const isClock = (field: string) => field === TIME_FIELD || field.endsWith(CLOCK);
/** Everything a condition can check: each field, and the time of day of those that have one. */
export const conditionKeys = (fields: { key: string; type: string }[]) => fields.flatMap((f) => (f.type === 'datetime' ? [f.key, `${f.key}${CLOCK}`] : [f.key]));
/** Midnight at the end of a range is the end of the day. */
const endOf = (time: unknown) => (time === '00:00' ? '24:00' : time);

export function cleanConditions(raw: unknown, fields: string[]): Conditions {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('Conditions are a list of groups');
  if (raw.length > 10) throw new Error('At most 10 groups of conditions');
  const out: Conditions = [];
  for (const g of raw) {
    if (!Array.isArray(g)) throw new Error('Conditions are a list of groups');
    if (g.length === 0) continue;
    if (g.length > 10) throw new Error('At most 10 conditions in a group');
    out.push(
      g.map((c: Record<string, unknown>) => {
        const field = String(c?.field ?? '');
        if (field !== TIME_FIELD && !fields.includes(field)) throw new Error(`There is no field “${field}” to check`);
        const op = String(c?.op ?? '') as Op;
        if (!(op in OPERATORS)) throw new Error('Choose how to compare');
        const cond: Condition = { field, op };
        if (op === 'in' || op === 'not_in') {
          const list = Array.isArray(c.value) ? c.value : String((c.value as string) ?? '').split(',');
          cond.value = list.map((x) => String(x as string).trim()).filter(Boolean).slice(0, 50);
        } else if (op !== 'empty' && op !== 'not_empty') {
          cond.value = c.value ?? '';
          if (op === 'between') cond.value2 = c.value2 ?? '';
        }
        // A condition with nothing to compare with would quietly never (or always) be met.
        const given = op === 'between' ? [cond.value, cond.value2] : op === 'empty' || op === 'not_empty' ? [] : [cond.value];
        if (given.some((v) => blank(v))) throw new Error('Give each condition a value to compare with');
        if (isClock(field)) {
          if (op !== 'between') throw new Error('Check the time of day with “is between”');
          if (!TIME.test(String(cond.value)) || !TIME.test(String(cond.value2))) throw new Error('A time looks like 09:30');
          // A range must sit within one day: two ranges cross midnight.
          if (String(cond.value) > String(endOf(cond.value2))) throw new Error('A time range must sit within one day. To cross midnight, add two ranges in two groups.');
        }
        return cond;
      })
    );
  }
  return out;
}

const blank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const norm = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v as string)).trim().toLowerCase();
const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)) ? Number(v) : null);

/** Compares a and b: numbers as numbers, everything else (dates as YYYY-MM-DD) as text. */
function cmp(a: unknown, b: unknown): number {
  const x = num(a);
  const y = num(b);
  if (x !== null && y !== null) return x - y;
  const s = norm(a);
  const t = norm(b);
  return s < t ? -1 : s > t ? 1 : 0;
}

function test(v: unknown, c: Condition): boolean {
  if (c.nothing) return false;
  const many = Array.isArray(v) ? v : null;
  const list = (Array.isArray(c.value) ? c.value : [c.value]).map(norm);
  // A list (a variable with many values) is compared with one by one: any of them will do.
  const same = (x: unknown) => (Array.isArray(c.value) ? c.value : [c.value]).some((w) => cmp(x, w) === 0);
  const holds = (x: unknown) => list.some((w) => norm(x).includes(w));
  switch (c.op) {
    case 'empty':
      return blank(v);
    case 'not_empty':
      return !blank(v);
    case 'eq':
      return many ? many.some(same) : !blank(v) && same(v);
    case 'ne':
      return many ? !many.some(same) : blank(v) || !same(v);
    case 'in':
      return many ? many.some((x) => list.includes(norm(x))) : !blank(v) && list.includes(norm(v));
    case 'not_in':
      return many ? !many.some((x) => list.includes(norm(x))) : blank(v) || !list.includes(norm(v));
    case 'contains':
      return many ? many.some(holds) : !blank(v) && holds(v);
    case 'not_contains':
      return many ? !many.some(holds) : blank(v) || !holds(v);
    case 'gt':
      return !blank(v) && cmp(v, c.value) > 0;
    case 'lt':
      return !blank(v) && cmp(v, c.value) < 0;
    case 'gte':
      return !blank(v) && cmp(v, c.value) >= 0;
    case 'lte':
      return !blank(v) && cmp(v, c.value) <= 0;
    case 'between':
      return !blank(v) && cmp(v, c.value) >= 0 && cmp(v, c.value2) <= 0;
  }
}

/** A field's value on the record: "custom.region" reads a custom field. */
export function fieldValue(record: Record<string, unknown>, field: string): unknown {
  if (field.endsWith(CLOCK)) {
    const v = fieldValue(record, field.slice(0, -CLOCK.length));
    const at = new Date(v ? String(v as string) : '');
    return Number.isNaN(at.getTime()) ? null : istParts(at).time;
  }
  if (field.startsWith('custom.')) return (record.custom as Record<string, unknown> | undefined)?.[field.slice(7)];
  const v = record[field];
  // DATE columns already arrive as YYYY-MM-DD; a timestamp compares as its ISO text.
  return v instanceof Date ? v.toISOString() : v;
}

/** Whether the record meets the conditions at the moment `now`. */
export function meets(conds: Conditions, record: Record<string, unknown>, now: Date): boolean {
  if (!conds.length) return true;
  return conds.some((group) => group.every((c) => test(c.field === TIME_FIELD ? istParts(now).time : fieldValue(record, c.field), isClock(c.field) ? { ...c, value2: endOf(c.value2) } : c)));
}

export function describeConditions(conds: Conditions, label: (f: string) => string = (f) => f, show: (f: string, v: unknown) => string = (_f, v) => String(v)): string {
  if (!conds.length) return '';
  return conds
    .map((g) =>
      g
        .map((c) => {
          const what = c.field === TIME_FIELD ? 'time of day' : isClock(c.field) ? `${label(c.field.slice(0, -CLOCK.length))} (time of day)` : label(c.field);
          if (c.op === 'empty' || c.op === 'not_empty') return `${what} ${OPERATORS[c.op]}`;
          if (c.op === 'between') return `${what} is between ${show(c.field, c.value)} and ${show(c.field, c.value2)}`;
          return `${what} ${OPERATORS[c.op]} ${(Array.isArray(c.value) ? c.value : [c.value]).map((v) => show(c.field, v)).join(', ')}`;
        })
        .join(' and ')
    )
    .join(' or ');
}
