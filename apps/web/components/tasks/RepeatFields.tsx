'use client';

import { fieldBase, Labeled } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { describeRepeat, MONTHS, todayIst, WEEKDAYS, type Repeat } from '@/lib/tasks';

/** `time` is when the company's working day starts. */
export const newRepeat = (time = '10:00'): Repeat => {
  const start = todayIst();
  const weekday = ((new Date(`${start}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
  return { kind: 'weekly', every: 1, weekdays: [weekday], day: Number(start.slice(8)), nth: null, weekday, month: Number(start.slice(5, 7)), time, start, end_kind: 'never', end_date: null, max_runs: null, days_off: 'run' };
};
const KIND: Record<Repeat['kind'], string> = { daily: 'Every few days', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly', on_close: 'When the last one is completed' };
const UNIT: Record<Repeat['kind'], string> = { daily: 'day(s)', weekly: 'week(s)', monthly: 'month(s)', yearly: 'year(s)', on_close: '' };
const NTH = ['First', 'Second', 'Third', 'Fourth', 'Last'];

/** When a recurring task makes its next copy (TSK-07). Times are India time. */
export function RepeatFields({ value: r, onChange }: { value: Repeat; onChange: (r: Repeat) => void }) {
  const set = (p: Partial<Repeat>) => onChange({ ...r, ...p });
  const num = (v: string) => Math.max(1, Math.floor(Number(v)) || 1);
  const onDate = r.kind === 'monthly' || r.kind === 'yearly';
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-medium text-ink-700">Repeats</legend>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Labeled label="How often">
          <select className={cn(fieldBase, 'w-full')} value={r.kind} onChange={(e) => set({ kind: e.target.value as Repeat['kind'] })}>
            {(Object.keys(KIND) as Repeat['kind'][]).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
          </select>
        </Labeled>
        {r.kind !== 'on_close' && (
          <>
            <Labeled label={`Every … ${UNIT[r.kind]}`}>
              <input type="number" min={1} max={366} className={cn(fieldBase, 'w-full')} value={r.every} onChange={(e) => set({ every: num(e.target.value) })} />
            </Labeled>
            <Labeled label="At (IST)">
              <input type="time" required className={cn(fieldBase, 'w-full')} value={r.time} onChange={(e) => set({ time: e.target.value })} />
            </Labeled>
          </>
        )}
      </div>
      {r.kind === 'weekly' && (
        <div className="flex flex-wrap gap-x-4 gap-y-1" role="group" aria-label="Days of the week">
          {WEEKDAYS.map((d, i) => (
            <label key={d} className="flex items-center gap-1 text-base">
              <input type="checkbox" checked={r.weekdays.includes(i + 1)} onChange={(e) => set({ weekdays: e.target.checked ? [...r.weekdays, i + 1].sort() : r.weekdays.filter((x) => x !== i + 1) })} />
              {d.slice(0, 3)}
            </label>
          ))}
        </div>
      )}
      {onDate && (
        <div className="flex flex-wrap items-center gap-2 text-base">
          On
          <select aria-label="Kind of day" className={fieldBase} value={r.nth ? 'nth' : 'day'} onChange={(e) => set(e.target.value === 'nth' ? { nth: 1, weekday: r.weekday ?? 1 } : { nth: null, day: r.day ?? 1 })}>
            <option value="day">day number</option>
            <option value="nth">the</option>
          </select>
          {r.nth ? (
            <>
              <select aria-label="Which week" className={fieldBase} value={r.nth} onChange={(e) => set({ nth: Number(e.target.value) })}>
                {NTH.map((n, i) => <option key={n} value={i + 1}>{n.toLowerCase()}</option>)}
              </select>
              <select aria-label="Weekday" className={fieldBase} value={r.weekday ?? 1} onChange={(e) => set({ weekday: Number(e.target.value) })}>
                {WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
              </select>
            </>
          ) : (
            <input aria-label="Day of the month" type="number" min={1} max={31} className={cn(fieldBase, 'w-20')} value={r.day ?? 1} onChange={(e) => set({ day: Math.min(31, num(e.target.value)) })} />
          )}
          {r.kind === 'yearly' && (
            <>
              of
              <select aria-label="Month" className={fieldBase} value={r.month ?? 1} onChange={(e) => set({ month: Number(e.target.value) })}>
                {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </select>
            </>
          )}
          {!r.nth && (r.day ?? 0) > 28 && <span className="text-sm text-ink-500">A shorter month uses its last day.</span>}
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {r.kind !== 'on_close' && (
          <>
            <Labeled label="First day">
              <input type="date" className={cn(fieldBase, 'w-full')} value={r.start} onChange={(e) => e.target.value && set({ start: e.target.value })} />
            </Labeled>
            <Labeled label="On a day off">
              <select className={cn(fieldBase, 'w-full')} value={r.days_off} onChange={(e) => set({ days_off: e.target.value as Repeat['days_off'] })}>
                <option value="run">Make the task anyway</option>
                <option value="next">Make it on the next working day</option>
                <option value="skip">Skip it</option>
              </select>
            </Labeled>
          </>
        )}
        <Labeled label="Ends">
          <select className={cn(fieldBase, 'w-full')} value={r.end_kind} onChange={(e) => { const k = e.target.value as Repeat['end_kind']; set({ end_kind: k, max_runs: k === 'after' ? (r.max_runs ?? 10) : null, end_date: k === 'on' ? (r.end_date ?? r.start) : null }); }}>
            <option value="never">When I stop it</option>
            <option value="after">After a number of tasks</option>
            <option value="on">On a date</option>
          </select>
        </Labeled>
        {r.end_kind === 'after' && (
          <Labeled label="Number of tasks">
            <input type="number" min={1} max={10000} className={cn(fieldBase, 'w-full')} value={r.max_runs ?? 10} onChange={(e) => set({ max_runs: num(e.target.value) })} />
          </Labeled>
        )}
        {r.end_kind === 'on' && (
          <Labeled label="Last day">
            <input type="date" min={r.start} className={cn(fieldBase, 'w-full')} value={r.end_date ?? ''} onChange={(e) => set({ end_date: e.target.value || null })} />
          </Labeled>
        )}
      </div>
      <p className="text-sm text-ink-500">{describeRepeat(r)}</p>
    </fieldset>
  );
}
