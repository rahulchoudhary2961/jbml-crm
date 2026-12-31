'use client';

import { useCallback, useEffect, useRef } from 'react';
import { api } from './api';

type Key = 'default_lead_view' | 'default_deal_view' | 'default_invoice_view';

/**
 * How a list opens (CRM settings), for someone who has not picked a layout and has no default view of their own.
 * Call chosen() when the person or one of their views picks a layout; initial() is what "no view" goes back to.
 */
export function useCompanyLayout(key: Key, fallback: 'list' | 'board', setLayout: (l: 'list' | 'board') => void) {
  const company = useRef(fallback);
  const picked = useRef(false);
  useEffect(() => {
    api<Partial<Record<Key, 'list' | 'board'>>>('/crm-settings')
      .then((s) => {
        company.current = s[key] ?? fallback;
        if (!picked.current) setLayout(company.current);
      })
      .catch(() => {});
  }, [key, fallback, setLayout]);
  const chosen = useCallback(() => {
    picked.current = true;
  }, []);
  const initial = useCallback(() => company.current, []);
  return { chosen, initial };
}
