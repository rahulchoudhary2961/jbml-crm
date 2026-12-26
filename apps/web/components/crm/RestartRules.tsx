'use client';

import { Button, confirmAction } from '@/components/ui';
import { api } from '@/lib/api';
import type { AutoEntity } from '@/lib/automation';
import { useBulkRun, type BatchResult, type BulkJob } from '@/lib/bulk-run';
import { BulkProgress } from './BulkProgress';

const NOUN: Record<AutoEntity, string> = { lead: 'lead', deal: 'deal', quote: 'quote', invoice: 'invoice', item: 'item' };

export interface RestartScope {
  entity: AutoEntity;
  /** Items: their record type. */
  recordTypeId?: string;
  /** The ticked records, or the filters of the list for "all matching". */
  ids?: string[];
  filter?: Record<string, unknown>;
}

/**
 * "Restart automation rules" (CRM-44) as a group action. A list that already draws its own useBulkRun gives this to `start`; any other
 * list uses <RestartRules> and <RestartProgress> below.
 */
export function restartJob({ entity, recordTypeId, ids, filter }: RestartScope): BulkJob {
  const body = { entity, record_type_id: recordTypeId };
  const noun = NOUN[entity];
  return {
    label: 'Restarting automation rules',
    noun,
    doneText: (n) => `Rules restarted on ${n.toLocaleString('en-IN')} ${n === 1 ? noun : `${noun}s`}. They run in the next few seconds.`,
    ids: filter ? () => api<{ ids: string[]; total: number }>('/automation/restart/ids', { method: 'POST', body: { ...body, filter } }) : ids ?? [],
    run: (batch) => api<BatchResult>('/automation/restart', { method: 'POST', body: { ...body, ids: batch } }),
    // A rule may send a message or make a task: a batch whose answer was lost is not sent again by itself.
    repeatable: false,
  };
}

export const confirmRestart = (count: number, noun: string) =>
  confirmAction(`Restart automation rules on ${count.toLocaleString('en-IN')} ${count === 1 ? noun : `${noun}s`}? The rules of the stage each one is on run again from the first, also those that already ran: messages and tasks are made again. Rules still waiting are stopped.`, { confirmLabel: 'Restart rules' });

const keyOf = (s: Pick<RestartScope, 'entity' | 'recordTypeId'>) => `restart:${s.entity}:${s.recordTypeId ?? ''}`;

/** The button for a list's bulk bar. `count`: how many records it is about. */
export function RestartRules({ count, onStarted, ...scope }: RestartScope & { count: number; onStarted?: () => void }) {
  const { start, busy } = useBulkRun(keyOf(scope));
  const go = async () => {
    if ((await confirmRestart(count, NOUN[scope.entity])) && start(restartJob(scope))) onStarted?.();
  };
  return <Button size="sm" disabled={!count || busy} onClick={() => void go()}>Restart automation rules</Button>;
}

/** Its progress and result. Put it outside the bulk bar, which goes away with the selection. */
export function RestartProgress({ onEnded, ...scope }: Pick<RestartScope, 'entity' | 'recordTypeId'> & { onEnded?: () => void }) {
  const { run, stop, resume, dismiss } = useBulkRun(keyOf(scope), onEnded);
  return <BulkProgress run={run} onStop={stop} onResume={resume} onDismiss={dismiss} />;
}
