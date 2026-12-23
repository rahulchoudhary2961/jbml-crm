import { canSee, type FieldDef as CustomDef } from '../custom-fields/custom-fields.service.js';
import type { FieldDef } from './catalogue.js';
import { istLabel } from './timing.js';
import { inr } from './values.js';

type Row = Pick<CustomDef, 'code' | 'label' | 'type' | 'options' | 'visible_to'>;

/** How each kind of custom field is compared and typed in: rules (CRM-44) and workflows (CRM-46) treat both kinds of field alike. */
const TYPES: Record<CustomDef['type'], FieldDef['type']> = {
  text: 'text', url: 'text', address: 'text', record: 'text', number: 'number', money: 'money', date: 'date', datetime: 'datetime',
  boolean: 'bool', person: 'person', list: 'select', multilist: 'list',
};

/** A company's custom fields as catalogue fields ("custom.<code>"). With a person, the fields kept private from them are left out. */
export function customFields(defs: Row[], userId?: string): FieldDef[] {
  return defs
    .filter((d) => userId === undefined || canSee(d, userId))
    .map((d) => ({
      key: `custom.${d.code}`,
      label: d.label,
      type: TYPES[d.type],
      // A link to a record is chosen on the record itself.
      editable: d.type !== 'record',
      ...(d.type === 'list' || d.type === 'multilist' ? { options: d.options.map((o) => ({ id: o.code, name: o.label })) } : {}),
    }));
}

/** A record's custom values in words, for messages and titles: ₹2,500, the choice's name, Yes, a person's name, 24 Dec 2026. */
export async function shownCustom(q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, custom: unknown): Promise<Record<string, string>> {
  const values = (custom && typeof custom === 'object' ? custom : {}) as Record<string, unknown>;
  if (!Object.keys(values).length) return {};
  const defs = (await q.query(`SELECT code, type, options FROM custom_fields WHERE code = ANY($1::text[])`, [Object.keys(values)])).rows as Pick<CustomDef, 'code' | 'type' | 'options'>[];
  const ids = defs.filter((d) => d.type === 'person').map((d) => values[d.code]);
  const people = ids.length ? (await q.query(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members() WHERE id::text = ANY($1::text[])`, [ids])).rows : [];
  const words = (d: Pick<CustomDef, 'type' | 'options'>, v: unknown): string => {
    if (v === null || v === undefined || v === '') return '';
    if (Array.isArray(v)) return v.map((x) => words(d, x)).join(', ');
    if (d.type === 'money') return inr(v);
    if (d.type === 'boolean') return v === true ? 'Yes' : 'No';
    if (d.type === 'person') return people.find((p) => p.id === v)?.name ?? '';
    if (d.type === 'list' || d.type === 'multilist') return d.options.find((o) => o.code === v)?.label ?? '';
    if (d.type === 'datetime') return istLabel(new Date(v as string));
    if (d.type === 'date') return istLabel(new Date(`${v as string}T00:00:00+05:30`)).split(',')[0];
    return String(v as string);
  };
  return Object.fromEntries(defs.map((d) => [d.code, words(d, values[d.code])]));
}

/** The catalogue's name for one record type's fields (CRM-47): the same as its custom fields' entity. */
export const typeFields = (recordTypeId: string) => `type:${recordTypeId}`;
