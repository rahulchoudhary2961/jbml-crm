'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import {
  Button, Card, StatusChip, Tabs, TableCell, TableHeaderCell, TableRow,
  type ChipTone, type TabItem,
} from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatINR, formatNumber } from '@/lib/format';
import {
  CURRENT_USER, leads, sourceMix, sources, statuses,
  type Lead, type LeadSource, type LeadStatus,
} from './leads-data';

const statusTone: Record<LeadStatus, ChipTone> = {
  New: 'info',
  Contacted: 'neutral',
  'In progress': 'warning',
  Qualified: 'success',
  'Not interested': 'danger',
};

type TabId = 'all' | 'mine' | 'hot' | 'unassigned' | 'duplicates';

// Counts are the totals shown in the design (1,284 leads); the table below holds sample rows only.
const tabs: TabItem[] = [
  { id: 'all', label: 'All leads', count: '1,284' },
  { id: 'mine', label: 'My leads', count: 212 },
  { id: 'hot', label: 'Hot', count: 38 },
  { id: 'unassigned', label: 'Unassigned', count: 12 },
  { id: 'duplicates', label: 'Duplicates', count: 3 },
];

const HOT_VALUE = 500000;
const TOTAL_LEADS = 1284;

function inTab(lead: Lead, tab: TabId): boolean {
  switch (tab) {
    case 'mine': return lead.owner === CURRENT_USER;
    case 'hot': return (lead.value ?? 0) >= HOT_VALUE;
    case 'unassigned': return lead.owner === null;
    case 'duplicates': return false; // duplicate detection (CRM-01) needs the backend
    default: return true;
  }
}

