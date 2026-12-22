import { describe, it, expect } from 'vitest';
import { cleanConditions, meets, type Condition } from '../src/automation/conditions.js';
import { cleanTiming, describeTiming, dueAt, istParts, istToUtc, toWorkingTime, DEFAULT_SCHEDULE } from '../src/automation/timing.js';
import { fill } from '../src/automation/values.js';

/** The parts of the automation engine that need no database (CRM-44): IST time, working hours, conditions and values. */
describe('Automation timing (IST)', () => {
  const base = new Date('2030-03-10T06:00:00Z');
  const input = (record: Record<string, unknown> = {}) => ({ base, record, schedule: DEFAULT_SCHEDULE, daysOff: new Set<string>() });

  it('reads and writes India time exactly', () => {
    expect(istToUtc('2030-03-14', '10:00').toISOString()).toBe('2030-03-14T04:30:00.000Z');
    expect(istParts(new Date('2030-03-14T18:30:00Z'))).toEqual({ date: '2030-03-15', time: '00:00', dow: 5 });
  });

  it('1 day before the close date at 10:00 is 04:30 UTC the day before', () => {
    const t = cleanTiming({ kind: 'date', field: 'expected_close_date', amount: 1, unit: 'days', direction: 'before', at: '10:00' }, ['expected_close_date']);
    expect(dueAt(t, input({ expected_close_date: '2030-03-15' }))).toEqual({ at: new Date('2030-03-14T04:30:00Z') });
    expect(describeTiming(t)).toBe('1 day before the expected close date at 10:00');
    expect(dueAt(t, input({}))).toEqual({ error: 'The record has no expected close date' });
  });

  it('after a timestamp, in hours', () => {
    const t = cleanTiming({ kind: 'date', field: 'created_at', amount: 3, unit: 'hours', direction: 'after' }, ['created_at']);
    expect(dueAt(t, input({ created_at: new Date('2030-01-01T00:00:00Z') }))).toEqual({ at: new Date('2030-01-01T03:00:00Z') });
  });

  it('refuses a delay under 10 minutes and other mistakes', () => {
    expect(() => cleanTiming({ kind: 'delay', amount: 9, unit: 'minutes' }, [])).toThrow('at least 10 minutes');
    expect(cleanTiming({ kind: 'delay', amount: 10, unit: 'minutes' }, [])).toMatchObject({ kind: 'delay', amount: 10 });
    expect(() => cleanTiming({ kind: 'date', field: 'nope', amount: 1, unit: 'days' }, ['created_at'])).toThrow('date field');
    expect(() => cleanTiming({ kind: 'exact', exact: '15/01/2030' }, [])).toThrow('2027-01-15T10:00');
    expect(() => cleanTiming({ kind: 'later' }, [])).toThrow('Choose when');
  });

  it('keeps to working hours and moves off days off to the next working day', () => {
    const s = { days: [1, 2, 3, 4, 5], start: '09:30', end: '18:00' };
    const off = new Set(['2030-03-18']);
    // Saturday 16 Mar 08:00 -> Tuesday 19 Mar 09:30 (Sunday is off, Monday is a holiday).
    expect(toWorkingTime(istToUtc('2030-03-16', '08:00'), s, off, { hours: true })).toEqual(istToUtc('2030-03-19', '09:30'));
    // Before hours -> the start; after hours -> the next working day.
    expect(toWorkingTime(istToUtc('2030-03-19', '07:00'), s, off, { hours: true })).toEqual(istToUtc('2030-03-19', '09:30'));
    expect(toWorkingTime(istToUtc('2030-03-19', '18:00'), s, off, { hours: true })).toEqual(istToUtc('2030-03-20', '09:30'));
    expect(toWorkingTime(istToUtc('2030-03-19', '12:15'), s, off, { hours: true })).toEqual(istToUtc('2030-03-19', '12:15'));
    // Only the day: a working day keeps its time.
    expect(toWorkingTime(istToUtc('2030-03-19', '22:00'), s, off, { hours: false })).toEqual(istToUtc('2030-03-19', '22:00'));
  });
});

