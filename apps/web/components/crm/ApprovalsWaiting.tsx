'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { istTime } from '@/lib/automation';
import type { MyApproval } from '@/lib/workflows';

/** The approvals waiting for me now (CRM-46), with Approve and Reject. Shows nothing when there are none. */
export function ApprovalsWaiting({ onDecided }: { onDecided?: () => void }) {
  const [items, setItems] = useState<MyApproval[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems(await api<MyApproval[]>('/workflows/approvals/mine'));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    // Loading data from the API when the list opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (failed) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3">
        <span className="text-base text-danger-strong">We couldn&apos;t load the approvals waiting for you.</span>
        <Button size="sm" onClick={() => void load()}>Try again</Button>
      </div>
    );
  }
  if (!items?.length) return null;
  return (
    <section aria-label="Waiting for your approval" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
      <h2 className="text-md font-semibold">Waiting for your approval</h2>
      <ul className="flex flex-col divide-y divide-line-subtle">
        {items.map((a) => <Row key={a.id} a={a} onDone={() => { void load(); onDecided?.(); }} />)}
      </ul>
    </section>
  );
}

function Row({ a, onDone }: { a: MyApproval; onDone: () => void }) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);
  const [error, setError] = useState('');
  const decide = async (approve: boolean) => {
    setBusy(approve ? 'yes' : 'no');
    setError('');
    try {
      await api(`/workflows/approvals/${a.id}/decide`, { method: 'POST', body: { approve, comment: comment.trim() || undefined } });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your decision was not saved. Please try again.');
      setBusy(null);
    }
  };
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-base font-medium text-ink">{a.step_name}: {a.record_name || `a ${a.entity}`}</p>
        <p className="text-sm text-ink-500">{a.workflow_name} · {a.entity} · asked {istTime(a.created_at)}</p>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      </div>
      <div className="w-56">
        <input aria-label={`Comment on ${a.record_name || a.step_name}`} className={fieldClass} maxLength={1000} placeholder="Comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" loading={busy === 'no'} disabled={!!busy} onClick={() => void decide(false)}>Reject</Button>
        <Button size="sm" variant="primary" loading={busy === 'yes'} disabled={!!busy} onClick={() => void decide(true)}>Approve</Button>
      </div>
    </li>
  );
}