export function LeadsView() {
  const [tab, setTab] = useState<TabId>('all');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<LeadStatus | ''>('');
  const [source, setSource] = useState<LeadSource | ''>('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectAllRef = useRef<HTMLInputElement>(null);

  const filtersActive = tab !== 'all' || query !== '' || status !== '' || source !== '';

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return leads.filter(
      (l) =>
        inTab(l, tab) &&
        (!status || l.status === status) &&
        (!source || l.source === source) &&
        (!q || `${l.name} ${l.company} ${l.city}`.toLowerCase().includes(q)),
    );
  }, [tab, query, status, source]);

  // Only rows on screen can stay selected, so "N selected" always matches what the person sees.
  const visibleSelected = rows.filter((l) => selected.has(l.id));
  const allSelected = rows.length > 0 && visibleSelected.length === rows.length;
  const someSelected = visibleSelected.length > 0 && !allSelected;

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((l) => l.id)));

  const clearFilters = () => {
    setTab('all');
    setQuery('');
    setStatus('');
    setSource('');
  };

  const unassigned = leads.filter((l) => l.owner === null).length;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Leads</h1>
          <p className="text-base text-ink-500">
            {formatNumber(TOTAL_LEADS)} leads · 46 new this week · {unassigned} unassigned
          </p>
        </div>
        <div className="flex gap-2">
          <Button>Import from Excel</Button>
          <Button>Lead forms</Button>
          <Button variant="primary">New lead</Button>
        </div>
      </div>

      <Tabs tabs={tabs} value={tab} onChange={(id) => setTab(id as TabId)} label="Lead views" idPrefix="leads-tab" />

      <div role="tabpanel" aria-labelledby={`leads-tab-${tab}`} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-8 w-64 items-center gap-2 rounded-md border border-line bg-surface-subtle px-3 focus-within:ring">
            <Search aria-hidden="true" size={14} className="shrink-0 text-ink-500" />
            <label htmlFor="lead-search" className="sr-only">Search leads by name, company or city</label>
            <input
              id="lead-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, company, city"
              className="min-w-0 flex-1 border-0 bg-transparent p-0 text-sm outline-none placeholder:text-ink-placeholder"
            />
          </div>
          <FilterSelect label="Status" value={status} options={statuses} onChange={(v) => setStatus(v as LeadStatus | '')} />
          <FilterSelect label="Source" value={source} options={sources} onChange={(v) => setSource(v as LeadSource | '')} />
          {filtersActive && (
            <Button size="sm" variant="ghost" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
          <div className="ml-auto inline-flex overflow-hidden rounded-md border border-line text-sm">
            <button type="button" aria-pressed="true" className="h-8 bg-ink px-3 font-medium text-white">
              List
            </button>
            <button
              type="button"
              disabled
              title="Kanban view is not built yet"
              className="h-8 cursor-not-allowed px-3 text-ink-400"
            >
              Kanban
            </button>
          </div>
        </div>

        <Card title="Where leads came from · November" headingLevel={2} className="[&>div:first-child]:mb-3">
          <div
            role="img"
            aria-label={`Lead sources: ${sourceMix.map((s) => `${s.source} ${s.percent}%`).join(', ')}`}
            className="flex h-2 gap-px overflow-hidden rounded-full"
          >
            {sourceMix.map((s) => (
              <span key={s.source} className={s.color} style={{ width: `${s.percent}%` }} />
            ))}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {sourceMix.map((s) => (
              <li key={s.source} className="flex items-center gap-1">
                <span aria-hidden="true" className={cn('h-2 w-2 rounded-sm', s.color)} />
                <span className="text-ink-700">{s.source}</span>
                <span className="font-semibold">{s.percent}%</span>
              </li>
            ))}
          </ul>
        </Card>

        {visibleSelected.length > 0 && (
          <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg bg-ink px-3 py-2 text-sm text-white">
            <span className="mr-1 font-semibold">{visibleSelected.length} selected</span>
            {['Assign to…', 'Change status', 'Convert to deal', 'Send WhatsApp', 'Delete'].map((action) => (
              <button
                key={action}
                type="button"
                className="h-7 rounded border border-ink-600 bg-ink-800 px-3 hover:bg-ink-700 focus-visible:outline-none focus-visible:ring"
              >
                {action}
              </button>
            ))}
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[960px] border-collapse">
            <caption className="sr-only">Leads</caption>
            <thead>
              <tr>
                <TableHeaderCell className="w-10">
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    disabled={rows.length === 0}
                    aria-label="Select all leads on this page"
                    className="h-4 w-4"
                  />
                </TableHeaderCell>
                <TableHeaderCell>Lead</TableHeaderCell>
                <TableHeaderCell>Source</TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
                <TableHeaderCell>Owner</TableHeaderCell>
                <TableHeaderCell>Phone</TableHeaderCell>
                <TableHeaderCell align="right">Est. value</TableHeaderCell>
                <TableHeaderCell>Created</TableHeaderCell>
                <TableHeaderCell>Next step</TableHeaderCell>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3 py-12 text-center">
                    <p className="text-md font-semibold">No leads match these filters</p>
                    <p className="mt-1 text-base text-ink-500">Try a different search, or clear the filters to see all leads.</p>
                    <Button className="mt-4" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  </td>
                </tr>
              ) : (
                rows.map((lead) => (
                  <TableRow key={lead.id} selected={selected.has(lead.id)}>
                    <TableCell>
                      <input
                        type="checkbox"
                        checked={selected.has(lead.id)}
                        onChange={() => toggleOne(lead.id)}
                        aria-label={`Select ${lead.name}`}
                        className="h-4 w-4"
                      />
                    </TableCell>
                    <TableCell secondary={lead.city ? `${lead.company}, ${lead.city}` : lead.company}>{lead.name}</TableCell>
                    <TableCell className="whitespace-nowrap">{lead.source}</TableCell>
                    <TableCell>
                      <StatusChip tone={statusTone[lead.status]}>{lead.status}</StatusChip>
                    </TableCell>
                    <TableCell className={cn('whitespace-nowrap', !lead.owner && 'font-medium text-danger-text')}>
                      {lead.owner ?? 'Unassigned'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{lead.phone}</TableCell>
                    <TableCell align="right">
                      {lead.value === null ? <span aria-label="No value">—</span> : formatINR(lead.value)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{lead.created}</TableCell>
                    <TableCell className={cn('whitespace-nowrap', lead.urgent && 'text-danger-text')}>
                      {lead.nextStep ?? <span aria-label="No next step">—</span>}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between text-base text-ink-500">
          <span>
            {rows.length === 0 ? '0 leads' : `1–${rows.length} of ${filtersActive ? rows.length : formatNumber(TOTAL_LEADS)}`}
          </span>
          <div className="flex gap-2">
            <Button disabled>Previous</Button>
            <Button disabled>Next</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function FilterSelect({
  label, value, options, onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="inline-flex">
      <label htmlFor={`filter-${label}`} className="sr-only">{label}</label>
      <select
        id={`filter-${label}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring"
      >
        <option value="">{label}: Any</option>
        {options.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    </div>
  );
}
