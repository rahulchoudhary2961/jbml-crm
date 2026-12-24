import { BadRequestException } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service.js';
import type { FieldDef } from '../custom-fields/custom-fields.service.js';
import { csvText, day, moment } from './csv.js';
import { workbook } from './xlsx.js';

/**
 * What one cell of an export holds, so one list of cells makes every kind of file: text, a number, a day or a moment (as India sees
 * it), or an amount in a currency's smallest unit (paise unless said otherwise).
 */
export type Cell = string | number | null | undefined | { day: unknown } | { time: unknown } | { amount: unknown; currency?: string; decimals?: number };
export type Row = Record<string, any>;
type Ctx = { tenantId: string; userId: string };

/** Rows in one file. A bigger list is cut here and the file says so, so a long export never ties the server up. */
export const EXPORT_CAP = 20_000;
export const FORMATS = ['csv', 'xlsx'] as const;
export type ExportFormat = (typeof FORMATS)[number];

/** An amount as a plain number with its currency's decimals and no grouping, so a spreadsheet reads it as a number. */
const amount = (v: unknown, decimals: number) => (v === null || v === undefined || v === '' ? '' : (Number(v) / 10 ** decimals).toFixed(decimals));
/** The cell as the CSV file writes it. */
const plain = (c: Cell): unknown => (c === null || c === undefined || typeof c !== 'object' ? c : 'day' in c ? day(c.day) : 'time' in c ? moment(c.time) : amount(c.amount, c.decimals ?? 2));

/** Refuses a file format we do not make, before any work is done. */
export function cleanFormat(v: unknown): ExportFormat {
  if (v === undefined || v === '' || v === null) return 'csv';
  if (!(FORMATS as readonly unknown[]).includes(v)) throw new BadRequestException('The file format must be xlsx or csv');
  return v as ExportFormat;
}

/** The finished file: CSV text, or an Excel workbook as base64, named after the list and today's date in India. */
export async function exportFile(format: ExportFormat, slug: string, sheet: string, header: string[], rows: Cell[][]): Promise<{ filename: string; csv?: string; xlsx?: string }> {
  const name = `${slug}-${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}.${format}`;
  if (format === 'xlsx') return { filename: name, xlsx: (await workbook(sheet, header, rows)).toString('base64') };
  return { filename: name, csv: csvText(header, rows.map((r) => r.map(plain))) };
}

/** Reads a list page by page, up to the cap. */
export async function allPages(page: number, fetch: (skip: number) => Promise<{ rows: Row[]; total: number }>): Promise<{ rows: Row[]; total: number }> {
  const all: Row[] = [];
  let total = 0;
  for (let skip = 0; skip < EXPORT_CAP; skip += page) {
    const r = await fetch(skip);
    total = r.total;
    all.push(...r.rows);
    if (all.length >= total || r.rows.length === 0) break;
  }
  return { rows: all.slice(0, EXPORT_CAP), total };
}

/** Everyone in the company by id, for the "Owner" and "Added by" columns and person fields. */
export async function peopleNames(db: DatabaseService, ctx: Ctx): Promise<Map<string, string>> {
  return new Map((await db.query(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()`, [], ctx)).rows.map((r: Row) => [r.id as string, r.name as string]));
}

/** Link-to-record field values as names, looked up in one query per field (only what this person can see). */
export async function linkedNames(db: DatabaseService, ctx: Ctx, defs: FieldDef[], rows: Row[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const table = { contact: ['contacts', "first_name || COALESCE(' ' || last_name, '')"], company: ['companies', 'name'], deal: ['deals', 'name'], lead: ['leads', 'name'] } as const;
  for (const d of defs.filter((x) => x.type === 'record')) {
    const t = table[(d.config.target ?? 'contact') as keyof typeof table];
    const ids = [...new Set(rows.map((r) => r.custom?.[d.code]).filter((v) => typeof v === 'string'))] as string[];
    if (!t || !ids.length) continue;
    const r = await db.query(`SELECT id, ${t[1]} AS name FROM ${t[0]} WHERE id = ANY($1::uuid[])`, [ids], ctx);
    for (const x of r.rows) out.set(x.id, x.name);
  }
  return out;
}

/** An address typed as parts, on one line. */
export const oneLine = (a: unknown): string => (a && typeof a === 'object' ? Object.values(a as Record<string, unknown>).filter(Boolean).join(', ') : String(a ?? ''));

/** A custom field's value in words (ADM-13): the choice's label, the person's or record's name, the amount, the day. */
export function customCell(d: FieldDef, row: Row, people: Map<string, string>, records: Map<string, string>): Cell {
  const v = row.custom?.[d.code];
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return '';
  switch (d.type) {
    case 'number':
      return Number(v);
    case 'money':
      return { amount: v };
    case 'date':
      return { day: v };
    case 'datetime':
      return { time: v };
    case 'boolean':
      return v ? 'Yes' : 'No';
    case 'list':
      return d.options.find((o) => o.code === v)?.label ?? '';
    case 'multilist':
      return (v as string[]).map((c) => d.options.find((o) => o.code === c)?.label).filter(Boolean).join(', ');
    case 'person':
      return people.get(String(v)) ?? '';
    case 'record':
      return records.get(String(v)) ?? '';
    case 'address':
      return oneLine(v);
    default:
      return String(v);
  }
}
