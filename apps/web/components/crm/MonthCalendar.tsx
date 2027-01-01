'use client';

import { useState } from 'react';
import { Button } from '@/components/ui';
import { cn } from '@/components/ui/cn';

export interface CalItem {
  id: string;
  label: string;
  /** Whether this chip can be dragged to another day (a date field a person may edit). */
  draggable?: boolean;
}
export interface CalDay {
  total: number;
  items: CalItem[];
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "2026-12" for the month a date falls in, in India time. */
export function istMonth(d = new Date()): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
}
/** First and last day of "2026-12", as 2026-12-01 and 2026-12-31. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}
/** A date in India time as 2026-12-18. */
export function istDay(iso: string | Date): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/**
 * A month of records placed on a date field (CRM-33): weeks run Monday to Sunday, days are India time. A day shows its first few
 * records and "+N more", which opens the whole day's list. A record on a date field someone may edit can be dragged to another day.
 */
export function MonthCalendar({
  month,
  onMonth,
  days,
  onOpen,
  onMore,
  onMove,
}: {
  month: string;
  onMonth: (m: string) => void;
  days: Record<string, CalDay>;
  onOpen: (id: string) => void;
  onMore: (day: string) => void;
  onMove?: (id: string, toDay: string) => void;
}) {
  const [over, setOver] = useState<string | null>(null);
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // blank cells before the 1st, Monday first
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  while (cells.length % 7) cells.push(null);
  const today = istDay(new Date());
  const title = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first);
  return (
    <section aria-label={`Calendar, ${title}`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" aria-label="Previous month" onClick={() => onMonth(shiftMonth(month, -1))}>
          ←
        </Button>
        <h3 className="min-w-40 text-center text-md font-semibold">{title}</h3>
        <Button size="sm" aria-label="Next month" onClick={() => onMonth(shiftMonth(month, 1))}>
          →
        </Button>
        <Button size="sm" onClick={() => onMonth(istMonth())}>
          This month
        </Button>
      </div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[56rem] grid-cols-7 gap-px rounded-lg border border-line bg-line">
          {WEEKDAYS.map((d) => (
            <div key={d} className="bg-surface-subtle px-2 py-1 text-sm font-medium text-ink-500">
              {d}
            </div>
          ))}
          {cells.map((day, i) =>
            day === null ? (
              <div key={`b${i}`} className="min-h-24 bg-surface-subtle" />
            ) : (
              <div
                key={day}
                aria-label={day}
                onDragOver={(e) => {
                  if (!onMove) return;
                  e.preventDefault();
                  setOver(day);
                }}
                onDragLeave={() => setOver((o) => (o === day ? null : o))}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const id = e.dataTransfer.getData('text/plain');
                  if (id && onMove) onMove(id, day);
                }}
                className={cn('flex min-h-24 flex-col gap-1 bg-surface p-1', day === today && 'bg-info-faint', over === day && 'bg-info-subtle')}
              >
                <span className={cn('text-xs', day === today ? 'font-semibold text-info-strong' : 'text-ink-500')}>{Number(day.slice(8))}</span>
                {(days[day]?.items ?? []).map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    draggable={!!onMove && it.draggable}
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', it.id)}
                    onClick={() => onOpen(it.id)}
                    title={it.label}
                    className="truncate rounded-sm bg-surface-subtle px-1 text-left text-xs text-ink hover:bg-info-subtle"
                  >
                    {it.label}
                  </button>
                ))}
                {(days[day]?.total ?? 0) > (days[day]?.items.length ?? 0) && (
                  <button type="button" className="text-left text-xs text-primary hover:underline" onClick={() => onMore(day)}>
                    +{(days[day]!.total - days[day]!.items.length).toLocaleString('en-IN')} more
                  </button>
                )}
              </div>
            ),
          )}
        </div>
      </div>
    </section>
  );
}
