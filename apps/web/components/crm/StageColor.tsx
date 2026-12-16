'use client';

import { cn } from '@/components/ui/cn';
import type { ChipTone } from '@/components/ui';

/** The colours a stage can have (CRM-27): the design system's chip tones, by key. Written out in full so Tailwind finds each class. */
export const STAGE_COLORS: { key: ChipTone; label: string; dot: string }[] = [
  { key: 'info', label: 'Blue', dot: 'bg-info' },
  { key: 'success', label: 'Green', dot: 'bg-success' },
  { key: 'warning', label: 'Orange', dot: 'bg-warning' },
  { key: 'danger', label: 'Red', dot: 'bg-danger' },
  { key: 'ai', label: 'Purple', dot: 'bg-ai' },
  { key: 'amber', label: 'Amber', dot: 'bg-amber-800' },
  { key: 'neutral', label: 'Grey', dot: 'bg-ink-400' },
];

const isTone = (c: string | null | undefined): c is ChipTone => STAGE_COLORS.some((s) => s.key === c);
/** The chip tone for a stage colour, or the fallback when none is set. */
export const stageTone = (color: string | null | undefined, fallback: ChipTone): ChipTone => (isTone(color) ? color : fallback);

/** A small coloured dot in front of a stage name. */
export function StageDot({ color, className }: { color: string | null | undefined; className?: string }) {
  const c = STAGE_COLORS.find((s) => s.key === color);
  return <span aria-hidden className={cn('inline-block h-2 w-2 shrink-0 rounded-full', c?.dot ?? 'bg-line', className)} />;
}

/** Picks a stage colour, or "Automatic" to follow the kind of stage. */
export function StageColorSelect({ value, onChange, label }: { value: string | null | undefined; onChange: (v: string | null) => void; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <StageDot color={value} />
      <select
        aria-label={label}
        className="h-9 rounded-md border border-line bg-surface px-2 text-base focus-visible:outline-none focus-visible:ring"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
      >
        <option value="">Automatic</option>
        {STAGE_COLORS.map((c) => (
          <option key={c.key} value={c.key}>
            {c.label}
          </option>
        ))}
      </select>
    </span>
  );
}
