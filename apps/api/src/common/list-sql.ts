import { BadRequestException } from '@nestjs/common';
import type { FieldDef } from '../custom-fields/custom-fields.service.js';

/**
 * The pieces every server-side list shares (CRM-34): value checks, and the SQL for filtering and sorting by a company's custom fields.
 * The field code is checked against this company's own fields before it reaches a query, so it is safe to write into the SQL.
 */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const CF_CODE = /^cf_[0-9a-f]{10}$/;
/** Custom field types a list can be sorted by. */
export const CF_SORTABLE = ['text', 'number', 'money', 'date', 'datetime', 'boolean', 'address', 'url'];

export function text(v: unknown, name: string, max = 200): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new BadRequestException(`${name} must be text`);
  return v.trim().slice(0, max) || undefined;
}

/** SQL for ordering by a custom field. The code is checked against this company's fields, so it is safe to write into the query. */
export function customOrder(alias: string, def: FieldDef): string {
  const v = `${alias}.custom ->> '${def.code}'`;
  switch (def.type) {
    case 'number':
    case 'money':
      return `(${v})::numeric`;
    case 'datetime':
      return `(${v})::timestamptz`;
    case 'boolean':
      return `(${v})::boolean`;
    default:
      return `lower(${v})`;
  }
}

/** One custom field filter, as SQL over a record table with the given alias. Ranges are written 5..10, ..10 or 5.. . */
export function customWhere(alias: string, def: FieldDef, raw: string, p: (v: unknown) => string): string {
  const c = `${alias}.custom ->> '${def.code}'`;
  const range = (): [string | null, string | null] => {
    const [a, b] = raw.includes('..') ? raw.split('..', 2) : [raw, raw];
    return [a.trim() || null, b.trim() || null];
  };
  const num = (v: string | null, what: string) => {
    if (v === null) return null;
    const n = Number(v.replace(/,/g, ''));
    if (!Number.isFinite(n)) throw new BadRequestException(`${what}: enter a number or a range like 1000..5000`);
    return n;
  };
  switch (def.type) {
    case 'text':
    case 'address':
    case 'url':
      return `${c} ILIKE ${p(`%${raw.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`)}`;
    case 'number':
    case 'money': {
      const [lo, hi] = range();
      const scale = def.type === 'money' ? 100 : 1;
      const parts: string[] = [];
      const a = num(lo, def.label);
      const b = num(hi, def.label);
      if (a !== null) parts.push(`(${c})::numeric >= ${p(a * scale)}`);
      if (b !== null) parts.push(`(${c})::numeric <= ${p(b * scale)}`);
      return parts.length ? parts.join(' AND ') : 'true';
    }
    case 'date':
    case 'datetime': {
      const [lo, hi] = range();
      for (const d of [lo, hi]) if (d !== null && !DATE.test(d)) throw new BadRequestException(`${def.label}: dates must look like 2026-12-31`);
      const day = def.type === 'date' ? `(${c})::date` : `((${c})::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`;
      const parts: string[] = [];
      if (lo) parts.push(`${day} >= ${p(lo)}::date`);
      if (hi) parts.push(`${day} <= ${p(hi)}::date`);
      return parts.length ? parts.join(' AND ') : 'true';
    }
    case 'boolean':
      if (raw !== 'true' && raw !== 'false') throw new BadRequestException(`${def.label}: choose yes or no`);
      return `COALESCE((${c})::boolean, false) = ${raw}`;
    case 'list':
      if (!def.options.some((o) => o.code === raw)) throw new BadRequestException(`${def.label}: choose one of the listed choices`);
      return `${c} = ${p(raw)}`;
    case 'multilist':
      if (!def.options.some((o) => o.code === raw)) throw new BadRequestException(`${def.label}: choose one of the listed choices`);
      return `${alias}.custom -> '${def.code}' ? ${p(raw)}`;
    case 'person':
    case 'record':
      if (!UUID.test(raw)) throw new BadRequestException(`${def.label}: choose a record`);
      return `${c} = ${p(raw)}`;
  }
}
