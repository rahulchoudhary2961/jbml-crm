import { BadRequestException } from '@nestjs/common';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const istToday = (now: Date = new Date()) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** A date range read in IST: [from 00:00, to + 1 day 00:00). Defaults to this financial year so far (April to today). */
export type Period = { from: string; to: string; fromTs: string; toTs: string };

export function parsePeriod(from?: string, to?: string, now: Date = new Date()): Period {
  for (const [v, what] of [[from, 'from'], [to, 'to']] as const) {
    if (v && (!DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)))) throw new BadRequestException(`${what} must look like 2026-12-31`);
  }
  const today = istToday(now);
  const [y, m] = today.split('-').map(Number);
  const f = from || `${m >= 4 ? y : y - 1}-04-01`;
  const t = to || today;
  if (f > t) throw new BadRequestException('"from" is after "to"');
  return { from: f, to: t, fromTs: `${f}T00:00:00+05:30`, toTs: `${addDays(t, 1)}T00:00:00+05:30` };
}

/** The named periods a scheduled report can use, worked out in IST on the day it is sent. */
export function namedPeriod(name: string, now: Date): Period {
  const today = istToday(now);
  const [y, m] = today.split('-').map(Number);
  const iso = (yy: number, mm: number, dd: number) => `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  switch (name) {
    case 'last_7_days':
      return parsePeriod(addDays(today, -6), today, now);
    case 'last_30_days':
      return parsePeriod(addDays(today, -29), today, now);
    case 'this_month':
      return parsePeriod(iso(y, m, 1), today, now);
    case 'last_month': {
      const first = iso(y, m, 1);
      return parsePeriod(iso(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1, 1), addDays(first, -1), now);
    }
    default:
      return parsePeriod(undefined, undefined, now);
  }
}

export const PERIOD_LABEL: Record<string, string> = {
  last_7_days: 'Last 7 days',
  last_30_days: 'Last 30 days',
  this_month: 'This month',
  last_month: 'Last month',
  this_fy: 'This financial year',
};

export function optionalUuid(v: unknown, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !UUID.test(v)) throw new BadRequestException(`${what} is not valid`);
  return v;
}

export const formatDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return `${String(d).padStart(2, '0')} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
};

/** ₹1,67,880 from paise (lakh and crore grouping). */
export function rupees(paise: number | string | null | undefined): string {
  const whole = Math.round(Number(paise ?? 0) / 100);
  const neg = whole < 0;
  const s = String(Math.abs(whole));
  const head = s.slice(0, -3);
  const grouped = (head ? head.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' : '') + s.slice(-3);
  return `${neg ? '-' : ''}₹${grouped}`;
}
