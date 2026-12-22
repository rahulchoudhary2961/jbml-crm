'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * A small card about a record, shown while the pointer or keyboard focus rests on its name (Bitrix24's mini card, crm-modules.md §2.18).
 * It shows only what the list already loaded, so it asks the server for nothing and shows nothing the row's reader could not see.
 * It is drawn on the page body because a table that scrolls sideways would cut it off.
 */
export function HoverCard({ rows, children }: { rows: [label: string, value: ReactNode][]; children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const id = useId();

  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setAt(null);
  };
  const show = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      // Above the name when there is little room under it.
      setAt(window.innerHeight - r.bottom < 240 ? { left: r.left, bottom: window.innerHeight - r.top + 4 } : { left: r.left, top: r.bottom + 4 });
    }, 400);
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useEffect(() => {
    if (!at) return;
    const close = () => setAt(null);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', key);
    };
  }, [at]);

  const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false);
  return (
    <span ref={anchor} className="inline-block" aria-describedby={at ? id : undefined} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} onClick={hide}>
      {children}
      {at &&
        shown.length > 0 &&
        createPortal(
          <div id={id} role="tooltip" style={at} className="pointer-events-none fixed z-20 w-72 rounded-lg border border-line bg-surface p-3 text-sm shadow-md">
            <dl className="flex flex-col gap-1">
              {shown.map(([label, value]) => (
                <div key={label} className="flex gap-2">
                  <dt className="w-24 shrink-0 text-ink-500">{label}</dt>
                  <dd className="min-w-0 break-words text-ink">{value}</dd>
                </div>
              ))}
            </dl>
          </div>,
          document.body,
        )}
    </span>
  );
}
