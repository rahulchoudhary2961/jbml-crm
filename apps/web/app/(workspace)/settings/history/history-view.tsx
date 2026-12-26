'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Skeleton } from '@/components/ui';
import { describeLine } from '@/components/crm/RecordTimeline';
import { hasRight, useAccess } from '@/lib/access';
import { api } from '@/lib/api';
import { money, useCurrencies, type CurrencyList } from '@/lib/currencies';
import { formatDay } from '@/lib/deals';
import { formatDateTime, type Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../../tasks/task-ui';

type Kind = 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice' | 'item';
interface Line {
  id: string;
  type: Kind;
  record_id: string;
  record: string | null;
  in_bin: boolean;
  record_type: string | null;
  kind: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  old_owner: string | null;
  new_owner: string | null;
  body: string | null;
  user_id: string | null;
  user_name: string | null;
  created_at: string;
  currency: string | null;
}
const KINDS: [Kind, string, string][] = [
  ['lead', 'Leads', 'Lead'], ['deal', 'Deals', 'Deal'], ['contact', 'Contacts', 'Contact'], ['company', 'Companies', 'Company'],
  ['quote', 'Quotes', 'Quote'], ['invoice', 'Invoices', 'Invoice'], ['item', 'Your own record types', 'Item'],
];
const EMPTY = { person: '', kind: '', from: '', to: '' };
const box = 'h-9 w-full rounded-md border border-line bg-surface px-3 text-base text-ink focus-visible:outline-none focus-visible:ring';

function linkOf(l: Line): string {
  switch (l.type) {
    case 'lead':
      return `/leads?open=${l.record_id}`;
    case 'deal':
      return `/deals/${l.record_id}`;
    case 'contact':
      return `/contacts?open=${l.record_id}`;
    case 'company':
      return `/contacts?company=${l.record_id}`;
    case 'item':
      return `/records/item/${l.record_id}`;
    default:
      return `/invoices?open=${l.record_id}`;
  }
}

/** What changed, in words. Leads and deals keep their own kinds of line; the others share the timeline's words. */
function describe(l: Line, currencies: CurrencyList | null): string {
  const from = l.old_value || 'blank';
  const to = l.new_value || 'blank';
  const amount = (v: string | null) => (v ? money(currencies, Number(v), l.currency) : 'blank');
  switch (l.kind) {
    case 'status_change':
      if (l.type === 'lead') return `Stage: ${from} → ${to}${l.body ? `. ${l.body}` : ''}`;
      if (l.type === 'deal') return `${l.new_value === 'won' ? 'Marked won' : l.new_value === 'lost' ? 'Marked lost' : 'Opened again'}${l.body ? `. Reason: ${l.body}` : ''}`;
      return describeLine(l);
    case 'start_date_change':
      return `Start date: ${l.old_value ? formatDay(l.old_value) : 'blank'} → ${l.new_value ? formatDay(l.new_value) : 'blank'}`;
    case 'contacts_change':
      return 'Changed the other contacts';
    case 'lost_stage':
      return `Lost stage: ${l.body ?? 'a removed stage'}`;
    case 'stage_change':
      return `Stage: ${l.old_value ?? 'a removed stage'} → ${l.new_value ?? 'a removed stage'}`;
    case 'value_change':
      return `Value: ${amount(l.old_value)} → ${amount(l.new_value)}`;
    case 'currency_change':
      return `Currency: ${l.old_value ?? 'INR'} → ${to}`;
    case 'close_date_change':
      return `Close date: ${l.old_value ? formatDay(l.old_value) : 'blank'} → ${l.new_value ? formatDay(l.new_value) : 'blank'}`;
    case 'probability_change':
      return `Win probability: ${l.old_value ?? 0}% → ${l.new_value ?? 0}%`;
    case 'renamed':
      return `Name: ${from} → ${to}`;
    case 'contact_change':
      return 'Changed the contact';
    case 'company_change':
      return 'Changed the company';
    case 'fields_change':
      return `Changed ${l.body || 'custom fields'}`;
    case 'copied':
      return 'Made as a copy of another deal';
    case 'merged':
    case 'updated':
    case 'converted':
      return l.body ?? 'Changed';
    case 'created':
      return l.type === 'deal' ? 'Created' : describeLine(l);
    default:
      return describeLine(l);
  }
}

/** The full change history (ADM-05): who changed what and when, over every kind of record this person may see, newest first. */
export function HistoryView() {
  const access = useAccess();
  const currencies = useCurrencies();
  const [filter, setFilter] = useState(EMPTY);
  const [people, setPeople] = useState<Person[]>([]);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [moreError, setMoreError] = useState('');
  const [busy, setBusy] = useState(false);
  // Answers can come back out of order when a filter is changed quickly: only the last question counts.
  const asked = useRef(0);
  const allowed = hasRight(access, 'history');
  const wrongDays = !!filter.from && !!filter.to && filter.from > filter.to;

  const fetchPage = useCallback(
    (cursor?: string) => api<{ lines: Line[]; next: string | null }>(`/history?${new URLSearchParams(Object.entries({ ...filter, cursor: cursor ?? '' }).filter(([, v]) => v))}`),
    [filter],
  );
  const load = useCallback(async () => {
    const mine = ++asked.current;
    setLines(null);
    setError(null);
    setMoreError('');
    try {
      const r = await fetchPage();
      if (mine !== asked.current) return;
      setLines(r.lines);
      setNext(r.next);
    } catch (err) {
      if (mine === asked.current) setError(err);
    }
  }, [fetchPage]);
  useEffect(() => {
    if (allowed && !wrongDays) void load();
  }, [allowed, wrongDays, load]);
  useEffect(() => {
    if (allowed) api<{ people: Person[] }>('/people').then((d) => setPeople(d.people)).catch(() => {});
  }, [allowed]);

  const more = async () => {
    if (!next) return;
    const mine = asked.current;
    setBusy(true);
    setMoreError('');
    try {
      const r = await fetchPage(next);
      if (mine !== asked.current) return;
      setLines((cur) => [...(cur ?? []), ...r.lines]);
      setNext(r.next);
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : 'Could not load more');
    } finally {
      setBusy(false);
    }
  };
  const put = (key: keyof typeof EMPTY, value: string) => setFilter((f) => ({ ...f, [key]: value }));
  const filtered = Object.values(filter).some(Boolean);

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Change history</h1>
        <p className="text-base text-ink-500">Who changed what and when, on every record you may see. Notes, calls and to-dos are on each record’s own timeline.</p>
      </div>
      {!allowed ? (
        <StateBox title="You don't have access">Your role does not let you see the full change history. Ask the owner or an admin.</StateBox>
      ) : (
        <>
          <form aria-label="Filters" className="grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface p-3 sm:grid-cols-2 lg:grid-cols-5" onSubmit={(e) => e.preventDefault()}>
            <label className="flex min-w-0 flex-col gap-1 text-sm text-ink-500">
              Person
              <select className={box} value={filter.person} onChange={(e) => put('person', e.target.value)}>
                <option value="">Everyone</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value="system">Automatic changes</option>
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-sm text-ink-500">
              Records
              <select className={box} value={filter.kind} onChange={(e) => put('kind', e.target.value)}>
                <option value="">All records</option>
                {KINDS.map(([k, many]) => (
                  <option key={k} value={k}>
                    {many}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-sm text-ink-500">
              From
              <input type="date" className={box} value={filter.from} max={filter.to || undefined} onChange={(e) => put('from', e.target.value)} />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-sm text-ink-500">
              To
              <input type="date" className={box} value={filter.to} min={filter.from || undefined} onChange={(e) => put('to', e.target.value)} />
            </label>
            <div className="flex items-end">
              <Button disabled={!filtered} onClick={() => setFilter(EMPTY)}>
                Clear filters
              </Button>
            </div>
          </form>
          {wrongDays ? (
            <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">
              The first day must not be after the last day.
            </p>
          ) : error ? (
            <ErrorState error={error} what="changes" onRetry={() => void load()} />
          ) : lines === null ? (
            <div role="status" aria-label="Loading the changes" className="flex flex-col gap-2">
              {[0, 1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : lines.length === 0 ? (
            filtered ? (
              <StateBox title="No changes match these filters" action={<Button onClick={() => setFilter(EMPTY)}>Clear filters</Button>}>
                Try other dates, another person or all records.
              </StateBox>
            ) : (
              <StateBox title="No changes yet">When someone adds or changes a lead, deal, contact or document, it shows here.</StateBox>
            )
          ) : (
            <>
              <ul aria-label="Changes" className="divide-y divide-line rounded-lg border border-line bg-surface">
                {lines.map((l) => (
                  <li key={`${l.id}:${l.kind}`} className="flex flex-col gap-1 p-3 sm:flex-row sm:gap-4">
                    <div className="shrink-0 text-sm text-ink-500 sm:w-48">
                      <p className="text-base text-ink">{l.user_name ?? (l.user_id ? 'Someone who left' : 'Automatic')}</p>
                      <time dateTime={l.created_at}>{formatDateTime(l.created_at)}</time>
                    </div>
                    <div className="min-w-0 flex-1 text-base">
                      <p className="break-words">
                        <span className="text-ink-500">{l.record_type ?? KINDS.find(([k]) => k === l.type)?.[2]}: </span>
                        {l.in_bin ? (
                          <>
                            <span className="font-medium">{l.record ?? 'No name'}</span> <span className="text-sm text-ink-500">(in the recycle bin)</span>
                          </>
                        ) : (
                          <Link href={linkOf(l)} className="font-medium text-primary hover:underline">
                            {l.record ?? 'No name'}
                          </Link>
                        )}
                      </p>
                      <p className="break-words text-ink-700">{describe(l, currencies)}</p>
                    </div>
                  </li>
                ))}
              </ul>
              {moreError && (
                <p role="alert" className="text-base text-danger-strong">
                  {moreError}
                </p>
              )}
              {next ? (
                <div className="flex justify-center">
                  <Button disabled={busy} onClick={() => void more()}>
                    {busy ? 'Loading…' : 'Show 50 more'}
                  </Button>
                </div>
              ) : (
                <p className="text-center text-sm text-ink-500">That is everything.</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
