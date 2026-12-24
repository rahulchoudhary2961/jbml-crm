'use client';

import Link from 'next/link';
import { useState } from 'react';
import { StatusChip } from '@/components/ui';
import { api } from '@/lib/api';
import { istTime } from '@/lib/automation';
import { plural } from '@/lib/format';
import { STEP_LABELS, STEP_STATE, recordHref, type LoopRounds, type RunStep, type StepType } from '@/lib/workflows';

/** What these say is already said by the block's status, or by who approved. */
const QUIET = ['wait', 'approval'];
const link = 'self-start text-sm text-primary hover:underline';

/** The blocks of a run, in order (CRM-46): what each one did or why it could not, who decided, and what a loop did with each record. */
export function RunSteps({ runId, steps }: { runId: string; steps: RunStep[] }) {
  return (
    <ol className="flex flex-col gap-1.5">
      {steps.map((s) => (
        <li key={s.id} className="flex flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2 text-base">
            <StatusChip tone={STEP_STATE[s.status]?.tone ?? 'neutral'}>{STEP_STATE[s.status]?.label ?? s.status}</StatusChip>
            <span className="min-w-0 break-words">{s.step_name}</span>
            {s.status === 'waiting' && s.step_type === 'wait' && s.run_at && <span className="text-sm text-ink-500">until {istTime(s.run_at)}</span>}
          </div>
          {s.message && !s.error && !(QUIET.includes(s.step_type) && s.status === 'done') && s.status !== 'waiting' && <p className="text-sm text-ink-500">{s.message}</p>}
          {s.approvals.length > 0 && (
            <p className="text-sm text-ink-500">
              {s.approvals.map((a) => `${a.name ?? 'Someone'}: ${a.status === 'pending' ? 'not decided' : a.status}${a.comment ? ` (${a.comment})` : ''}`).join(' · ')}
            </p>
          )}
          {s.error && <p className="text-sm text-danger-text">{s.error}</p>}
          {!!s.rounds && <Rounds runId={runId} step={s} count={s.rounds} />}
        </li>
      ))}
    </ol>
  );
}

/** A finished run from start to end. A state-based one is told state by state, in the order the record went through them. */
export function RunStory({ runId, steps }: { runId: string; steps: RunStep[] }) {
  if (!steps.length) return <p className="text-sm text-ink-500">It had no blocks to run.</p>;
  if (!steps.some((s) => s.state_name)) return <RunSteps runId={runId} steps={steps} />;
  return (
    <div className="flex flex-col gap-2">
      {visits(steps).map((v, i) => (
        <div key={i} className="flex flex-col gap-1">
          <p className="text-sm font-medium text-ink-700">{v.state}</p>
          <RunSteps runId={runId} steps={v.steps} />
        </div>
      ))}
    </div>
  );
}

/** One group for each visit to a state. Leaving a state always writes a step, so two visits never run together. */
export function visits(steps: RunStep[]): { state: string; steps: RunStep[] }[] {
  const out: { state: string; steps: RunStep[] }[] = [];
  for (const s of steps) {
    const last = out.at(-1);
    if (last && last.state === (s.state_name ?? '')) last.steps.push(s);
    else out.push({ state: s.state_name ?? '', steps: [s] });
  }
  return out;
}

type Round = LoopRounds['rounds'][number];
/** Done, partly done or not done: how one record of a loop came out of it. */
const outcome = (r: Round) => {
  const done = r.blocks.filter((b) => b.status === 'done').length;
  if (done === r.blocks.length) return { label: 'Done', tone: 'success' as const, rank: 1 };
  if (done) return { label: 'Partly', tone: 'warning' as const, rank: 0 };
  return r.blocks.some((b) => b.status === 'failed') ? { label: 'Not done', tone: 'danger' as const, rank: 0 } : { label: 'Skipped', tone: 'neutral' as const, rank: 0 };
};

/** The records a loop went through, read when they are asked for: there can be a hundred. The ones with a problem come first. */
function Rounds({ runId, step, count }: { runId: string; step: RunStep; count: number }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<LoopRounds | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      setData(await api<LoopRounds>(`/workflows/runs/${runId}/rounds/${step.id}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : '');
    }
  };
  const toggle = () => {
    setOpen(!open);
    if (!open && !data) void load();
  };
  const list = data?.rounds.map((r) => ({ r, how: outcome(r) })).sort((a, b) => a.how.rank - b.how.rank) ?? [];

  return (
    <div className="flex flex-col gap-1">
      <button type="button" className={link} aria-expanded={open} onClick={toggle}>
        {open ? `Hide the ${plural(count, 'record')}` : `Show the ${plural(count, 'record')}`}
      </button>
      {open && error !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-text">
          We couldn&apos;t load the records. {error}
          <button type="button" className={link} onClick={() => void load()}>Try again</button>
        </div>
      )}
      {open && error === null && !data && <p role="status" className="text-sm text-ink-500">Loading the records…</p>}
      {open && data && (
        <ul aria-label={`What “${step.step_name}” did with each record`} tabIndex={0} className="flex max-h-80 flex-col gap-2 overflow-y-auto rounded-md border border-line p-2 focus-visible:outline-none focus-visible:ring">
          {list.map(({ r, how }, i) => (
            <li key={r.id ?? `hidden-${i}`} className="flex flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2 text-base">
                <StatusChip tone={how.tone}>{how.label}</StatusChip>
                {r.id ? (
                  <Link href={recordHref(data.entity, r.id)} className="min-w-0 break-words text-primary hover:underline">{r.name || `A ${data.entity} with no name`}</Link>
                ) : (
                  <span className="text-ink-500">A {data.entity} that was deleted or that you cannot see</span>
                )}
              </div>
              {r.id && r.blocks.map((b, j) => (
                <p key={j} className={`break-words text-sm ${b.status === 'failed' ? 'text-danger-text' : 'text-ink-500'}`}>
                  {b.name || STEP_LABELS[b.type as StepType] || b.type}: {b.said}
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
