'use client';

import { useEffect, useRef } from 'react';
import { cn } from '@/components/ui/cn';

export interface RowAction {
  label: string;
  onSelect: () => void;
  danger?: boolean;
}

/** The "⋯" menu on a list row (Bitrix24's row menu, crm-modules.md §2.0). Closes on Escape and on a click anywhere else. */
export function RowMenu({ name, actions }: { name: string; actions: RowAction[] }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    document.addEventListener('click', h);
    return () => document.removeEventListener('click', h);
  }, []);
  return (
    <details
      ref={ref}
      className="relative"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !ref.current?.open) return;
        ref.current.open = false;
        ref.current.querySelector('summary')?.focus();
      }}
    >
      <summary aria-label={`Actions for ${name}`} className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded hover:bg-surface-subtle">
        <span aria-hidden>⋯</span>
      </summary>
      <ul className="absolute right-0 z-10 mt-1 w-48 rounded-md border border-line bg-surface p-1 text-sm shadow-md">
        {actions.map((a) => (
          <li key={a.label}>
            <button
              type="button"
              className={cn('block w-full rounded px-2 py-1.5 text-left hover:bg-surface-subtle', a.danger && 'text-danger-text')}
              onClick={() => {
                // A dialog the action opens gives the focus back to what had it: the menu's own button, not this hidden choice.
                ref.current?.querySelector('summary')?.focus();
                if (ref.current) ref.current.open = false;
                a.onSelect();
              }}
            >
              {a.label}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
