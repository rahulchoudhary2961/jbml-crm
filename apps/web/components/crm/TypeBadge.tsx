'use client';

import { cn } from '@/components/ui/cn';
import { colorOf, ICONS, type RecordType } from '@/lib/record-types';

/** The badge of a type: its icon on its colour. */
export function TypeBadge({ type, size = 'md' }: { type: Pick<RecordType, 'icon' | 'color' | 'name'>; size?: 'sm' | 'md' }) {
  const Icon = ICONS[type.icon] ?? ICONS.file;
  const c = colorOf(type.color);
  return (
    <span aria-hidden className={cn('inline-flex shrink-0 items-center justify-center rounded-md', c.bg, c.fg, size === 'md' ? 'h-8 w-8' : 'h-6 w-6')}>
      <Icon size={size === 'md' ? 16 : 14} strokeWidth={1.75} />
    </span>
  );
}

