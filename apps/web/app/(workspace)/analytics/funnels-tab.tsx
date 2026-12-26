'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { formatDay, rupees, type Pipeline } from '@/lib/deals';
import type { Funnel } from '@/lib/reports';
import type { Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { Loading, PeriodFilter, usePeriod } from './report-filters';

const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '–');

/** Classic and conversion funnels for leads and for each deal pipeline (CRM-43). */
export function FunnelsTab({ people, pipelines }: { people: Person[]; pipelines: Pipeline[] }) {
  const p = usePeriod();
  const [kind, setKind] = useState<'leads' | 'deals'>('deals');
  const [mode, setMode] = useState<'conversion' | 'classic'>('conversion');
  const [pipelineId, setPipelineId] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [data, setData] = useState<Funnel | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      setData(null);
      const q = new URLSearchParams({ kind, mode, from: p.range.from, to: p.range.to });
      if (kind === 'deals' && pipelineId) q.set('pipeline_id', pipelineId);
      if (ownerId) q.set('owner_id', ownerId);
      setData(await api<Funnel>(`/reports/funnel?${q}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [kind, mode, pipelineId, ownerId, p.range.from, p.range.to]);

  useEffect(() => {
    // Loading data from the API when the filters change is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const rows = data ? [...data.stages.map((s) => ({ key: s.id, name: s.name, count: s.count, value: s.value_in_paise, tone: 'stage' as const })), { key: 'won', name: 'Closed won', count: data.won.count, value: data.won.value_in_paise, tone: 'won' as const }, { key: 'lost', name: 'Closed lost', count: data.lost.count, value: data.lost.value_in_paise, tone: 'lost' as const }] : [];
  const top = Math.max(1, ...rows.map((r) => r.count));
  const empty = data && rows.every((r) => r.count === 0);
  const noun = kind === 'leads' ? 'leads' : 'deals';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-2">
        <select aria-label="Records" className={cn(fieldBase, 'w-32')} value={kind} onChange={(e) => setKind(e.target.value as 'leads' | 'deals')}>
          <option value="deals">Deals</option>
          <option value="leads">Leads</option>
        </select>
        <div role="group" aria-label="Funnel type" className="flex gap-1">
          <Button aria-pressed={mode === 'conversion'} variant={mode === 'conversion' ? 'primary' : 'secondary'} onClick={() => setMode('conversion')}>Conversion</Button>
          <Button aria-pressed={mode === 'classic'} variant={mode === 'classic' ? 'primary' : 'secondary'} onClick={() => setMode('classic')}>Classic</Button>
        </div>
        <PeriodFilter state={p} />
        {kind === 'deals' && (
          <select aria-label="Pipeline" className={cn(fieldBase, 'w-44')} value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
            <option value="">Default pipeline</option>
            {pipelines.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
        <select aria-label="Owner" className={cn(fieldBase, 'w-44')} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
          <option value="">Whole team</option>
          {people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </div>

      <p className="text-sm text-ink-500">
        {mode === 'conversion'
          ? `${noun[0].toUpperCase()}${noun.slice(1)} won or lost between ${formatDay(p.range.from)} and ${formatDay(p.range.to)}. A won one counts in every stage, even one it skipped; a lost one only in the stages it was really in, so you see where they are lost. A record won and later lost counts as won. One lost and later won is left out.`
          : `${noun[0].toUpperCase()}${noun.slice(1)} that were in each stage at some time between ${formatDay(p.range.from)} and ${formatDay(p.range.to)}. Each record is counted once per stage.`}
      </p>

      {error ? (
        <ErrorState error={error} what={`${noun} funnel`} onRetry={() => void load()} />
      ) : !data ? (
        <Loading what="funnel" />
      ) : empty ? (
        <StateBox title={`No ${noun} to show`} action={<Link href={kind === 'leads' ? '/leads' : '/deals'} className="text-primary underline">Go to {noun}</Link>}>
          {data.stages.length === 0 && kind === 'deals' ? 'There is no pipeline yet. Create one in Deals to see its funnel.' : `Nothing matches this period and filter. Try a longer period, or add ${noun} to start the funnel.`}
        </StateBox>
      ) : (
        <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="funnel-h">
          <h2 id="funnel-h" className="mb-3 text-md font-semibold">
            {mode === 'conversion' ? 'Conversion funnel' : 'Classic funnel'}
            {data.pipeline ? ` · ${data.pipeline.name}` : ''}
          </h2>
          <table className="w-full text-sm">
            <thead className="text-ink-500">
              <tr>
                <th scope="col" className="w-40 p-1 text-left font-medium">Stage</th>
                <th scope="col" className="p-1 text-left font-medium"><span className="sr-only">Bar</span></th>
                <th scope="col" className="w-20 p-1 text-right font-medium">{noun[0].toUpperCase()}{noun.slice(1)}</th>
                <th scope="col" className="w-20 p-1 text-right font-medium">Share</th>
                {kind === 'deals' && <th scope="col" className="w-32 p-1 text-right font-medium">Value</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row" className="p-1 text-left font-normal text-ink-700">{r.name}</th>
                  <td className="p-1">
                    <span className="block h-4 rounded-full bg-surface-track" aria-hidden="true">
                      <span className={cn('block h-4 rounded-full', r.tone === 'won' ? 'bg-success' : r.tone === 'lost' ? 'bg-danger' : 'bg-primary')} style={{ width: `${(r.count / top) * 100}%`, minWidth: r.count ? 4 : 0 }} />
                    </span>
                  </td>
                  <td className="p-1 text-right font-semibold">{r.count}</td>
                  <td className="p-1 text-right text-ink-500">{pct(r.count, data.total)}</td>
                  {kind === 'deals' && <td className="p-1 text-right">{rupees(r.value)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-ink-500">
            {mode === 'conversion' && data.won.count + data.lost.count > 0 && `Win rate ${pct(data.won.count, data.won.count + data.lost.count)} · `}
            {mode === 'conversion'
              ? `Share is of the ${data.total} ${data.total === 1 ? noun.slice(0, -1) : noun} won or lost in this period.`
              : `Share is of the ${data.total} ${data.total === 1 ? noun.slice(0, -1) : noun} in this funnel. One can be in several stages, so the shares can add up to more than 100%.`}
          </p>
          {kind === 'leads' && data.direct > 0 && (
            <p className="mt-1 text-sm text-ink-500">
              {data.direct === 1 ? '1 lead was added already won or lost, so it is' : `${data.direct} leads were added already won or lost, so they are`} counted there and in no open stage.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
