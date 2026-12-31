import { api } from './api';
// Small CSV helpers for import and export (no library needed).

/** Parses CSV text (quoted fields, commas and newlines inside quotes, "" escapes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  // Excel separates with commas, semicolons or tabs, by the computer's region: whichever the first line uses. The others are plain text.
  const first = (/^(?:"(?:[^"]|"")*"|[^"\r\n])*/.exec(src)?.[0] ?? '').replace(/"(?:[^"]|"")*"/g, '');
  const separator = [',', ';', '\t'].reduce((best, c) => (first.split(c).length > first.split(best).length ? c : best), ',');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === separator) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

/** Turns rows into objects using the header row; headers are matched by the aliases given. */
export function rowsToObjects<K extends string>(rows: string[][], aliases: Record<K, string[]>) {
  const [header = [], ...body] = rows;
  const norm = (h: string) => h.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  const index = {} as Record<K, number>;
  const missing: K[] = [];
  for (const key of Object.keys(aliases) as K[]) {
    const i = header.findIndex((h) => aliases[key].map(norm).includes(norm(h)));
    index[key] = i;
    if (i < 0) missing.push(key);
  }
  const objects = body.map((r) => {
    const o = {} as Record<K, string>;
    for (const key of Object.keys(aliases) as K[]) o[key] = index[key] >= 0 ? (r[index[key]] ?? '').trim() : '';
    return o;
  });
  return { objects, missing };
}

/** The further phone numbers or emails of an import row: a second column, and the export's "Other …" column, which holds several. */
export const otherPoints = (...cells: (string | null | undefined)[]): string[] =>
  cells.flatMap((c) => (c ?? '').split(/[;,\n]/)).map((s) => s.trim()).filter(Boolean);

/** Builds CSV text; Excel opens it with Indian characters intact thanks to the BOM. */
export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}

export function downloadText(filename: string, text: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type ExportFormat = 'xlsx' | 'csv';
/** What the server answers with: CSV text, or an Excel file as base64. */
interface ExportAnswer {
  filename: string;
  csv?: string;
  xlsx?: string;
  rows: number;
  matching?: number;
  /** The tasks export says it in its own words. */
  total?: number;
  capped?: boolean;
  left_out?: number;
  truncated?: boolean;
}

function downloadBytes(filename: string, base64: string, type: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Downloads the file the server makes for a list (CRM-34), as Excel or CSV: the list's filters, the person's reach, the export right.
 * `list` is a list's name, or the path of an export of its own (a record type's, the catalogue's). Resolves with a sentence to show when records were left out or
 * the file was cut, or '' when the file is the whole answer.
 */
export async function downloadExport(list: 'leads' | 'deals' | 'contacts' | 'companies' | 'quotes' | 'invoices' | '/products/export' | '/tasks/export' | `/record-types/${string}`, qs: string, format: ExportFormat = 'csv'): Promise<string> {
  const r = await api<ExportAnswer>(`${list.startsWith('/') ? list : `/exports/${list}`}?${qs}${qs ? '&' : ''}format=${format}`);
  if (r.xlsx) downloadBytes(r.filename, r.xlsx, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  else downloadText(r.filename, r.csv ?? '');
  const notes: string[] = [];
  if (r.left_out) notes.push(`${r.left_out} ${r.left_out === 1 ? 'record was' : 'records were'} left out because ${r.left_out === 1 ? 'it is' : 'they are'} marked not to be exported.`);
  if (r.truncated || r.capped) notes.push(`The file holds the first ${r.rows.toLocaleString('en-IN')} of ${(r.matching ?? r.total ?? r.rows).toLocaleString('en-IN')} matching records. Narrow the filters to export the rest.`);
  return notes.join(' ');
}

/** Phone for wa.me / tel: links: +91XXXXXXXXXX -> 91XXXXXXXXXX. */
export function waNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let d = phone.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = `91${d}`;
  return d.length >= 11 ? d : null;
}
