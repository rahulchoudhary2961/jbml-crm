'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, StatusChip, confirmAction, fieldClass } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { istTime } from '@/lib/automation';
import { RUN_STATE, STEP_STATE, type RecordWorkflows, type RunStep, type WorkflowEntity, type WorkflowRun } from '@/lib/workflows';

/**
 * The Workflows box on a record (CRM-46): what is running and what it waits for, starting one by hand, stopping one, and past runs.
 */
export function WorkflowPanel({ type, id, refreshKey }: { type: WorkflowEntity; id: string; refreshKey?: string | number }) {
  const [data, setData] = useState<RecordWorkflows | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState('');
  const [past, setPast] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<RecordWorkflows>(`/workflows/record/${type}/${id}`));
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

  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setNotice('');
    try {
      await work();
      setNotice(done);
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'That did not work. Please try again.');
      // Often someone else moved it first: show how it stands now.
      await load();
    } finally {
      setBusy(false);
    }
  };

  const start = () => act(async () => { await api(`/workflows/${chosen}/start/${id}`, { method: 'POST' }); setChosen(''); }, 'Workflow started.');
  const press = (r: WorkflowRun, b: { id: string; label: string; to: string }) =>
    act(() => api(`/workflows/runs/${r.id}/press`, { method: 'POST', body: { button: b.id, state: r.state } }), `${b.label}: moved to ${b.to}.`);
  const stop = async (r: WorkflowRun) => {
    if (!(await confirmAction(`Stop “${r.workflow_name}” on this record? What it already did stays.`, { confirmLabel: 'Stop workflow' }))) return;
    await act(() => api(`/workflows/runs/${r.id}/stop`, { method: 'POST' }), 'Workflow stopped.');
  };

  const box = 'flex flex-col gap-3 rounded-lg border border-line bg-surface p-4';
  if (error) {
    const status = error instanceof ApiError ? error.status : 0;
    return (
      <section aria-label="Workflows" className={box}>
        <h2 className="text-md font-semibold">Workflows</h2>
        {status === 403 || status === 404 ? (
          <p className="text-base text-ink-500">You don&apos;t have access to this record&apos;s workflows.</p>
        ) : (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-base text-danger-strong">We couldn&apos;t load the workflows. {error instanceof Error ? error.message : ''}</p>
            <Button size="sm" onClick={() => void load()}>Try again</Button>
          </div>
        )}
      </section>
    );
  }
  if (!data) return <section aria-label="Workflows" role="status" className={`${box} text-base text-ink-500`}>Loading workflows…</section>;

  const active = data.runs.filter((r) => r.status === 'active');
  const ended = data.runs.filter((r) => r.status !== 'active');

  return (
    <section aria-label="Workflows" className={box}>
      <h2 className="text-md font-semibold">Workflows</h2>
      {active.length === 0 && <p className="text-base text-ink-500">Nothing is running on this record.</p>}
      {active.map((r) => (
        <div key={r.id} className="flex flex-col gap-2 rounded-md border border-line-subtle p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-base font-medium text-ink">{r.workflow_name}</span>
            {data.can_run && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void stop(r)}>Stop</Button>}
          </div>
          {r.state_name ? <StateRun run={r} busy={busy} onPress={(b) => void press(r, b)} /> : <Steps steps={r.steps ?? []} />}
        </div>
      ))}
      {data.manual.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Workflow to run" className={`${fieldClass} min-w-0 flex-1`} value={chosen} onChange={(e) => setChosen(e.target.value)}>
            <option value="">Run a workflow…</option>
            {data.manual.map((w) => {
              // One run at a time on a record.
              const running = active.some((r) => r.workflow_id === w.id);
              return <option key={w.id} value={w.id} disabled={running}>{running ? `${w.name} (running now)` : w.name}</option>;
            })}
          </select>
          <Button size="sm" variant="secondary" disabled={!chosen || busy} onClick={() => void start()}>Run</Button>
        </div>
      )}
      {ended.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-line-subtle pt-2">
          <button type="button" className="self-start text-sm text-primary hover:underline" aria-expanded={past} onClick={() => setPast((v) => !v)}>
            {past ? 'Hide past runs' : `Past runs (${ended.length})`}
          </button>
          {past && ended.map((r) => (
            <div key={r.id} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2 text-base">
                <StatusChip tone={RUN_STATE[r.status].tone}>{RUN_STATE[r.status].label}</StatusChip>
                <span>{r.workflow_name}{r.state_name ? `: ${r.state_name}` : ''}</span>
                <span className="text-sm text-ink-500">{istTime(r.started_at)}</span>
              </div>
              {r.stop_reason && <p className={`text-sm ${r.status === 'failed' ? 'text-danger-text' : 'text-ink-500'}`}>{r.stop_reason}</p>}
            </div>
          ))}
        </div>
      )}
      {notice && <p role="status" className="text-sm text-ink-700">{notice}</p>}
    </section>
  );
}

