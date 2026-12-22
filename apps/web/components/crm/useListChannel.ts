'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * Open tabs tell each other when records changed, so a list never goes stale beside another one (crm-modules.md §3.6). The message
 * carries no data: each tab reloads with its own session, so nothing crosses from one company's sign-in to another's.
 * Returns a function that announces a change made here.
 */
export function useListChannel(name: 'crm-leads' | 'crm-deals' | 'crm-contacts', reload: () => void) {
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(name);
    channel.current = ch;
    ch.onmessage = () => reload();
    return () => {
      ch.close();
      channel.current = null;
    };
  }, [name, reload]);
  return useCallback(() => channel.current?.postMessage('changed'), []);
}
