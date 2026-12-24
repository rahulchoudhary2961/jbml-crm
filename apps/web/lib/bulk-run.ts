'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { ApiError } from './api';

/**
 * Group actions that can be stopped midway (CRM-25). The list of records is fixed first, then sent in batches, one after another. Each
 * batch is all or nothing on the server (or one record at a time, for converting), so closing the page or pressing Stop leaves every
 * record either done or untouched. A run lives outside the page's components: it goes on while the person looks at another screen of the
 * app, and the list shows it again when they come back.
 */
export interface LeftAlone {
  id: string;
  name: string;
  reason: string;
}
export interface BatchResult {
  done: number;
  skipped?: LeftAlone[];
}
export interface BulkJob {
  /** What is happening, for the progress line: "Changing the stage". */
  label: string;
  /** One record, in words: "lead". */
  noun: string;
  /** The plural, when it is not noun + "s": "companies". */
  nouns?: string;
  /** The sentence at the end: (n) => `${n} leads updated.` */
  doneText: (done: number) => string;
  /** The records, or how to get them ("all matching"). `total` is how many matched when only the first ones are taken. */
  ids: string[] | (() => Promise<{ ids: string[]; total: number }>);
  /** Records per request; 100 when not given. Use less for slow actions, so Stop answers quickly. */
  batchSize?: number;
  /** Sends one batch. `runId` is the same for every batch of this run: pass it on as `run`. */
  run: (ids: string[], runId: string) => Promise<BatchResult>;
  /**
   * False when doing the same record twice does harm (a second task). Then a batch whose answer got lost is not sent again,
   * and the summary says those records need a look.
   */
  repeatable?: boolean;
}
export interface BulkRun {
  runId: string;
  label: string;
  noun: string;
  nouns: string;
  doneText: (done: number) => string;
  phase: 'preparing' | 'running' | 'stopping' | 'stopped' | 'failed' | 'finished';
  /** Records in this run, and how many of them have had their turn. */
  total: number;
  handled: number;
  done: number;
  skipped: LeftAlone[];
  /** How many matched, when that is more than this run takes. */
  matching: number;
  /** Records in a batch that was sent but never answered, and that is not safe to send again. */
  unsure: number;
  error: string;
}

const active = (r: BulkRun | null) => !!r && (r.phase === 'preparing' || r.phase === 'running' || r.phase === 'stopping');

interface Entry {
  state: BulkRun;
  job: BulkJob;
  ids: string[] | null;
  next: number;
}
/** One run per list, by the list's name. */
const runs = new Map<string, Entry>();
const listeners = new Set<() => void>();

function warnOnClose(e: BeforeUnloadEvent) {
  e.preventDefault();
}
function patch(entry: Entry, change: Partial<BulkRun>) {
  entry.state = { ...entry.state, ...change };
  if (typeof window !== 'undefined') {
    // Asks "leave this page?" while something is still running; what is done stays done either way.
    window.removeEventListener('beforeunload', warnOnClose);
    if ([...runs.values()].some((r) => active(r.state))) window.addEventListener('beforeunload', warnOnClose);
  }
  for (const l of listeners) l();
}

/** A clear "no" from the server means nothing of the batch was done. No answer, or a broken one, leaves that open. */
const refused = (err: unknown) => err instanceof ApiError && err.status >= 400 && err.status < 500;
const words = (err: unknown) => (err instanceof ApiError ? err.message : 'The server did not answer. Check your connection.');
const stopping = (entry: Entry) => entry.state.phase === 'stopping';

async function work(entry: Entry) {
  const { job } = entry;
  if (!entry.ids) {
    try {
      const list = typeof job.ids === 'function' ? await job.ids() : { ids: job.ids, total: job.ids.length };
      entry.ids = [...new Set(list.ids)];
      patch(entry, { total: entry.ids.length, matching: Math.max(list.total, entry.ids.length) });
    } catch (err) {
      return patch(entry, stopping(entry) ? { phase: 'stopped' } : { phase: 'failed', error: words(err) });
    }
  }
  const ids = entry.ids;
  const size = Math.max(1, job.batchSize ?? 100);
  if (!stopping(entry)) patch(entry, { phase: 'running', error: '' });
  while (entry.next < ids.length) {
    if (stopping(entry)) return patch(entry, { phase: 'stopped' });
    const batch = ids.slice(entry.next, entry.next + size);
    try {
      const r = await job.run(batch, entry.state.runId);
      entry.next += batch.length;
      patch(entry, { handled: entry.next, done: entry.state.done + r.done, skipped: [...entry.state.skipped, ...(r.skipped ?? [])] });
    } catch (err) {
      const lost = job.repeatable === false && !refused(err);
      if (lost) entry.next += batch.length;
      return patch(entry, { phase: 'failed', error: words(err), handled: entry.next, unsure: entry.state.unsure + (lost ? batch.length : 0) });
    }
  }
  patch(entry, { phase: 'finished' });
}

/** False when a run of this list is still going: one at a time. */
export function startBulkRun(key: string, job: BulkJob): boolean {
  if (active(runs.get(key)?.state ?? null)) return false;
  const total = typeof job.ids === 'function' ? 0 : new Set(job.ids).size;
  const entry: Entry = {
    job,
    ids: null,
    next: 0,
    state: {
      runId: crypto.randomUUID(),
      label: job.label,
      noun: job.noun,
      nouns: job.nouns ?? `${job.noun}s`,
      doneText: job.doneText,
      phase: 'preparing',
      total,
      handled: 0,
      done: 0,
      skipped: [],
      matching: total,
      unsure: 0,
      error: '',
    },
  };
  runs.set(key, entry);
  patch(entry, {});
  void work(entry);
  return true;
}
/** Ends after the batch that is on its way: that one is finished, not cut. */
export function stopBulkRun(key: string) {
  const entry = runs.get(key);
  if (entry && active(entry.state)) patch(entry, { phase: 'stopping' });
}
/** Goes on with the records that have not had their turn, as the same run. */
export function resumeBulkRun(key: string) {
  const entry = runs.get(key);
  if (!entry || (entry.state.phase !== 'stopped' && entry.state.phase !== 'failed')) return;
  patch(entry, { phase: entry.ids ? 'running' : 'preparing', error: '' });
  void work(entry);
}
export function dismissBulkRun(key: string) {
  if (active(runs.get(key)?.state ?? null)) return;
  runs.delete(key);
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/**
 * A list's group action: `run` is null when there is none, else its progress and, at the end, its result (draw it with <BulkProgress>).
 * `onEnded` is called when a run finishes, stops or fails while this list is on screen: reload the list there.
 */
export function useBulkRun(key: string, onEnded?: () => void) {
  const get = useCallback(() => runs.get(key)?.state ?? null, [key]);
  const run = useSyncExternalStore(subscribe, get, () => null);
  const busy = active(run);
  const ended = useRef(onEnded);
  const was = useRef(false);
  useEffect(() => {
    ended.current = onEnded;
  });
  useEffect(() => {
    if (was.current && !busy) ended.current?.();
    was.current = busy;
  }, [busy]);
  const start = useCallback((job: BulkJob) => startBulkRun(key, job), [key]);
  const stop = useCallback(() => stopBulkRun(key), [key]);
  const resume = useCallback(() => resumeBulkRun(key), [key]);
  const dismiss = useCallback(() => dismissBulkRun(key), [key]);
  return { run, busy, start, stop, resume, dismiss };
}
