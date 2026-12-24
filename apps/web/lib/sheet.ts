// Reads the file a person chose to import (CRM-01): a CSV, or an Excel workbook, without a library.
import { parseCsv } from './csv';

/** Bigger than any sheet an import takes (5,000 rows); past this the file is refused before the browser slows down. */
const MAX_FILE = 10 * 1024 * 1024;
const MAX_UNPACKED = 80 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 200;

const UNREADABLE = 'This file could not be read. It may be damaged or protected with a password. Open it in Excel, save it again as .xlsx or CSV, and pick that file.';
const OLD_EXCEL = 'This is the old Excel format (.xls). Open it in Excel, choose File → Save As → Excel Workbook (.xlsx), and pick that file.';
const TOO_BIG = 'This file is too large to import. Split it into smaller files and import each one.';

/** Built-in number formats of Excel for days, for times of day, and for both. Any other format is read from its own code. */
const DATE_IDS = new Set([14, 15, 16, 17, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const TIME_IDS = new Set([18, 19, 20, 21, 45, 46, 47]);

/** What a number format shows: a day, a time of day, or both. */
interface Shape {
  date: boolean;
  time: boolean;
}

function shapeOf(id: number, code: string | undefined): Shape | null {
  if (id === 22) return { date: true, time: true };
  if (TIME_IDS.has(id)) return { date: false, time: true };
  if (DATE_IDS.has(id)) return { date: true, time: false };
  if (!code) return null;
  // What is in quotes, or after a backslash, is text; [h] in brackets is the hours of an elapsed time.
  const lower = code.toLowerCase();
  const bare = lower.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  const time = /[hs]/.test(bare) || /\[h/.test(lower);
  const date = /[dy]/.test(bare) || (/m/.test(bare) && !time);
  return date || time ? { date, time } : null;
}

/** A number as Excel shows it for its format: a time of day, a day, or a day with its time (the clock of the file is already India's). */
function shown(n: number, shape: Shape, from1904: boolean): string {
  if (!shape.date) {
    const mins = Math.round(n * 1440);
    return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  }
  const days = n + (from1904 ? 1462 : 0) - 25_569;
  if (!shape.time) return new Date(Math.floor(days) * 86_400_000).toISOString().slice(0, 10);
  return new Date(Math.round(days * 1440) * 60_000).toISOString().slice(0, 16).replace('T', ' ');
}

interface Part {
  method: number;
  packed: number;
  size: number;
  at: number;
}

/** The list at the end of a zip file: where each part is and how big it is. */
function directory(bytes: Uint8Array): Map<string, Part> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error(UNREADABLE);
  const parts = new Map<string, Part>();
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new Error(UNREADABLE);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + view.getUint16(at + 28, true)));
    parts.set(name, { method: view.getUint16(at + 10, true), packed: view.getUint32(at + 20, true), size: view.getUint32(at + 24, true), at: view.getUint32(at + 42, true) });
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return parts;
}

/** One part of the workbook as text, unpacked by the browser itself. Null when the workbook has no such part. */
async function part(bytes: Uint8Array<ArrayBuffer>, parts: Map<string, Part>, name: string): Promise<string | null> {
  const p = parts.get(name);
  if (!p) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (p.size > MAX_UNPACKED) throw new Error(TOO_BIG);
  if (p.at + 30 > bytes.length || view.getUint32(p.at, true) !== 0x04034b50) throw new Error(UNREADABLE);
  const start = p.at + 30 + view.getUint16(p.at + 26, true) + view.getUint16(p.at + 28, true);
  const data = bytes.slice(start, start + p.packed);
  if (p.method === 0) return new TextDecoder().decode(data);
  if (p.method !== 8) throw new Error(UNREADABLE);
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await stream.read();
    if (done) break;
    total += value.length;
    // The size written in the file is not to be trusted: stop while unpacking.
    if (total > MAX_UNPACKED) throw new Error(TOO_BIG);
    chunks.push(value as Uint8Array<ArrayBuffer>);
  }
  return new Blob(chunks).text();
}

function xml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error(UNREADABLE);
  return doc;
}
const all = (from: Document | Element, tag: string) => Array.from(from.getElementsByTagNameNS('*', tag));
/** The words of a cell or a shared string, without the hidden reading guides some languages add. */
const words = (e: Element) =>
  all(e, 't')
    .filter((t) => t.parentElement?.localName !== 'rPh')
    .map((t) => t.textContent ?? '')
    .join('')
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, code) => String.fromCharCode(parseInt(code, 16)));

