'use client';

import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { Avatar, Button } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatCompactINR, formatINR } from '@/lib/format';
import { PIPELINE, deals as initialDeals, stages, type Deal, type StageId, type TagTone } from './deals-data';

const tagClass: Record<TagTone, string> = {
  info: 'bg-info-subtle text-info-strong',
  success: 'bg-success-subtle text-success-strong',
  ai: 'bg-ai-subtle text-ai-text',
};

const stageName = (id: StageId) => stages.find((s) => s.id === id)?.name ?? id;

export function DealsView() {
  const [deals, setDeals] = useState<Deal[]>(initialDeals);
  const [query, setQuery] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<StageId | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () => deals.filter((d) => !q || `${d.title} ${d.company}`.toLowerCase().includes(q)),
    [deals, q],
  );

  const moveDeal = (id: string, to: StageId) => {
    const deal = deals.find((d) => d.id === id);
    if (!deal || deal.stage === to) return;
    setDeals((prev) => prev.map((d) => (d.id === id ? { ...d, stage: to } : d)));
    // The log of who moved a deal (CRM-06) needs the backend; for now the move is announced to screen readers.
    setAnnouncement(`Moved ${deal.title} to ${stageName(to)}.`);
  };

  // Stage totals count every deal in the stage, including the ones the sample list does not load.
  const totals = stages.map((s) => {
    const inStage = deals.filter((d) => d.stage === s.id);
    return {
      count: s.hiddenCount + inStage.length,
      value: s.hiddenValue + inStage.reduce((sum, d) => sum + d.value, 0),
    };
  });
  const open = totals.slice(0, -1);
  const openCount = open.reduce((n, t) => n + t.count, 0);
  const openValue = open.reduce((n, t) => n + t.value, 0);
  const wonValue = totals[totals.length - 1].value;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-3xl font-semibold">Deals</h1>
            <label htmlFor="pipeline" className="sr-only">Pipeline</label>
            <select
              id="pipeline"
              defaultValue={PIPELINE}
              className="h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring"
            >
              <option value={PIPELINE}>Pipeline: {PIPELINE}</option>
            </select>
          </div>
          <p className="text-base text-ink-500">
            {openCount} open deals · {formatCompactINR(openValue)} open · {formatCompactINR(wonValue)} won this month
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="inline-flex overflow-hidden rounded-md border border-line text-base">
            <button type="button" aria-pressed="true" className="h-9 bg-ink px-3 font-medium text-white">Kanban</button>
            {['List', 'Forecast'].map((v) => (
              <button key={v} type="button" disabled title={`${v} view is not built yet`} className="h-9 cursor-not-allowed px-3 text-ink-400">
                {v}
              </button>
            ))}
          </div>
          <Button>Automation rules</Button>
          <Button variant="primary">New deal</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex h-8 w-72 items-center gap-2 rounded-md border border-line bg-surface-subtle px-3 focus-within:ring">
          <Search aria-hidden="true" size={14} className="shrink-0 text-ink-500" />
          <label htmlFor="deal-search" className="sr-only">Search deals by name or company</label>
          <input
            id="deal-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search deals"
            className="min-w-0 flex-1 border-0 bg-transparent p-0 text-sm outline-none placeholder:text-ink-placeholder"
          />
        </div>
        {query && (
          <Button size="sm" variant="ghost" onClick={() => setQuery('')}>
            Clear filters
          </Button>
        )}
      </div>

      <div role="status" aria-live="polite" className="sr-only">{announcement}</div>

      {q && visible.length === 0 && (
        <div className="rounded-lg border border-line bg-surface px-3 py-8 text-center">
          <p className="text-md font-semibold">No deals match “{query}”</p>
          <p className="mt-1 text-base text-ink-500">Try a different search, or clear it to see every deal.</p>
          <Button className="mt-4" onClick={() => setQuery('')}>Clear filters</Button>
        </div>
      )}

      <div className="grid grid-cols-[repeat(5,minmax(220px,1fr))] gap-3 overflow-x-auto pb-2">
        {stages.map((stage, i) => {
          const cards = visible.filter((d) => d.stage === stage.id);
          const hiddenMore = stage.hiddenCount;
          return (
            <section
              key={stage.id}
              aria-labelledby={`stage-${stage.id}`}
              onDragOver={(e) => {
                if (!dragId) return;
                e.preventDefault();
                setOverStage(stage.id);
              }}
              onDragLeave={() => setOverStage((s) => (s === stage.id ? null : s))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragId) moveDeal(dragId, stage.id);
                setDragId(null);
                setOverStage(null);
              }}
              className={cn(
                'flex min-h-40 flex-col gap-2 rounded-lg border-t-2 bg-surface-subtle p-2',
                stage.accent,
                overStage === stage.id && 'ring',
              )}
            >
              <header className="px-2 pt-1">
                <div className="flex items-baseline justify-between">
                  <h2 id={`stage-${stage.id}`} className="text-base font-semibold">{stage.name}</h2>
                  <span className="text-sm text-ink-500">{totals[i].count}</span>
                </div>
                <p className="text-sm text-ink-500">{formatCompactINR(totals[i].value)}</p>
              </header>

              <ul className="flex flex-col gap-2">
                {cards.map((deal) => (
                  <li
                    key={deal.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', deal.id);
                      setDragId(deal.id);
                    }}
                    onDragEnd={() => {
                      setDragId(null);
                      setOverStage(null);
                    }}
                    className={cn(
                      'cursor-grab rounded-lg border border-line bg-surface p-3 active:cursor-grabbing',
                      dragId === deal.id && 'opacity-50',
                    )}
                  >
                    <p className="text-base font-semibold">{deal.title}</p>
                    <p className="text-sm text-ink-500">{deal.company}</p>
                    <p className="mt-2 text-base font-semibold tabular-nums">{formatINR(deal.value)}</p>
                    {deal.tag && (
                      <p className={cn('mt-2 rounded px-2 py-0.5 text-xs font-medium', tagClass[deal.tag.tone])}>
                        {deal.tag.text}
                      </p>
                    )}
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <Avatar size="sm" initials={deal.owner.initials} tone={deal.owner.tone} label={deal.owner.name} />
                      <span className={cn('text-xs', deal.urgent ? 'text-danger-text' : 'text-ink-500')}>{deal.next}</span>
                    </div>
                    {/* Keyboard way to move a card: reveals itself when focused. */}
                    <div className="sr-only focus-within:not-sr-only focus-within:mt-2">
                      <label htmlFor={`move-${deal.id}`} className="text-xs text-ink-500">
                        Move {deal.title} to stage
                      </label>
                      <select
                        id={`move-${deal.id}`}
                        value={deal.stage}
                        onChange={(e) => moveDeal(deal.id, e.target.value as StageId)}
                        className="mt-1 h-8 w-full rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring"
                      >
                        {stages.map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    </div>
                  </li>
                ))}
              </ul>

              {!q && hiddenMore > 0 && (
                <button
                  type="button"
                  aria-disabled="true"
                  title="Loading more deals needs the backend"
                  className="px-2 text-left text-sm text-primary"
                >
                  + {hiddenMore} more deals
                </button>
              )}
              <Button className="w-full" aria-disabled="true" title="Adding deals needs the backend">
                + Add deal
              </Button>
            </section>
          );
        })}
      </div>
    </div>
  );
}
