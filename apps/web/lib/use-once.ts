'use client';

import { useCallback, useRef, useState } from 'react';

/**
 * Runs an action only once at a time, so a double click or a second Enter while
 * the request is in flight can't create two records (two invoices, two groups…).
 * The ref blocks repeats in the same tick, before React re-renders the button disabled.
 */
export function useOnce() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setBusy(true);
    try {
      return await fn();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return [busy, run] as const;
}
