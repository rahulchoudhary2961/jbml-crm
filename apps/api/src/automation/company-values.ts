import type { FieldDef } from './catalogue.js';
import type { Conditions } from './conditions.js';
import type { Q } from './records.js';
import { istLabel, istParts, istToUtc } from './timing.js';
import { inr, lookup, type Scope } from './values.js';

/**
 * The company's variables and constants (CRM-44, CRM-46): named values used by rules and workflows as {{variable.<id>}} and
 * {{constant.<id>}}. They go by id, so a new name breaks nothing. {{var.<name>}} is something else: a workflow's own variable.
 */
export const VALUE_TYPES = ['text', 'number', 'integer', 'money', 'date', 'datetime', 'person', 'bool'] as const;
export type ValueType = (typeof VALUE_TYPES)[number];
export const TYPE_NAME: Record<ValueType, string> = {
  text: 'Text', number: 'Number', integer: 'Whole number', money: 'Amount (₹)', date: 'Date', datetime: 'Date and time', person: 'Person', bool: 'Yes or no',
};
export const NUMERIC: ValueType[] = ['number', 'integer', 'money'];
export const VISIBILITIES = ['everywhere', 'crm', 'lead', 'deal', 'contact', 'company', 'quote', 'invoice', 'item'] as const;
export type Visibility = (typeof VISIBILITIES)[number];
export type CompanyValue = {
  id: string;
  kind: 'variable' | 'constant';
  name: string;
  type: ValueType;
  multiple: boolean;
  value: unknown;
  visibility: Visibility;
  record_type_id: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF = /\{\{\s*(variable|constant)\.([0-9a-f-]{36})\s*\}\}/gi;
const WHOLE_REF = /^\{\{\s*(variable|constant)\.([0-9a-f-]{36})\s*\}\}$/i;
const WHOLE = /^\{\{\s*([a-z_]+(?:\.[A-Za-z0-9_-]+)*)\s*\}\}$/;
export const MAX_VALUES_IN_ONE = 100;

/** Where it may be used: `typeId` is an item's record type. */
export const usableIn = (v: Pick<CompanyValue, 'visibility' | 'record_type_id'>, entity: string, typeId: string | null = null): boolean =>
  v.visibility === 'everywhere' || (entity === 'item' ? v.visibility === 'item' && v.record_type_id === typeId : v.visibility === 'crm' || v.visibility === entity);

/** The ids of the variables and constants a rule's or block's settings use. "Edit variable" and "Math operations" name theirs in variable_id. */
export function valueRefs(json: unknown): string[] {
  const text = JSON.stringify(json ?? null);
  const out = new Set([...text.matchAll(REF)].map((m) => m[2].toLowerCase()));
  for (const m of text.matchAll(/"variable_id":"([0-9a-f-]{36})"/gi)) out.add(m[1].toLowerCase());
  return [...out];
}
export const refOf = (v: unknown): string | null => (typeof v === 'string' ? WHOLE_REF.exec(v.trim())?.[2].toLowerCase() ?? null : null);

const blank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

/** One value in the shape its type is kept in. Throws in plain words. */
function one(type: ValueType, raw: unknown): unknown {
  const s = raw instanceof Date ? raw.toISOString() : typeof raw === 'string' ? raw.trim() : raw;
  switch (type) {
    case 'text': {
      const t = typeof s === 'object' ? JSON.stringify(s) : String(s as string);
      if (t.length > 2000) throw new Error('A text is at most 2,000 characters');
      return t;
    }
    case 'number':
    case 'integer':
    case 'money': {
      const n = typeof s === 'number' ? s : typeof s === 'string' ? Number(s.replace(/,/g, '')) : NaN;
      if (!Number.isFinite(n)) throw new Error(`“${String(s as string)}” is not a number`);
      if (Math.abs(n) > 1e15) throw new Error('The number is too large');
      if (type === 'integer' && !Number.isInteger(n)) throw new Error(`“${n}” is not a whole number`);
      return type === 'money' ? Math.round(n) : Number(n.toFixed(6));
    }
    case 'date': {
      const t = String(s as string);
      const day = /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : Number.isNaN(Date.parse(t)) ? '' : istParts(new Date(t)).date;
      if (!day || Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) throw new Error(`“${t}” is not a date`);
      return day;
    }
    case 'datetime': {
      const t = String(s as string);
      const at = /^\d{4}-\d{2}-\d{2}$/.test(t) ? istToUtc(t) : new Date(t);
      if (Number.isNaN(at.getTime())) throw new Error(`“${t}” is not a date and time`);
      return at.toISOString();
    }
    case 'person':
      if (typeof s !== 'string' || !UUID.test(s)) throw new Error('Choose a person');
      return s.toLowerCase();
    case 'bool':
      if (s === true || s === 'true') return true;
      if (s === false || s === 'false') return false;
      throw new Error('Choose yes or no');
  }
}

/** A value as it is kept: null when there is none, a list when it holds many. */
export function cleanValue(type: ValueType, multiple: boolean, raw: unknown): unknown {
  if (blank(raw)) return null;
  if (!multiple) {
    if (Array.isArray(raw)) {
      if (raw.length > 1) throw new Error('It holds one value, and this is a list');
      raw = raw[0];
    }
    return blank(raw) ? null : one(type, raw);
  }
  const list = (Array.isArray(raw) ? raw : [raw]).filter((x) => !blank(x));
  if (list.length > MAX_VALUES_IN_ONE) throw new Error(`At most ${MAX_VALUES_IN_ONE} values`);
  return list.length ? list.map((x) => one(type, x)) : null;
}

/** A value in words: ₹2,500, 24 Dec 2026, a person's name, one, two. */
export function sayValue(v: Pick<CompanyValue, 'type' | 'value'>, people: Map<string, string>): string {
  if (blank(v.value)) return '';
  const say = (x: unknown): string =>
    v.type === 'money' ? inr(x)
    : v.type === 'number' || v.type === 'integer' ? Number(x).toLocaleString('en-IN', { maximumFractionDigits: 6 })
    : v.type === 'bool' ? (x === true ? 'Yes' : 'No')
    : v.type === 'person' ? people.get(String(x)) ?? 'Someone who left'
    : v.type === 'date' ? istLabel(istToUtc(String(x))).split(',')[0]
    : v.type === 'datetime' ? istLabel(new Date(String(x)))
    : String(x);
  return (Array.isArray(v.value) ? v.value : [v.value]).map(say).join(', ');
}

export const VALUE_COLS = 'id, kind, name, type, multiple, value, visibility, record_type_id';

/** What a test run would have changed so far, by variable: a test writes nothing, and its later rules still read the new value. */
export type Overlay = Map<string, unknown>;

/**
 * The variables and constants these settings use, for a Scope: their values, and the same in words for use inside text. One that may not be
 * used on this kind of record reads as empty.
 */
export async function valuesFor(q: Q, used: unknown, entity: string, typeId: string | null, overlay?: Overlay): Promise<Pick<Scope, 'variable' | 'constant' | 'valueWords'>> {
  const ids = valueRefs(used);
  const out = { variable: {} as Record<string, unknown>, constant: {} as Record<string, unknown>, valueWords: {} as Record<string, string> };
  if (!ids.length) return out;
  const rows = ((await q.query(`SELECT ${VALUE_COLS} FROM automation_values WHERE id = ANY($1::uuid[])`, [ids])).rows as CompanyValue[])
    .filter((v) => usableIn(v, entity, typeId))
    .map((v) => (overlay?.has(v.id) ? { ...v, value: overlay.get(v.id) } : v));
  const people = await peopleIn(q, rows);
  for (const v of rows) {
    out[v.kind][v.id] = v.value;
    out.valueWords[v.id] = sayValue(v, people);
  }
  return out;
}

export async function peopleIn(q: Q, rows: Pick<CompanyValue, 'type' | 'value'>[]): Promise<Map<string, string>> {
  const ids = rows.filter((v) => v.type === 'person').flatMap((v) => (Array.isArray(v.value) ? v.value : [v.value])).filter((x): x is string => typeof x === 'string');
  if (!ids.length) return new Map();
  return new Map((await q.query(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members() WHERE id = ANY($1::uuid[])`, [ids])).rows.map((r) => [r.id as string, r.name as string]));
}

/**
 * Conditions may compare with a variable, a constant or another field of the record. Puts the values in their place. One that has nothing to
 * give is marked: "less than nothing" must not come true by accident.
 */
export async function bindConditions(q: Q, conds: Conditions, record: Record<string, unknown>, entity: string, typeId: string | null, overlay?: Overlay): Promise<Conditions> {
  if (!conds?.length || !JSON.stringify(conds).includes('{{')) return conds;
  const scope = { record, result: {}, today: '', ...(await valuesFor(q, conds, entity, typeId, overlay)) } as Scope;
  const read = (v: unknown): unknown => {
    const m = typeof v === 'string' ? WHOLE.exec(v.trim()) : null;
    if (!m) return v;
    const got = lookup(scope, m[1]);
    return got instanceof Date ? got.toISOString() : got ?? null;
  };
  return conds.map((g) =>
    g.map((c) => {
      const value = Array.isArray(c.value) ? c.value.map(read).flat().filter((x) => !blank(x)) : read(c.value);
      const value2 = read(c.value2);
      const needs = c.op === 'empty' || c.op === 'not_empty' ? [] : c.op === 'between' ? [value, value2] : [value];
      // Nothing is "none of an empty list" false: only that one can be told without a value.
      return { ...c, value, value2, ...(needs.some(blank) && c.op !== 'not_in' ? { nothing: true } : {}) };
    })
  );
}

/** Which types of value a field, or a setting, can take. Text takes any, in words. */
const TAKES: Partial<Record<FieldDef['type'], ValueType[]>> = {
  number: ['number', 'integer'], money: ['money'], date: ['date', 'datetime'], datetime: ['date', 'datetime'], person: ['person'], bool: ['bool'],
};
export const fits = (field: FieldDef['type'], type: ValueType) => TAKES[field]?.includes(type) ?? true;

/** Labels for messages: which rule types take what. */
type SettingLike = { key: string; label: string; type: string };

/** What each chosen value is checked against when a rule or a workflow is saved: `fields` are those of the kind of record it runs on. */
export type ValueCheck = { values: Map<string, CompanyValue>; fields: Pick<FieldDef, 'key' | 'label' | 'type'>[]; other?: Record<string, Pick<FieldDef, 'key' | 'label' | 'type'>[]> };

const GONE = 'a variable or constant it uses was deleted or cannot be used here: choose another';

/** Why these conditions cannot use the variables and constants in them, in words, or null. */
export function conditionProblem(conds: Conditions, k: ValueCheck): string | null {
  for (const c of (conds ?? []).flat()) {
    for (const v of [c.value, c.value2].flat()) {
      const id = refOf(v);
      if (!id) continue;
      const value = k.values.get(id);
      if (!value) return GONE;
      const f = k.fields.find((x) => x.key === c.field);
      if (!f || c.field.startsWith('$') || c.field.includes('@')) return 'type the time to compare with';
      if (!fits(f.type, value.type)) return `“${value.name}” holds ${TYPE_NAME[value.type].toLowerCase()}, which cannot be compared with “${f.label}”`;
      if (value.multiple && !['eq', 'ne', 'in', 'not_in', 'contains', 'not_contains'].includes(c.op)) return `“${value.name}” holds several values: use “is one of” or “is none of” with it`;
    }
  }
  return null;
}

/** Why a rule's settings cannot use the variables and constants in them, in words, or null. */
export function settingsProblem(type: string, settings: SettingLike[], given: Record<string, any>, k: ValueCheck): string | null {
  for (const id of valueRefs(given)) if (!k.values.has(id)) return GONE;
  const at = (v: unknown) => k.values.get(refOf(v) ?? '');
  for (const s of settings) {
    const v = given[s.key];
    if (s.type === 'date_offset' && v && typeof v === 'object') {
      if (v.from && !k.fields.some((f) => f.key === v.from && (f.type === 'date' || f.type === 'datetime'))) return `“${s.label}” counts from a date that is not there`;
      if (v.at && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v.at))) return `“${s.label}”: a time looks like 09:30`;
    } else if (s.type === 'fields') {
      const fields = type === 'modify_item' ? k.fields : k.other?.[type] ?? [];
      for (const [key, x] of Object.entries((v ?? {}) as object)) {
        const f = fields.find((o) => o.key === key);
        const value = at(x);
        if (!f || !value) continue;
        if (!fits(f.type, value.type)) return `“${value.name}” holds ${TYPE_NAME[value.type].toLowerCase()}, which does not fit “${f.label}”`;
        if (value.multiple && !['text', 'list'].includes(f.type)) return `“${value.name}” holds several values, and “${f.label}” takes one`;
      }
    } else if (s.type === 'person' || s.type === 'people' || s.type === 'number' || s.type === 'money' || s.type === 'operand') {
      for (const x of Array.isArray(v) ? v : [v]) {
        const value = at(x);
        if (!value) continue;
        const ok = s.type === 'operand' ? NUMERIC.includes(value.type) : fits(s.type === 'people' ? 'person' : s.type, value.type);
        if (!ok) return `“${s.label}” cannot take “${value.name}”, which holds ${TYPE_NAME[value.type].toLowerCase()}`;
        if (value.multiple && s.type !== 'people') return `“${s.label}” takes one value, and “${value.name}” holds several`;
      }
    } else if (s.type === 'variable' && v) {
      const value = k.values.get(String(v).toLowerCase());
      if (!value) return GONE;
      if (value.kind === 'constant') return `“${value.name}” is a constant: it is changed only by hand`;
      if (type === 'math') {
        if (!NUMERIC.includes(value.type) || value.multiple) return `“${value.name}” does not hold one number`;
        if (given.op === 'divide' && given.second !== null && given.second !== '' && Number(given.second) === 0) return 'a number cannot be divided by zero';
        for (const x of [given.first, given.second]) if (typeof x !== 'number' && !(typeof x === 'string' && (/^\{\{[^{}]+\}\}$/.test(x.trim()) || (x.trim() && Number.isFinite(Number(x)))))) return 'each number is typed in, or one value is inserted';
      }
      if (type === 'edit_variable') {
        const list = Array.isArray(given.value) ? given.value : [given.value];
        for (const x of list) {
          const from = at(x);
          if (from && value.type !== 'text' && from.type !== value.type && !(NUMERIC.includes(from.type) && NUMERIC.includes(value.type)) && !(from.type.startsWith('date') && value.type.startsWith('date'))) return `“${from.name}” holds ${TYPE_NAME[from.type].toLowerCase()}, which does not fit “${value.name}”`;
          if (from?.multiple && !value.multiple) return `“${from.name}” holds several values, and “${value.name}” holds one`;
        }
        if (!JSON.stringify(list).includes('{{')) {
          try {
            cleanValue(value.type, value.multiple, given.value);
          } catch (err) {
            return (err as Error).message;
          }
        }
      }
    }
  }
  return null;
}
