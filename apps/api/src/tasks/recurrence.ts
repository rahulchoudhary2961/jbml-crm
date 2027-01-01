import { BadRequestException } from '@nestjs/common';
import { addDays } from '../automation/timing.js';

/** When a recurring task makes its copies (TSK-07). Dates and times are India's. */
export type Repeat = {
  kind: 'daily' | 'weekly' | 'monthly' | 'yearly' | 'on_close';
  /** Every so many days, weeks, months or years. */
  every: number;
  /** Weekly: Monday 1 to Sunday 7. */
  weekdays: number[];
  /** Monthly and yearly, on a day of the month: 31 is the last day of a shorter month. */
  day: number | null;
  /** Or on the first to fourth, or last (5), weekday of the month. */
  nth: number | null;
  weekday: number | null;
  month: number | null;
  time: string;
  start: string;
  end_kind: 'never' | 'after' | 'on';
  end_date: string | null;
  max_runs: number | null;
  /** What to do with a date on a day off: make the copy anyway, not at all, or on the next working day. */
  days_off: 'run' | 'skip' | 'next';
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() || 7;
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function cleanRepeat(raw: unknown, today: string, usual = '10:00'): Repeat | null {
  if (raw === null || raw === undefined) return null;
  const r = raw as Record<string, any>;
  const bad = (m: string): never => { throw new BadRequestException(m); };
  const int = (v: unknown, name: string, min: number, max: number) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : bad(`${name}: a whole number from ${min} to ${max}`));
  const date = (v: unknown, name: string) => (typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v)) ? v : bad(`${name} must be a date`));
  if (!['daily', 'weekly', 'monthly', 'yearly', 'on_close'].includes(r.kind)) bad('Choose how often the task repeats');
  const out: Repeat = {
    kind: r.kind, every: int(r.every ?? 1, 'Repeat every', 1, 366), weekdays: [], day: null, nth: null, weekday: null, month: null,
    time: typeof r.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(r.time) ? r.time : r.time === undefined ? usual : bad('The time looks like 10:00'),
    start: r.start ? date(r.start, 'The first day') : today,
    end_kind: ['after', 'on'].includes(r.end_kind) ? r.end_kind : 'never', end_date: null, max_runs: null,
    days_off: ['skip', 'next'].includes(r.days_off) ? r.days_off : 'run',
  };
  if (out.end_kind === 'on') {
    out.end_date = date(r.end_date, 'The last day');
    if (out.end_date! < out.start) bad('The last day is before the first');
  }
  if (out.end_kind === 'after') out.max_runs = int(r.max_runs, 'The number of copies', 1, 10_000);
  if (out.kind === 'weekly') {
    out.weekdays = Array.isArray(r.weekdays) ? [...new Set(r.weekdays as number[])].map((d) => int(d, 'Weekday', 1, 7)).sort((a, b) => a - b) : [];
    if (!out.weekdays.length) bad('Choose at least one day of the week');
  }
  if (out.kind === 'monthly' || out.kind === 'yearly') {
    if (r.nth) {
      out.nth = int(r.nth, 'Which week', 1, 5);
      out.weekday = int(r.weekday, 'Weekday', 1, 7);
    } else out.day = int(r.day ?? Number(out.start.slice(8)), 'The day of the month', 1, 31);
    if (out.kind === 'yearly') out.month = int(r.month ?? Number(out.start.slice(5, 7)), 'The month', 1, 12);
  }
  return out;
}

const inMonth = (r: Repeat, y: number, m: number): string => {
  const last = monthEnd(y, m);
  if (!r.nth) return iso(y, m, Math.min(r.day!, last));
  if (r.nth === 5) {
    let d = iso(y, m, last);
    while (dow(d) !== r.weekday) d = addDays(d, -1);
    return d;
  }
  let d = iso(y, m, 1);
  while (dow(d) !== r.weekday) d = addDays(d, 1);
  return addDays(d, (r.nth - 1) * 7);
};

/** The first date of the rule after `after` (not on it), or null when there is none before its end. Counted from the first day, so nothing drifts. */
export function nextDate(r: Repeat, after: string): string | null {
  if (r.kind === 'on_close') return null;
  const end = r.end_date ?? '9999-12-31';
  const from = after < r.start ? addDays(r.start, -1) : after;
  const ok = (d: string) => d > from && d >= r.start;
  const give = (d: string) => (d <= end ? d : null);
  if (r.kind === 'daily') {
    const gone = Math.floor((Date.parse(from) - Date.parse(r.start)) / 86_400_000);
    return give(gone < 0 ? r.start : addDays(r.start, (Math.floor(gone / r.every) + 1) * r.every));
  }
  if (r.kind === 'weekly') {
    const week0 = addDays(r.start, 1 - dow(r.start));
    let w = Math.max(0, Math.floor((Date.parse(from) - Date.parse(week0)) / (7 * 86_400_000)));
    w -= w % r.every;
    for (;; w += r.every) for (const d of r.weekdays) if (ok(addDays(week0, w * 7 + d - 1))) return give(addDays(week0, w * 7 + d - 1));
  }
  const [y0, m0] = r.start.split('-').map(Number);
  const step = r.kind === 'yearly' ? 12 * r.every : r.every;
  const first = y0 * 12 + ((r.kind === 'yearly' ? r.month! : m0) - 1);
  const [yf, mf] = from.split('-').map(Number);
  let n = Math.max(0, Math.floor((yf * 12 + mf - 1 - first) / step));
  for (;; n++) {
    const at = first + n * step;
    const d = inMonth(r, Math.floor(at / 12), (at % 12) + 1);
    if (ok(d)) return give(d);
  }
}
