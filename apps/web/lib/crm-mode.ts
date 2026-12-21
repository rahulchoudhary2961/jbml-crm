'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

/** CRM mode (CRM-38): work with leads (classic), or without them, where every enquiry is a deal with a contact (simple). */
export type CrmMode = 'classic' | 'simple';

// One request shared by every component on the page; setCrmMode() tells them all after a change in CRM settings.
let current: CrmMode | null = null;
let inflight: Promise<CrmMode> | null = null;
const listeners = new Set<(m: CrmMode) => void>();

function load(): Promise<CrmMode> {
  inflight ??= api<{ crm_mode?: CrmMode }>('/crm-settings')
    .then((s) => {
      current = s.crm_mode === 'simple' ? 'simple' : 'classic';
      listeners.forEach((l) => l(current as CrmMode));
      return current;
    })
    .catch(() => 'classic' as CrmMode)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function setCrmMode(mode: CrmMode) {
  current = mode;
  listeners.forEach((l) => l(mode));
}

/** The company's CRM mode, or null while it loads. */
export function useCrmMode(): CrmMode | null {
  const [mode, setMode] = useState<CrmMode | null>(current);
  useEffect(() => {
    listeners.add(setMode);
    if (current === null) void load();
    else setMode(current);
    return () => {
      listeners.delete(setMode);
    };
  }, []);
  return mode;
}
