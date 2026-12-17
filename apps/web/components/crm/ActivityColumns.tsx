'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui';
import { cn } from '@/components/ui/cn';

/** The columns of the Activities view (CRM-33): where a record's earliest dated to-do falls, in India time, weeks Monday to Sunday. */
export type Bucket = 'overdue' | 'today' | 'this_week' | 'next_week' | 'later' | 'none';
export const BUCKETS: { id: Bucket; label: string }[] = [
  { id: 'overdue', label: 'Overdue' },
  { id: 'today', label: 'Today' },
  { id: 'this_week', label: 'This week' },
  { id: 'next_week', label: 'Next week' },
  { id: 'later', label: 'Later' },
  { id: 'none', label: 'No to-do' },
];
/** The columns a card can be moved to. Not the past, and not out of the plan. */
const TARGETS: Bucket[] = ['today', 'this_week', 'next_week', 'later'];

/** On a Sunday nothing is left of "this week". The server decides for real; this only keeps the screen honest. */
function sundayInIndia(): boolean {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'long' }).format(new Date()) === 'Sunday';
}

/** Why a column cannot take a card, when it cannot. */
export function dropRefusal(to: Bucket): string | null {
  if (to === 'overdue') return 'A to-do cannot be moved into the past. Choose a later column.';
  if (to === 'none') return 'To take a card out of the plan, finish or delete its to-do.';
  if (to === 'this_week' && sundayInIndia()) return 'There are no days left this week. Choose next week.';
  return null;
}

export interface ColumnData<T> {
  id: Bucket;
  /** Every card in the column, by the same rule that picks the cards: not just the ones loaded. */
  total: number;
  cards: T[];
}

/**
 * Records in columns by when their next to-do is due, after Bitrix24's Activities view. Drag a card to another column, or use its
 * "Move to" list (the same thing, from the keyboard). Moving changes the deadline of the record's earliest to-do.
 */
export function ActivityColumns<T extends { id: string }>({
  columns,
  card,
  nameOf,
  canMove,
  onMove,
  onRefuse,
  onMore,
}: {
  columns: ColumnData<T>[];
  card: (item: T) => ReactNode;
  nameOf: (item: T) => string;
  canMove: boolean;
  onMove: (item: T, to: Bucket) => void;
  onRefuse: (reason: string) => void;
  onMore?: (column: Bucket) => void;
}) {
  const [over, setOver] = useState<Bucket | null>(null);
  const find = (id: string) => columns.flatMap((c) => c.cards).find((c) => c.id === id);
  const from = (id: string) => columns.find((c) => c.cards.some((x) => x.id === id))?.id;
  const attempt = (item: T, to: Bucket) => {
    if (from(item.id) === to) return;
    const reason = dropRefusal(to);
    if (reason) return onRefuse(reason);
    onMove(item, to);
  };
  return (
    <div className="flex gap-3 overflow-x-auto pb-2" aria-label="Records by when their next to-do is due">
      {columns.map((col) => {
        const label = BUCKETS.find((b) => b.id === col.id)!.label;
        return (
          <section
            key={col.id}
            aria-label={label}
            onDragOver={(e) => {
              if (!canMove) return;
              e.preventDefault();
              setOver(col.id);
            }}
            onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const item = find(e.dataTransfer.getData('text/plain'));
              if (item && canMove) attempt(item, col.id);
            }}
            className={cn('flex w-64 shrink-0 flex-col gap-2 rounded-lg border border-line bg-surface-subtle p-2', over === col.id && (dropRefusal(col.id) ? 'border-danger-line bg-danger-faint' : 'border-info-line bg-info-faint'))}
          >
            <header className="flex items-center justify-between px-1">
              <h3 className={cn('text-sm font-semibold', col.id === 'overdue' && col.total > 0 && 'text-danger-text')}>{label}</h3>
              <span className="tabular-nums text-sm text-ink-500" aria-label={`${col.total} records`}>
                {col.total}
              </span>
            </header>
            {col.cards.length === 0 ? (
              <p className="px-1 py-2 text-sm text-ink-500">Nothing here.</p>
            ) : (
              col.cards.map((item) => (
                <div
                  key={item.id}
                  draggable={canMove}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', item.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  className={cn('flex flex-col gap-1 rounded-md border border-line bg-surface p-2 text-sm', canMove && 'cursor-grab')}
                >
                  {card(item)}
                  {canMove && (
                    <select
                      aria-label={`Move ${nameOf(item)} to`}
                      className="h-7 rounded-md border border-line bg-surface px-1 text-xs"
                      value=""
                      onChange={(e) => {
                        if (e.target.value) attempt(item, e.target.value as Bucket);
                      }}
                    >
                      <option value="">Move to…</option>
                      {TARGETS.filter((t) => t !== col.id).map((t) => (
                        <option key={t} value={t}>
                          {BUCKETS.find((b) => b.id === t)!.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              ))
            )}
            {col.cards.length < col.total && onMore && (
              <Button size="sm" onClick={() => onMore(col.id)}>
                Show more ({(col.total - col.cards.length).toLocaleString('en-IN')} left)
              </Button>
            )}
          </section>
        );
      })}
    </div>
  );
}
