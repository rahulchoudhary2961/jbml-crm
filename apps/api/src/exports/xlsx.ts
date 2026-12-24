import { setImmediate as breathe } from 'node:timers/promises';
import { day, moment } from './csv.js';
import type { Cell } from './table.js';
import { zipOf } from './zip.js';

/** Excel's own limits: characters in one cell, and digits a number keeps exactly. */
const MAX_TEXT = 32_767;
const MAX_EXACT = 1e15;

/** Looks of a cell, by their place in cellXfs below. */
const STYLE = { general: 0, header: 1, text: 2, day: 3, time: 4, rupees: 5, amount0: 6, amount2: 7, amount3: 8 } as const;
// Lakhs and crores: 1,67,880.00. Excel allows two conditions, so the groups are written out for each size.
const LAKH = '[&gt;=10000000]##\\,##\\,##\\,##0.00;[&gt;=100000]##\\,##\\,##0.00;##,##0.00';
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="4"><numFmt numFmtId="164" formatCode="dd\\ mmm\\ yyyy"/><numFmt numFmtId="165" formatCode="dd\\ mmm\\ yyyy\\ hh:mm"/><numFmt numFmtId="166" formatCode="${LAKH}"/><numFmt numFmtId="167" formatCode="#,##0.000"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF0F0F0"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="9"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>${[49, 164, 165, 166, 3, 4, 167].map((id) => `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** Text that can go in as it is: nothing XML or Excel reads as a sign, no control character, no half of a pair. */
const SIMPLE = /^[ !#-%'-;=?-^`-~\u00A0-\uD7FF]*$/;
/** Text as XML keeps it: no control characters (a file with one does not open), and Excel's own _x0041_ codes kept as typed. */
function xmlText(s: string): string {
  if (s.length <= MAX_TEXT && SIMPLE.test(s)) return s;
  let t = s
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_');
  if (t.length > MAX_TEXT) t = `${t.slice(0, MAX_TEXT - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A1, B1 … Z1, AA1: the name of a column by its place. */
export function columnName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Days since Excel's day zero, for a date or a moment as India sees it; null when Excel has no such day (before March 1900). */
function serial(v: unknown, withTime: boolean): number | null {
  const s = v instanceof Date ? v.toISOString() : String(v);
  const plain = /^(\d{4}-\d{2}-\d{2})$/.exec(s);
  const ms = plain ? Date.parse(`${s}T00:00:00Z`) : new Date(s).getTime() + 5.5 * 3600_000;
  if (Number.isNaN(ms)) return null;
  const days = ms / 86_400_000 + 25_569;
  const n = withTime ? Math.round(days * 1440) / 1440 : Math.floor(days);
  return n >= 61 && n < 2_958_466 ? n : null;
}

/** What goes into a cell: its value and look, and how many characters it shows (for the column's width). */
function cell(ref: string, c: Cell): { xml: string; width: number } {
  const text = (s: string) => (s === '' ? { xml: '', width: 0 } : { xml: `<c r="${ref}" s="${STYLE.text}" t="inlineStr"><is><t xml:space="preserve">${xmlText(s)}</t></is></c>`, width: s.length <= 60 ? (s.includes('\n') ? Math.max(...s.split('\n').map((l) => l.length)) : s.length) : 60 });
  const number = (n: number, s: number, width: number) => ({ xml: `<c r="${ref}" s="${s}"><v>${n}</v></c>`, width });
  if (c === null || c === undefined || c === '') return { xml: '', width: 0 };
  if (typeof c === 'number') return Number.isFinite(c) && Math.abs(c) < MAX_EXACT ? number(c, STYLE.general, String(c).length) : text(String(c));
  if (typeof c === 'string') return text(c);
  if ('day' in c || 'time' in c) {
    const withTime = 'time' in c;
    const v = withTime ? c.time : c.day;
    if (v === null || v === undefined || v === '') return { xml: '', width: 0 };
    const n = serial(v, withTime);
    return n === null ? text(withTime ? moment(v) : day(v)) : number(n, withTime ? STYLE.time : STYLE.day, withTime ? 17 : 11);
  }
  if (c.amount === null || c.amount === undefined || c.amount === '') return { xml: '', width: 0 };
  const decimals = c.decimals ?? 2;
  const n = Number(c.amount) / 10 ** decimals;
  if (!Number.isFinite(n) || Math.abs(n) >= MAX_EXACT) return text(String(c.amount));
  const look = decimals === 0 ? STYLE.amount0 : decimals >= 3 ? STYLE.amount3 : (c.currency ?? 'INR') === 'INR' ? STYLE.rupees : STYLE.amount2;
  return number(Number(n.toFixed(decimals)), look, n.toFixed(decimals).length + 3);
}

/**
 * One table as an Excel workbook (CRM-34): a bold heading row that stays in view, with Excel's own filter buttons; dates and amounts as
 * real dates and numbers, so they sort and add up; phone numbers, GSTINs and document numbers as text, so no digit is lost. Text is
 * stored as text, so nothing in a record can run as a formula.
 */
export async function workbook(sheet: string, header: string[], rows: Cell[][]): Promise<Buffer> {
  const last = columnName(Math.max(0, header.length - 1));
  // Room for the filter button beside each heading.
  const widths = header.map((h) => h.length + 4);
  const top = `<row r="1">${header.map((h, i) => `<c r="${columnName(i)}1" s="${STYLE.header}" t="inlineStr"><is><t xml:space="preserve">${xmlText(h)}</t></is></c>`).join('')}</row>`;
  const names = header.map((_, i) => columnName(i));
  // A few hundred rows at a time, so a long export never keeps other people's requests waiting.
  const chunks: Buffer[] = [];
  for (let from = 0; from < rows.length; from += 250) {
    let out = '';
    for (let n = from; n < Math.min(from + 250, rows.length); n++) {
      out += `<row r="${n + 2}">`;
      for (let i = 0; i < header.length; i++) {
        const c = cell(`${names[i]}${n + 2}`, rows[n][i]);
        out += c.xml;
        if (c.width > widths[i]) widths[i] = c.width;
      }
      out += '</row>';
    }
    chunks.push(Buffer.from(out));
    await breathe();
  }
  const range = `A1:${last}${rows.length + 1}`;
  const part = (name: string, xml: string): [string, Buffer] => [name, Buffer.from(xml)];
  const types = part('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`);
  const rels = part('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  // A sheet's name: at most 31 characters, and none of the ones Excel refuses.
  const name = xmlText(sheet.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31).trim() || 'Export').replace(/"/g, '&quot;');
  const book = part('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  const bookRels = part('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  const before = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="${range}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, Math.max(9, w + 1))}" customWidth="1"/>`).join('')}</cols><sheetData>${top}`;
  const after = `</sheetData><autoFilter ref="${range}"/><ignoredErrors><ignoredError sqref="${range}" numberStoredAsText="1"/></ignoredErrors></worksheet>`;
  const table: [string, Buffer] = ['xl/worksheets/sheet1.xml', Buffer.concat([Buffer.from(before), ...chunks, Buffer.from(after)])];
  return zipOf([types, rels, book, bookRels, part('xl/styles.xml', STYLES), table]);
}
