'use client';

import { useRef, useState, type ReactNode } from 'react';

/** Puts the focus back on a card that moved to another column: it is drawn anew there, so the browser forgets where the person was. */
function followCard(cardId: string, tries = 12) {
  setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const target = document.querySelector<HTMLElement>(`[data-card="${cardId}"] :is(a, button)`);
    if (target) target.focus();
    else if (tries > 0) followCard(cardId, tries - 1);
  }, 150);
}

/**
 * A dropdown that acts when something is chosen, such as "Move to" on a board card. Browsers report a choice at every press of an arrow
 * key, which would move the record through each stage on the way: from the keyboard the choice counts on Enter or on leaving the
 * dropdown, and Escape drops it.
 */
export function MoveSelect({ label, value, onMove, cardId, disabled, className, children }: { label: string; value: string; onMove: (value: string) => unknown; cardId?: string; disabled?: boolean; className?: string; children: ReactNode }) {
  const [draft, setDraft] = useState<string | null>(null);
  const byKey = useRef(false);
  const commit = (next: string | null, follow: boolean) => {
    setDraft(null);
    if (next === null || next === value) return;
    void Promise.resolve(onMove(next)).then(() => {
      if (follow && cardId) followCard(cardId);
    });
  };
  return (
    <select
      aria-label={label}
      className={className}
      disabled={disabled}
      value={draft ?? value}
      onPointerDown={() => {
        byKey.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && draft !== null) {
          e.preventDefault();
          commit(draft, true);
        } else if (e.key === 'Escape' && draft !== null) {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        } else {
          // Alt with an arrow opens the list, where one choice is made; other keys change the value step by step.
          byKey.current = !e.altKey && (/^(Arrow|Home|End|Page)/.test(e.key) || e.key.length === 1);
        }
      }}
      onChange={(e) => {
        // One key press explains one change: a later one without a key (a click, assistive software) is a choice.
        const stepped = byKey.current;
        byKey.current = false;
        if (stepped) setDraft(e.target.value);
        else commit(e.target.value, true);
      }}
      onBlur={() => commit(draft, false)}
    >
      {children}
    </select>
  );
}
