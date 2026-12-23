/**
 * When a rule runs (CRM-44), worked out in India time. IST has no daylight saving, so it is always UTC+05:30 and the arithmetic
 * here is exact: a date and a clock time in India become one instant, and back.
 */
const IST_MS = 330 * 60 * 1000;
const MINUTE = 60 * 1000;
const UNIT_MS = { minutes: MINUTE, hours: 60 * MINUTE, days: 24 * 60 * MINUTE } as const;
export type Unit = keyof typeof UNIT_MS;

export type Timing = {
  kind: 'now' | 'delay' | 'date' | 'exact';
  amount?: number;
  unit?: Unit;
  /** For "before or after a date": the record's date field. */
  field?: string;
  direction?: 'before' | 'after';
  /** Clock time in India, "10:00". */
  at?: string | null;
  /** For "at an exact time": "2027-01-15T10:00" in India. */
  exact?: string;
  /** Keep to company working hours; a day off moves to the next working day. */
  work_hours?: boolean;
  /** Wait for the owner's working day (company working days, and not while the owner is away). */
  owner_day?: boolean;
};

export type Schedule = { days: number[]; start: string; end: string };
export const DEFAULT_SCHEDULE: Schedule = { days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '19:00' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The India date, clock time and weekday (Monday 1 to Sunday 7) of an instant. */
export function istParts(d: Date): { date: string; time: string; dow: number } {
  const s = new Date(d.getTime() + IST_MS).toISOString();
  const dow = new Date(d.getTime() + IST_MS).getUTCDay();
  return { date: s.slice(0, 10), time: s.slice(11, 16), dow: dow === 0 ? 7 : dow };
}

/** The instant of a date and clock time in India. */
export function istToUtc(date: string, time = '00:00'): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - IST_MS);
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** "15 Jan 2027, 10:00 IST". */
export function istLabel(d: Date): string {
  const p = istParts(d);
  const day = new Date(`${p.date}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return `${day}, ${p.time} IST`;
}

/** Checks a timing as the screen sends it, and returns it clean. Throws a plain message on a mistake. */
export function cleanTiming(raw: unknown, dateFields: string[]): Timing {
  const t = (raw && typeof raw === 'object' ? raw : { kind: 'now' }) as Record<string, unknown>;
  const kind = t.kind ?? 'now';
  const flags = { work_hours: t.work_hours === true, owner_day: t.owner_day === true };
  if (kind === 'now') return { kind, ...flags };
  const unit = (t.unit ?? (kind === 'date' ? 'days' : 'minutes')) as Unit;
  if (kind === 'delay' || kind === 'date') {
    if (!(unit in UNIT_MS)) throw new Error('Choose minutes, hours or days');
  }
  const amount = Number(t.amount ?? 0);
  if (kind === 'delay') {
    if (!Number.isInteger(amount) || amount < 1) throw new Error('A delay is a whole number');
    if (amount * UNIT_MS[unit] < 10 * MINUTE) throw new Error('A delay is at least 10 minutes');
    if (amount * UNIT_MS[unit] > 3 * 366 * UNIT_MS.days) throw new Error('A delay is at most 3 years');
    return { kind, amount, unit, ...flags };
  }
  if (kind === 'date') {
    if (typeof t.field !== 'string' || !dateFields.includes(t.field)) throw new Error('Choose a date field of the record');
    if (!Number.isInteger(amount) || amount < 0 || amount > 3650) throw new Error('Before or after: a whole number from 0');
    const direction = t.direction === 'before' ? 'before' : 'after';
    const at = t.at === undefined || t.at === null || t.at === '' ? null : String(t.at as string);
    if (at !== null && !TIME.test(at)) throw new Error('The time looks like 10:00');
    return { kind, amount, unit, field: t.field, direction, at, ...flags };
  }
  if (kind === 'exact') {
    const v = String((t.exact as string) ?? '');
    const [date, time] = v.split('T');
    if (!DATE.test(date ?? '') || !TIME.test((time ?? '').slice(0, 5))) throw new Error('The exact time looks like 2027-01-15T10:00');
    return { kind, exact: `${date}T${time.slice(0, 5)}`, ...flags };
  }
  throw new Error('Choose when the rule runs');
}

/** The company's working-time check for one instant. */
function isWorkingDay(date: string, dow: number, schedule: Schedule, daysOff: Set<string>, awayUntil: string | null) {
  return schedule.days.includes(dow) && !daysOff.has(date) && !(awayUntil && date <= awayUntil);
}

/**
 * Moves an instant into working time: a day off (or the owner's time away) moves to the next working day at the start of the day,
 * before hours moves to the start, after hours to the next working day's start. With `hours` false only the day is checked.
 */
export function toWorkingTime(t: Date, schedule: Schedule, daysOff: Set<string>, opts: { hours: boolean; awayUntil?: string | null }): Date {
  let cur = t;
  for (let i = 0; i < 800; i++) {
    const p = istParts(cur);
    if (!isWorkingDay(p.date, p.dow, schedule, daysOff, opts.awayUntil ?? null)) {
      cur = istToUtc(addDays(p.date, 1), schedule.start);
      continue;
    }
    if (!opts.hours) return cur;
    if (p.time < schedule.start) return istToUtc(p.date, schedule.start);
    if (p.time >= schedule.end) {
      cur = istToUtc(addDays(p.date, 1), schedule.start);
      continue;
    }
    return cur;
  }
  return cur;
}

export type TimingInput = {
  /** When the step's block started: the record entering the stage, or the previous rules finishing. */
  base: Date;
  record: Record<string, unknown>;
  schedule: Schedule;
  daysOff: Set<string>;
  ownerAwayUntil?: string | null;
};

/** The instant a rule is due, or a reason it cannot be worked out (the record has no such date). */
export function dueAt(t: Timing, input: TimingInput): { at: Date } | { error: string } {
  let at: Date;
  if (t.kind === 'now') at = input.base;
  else if (t.kind === 'delay') at = new Date(input.base.getTime() + (t.amount ?? 0) * UNIT_MS[t.unit ?? 'minutes']);
  else if (t.kind === 'exact') {
    const [date, time] = (t.exact ?? '').split('T');
    at = istToUtc(date, time);
  } else {
    const raw = (t.field ?? '').startsWith('custom.') ? (input.record.custom as Record<string, unknown> | undefined)?.[t.field!.slice(7)] : input.record[t.field ?? ''];
    if (raw === null || raw === undefined || raw === '') return { error: `The record has no ${(t.field ?? 'date').replace(/_/g, ' ')}` };
    const anchor = typeof raw === 'string' && DATE.test(raw) ? istToUtc(raw, '00:00') : new Date(raw as string);
    if (Number.isNaN(anchor.getTime())) return { error: `The record's ${(t.field ?? 'date').replace(/_/g, ' ')} is not a date` };
    const shift = (t.amount ?? 0) * UNIT_MS[t.unit ?? 'days'] * (t.direction === 'before' ? -1 : 1);
    at = new Date(anchor.getTime() + shift);
    if (t.at) at = istToUtc(istParts(at).date, t.at);
  }
  if (t.work_hours || t.owner_day) {
    at = toWorkingTime(at, input.schedule, input.daysOff, { hours: t.work_hours === true, awayUntil: t.owner_day ? input.ownerAwayUntil ?? null : null });
  }
  return { at };
}

/** How a timing reads on a card: "Immediately", "After 3 days", "1 day before close date at 10:00". */
export function describeTiming(t: Timing, fieldLabel: (f: string) => string = (f) => f.replace(/_/g, ' ')): string {
  const n = (a: number, u: string) => `${a} ${a === 1 ? u.replace(/s$/, '') : u}`;
  let s: string;
  if (t.kind === 'now') s = 'Immediately';
  else if (t.kind === 'delay') s = `After ${n(t.amount ?? 0, t.unit ?? 'minutes')}`;
  else if (t.kind === 'exact') {
    const [date, time] = (t.exact ?? '').split('T');
    s = `On ${istLabel(istToUtc(date, time))}`;
  } else {
    const what = fieldLabel(t.field ?? '');
    s = (t.amount ?? 0) === 0 ? `On the ${what}` : `${n(t.amount ?? 0, t.unit ?? 'days')} ${t.direction === 'before' ? 'before' : 'after'} the ${what}`;
    if (t.at) s += ` at ${t.at}`;
  }
  if (t.work_hours) s += ', in working hours';
  else if (t.owner_day) s += ", on the owner's working day";
  return s;
}
