'use client';

import { useCrmLists } from '@/lib/crm-lists';

/** Loads the company's dropdown lists as soon as a workspace page opens, so a form's dropdown is never empty when it appears. */
export function WarmLists() {
  useCrmLists();
  return null;
}
