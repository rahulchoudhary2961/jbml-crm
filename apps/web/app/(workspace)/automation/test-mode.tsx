'use client';

import { useEffect, useState } from 'react';
import { Button, Labeled, Modal, StatusChip, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import type { StageRow } from '@/lib/automation';

export type LogLine = { stage: string; rule?: string; status: 'stage' | 'would_run' | 'skipped' | 'failed' | 'waiting'; text: string; when?: string };
const TONE = { would_run: 'success', skipped: 'neutral', failed: 'danger', waiting: 'info' } as const;
const WORD = { would_run: 'Would run', skipped: 'Skipped', failed: 'Would fail', waiting: 'Waits' } as const;

/**
 * Test mode (CRM-44, deals only): runs the pipeline's rules on a sample deal and lists every step, without changing anything. Delays are
 * shown as the time the rule would run, not waited for; a "Change stage" rule carries the test into the next stage.
 */
export function TestMode({ pipelineId, stages, onClose }: { pipelineId: string; stages: StageRow[]; onClose: () => void }) {
  const [deals, setDeals] = useState<{ id: string; name: string }[] | null>(null);
  const [deal, setDeal] = useState('');
  const [stage, setStage] = useState('');
  const [log, setLog] = useState<{ id: string; steps: LogLine[] } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ deals: { id: string; name: string }[] }>(`/deals?pipeline_id=${pipelineId}&status=any&take=100`)
      .then((d) => { setDeals(d.deals); setDeal(d.deals[0]?.id ?? ''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load deals'));
  }, [pipelineId]);

  const run = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ log_id: string; steps: LogLine[] }>('/automation/test', { method: 'POST', body: { deal_id: deal, stage: stage || undefined } });
      setLog({ id: r.log_id, steps: r.steps });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The test could not run');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Test mode" onClose={onClose} wide>
      <p className="text-base text-ink-500">Runs this pipeline&apos;s rules on a sample deal and shows each step. Nothing is changed and nobody is told.</p>
      {deals && !deals.length ? (
        <p role="status" className="text-base">This pipeline has no deals yet. Add one to use as a sample.</p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <Labeled label="Sample deal" className="min-w-0 flex-1">
            <select className={fieldClass} value={deal} onChange={(e) => setDeal(e.target.value)} disabled={!deals}>
              {!deals && <option>Loading deals…</option>}
              {deals?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Labeled>
          <Labeled label="Start in">
            <select className={fieldClass} value={stage} onChange={(e) => setStage(e.target.value)}>
              <option value="">The deal&apos;s stage</option>
              {stages.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select>
          </Labeled>
          <Button variant="primary" disabled={!deal || busy} onClick={() => void run()}>{busy ? 'Running…' : 'Run test'}</Button>
        </div>
      )}
      {error && <p role="alert" className="text-base text-danger-text">{error}</p>}
      {log && (
        <>
          <p role="status" className="text-base">The log is saved. You find it on the Test logs tab.</p>
          <StepLog lines={log.steps} />
        </>
      )}
    </Modal>
  );
}

export function StepLog({ lines }: { lines: LogLine[] }) {
  return (
    <ol className="flex flex-col gap-2" aria-label="Step log">
      {lines.map((l, i) =>
        l.status === 'stage' ? (
          <li key={i} className="border-t border-line pt-2 text-md font-semibold">{l.text}</li>
        ) : (
          <li key={i} className="flex flex-wrap items-center gap-2 text-base">
            <StatusChip tone={TONE[l.status]}>{WORD[l.status]}</StatusChip>
            {l.rule && <span className="font-medium">{l.rule}</span>}
            <span className="text-ink-700">{l.text}</span>
            {l.when && <span className="text-sm text-ink-500">· {l.when}</span>}
          </li>
        )
      )}
    </ol>
  );
}
