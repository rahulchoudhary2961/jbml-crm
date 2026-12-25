'use client';

import { useRef, type KeyboardEvent } from 'react';
import { cn } from './cn';

/**
 * ❖ Tabs — underlined tabs with an optional count. Arrow keys move between tabs.
 * The caller renders the panel and gives it `role="tabpanel"` and `aria-labelledby={`${idPrefix}-${id}`}`.
 */
export interface TabItem {
  id: string;
  label: string;
  count?: string | number;
}

export interface TabsProps {
  tabs: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** Accessible name of the tab list, e.g. "Lead views". */
  label: string;
  /** Prefix for tab element ids, so panels can point back at them. */
  idPrefix: string;
  className?: string;
}

export function Tabs({ tabs, value, onChange, label, idPrefix, className }: TabsProps) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const next =
      e.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : e.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
      : e.key === 'Home' ? 0
      : e.key === 'End' ? last
      : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next].id);
    refs.current[next]?.focus();
  };

  return (
    <div role="tablist" aria-label={label} className={cn('flex gap-4 overflow-x-auto overflow-y-hidden border-b border-line', className)}>
      {tabs.map((tab, i) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            id={`${idPrefix}-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              '-mb-px inline-flex h-9 items-center gap-1 whitespace-nowrap border-b-2 px-2 text-base',
              'focus-visible:outline-none focus-visible:ring focus-visible:ring-inset',
              selected ? 'border-ink font-semibold text-ink' : 'border-transparent text-ink-500 hover:text-ink',
            )}
          >
            {tab.label}
            {tab.count !== undefined && <span className="text-ink-500">{tab.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
