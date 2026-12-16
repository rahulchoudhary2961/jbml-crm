'use client';

import { Button } from '@/components/ui';
import { cn } from '@/components/ui/cn';

export type PointType = 'work' | 'mobile' | 'home' | 'other';
/** One phone number or email with what kind it is (CRM-28). The first in a list is the primary one. */
export interface Point {
  value: string;
  type: PointType;
}

const TYPES: { key: PointType; label: string }[] = [
  { key: 'work', label: 'Work' },
  { key: 'mobile', label: 'Mobile' },
  { key: 'home', label: 'Home' },
  { key: 'other', label: 'Other' },
];
const control = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

/** The entries to save: blanks left out, values trimmed. */
export function cleanPointList(points: Point[] | undefined | null): Point[] {
  return (points ?? []).map((p) => ({ value: p.value.trim(), type: p.type })).filter((p) => p.value);
}

/** What to show for a record that may only have the single phone or email it had before lists existed. */
export function pointsOf(list: Point[] | undefined | null, single: string | null | undefined): Point[] {
  if (list && list.length) return list.map((p) => ({ value: p.value, type: p.type }));
  return single ? [{ value: single, type: 'work' }] : [];
}

/**
 * Several phone numbers or emails, each with a type, like Bitrix24's lead and contact forms. The first one is
 * the primary one. Not wrapped in a <label>: a click inside a label is passed on to its first control.
 */
export function PointsField({
  kind,
  value,
  onChange,
  max = 10,
}: {
  kind: 'phone' | 'email';
  value: Point[];
  onChange: (v: Point[]) => void;
  max?: number;
}) {
  const noun = kind === 'phone' ? 'phone number' : 'email';
  const title = kind === 'phone' ? 'Phone' : 'Email';
  // An empty field is always there to type into, without being saved as an entry.
  const rows: Point[] = value.length ? value : [{ value: '', type: 'work' }];
  const set = (i: number, patch: Partial<Point>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const last = rows[rows.length - 1];
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-1">
      <span className="text-sm font-medium text-ink-700">{title}</span>
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-2">
          <select aria-label={`${title} ${i + 1} type`} className={cn(control, 'w-24 shrink-0')} value={r.type} onChange={(e) => set(i, { type: e.target.value as PointType })}>
            {TYPES.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
          <input
            aria-label={`${title} ${i + 1}`}
            type={kind === 'phone' ? 'tel' : 'email'}
            className={cn(control, 'min-w-0 flex-1')}
            value={r.value}
            placeholder={kind === 'phone' ? '98765 43210' : 'name@company.in'}
            onChange={(e) => set(i, { value: e.target.value })}
          />
          {(rows.length > 1 || r.value) && (
            <Button size="sm" type="button" aria-label={`Remove ${noun} ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              ×
            </Button>
          )}
        </div>
      ))}
      <div>
        <Button size="sm" type="button" disabled={rows.length >= max || !last.value.trim()} onClick={() => onChange([...rows, { value: '', type: 'mobile' }])}>
          Add another {noun}
        </Button>
        {rows.length >= max && <span className="ml-2 text-sm text-ink-500">Up to {max}.</span>}
      </div>
    </div>
  );
}