describe('Automation conditions', () => {
  it('refuses a condition with nothing to compare with', () => {
    for (const c of [{ field: 'value', op: 'eq', value: '' }, { field: 'value', op: 'in', value: [] }, { field: 'value', op: 'between', value: 1, value2: '' }]) {
      expect(() => cleanConditions([[c]], ['value'])).toThrow('Give each condition a value');
    }
    expect(cleanConditions([[{ field: 'value', op: 'empty' }]], ['value'])).toHaveLength(1);
  });

  const rec = { name: 'Big Order', value: 500000, source: 'Web', tags: ['a', 'b'], expected_close_date: '2030-03-15', empty: '', custom: { region: 'South' } };
  const one = (c: Condition) => meets([[c]], rec, new Date('2030-01-01T06:00:00Z'));

  it('has every operator', () => {
    expect(one({ field: 'empty', op: 'empty' })).toBe(true);
    expect(one({ field: 'name', op: 'empty' })).toBe(false);
    expect(one({ field: 'name', op: 'not_empty' })).toBe(true);
    expect(one({ field: 'source', op: 'eq', value: 'web' })).toBe(true);
    expect(one({ field: 'source', op: 'ne', value: 'Web' })).toBe(false);
    expect(one({ field: 'source', op: 'in', value: ['Phone', 'Web'] })).toBe(true);
    expect(one({ field: 'source', op: 'not_in', value: ['Phone', 'Web'] })).toBe(false);
    expect(one({ field: 'name', op: 'contains', value: 'order' })).toBe(true);
    expect(one({ field: 'name', op: 'not_contains', value: 'order' })).toBe(false);
    expect(one({ field: 'value', op: 'gt', value: 499999 })).toBe(true);
    expect(one({ field: 'value', op: 'lt', value: 500000 })).toBe(false);
    expect(one({ field: 'value', op: 'gte', value: 500000 })).toBe(true);
    expect(one({ field: 'value', op: 'lte', value: 400000 })).toBe(false);
    expect(one({ field: 'expected_close_date', op: 'between', value: '2030-03-01', value2: '2030-03-31' })).toBe(true);
    expect(one({ field: 'tags', op: 'in', value: ['b'] })).toBe(true);
    expect(one({ field: 'custom.region', op: 'eq', value: 'South' })).toBe(true);
  });

  it('checks AND before OR', () => {
    const t = { field: 'source', op: 'eq' as const, value: 'Web' };
    const f = { field: 'source', op: 'eq' as const, value: 'Phone' };
    // (false AND true) OR true -> true; (true AND false) OR false -> false.
    expect(meets([[f, t], [t]], rec, new Date())).toBe(true);
    expect(meets([[t, f], [f]], rec, new Date())).toBe(false);
    expect(meets([], rec, new Date())).toBe(true);
  });

  it('a time range sits within one day; two ranges cross midnight', () => {
    expect(() => cleanConditions([[{ field: '$time', op: 'between', value: '22:00', value2: '06:00' }]], [])).toThrow('within one day');
    const night = cleanConditions([[{ field: '$time', op: 'between', value: '22:00', value2: '23:59' }], [{ field: '$time', op: 'between', value: '00:00', value2: '06:00' }]], []);
    expect(meets(night, rec, istToUtc('2030-01-01', '23:00'))).toBe(true);
    expect(meets(night, rec, istToUtc('2030-01-01', '05:59'))).toBe(true);
    expect(meets(night, rec, istToUtc('2030-01-01', '12:00'))).toBe(false);
    expect(() => cleanConditions([[{ field: 'nope', op: 'eq', value: 1 }]], ['name'])).toThrow('no field');
  });
});

describe('Automation timing defaults', () => {
  it('counts a date timing in days when no unit is sent', () => {
    expect(cleanTiming({ kind: 'date', amount: 1, field: 'expected_close_date', direction: 'before' }, ['expected_close_date'])).toMatchObject({ unit: 'days' });
  });
});

describe('Automation values', () => {
  it('fills placeholders from the record, its people and earlier rules', () => {
    const scope = { record: { name: 'Acme', value: 100 }, owner: { name: 'Ann' }, result: { r1: { deal_id: 'd-1' } }, today: '2030-01-01' };
    expect(fill('{{record.name}} for {{owner.name}} on {{today}}', scope)).toBe('Acme for Ann on 2030-01-01');
    expect(fill('{{record.value}}', scope)).toBe(100);
    expect(fill({ id: '{{result.r1.deal_id}}', list: ['{{record.name}}'] }, scope)).toEqual({ id: 'd-1', list: ['Acme'] });
    expect(fill('{{contact.name}}!', scope)).toBe('!');
    // Amounts are paise: rupees inside a text, the number itself when it fills a whole setting.
    expect(fill('Worth {{record.value}}', { ...scope, record: { value: "25000000" } })).toBe('Worth ₹2,50,000');
  });
});
