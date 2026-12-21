'use client';

import { useState } from 'react';
import { fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { istToday, presetRange, type Period } from './analytics-view';

/** The period picker the report screens share: presets in IST (financial year from April) or two dates. */
export function usePeriod(initial: Period = 'fy') {
  const [today] = useState(istToday);
  const [period, setPeriod] = useState<Period>(initial);
  const [custom, setCustom] = useState(() => presetRange('month', istToday()));
  const range = period === 'custom' ? custom : presetRange(period, today);
  return { period, setPeriod, custom, setCustom, range };
}

export function PeriodFilter({ state }: { state: ReturnType<typeof usePeriod> }) {
  const { period, setPeriod, custom, setCustom } = state;
  return (
    <>
      <select aria-label="Period" className={cn(fieldBase, 'w-44')} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
        <option value="month">This month</option>
        <option value="last_month">Last month</option>
        <option value="quarter">This quarter</option>
        <option value="fy">This financial year</option>
        <option value="custom">Custom dates</option>
      </select>
      {period === 'custom' && (
        <>
          <input type="date" aria-label="From" className={cn(fieldBase, 'w-40')} value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })} />
          <input type="date" aria-label="To" className={cn(fieldBase, 'w-40')} value={custom.to} min={custom.from} onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })} />
        </>
      )}
    </>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
      Loading {what}…
    </div>
  );
}
