'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, StatusChip, confirmAction } from '@/components/ui';
import { RecurringDialog, TakeAgain } from '@/components/crm/RecurringDialog';
import { api } from '@/lib/api';
import { useCurrencies } from '@/lib/currencies';
import { formatDay } from '@/lib/deals';
import { carriesText, everyText, runsOnce, timingText, type RecurringDeal } from '@/lib/recurring';
import type { Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

interface ForDeal {
  template: RecurringDeal | null;
  made_by: { id: string; name: string; run_date: string } | null;
  /** What a repeat started now would carry. */
  deal: Pick<RecurringDeal, 'value' | 'currency' | 'products_count'> | null;
}

/**
 * The "Repeat" box on a deal page (CRM-37): make the deal recurring, see what each new deal gets and when the next one comes, pause, change
 * or stop it. `refreshKey` changes when the deal does, so the box can say that the schedule no longer matches it.
 */
export function RecurringPanel({ dealId, people, canChange, refreshKey, onChanged }: { dealId: string; people: Person[]; canChange: boolean; refreshKey?: string; onChanged: () => void }) {
  const currencies = useCurrencies();
  const [data, setData] = useState<ForDeal | null>(null);
  const [failed, setFailed] = useState('');
  const [dialog, setDialog] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, once] = useOnce();

  const load = useCallback(async () => {
    try {
      setData(await api<ForDeal>(`/recurring-deals/for-deal/${dealId}`));
      setFailed('');
    } catch (err) {
      setFailed(err instanceof Error ? err.message : 'Could not load');
    }
  }, [dealId]);

  useEffect(() => {
    // Loading data from the API when the box opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, refreshKey]);

  const act = async (path: string, method: string, ok: string) => {
    try {
      await api(path, { method });
      setNotice(ok);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not save');
    }
    await load();
    onChanged();
  };

  if (failed) {
    return (
      <section className="flex flex-col gap-2 rounded-lg border border-danger-line bg-danger-faint p-4" role="alert" aria-label="Repeat">
        <p className="text-base text-danger-strong">We couldn&apos;t load the repeat schedule. {failed}</p>
        <Button size="sm" onClick={() => void load()}>Try again</Button>
      </section>
    );
  }
  if (!data) return <section className="rounded-lg border border-line bg-surface p-4 text-base text-ink-500" role="status" aria-label="Repeat">Loading repeat schedule…</section>;

  const t = data.template;
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4" aria-label="Repeat">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-md font-semibold">Repeat</h2>
        <Link href="/deals/recurring" className="text-sm text-primary hover:underline">All recurring deals</Link>
      </div>
      {data.made_by && (
        <p className="text-sm text-ink-500">Made by the recurring deal “{data.made_by.name}” for {formatDay(data.made_by.run_date)}.</p>
      )}
      {t ? (
        <>
          <p className="text-base">
            {runsOnce(t) ? `Once, on ${formatDay(t.start_date)}` : `${everyText(t.every, t.unit)} from ${formatDay(t.start_date)}`}
            {runsOnce(t) ? '' : t.end_kind === 'after' ? `, ${t.max_runs} deals in all` : t.end_kind === 'on' ? `, until ${formatDay(t.end_date)}` : ''}
          </p>
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink-500">
            {t.status === 'paused' && <StatusChip tone="neutral">Paused</StatusChip>}
            {t.status === 'ended' && <StatusChip tone="neutral">Finished</StatusChip>}
            {t.status === 'active' && <StatusChip tone="success">On</StatusChip>}
            <span>{t.next_run ? `Next deal: ${formatDay(t.next_run)}` : t.status === 'paused' ? 'No deals while paused' : 'No more deals planned'}</span>
            <span>· {t.runs_done} made</span>
          </p>
          <p className="text-sm text-ink-500">Each new deal gets <span className="font-medium text-ink">{carriesText(currencies, t)}</span>.</p>
          {timingText(t) && <p className="text-sm text-ink-500">{timingText(t)}.</p>}
          {t.last_error && <p role="alert" className="text-sm text-danger-text">{t.last_error}</p>}
          <TakeAgain
            template={t}
            from="this deal"
            canChange={canChange}
            onTaken={(next) => {
              setNotice(`New deals now get ${carriesText(currencies, next)}.`);
              void load();
              onChanged();
            }}
          />
          {canChange && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" loading={busy} onClick={() => void once(async () => { await act(`/recurring-deals/${t.id}/deal`, 'POST', 'Deal created. The schedule goes on as before.'); })}>Create deal now</Button>
              <Button size="sm" onClick={() => setDialog(true)}>Change</Button>
              {t.status === 'paused' ? (
                <Button size="sm" onClick={() => void act(`/recurring-deals/${t.id}/resume`, 'POST', 'Schedule resumed.')}>Resume</Button>
              ) : t.status === 'active' ? (
                <Button size="sm" onClick={() => void act(`/recurring-deals/${t.id}/pause`, 'POST', 'Schedule paused.')}>Pause</Button>
              ) : null}
              <Button
                size="sm"
                variant="danger"
                onClick={async () => {
                  if (await confirmAction('Stop repeating this deal? Deals already made stay.')) void act(`/recurring-deals/${t.id}`, 'DELETE', 'Schedule stopped.');
                }}
              >
                Stop
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="text-base text-ink-500">This deal does not repeat.</p>
          {canChange ? (
            <Button size="sm" className="self-start" onClick={() => setDialog(true)}>Make recurring</Button>
          ) : (
            <p className="text-sm text-ink-500">Your role does not let you make deals recurring.</p>
          )}
        </>
      )}
      {notice && <p role="status" className="text-sm text-ink-700">{notice}</p>}
      {dialog && (
        <RecurringDialog
          dealId={dealId}
          carries={data.deal}
          template={t ?? undefined}
          people={people}
          onClose={() => setDialog(false)}
          onSaved={(said) => {
            setNotice(said ?? (t ? 'Schedule saved.' : 'The deal now repeats.'));
            void load();
            onChanged();
          }}
        />
      )}
    </section>
  );
}
