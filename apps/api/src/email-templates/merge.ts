/**
 * Email template text rules (CRM-41), all pure so they can be tested without a database.
 *
 * Syntax: a merge field is written {{field_name}} (double braces, lower-case letters, digits and underscores; spaces inside
 * the braces and capital letters are ignored). Anything between double braces is a merge field: one that is unknown, or has no
 * value for this record, renders as nothing, so no placeholder text is ever left in the result.
 *
 * Storage: a template body is plain text with line breaks, not HTML. It is what an activity's description holds, and nothing
 * can run inside plain text. On save, any HTML tags are stripped. On render, every merged value is stripped of markup too, and
 * the HTML form of the result (for a future email sender) escapes every character that matters.
 */

export const MAX_SUBJECT = 200;
export const MAX_TEMPLATE_BODY = 4000;
/** The longest rendered body: an activity's description holds this much. */
export const MAX_RENDERED_BODY = 5000;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const TOKEN = /\{\{([^{}]*)\}\}/g;

/** Removes HTML tags and comments, and the content of script and style blocks, until nothing more can be removed. */
export function stripMarkup(input: string): string {
  let s = input;
  for (let i = 0; i < 6; i++) {
    const next = s
      .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\/?[a-zA-Z!?][^>]*>/g, '');
    if (next === s) break;
    s = next;
  }
  return s;
}

/** Plain text that is safe to keep: no tags, no control characters, Unix line breaks, no trailing spaces on a line. */
export function cleanBody(input: string): string {
  return stripMarkup(input.replace(/\r\n?/g, '\n'))
    .replace(CONTROL, '')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** One line of plain text, as for a subject or a name. */
export function cleanLine(input: string): string {
  return stripMarkup(input).replace(CONTROL, '').replace(/\s+/g, ' ').trim();
}

/** The merge field names used in a text, as written (lower-cased and trimmed), in order, without repeats. */
export function tokensIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const k = m[1].trim().toLowerCase();
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/** The text with every character that matters in HTML escaped, and line breaks as <br>. */
export function toHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\n/g, '<br>');
}

/** A merged value: markup removed, control characters removed. Line breaks stay only when asked (a body, not a subject). */
function clean(value: string | undefined, multiline: boolean): string {
  // Double braces are removed too, so a value can never look like a merge field.
  const v = stripMarkup(String(value ?? '')).replace(CONTROL, '').replace(/{{|}}/g, '');
  return (multiline ? v.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n') : v.replace(/\s+/g, ' ')).trim();
}

/**
 * Fills one line and tidies it. A line with no merge fields is left exactly as written. A line with merge fields gets:
 * doubled spaces collapsed, no space before , . ; : ! ?, doubled commas merged, empty brackets removed. If every merge field on
 * the line was empty and what is left is nothing, or ends in a colon or dash (a label with no value, like "Amount:"), the
 * whole line is dropped, so there is no gap and no dangling label.
 */
function fillLine(line: string, values: Record<string, string>, multiline: boolean, empty: Set<string>): string | null {
  let had = false;
  let filled = false;
  const out = line.replace(TOKEN, (_all, raw: string) => {
    had = true;
    const key = String(raw).trim().toLowerCase();
    const v = key ? clean(values[key], multiline) : '';
    if (v) filled = true;
    else empty.add(key || '(blank)');
    return v;
  });
  if (!had) return line;
  const tidy = out
    .replace(/[ \t]+/g, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/,(\s*,)+/g, ',')
    .replace(/^[ \t]*[,;:]\s*/, '')
    .trim();
  if (!filled && (!/[\p{L}\p{N}]/u.test(tidy) || /[:\-–—]$/.test(tidy))) return null;
  return tidy;
}

export type Merged = { text: string; empty: string[] };

/** Fills a body: line by line, then no run of blank lines longer than one, and no blank lines at either end. */
export function mergeBody(template: string, values: Record<string, string>, max: number = MAX_RENDERED_BODY): Merged {
  const empty = new Set<string>();
  const lines: string[] = [];
  for (const l of template.replace(/\r\n?/g, '\n').split('\n')) {
    const r = fillLine(l, values, true, empty);
    if (r !== null) lines.push(r);
  }
  return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max), empty: [...empty] };
}

/** Fills a subject: one line. */
export function mergeSubject(template: string, values: Record<string, string>): Merged {
  const empty = new Set<string>();
  const r = fillLine(template.replace(/\s+/g, ' ').trim(), values, false, empty) ?? '';
  return { text: r.trim().slice(0, MAX_SUBJECT), empty: [...empty] };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-31" as 31 Dec 2026. Anything that is not such a date gives nothing. */
export function dayText(iso: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return '';
  return `${m[3]} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** A moment as a day in India: 21 Dec 2026. */
export function istDay(d: Date | string): string {
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(t);
  const p = (k: string) => parts.find((x) => x.type === k)?.value ?? '';
  return dayText(`${p('year')}-${p('month')}-${p('day')}`);
}

/** Paise as rupees in lakh and crore grouping: ₹1,67,880, or ₹1,67,880.50 when there are paise. Nothing for an empty amount. */
export function rupeeText(paise: unknown): string {
  if (paise === null || paise === undefined || paise === '') return '';
  const n = Number(paise);
  if (!Number.isFinite(n)) return '';
  const rupees = n / 100;
  const whole = Number.isInteger(rupees);
  return `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(rupees)}`;
}
