'use client';

import { useState } from 'react';
import { Button } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatNumber } from '@/lib/format';
import type { BulkRun, LeftAlone } from '@/lib/bulk-run';

const FEW = 5;

/** The records left alone for one reason: a few names, the rest on request. */
function Reason({ reason, items }: { reason: string; items: LeftAlone[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FEW);
  return (
    <li>
      <span className="font-medium">
        {reason} ({formatNumber(items.length)}):
      </span>{' '}
      {shown.map((x) => x.name).join(', ')}
      {items.length > FEW && (
        <button type="button" aria-expanded={all} className="ml-1 text-primary hover:underline" onClick={() => setAll(!all)}>
          {all ? 'show fewer' : `and ${formatNumber(items.length - FEW)} more`}
        </button>
      )}
    </li>
  );
}

/**
 * The progress and the result of a group action (CRM-25): "120 of 800 done" with a Stop button, then what was done, what was left
 * alone and why, and what was not started. Goes with useBulkRun in lib/bulk-run.ts.
 */
export function BulkProgress({ run, onStop, onResume, onDismiss }: { run: BulkRun | null; onStop: () => void; onResume: () => void; onDismiss: () => void }) {
  if (!run) return null;
  const count = (n: number) => `${formatNumber(n)} ${n === 1 ? run.noun : run.nouns}`;
  if (run.phase === 'preparing' || run.phase === 'running' || run.phase === 'stopping') {
    const ready = run.total > 0;
    return (
      <section aria-label={run.label} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-base">
            <span className="font-medium">{run.label}</span>{' '}
            <span className="tabular-nums text-ink-700">{run.phase === 'stopping' ? 'Stopping after this batch…' : ready ? `${formatNumber(run.handled)} of ${formatNumber(run.total)} done` : 'Making the list…'}</span>
          </p>
          <Button size="sm" onClick={onStop} disabled={run.phase === 'stopping'}>
            Stop
          </Button>
        </div>
        <div
          role="progressbar"
          aria-label={run.label}
          aria-valuemin={0}
          aria-valuemax={run.total || 1}
          aria-valuenow={ready ? run.handled : undefined}
          className="h-2 w-full overflow-hidden rounded-full bg-surface-track"
        >
          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${ready ? (run.handled / run.total) * 100 : 0}%` }} />
        </div>
        <p className="text-sm text-ink-500">You can keep working in the app. If you close this page, what is done stays done and the rest is not touched.</p>
      </section>
    );
  }

  const left = run.total - run.handled;
  const groups = new Map<string, LeftAlone[]>();
  for (const s of run.skipped) groups.set(s.reason, [...(groups.get(s.reason) ?? []), s]);
  const good = run.phase === 'finished' && run.skipped.length === 0 && run.unsure === 0;
  return (
    <section
      aria-label={`${run.label}: result`}
      role={run.phase === 'failed' ? 'alert' : 'status'}
      className={cn('flex flex-col gap-2 rounded-lg border p-3 text-base', good ? 'border-success-line bg-success-subtle' : run.phase === 'failed' ? 'border-danger-line bg-danger-faint' : 'border-warning-line bg-warning-faint')}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 flex-1">
          {run.phase === 'stopped' && <span className="font-medium">Stopped. </span>}
          {run.phase === 'failed' && <span className="font-medium text-danger-strong">{run.error} </span>}
          {run.phase === 'finished' && run.total === 0 ? `No ${run.nouns} to change.` : run.doneText(run.done)}
          {left > 0 && ` ${count(left)} not started.`}
          {run.matching > run.total && ` ${formatNumber(run.matching)} matched; one action takes the first ${formatNumber(run.total)}. Run it again for the rest.`}
        </p>
        <span className="flex gap-2">
          {run.phase !== 'finished' && (left > 0 || run.total === 0) && (
            <Button size="sm" variant="primary" onClick={onResume}>
              {run.phase === 'failed' ? 'Try again' : 'Continue'}
            </Button>
          )}
          <Button size="sm" onClick={onDismiss}>
            Close
          </Button>
        </span>
      </div>
      {run.unsure > 0 && <p className="text-sm">{count(run.unsure)} may or may not be done: the answer never arrived. Check them before you repeat the action.</p>}
      {groups.size > 0 && (
        <div className="text-sm">
          <p>{count(run.skipped.length)} left alone:</p>
          <ul className="ml-4 flex list-disc flex-col gap-1">
            {[...groups].map(([reason, items]) => (
              <Reason key={reason} reason={reason} items={items} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
