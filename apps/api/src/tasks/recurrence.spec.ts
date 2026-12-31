import { describe, expect, it } from 'vitest';
import { cleanRepeat, nextDate, type Repeat } from './recurrence.js';

const dates = (raw: Record<string, unknown>, from: string, n: number) => {
  const r = cleanRepeat(raw, '2026-01-01') as Repeat;
  const out: (string | null)[] = [];
  let d: string | null = from;
  for (let i = 0; i < n && d; i++) out.push((d = nextDate(r, d)));
  return out;
};

describe('Recurring dates (TSK-07)', () => {
  it('daily, counted from the first day', () => {
    expect(dates({ kind: 'daily', every: 3, start: '2026-12-26' }, '2026-12-25', 3)).toEqual(['2026-12-26', '2026-12-29', '2027-01-01']);
    expect(dates({ kind: 'daily', every: 3, start: '2026-12-26' }, '2026-12-30', 1)).toEqual(['2027-01-01']);
  });
  it('weekly on chosen days, every other week', () => {
    // 28 Dec 2026 is a Monday.
    expect(dates({ kind: 'weekly', every: 2, weekdays: [1, 5], start: '2026-12-30' }, '2026-12-29', 3)).toEqual(['2027-01-01', '2027-01-11', '2027-01-15']);
  });
  it('monthly by date keeps the last day in short months, and by weekday', () => {
    expect(dates({ kind: 'monthly', day: 31, start: '2027-01-31' }, '2027-01-30', 4)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    expect(dates({ kind: 'monthly', nth: 2, weekday: 6, start: '2027-01-01' }, '2026-12-31', 2)).toEqual(['2027-01-09', '2027-02-13']);
    expect(dates({ kind: 'monthly', nth: 5, weekday: 1, start: '2027-01-01' }, '2026-12-31', 2)).toEqual(['2027-01-25', '2027-02-22']);
  });
  it('yearly, 29 February included, and stops at its end', () => {
    expect(dates({ kind: 'yearly', month: 2, day: 29, start: '2027-01-01' }, '2026-12-31', 2)).toEqual(['2027-02-28', '2028-02-29']);
    expect(dates({ kind: 'daily', start: '2026-12-26', end_kind: 'on', end_date: '2026-12-27' }, '2026-12-25', 5)).toEqual(['2026-12-26', '2026-12-27', null]);
  });
  it('refuses what it cannot follow', () => {
    for (const bad of [{ kind: 'hourly' }, { kind: 'weekly', weekdays: [] }, { kind: 'daily', every: 0 }, { kind: 'daily', time: '25:00' }, { kind: 'daily', end_kind: 'on', start: '2027-01-02', end_date: '2027-01-01' }]) expect(() => cleanRepeat(bad, '2026-01-01')).toThrow();
  });
});
