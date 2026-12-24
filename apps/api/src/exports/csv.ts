/** CSV text the way Excel in India expects it: a byte-order mark, comma separated, CRLF lines, and cells that cannot run as formulas. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  // A cell that starts like a formula would run in a spreadsheet (CSV injection): a leading quote makes it text.
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d[\d,]*(\.\d+)?$/.test(s) && !/^\+\d[\d ]*$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvLine = (cells: unknown[]) => cells.map(csvCell).join(',');
export const csvText = (header: string[], rows: unknown[][]) => `\uFEFF${[header, ...rows].map(csvLine).join('\r\n')}\r\n`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-12-31 (a date, or a moment seen in India) as 31 Dec 2026. */
export function day(v: unknown): string {
  if (!v) return '';
  const s = typeof v === 'string' ? v : v instanceof Date ? v.toISOString() : String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s.slice(8, 10)} ${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`;
  const ist = new Date(new Date(s).getTime() + 5.5 * 3600_000);
  if (Number.isNaN(ist.getTime())) return '';
  return `${String(ist.getUTCDate()).padStart(2, '0')} ${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}`;
}
/** A moment as India sees it: 31 Dec 2026 14:30, which an import reads back. */
export function moment(v: unknown): string {
  const t = v ? new Date(v as string | Date).getTime() : NaN;
  return Number.isNaN(t) ? '' : `${day(new Date(t).toISOString())} ${new Date(t + 5.5 * 3600_000).toISOString().slice(11, 16)}`;
}
/** Paise as rupees with two decimals, no grouping, so a spreadsheet reads it as a number. */
export const rupees = (paise: unknown) => (paise === null || paise === undefined || paise === '' ? '' : (Number(paise) / 100).toFixed(2));
