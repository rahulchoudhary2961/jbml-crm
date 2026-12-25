'use client';

import type { ReactNode } from 'react';
import { AskAdmin } from './AskAdmin';
import { StateBox } from '@/app/(workspace)/tasks/task-ui';
import { can, useAccess, type Entity } from '@/lib/access';

/**
 * The PRD's "no access" state for a whole page (ADM-05): shown when the person's roles allow viewing none of these kinds
 * of record. The database returns nothing to them anyway; without this the page would look like an empty company.
 */
export function RequireView({ any, what, children }: { any: Entity[]; what: string; children: ReactNode }) {
  const access = useAccess();
  if (access && !any.some((entity) => can(access, entity, 'read'))) {
    return <StateBox title="You don't have access">Your role does not let you view {what}. Ask <AskAdmin /> if you need to.</StateBox>;
  }
  return <>{children}</>;
}
