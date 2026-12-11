// Small CSV helpers for import and export (no library needed).

/** Parses CSV text (quoted fields, commas and newlines inside quotes, "" escapes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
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
    } else if (ch === ',' || ch === ';' || ch === '\t') {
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
  const norm = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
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

/** Phone for wa.me / tel: links: +91XXXXXXXXXX -> 91XXXXXXXXXX. */
export function waNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let d = phone.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = `91${d}`;
  return d.length >= 11 ? d : null;
}
