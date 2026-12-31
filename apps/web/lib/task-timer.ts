'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './tasks';

/** The task the person's timer runs on (TSK-11). One timer per person: starting it elsewhere stops the last one. */
export interface RunningTimer {
  id: string;
  number: number;
  title: string;
  started_at: string;
}
let current: RunningTimer | null = null;
let asked = false;
const listeners = new Set<() => void>();
const put = (t: RunningTimer | null) => {
  current = t;
  for (const l of listeners) l();
};
/** Asks the server which timer runs. Call after anything that can start or stop one, such as completing a task. */
export const refreshTimer = () => api<{ timer: RunningTimer | null }>('/tasks/timer').then((r) => put(r.timer)).catch(() => {});

export function useRunningTimer(): RunningTimer | null {
  const subscribe = useCallback((l: () => void) => {
    listeners.add(l);
    if (!asked) {
      asked = true;
      void refreshTimer();
    }
    return () => void listeners.delete(l);
  }, []);
  // Two tabs share the person's timer: coming back to this one asks again.
  useEffect(() => {
    const on = () => document.visibilityState === 'visible' && void refreshTimer();
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** Seconds since a moment, counted every second; 0 without one. */
export function useElapsed(since: string | null | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  return since ? Math.max(0, Math.floor((now - Date.parse(since)) / 1000)) : 0;
}
/** "0:42:18". */
export const clock = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
