'use client';

import { useCrmLists } from '@/lib/crm-lists';
import { useMe } from '@/lib/session';

/** Loads the company's dropdown lists as soon as a workspace page opens, so a form's dropdown is never empty when it appears. */
export function WarmLists() {
  // A guest has no CRM, so its lists are not asked for.
  const me = useMe();
  return me && me.role !== 'guest' ? <Warm /> : null;
}
function Warm() {
  useCrmLists();
  return null;
}
