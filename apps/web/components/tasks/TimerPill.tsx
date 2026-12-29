'use client';

import Link from 'next/link';
import { clock, useElapsed, useRunningTimer } from '@/lib/task-timer';

/** Recorded time that goes on counting while a timer runs. */
export function Clock({ since, base = 0 }: { since: string | null | undefined; base?: number }) {
  const s = useElapsed(since) + base;
  return <span className="tabular-nums">{clock(s)}</span>;
}

/** The running timer at the top of every screen, with the way back to its task (TSK-11). */
export function TimerPill() {
  const t = useRunningTimer();
  if (!t) return null;
  return (
    <Link href={`/tasks/${t.id}`} title={`Your timer runs on: ${t.title}`} className="inline-flex h-9 max-w-56 items-center gap-2 rounded-full bg-success-subtle px-3 text-base font-medium text-success-strong hover:underline">
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-success" />
      <span className="hidden truncate xl:inline">{t.title}</span>
      <Clock since={t.started_at} />
    </Link>
  );
}
