'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, StatusChip, confirmAction } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { confirmRestart } from './RestartRules';
import { istTime, STEP_STATE, type AutoEntity, type RecordAutomation, type Step } from '@/lib/automation';

/**
 * The Automation box on a lead, deal, quote, invoice or an item of a record type (CRM-44): each rule of the stage as done, failed (with the reason), waiting (with
 * when) or not run, earlier stages' runs below, and "Stop remaining rules".
 */
export function AutomationPanel({ type, id, groupId, refreshKey }: { type: AutoEntity; id: string; /** An item's record type, so "Rules" opens its own board. */ groupId?: string; refreshKey?: string | number }) {
  const [data, setData] = useState<RecordAutomation | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<RecordAutomation>(`/automation/record/${type}/${id}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [type, id]);

  useEffect(() => {
    // Loading data from the API when the box opens, and again when the record changes, is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, refreshKey]);

  const stop = async () => {
    if (!(await confirmAction('Stop the rules still waiting on this record? Rules that already ran stay done.'))) return;
    setBusy(true);
    try {
      setData(await api<RecordAutomation>(`/automation/record/${type}/${id}/stop`, { method: 'POST' }));
      setNotice('The remaining rules were stopped.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not stop the rules');
    } finally {
      setBusy(false);
    }
  };

  const restart = async () => {
    if (!(await confirmRestart(1, type))) return;
    setBusy(true);
    try {
      const r = await api<{ done: number; skipped: { reason: string }[] }>('/automation/restart', { method: 'POST', body: { entity: type, record_type_id: groupId, ids: [id] } });
      setNotice(r.done ? 'The rules start again in the next few seconds.' : r.skipped[0]?.reason ?? 'Nothing to restart');
      // They run in the background: look again once they had time to.
      if (r.done) setTimeout(() => void load(), 6000);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not restart the rules');
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    const status = error instanceof ApiError ? error.status : 0;
    return (
      <section aria-label="Automation" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
        <h2 className="text-md font-semibold">Automation</h2>
        {status === 403 || status === 404 ? (
          <p className="text-base text-ink-500">You don&apos;t have access to this record&apos;s automation.</p>
        ) : (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-base text-danger-strong">We couldn&apos;t load the automation. {error instanceof Error ? error.message : ''}</p>
            <Button size="sm" onClick={() => void load()}>Try again</Button>
          </div>
        )}
      </section>
    );
  }
  if (!data) return <section aria-label="Automation" role="status" className="rounded-lg border border-line bg-surface p-4 text-base text-ink-500">Loading automation…</section>;

  const current = data.runs.find((r) => r.source === 'stage' && r.stage === data.stage);
  const others = data.runs.filter((r) => r !== current);
  const empty = !data.runs.length && !data.not_run.length;

  return (
    <section aria-label="Automation" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-md font-semibold">Automation</h2>
        <Link href={`/automation?entity=${type}${groupId ? `&pipeline_id=${groupId}` : ''}`} className="text-sm text-primary hover:underline">Rules</Link>
      </div>
      {empty ? (
        <p className="text-base text-ink-500">No rules have run on this record. Rules run when it enters a stage that has them.</p>
      ) : (
        <>
          <p className="text-sm text-ink-500">In “{data.stage_name ?? 'no stage'}”</p>
          <ul className="flex flex-col gap-2">
            {current?.steps.map((s) => <StepRow key={s.id} s={s} />)}
            {data.not_run.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 text-base">
                <StatusChip tone="neutral">Not run</StatusChip>
                <span>{r.name}</span>
              </li>
            ))}
            {current?.status === 'stopped' && current.stop_reason && <li className="text-sm text-ink-500">Stopped: {current.stop_reason}</li>}
          </ul>
          {others.length > 0 && (
            <div className="flex flex-col gap-2 border-t border-line-subtle pt-2">
              <button type="button" className="self-start text-sm text-primary hover:underline" aria-expanded={all} onClick={() => setAll((v) => !v)}>
                {all ? 'Hide earlier runs' : `Earlier runs (${others.length})`}
              </button>
              {all &&
                others.map((r) => (
                  <div key={r.id} className="flex flex-col gap-1">
                    <p className="text-sm font-medium text-ink-700">
                      {r.source === 'trigger' ? 'Trigger' : `In “${r.stage_name ?? 'a stage'}”`} · {istTime(r.started_at)}
                      {r.stop_reason ? ` · ${r.stop_reason}` : ''}
                    </p>
                    <ul className="flex flex-col gap-1">{r.steps.map((s) => <StepRow key={s.id} s={s} />)}</ul>
                  </div>
                ))}
            </div>
          )}
        </>
      )}
      {(data.can_stop || data.can_restart) && (
        <div className="flex flex-wrap gap-2">
          {data.can_restart && <Button size="sm" disabled={busy} onClick={() => void restart()}>Restart rules</Button>}
          {data.can_stop && <Button size="sm" variant="danger" disabled={busy} onClick={() => void stop()}>Stop remaining rules</Button>}
        </div>
      )}
      {notice && <p role="status" className="text-sm text-ink-700">{notice}</p>}
    </section>
  );
}

function StepRow({ s }: { s: Step }) {
  const st = STEP_STATE[s.status];
  return (
    <li className="flex flex-col gap-0.5">
      <div className="flex flex-wrap items-center gap-2 text-base">
        <StatusChip tone={st.tone}>{st.label}</StatusChip>
        <span>{s.rule_name}</span>
        {s.status === 'waiting' && s.run_at && <span className="text-sm text-ink-500">at {istTime(s.run_at)}</span>}
        {s.status === 'waiting' && !s.run_at && <span className="text-sm text-ink-500">until the record reaches the stage</span>}
      </div>
      {s.status === 'failed' && s.error && <p className="text-sm text-danger-text">{s.error}</p>}
      {s.status !== 'failed' && s.message && s.status !== 'waiting' && (
        <p className="text-sm text-ink-500">
          {s.message}
          {s.run_as_name ? ` · as ${s.run_as_name}` : ''}
          {s.finished_at ? ` · ${istTime(s.finished_at)}` : ''}
        </p>
      )}
    </li>
  );
}