/** A column's place from a cell name: A1 is 0, B1 is 1, AA1 is 26. */
const place = (ref: string) => [...ref.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

async function readWorkbook(bytes: Uint8Array<ArrayBuffer>): Promise<string[][]> {
  const parts = directory(bytes);
  const book = await part(bytes, parts, 'xl/workbook.xml');
  if (!book) throw new Error(UNREADABLE);
  const doc = xml(book);
  const from1904 = ['1', 'true'].includes(all(doc, 'workbookPr')[0]?.getAttribute('date1904') ?? '');
  // The first sheet a person can see.
  const sheet = all(doc, 'sheet').find((s) => !/hidden/i.test(s.getAttribute('state') ?? ''));
  const id = sheet?.getAttribute('r:id');
  const rels = await part(bytes, parts, 'xl/_rels/workbook.xml.rels');
  const target = rels ? all(xml(rels), 'Relationship').find((r) => r.getAttribute('Id') === id)?.getAttribute('Target') : null;
  const path = target ? (target.startsWith('/') ? target.slice(1) : `xl/${target}`) : 'xl/worksheets/sheet1.xml';
  const body = await part(bytes, parts, path);
  if (!body) throw new Error(UNREADABLE);

  const shared = await part(bytes, parts, 'xl/sharedStrings.xml');
  const strings = shared ? all(xml(shared), 'si').map(words) : [];
  const styles = await part(bytes, parts, 'xl/styles.xml');
  let looks: (Shape | null)[] = [];
  if (styles) {
    const s = xml(styles);
    const codes = new Map(all(s, 'numFmt').map((f) => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') ?? '']));
    const xfs = all(s, 'cellXfs')[0];
    looks = xfs ? all(xfs, 'xf').map((x) => shapeOf(Number(x.getAttribute('numFmtId')), codes.get(Number(x.getAttribute('numFmtId'))))) : [];
  }

  const rows: string[][] = [];
  for (const r of all(xml(body), 'row')) {
    const row: string[] = [];
    let next = 0;
    for (const c of all(r, 'c')) {
      const ref = c.getAttribute('r');
      const at = ref ? place(ref) : next;
      next = at + 1;
      if (at < 0 || at >= MAX_COLUMNS) continue;
      const type = c.getAttribute('t') ?? 'n';
      const raw = all(c, 'v')[0]?.textContent ?? '';
      let value = '';
      if (type === 's') value = strings[Number(raw)] ?? '';
      else if (type === 'inlineStr') value = words(c);
      else if (type === 'str' || type === 'd') value = raw;
      else if (type === 'b') value = raw === '1' ? 'Yes' : 'No';
      else if (type === 'n' && raw !== '') {
        const n = Number(raw);
        const shape = looks[Number(c.getAttribute('s') ?? 0)];
        // A number keeps fifteen digits in Excel; the sixteenth is rounding noise (0.1 + 0.2).
        value = !Number.isFinite(n) ? raw : shape ? shown(n, shape, from1904) : String(Number(n.toPrecision(15)));
      }
      while (row.length < at) row.push('');
      row[at] = value;
    }
    if (row.some((v) => v.trim() !== '')) rows.push(row);
    if (rows.length > MAX_ROWS) throw new Error(TOO_BIG);
  }
  return rows;
}

/**
 * The rows of a CSV or Excel file, the first being the headings, as text the import understands: dates as 2026-12-31, numbers without
 * commas or exponents. Of a workbook, the first visible sheet is read. Throws a sentence to show when the file cannot be read.
 */
export async function readSheet(file: File): Promise<string[][]> {
  if (file.size > MAX_FILE) throw new Error(TOO_BIG);
  const bytes = new Uint8Array(await file.arrayBuffer());
  // A workbook is a zip file and starts "PK"; the old .xls, and a protected workbook, start with D0 CF 11 E0.
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new Error(/\.xlsx$/i.test(file.name) ? UNREADABLE : OLD_EXCEL);
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      return await readWorkbook(bytes);
    } catch (err) {
      throw err instanceof Error && [UNREADABLE, TOO_BIG].includes(err.message) ? err : new Error(UNREADABLE);
    }
  }
  return parseCsv(new TextDecoder().decode(bytes));
}
