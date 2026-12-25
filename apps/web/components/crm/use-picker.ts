'use client';

import { useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';

/**
 * The keyboard side of a "type to find" field: arrow keys walk the matches, Enter picks one, Escape closes only the list (not the
 * dialog around it), and leaving the field closes it. Focus stays in the field; the match in hand is named by aria-activedescendant.
 * `ready` is false while the matches shown belong to earlier typing, so that Enter never picks a record that was not asked for.
 */
export function usePicker({ open, setOpen, ready }: { open: boolean; setOpen: (open: boolean) => void; ready: boolean }) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  const at = open && ready ? active : -1;
  const close = () => {
    setActive(-1);
    setOpen(false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return setOpen(true);
      const options = ready ? (list.current?.querySelectorAll('[role=option]') ?? []) : [];
      if (options.length === 0) return;
      const next = e.key === 'ArrowDown' ? (at + 1) % options.length : at <= 0 ? options.length - 1 : at - 1;
      setActive(next);
      options[next].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && open) {
      // Enter in an open list never sends the form: that would save it without the record being looked for.
      e.preventDefault();
      if (at >= 0) list.current?.querySelectorAll<HTMLElement>('[role=option]')[at]?.click();
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  return {
    close,
    /** Call when the text changes: what was in hand belonged to the matches before it. */
    typed: () => {
      setActive(-1);
      setOpen(true);
    },
    input: {
      role: 'combobox' as const,
      autoComplete: 'off',
      'aria-autocomplete': 'list' as const,
      'aria-expanded': open,
      'aria-controls': `${id}-list`,
      'aria-activedescendant': at >= 0 ? `${id}-${at}` : undefined,
      onFocus: () => setOpen(true),
      onBlur: close,
      onKeyDown,
    },
    list: {
      ref: list,
      id: `${id}-list`,
      role: 'listbox' as const,
      // A click in the list must not take the focus out of the field, which would close the list before the click lands.
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
    },
    option: (index: number, selected = false) => ({ id: `${id}-${index}`, role: 'option' as const, tabIndex: -1, 'aria-selected': selected, 'data-active': index === at || undefined }),
  };
}

/** How the match in hand looks. */
export const ACTIVE_OPTION = 'data-[active]:bg-surface-subtle data-[active]:ring';
