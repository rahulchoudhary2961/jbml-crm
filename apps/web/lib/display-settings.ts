'use client';

import { useEffect, useState } from 'react';
import { api } from './api';
import { timeAgo } from './tasks';

/** CRM settings that change how lists show things, never what is saved. */
export interface Display {
  relative_times: boolean;
  hide_status_days: number | null;
}
const PLAIN: Display = { relative_times: false, hide_status_days: null };

export function useDisplay(): Display {
  const [display, setDisplay] = useState<Display>(PLAIN);
  useEffect(() => {
    api<Partial<Display>>('/crm-settings')
      .then((s) => setDisplay({ relative_times: !!s.relative_times, hide_status_days: s.hide_status_days ?? null }))
      .catch(() => {});
  }, []);
  return display;
}

/** When a record was added or changed: "3 hours ago" if the company asks for it, otherwise as the list already writes it. */
export const when = (display: Display, iso: string | null | undefined, plain: (iso: string) => string) => (iso && display.relative_times ? timeAgo(iso, Date.now()) : plain(iso as string));