/** A state-based run: the state it is in, my buttons there, what this state is doing, and the states before it. */
function StateRun({ run, busy, onPress }: { run: WorkflowRun; busy: boolean; onPress: (b: { id: string; label: string; to: string }) => void }) {
  const [earlier, setEarlier] = useState(false);
  // One group for each visit to a state. Leaving a state always writes a step, so two visits never run together.
  const visits: { state: string; steps: RunStep[] }[] = [];
  for (const s of run.steps ?? []) {
    const last = visits.at(-1);
    if (last && last.state === s.state_name) last.steps.push(s);
    else visits.push({ state: s.state_name ?? '', steps: [s] });
  }
  const now = visits.at(-1)?.state === run.state_name ? visits.pop() : undefined;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-base text-ink-700">Now in <span className="font-semibold text-ink">{run.state_name}</span></p>
      {!!run.buttons?.length && (
        <div className="flex flex-wrap gap-2">
          {run.buttons.map((b) => <Button key={b.id} size="sm" variant="secondary" disabled={busy} title={`Moves it to ${b.to}`} onClick={() => onPress(b)}>{b.label}</Button>)}
        </div>
      )}
      {now && <Steps steps={now.steps} />}
      {visits.length > 0 && (
        <>
          <button type="button" className="self-start text-sm text-primary hover:underline" aria-expanded={earlier} onClick={() => setEarlier((v) => !v)}>
            {earlier ? 'Hide earlier states' : `Earlier states (${visits.length})`}
          </button>
          {earlier && visits.map((v, i) => (
            <div key={i} className="flex flex-col gap-1">
              <p className="text-sm font-medium text-ink-700">{v.state}</p>
              <Steps steps={v.steps} />
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function Steps({ steps }: { steps: RunStep[] }) {
  return (
    <ol className="flex flex-col gap-1.5">
      {steps.map((s) => (
        <li key={s.id} className="flex flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2 text-base">
            <StatusChip tone={STEP_STATE[s.status]?.tone ?? 'neutral'}>{STEP_STATE[s.status]?.label ?? s.status}</StatusChip>
            <span>{s.step_name}</span>
            {s.status === 'waiting' && s.step_type === 'wait' && s.run_at && <span className="text-sm text-ink-500">until {istTime(s.run_at)}</span>}
          </div>
          {(s.step_type === 'button' || s.step_type === 'timeout') && s.message && <p className="text-sm text-ink-500">{s.message}</p>}
          {s.approvals.length > 0 && (
            <p className="text-sm text-ink-500">
              {s.approvals.map((a) => `${a.name ?? 'Someone'}: ${a.status === 'pending' ? 'not decided' : a.status}${a.comment ? ` (${a.comment})` : ''}`).join(' · ')}
            </p>
          )}
          {s.error && <p className="text-sm text-danger-text">{s.error}</p>}
        </li>
      ))}
    </ol>
  );
}
