'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityColumns, BUCKETS, type Bucket, type ColumnData } from '@/components/crm/ActivityColumns';
import { MonthCalendar, istMonth, monthRange, type CalDay } from '@/components/crm/MonthCalendar';
import { Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { type Deal } from '@/lib/deals';
import { currencyOf, useCurrencies } from '@/lib/currencies';
import { formatMoney } from '@/lib/format';
import { formatDateTime, personById, type Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';

type Page = { deals: Deal[]; total: number };

/**
 * The Activities view of deals (CRM-33): each open deal under the column of its earliest dated to-do. The server works out every column
 * and its total in India time, with the list's own filters, in one request; the browser's clock never decides it.
 */
export function DealActivityBoard({
  query,
  version,
  people,
  canMove,
  onNotice,
  onChanged,
}: {
  /** The list's filters as a query string (pipeline included). */
  query: string;
  /** Changes whenever the list reloads, so the columns follow it. */
  version: unknown;
  people: Person[];
  canMove: boolean;
  onNotice: (ok: boolean, text: string) => void;
  onChanged: () => void;
}) {
  const currencies = useCurrencies();
  const [cols, setCols] = useState<Record<Bucket, Page> | null>(null);
  const [error, setError] = useState<unknown>(null);
  // How many cards a column has shown, so a refresh keeps what "Show more" opened.
  const shown = useRef(25);

  const load = useCallback(async () => {
    try {
      const r = await api<{ columns: Record<Bucket, Page> }>(`/deals/columns?${query}&take=${shown.current}`);
      setCols(r.columns);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [query]);
  useEffect(() => {
    // Loading the columns when the filters change or the list refreshes is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, version]);

  const more = async (b: Bucket) => {
    const have = cols?.[b].deals.length ?? 0;
    try {
      const next = await api<Page>(`/deals?${query}&bucket=${b}&take=25&skip=${have}`);
      setCols((c) => (c ? { ...c, [b]: { total: next.total, deals: [...c[b].deals, ...next.deals] } } : c));
      shown.current = Math.max(shown.current, have + next.deals.length);
    } catch (err) {
      onNotice(false, err instanceof Error ? err.message : 'Could not load more');
    }
  };

  const move = async (deal: Deal, to: Bucket) => {
    try {
      const r = await api<{ how: 'moved' | 'created' }>('/crm-activities/move', { method: 'POST', body: { type: 'deal', id: deal.id, bucket: to } });
      const label = BUCKETS.find((b) => b.id === to)!.label;
      onNotice(true, r.how === 'created' ? `Planned a to-do for ${deal.name} in “${label}”.` : `Moved ${deal.name}'s next to-do to “${label}”.`);
      void load();
      onChanged();
    } catch (err) {
      onNotice(false, err instanceof Error ? err.message : 'Could not move it');
    }
  };

  if (error) return <ErrorState error={error} what="activities" onRetry={() => void load()} />;
  if (!cols) {
    return (
      <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
        Loading activities…
      </div>
    );
  }
  if (BUCKETS.every((b) => cols[b.id].total === 0)) {
    return <StateBox title="No deals match">No open deals match these filters. Try another search or filter.</StateBox>;
  }
  const columns: ColumnData<Deal>[] = BUCKETS.map((b) => ({ id: b.id, total: cols[b.id].total, cards: cols[b.id].deals }));
  return (
    <ActivityColumns
      columns={columns}
      nameOf={(d) => d.name}
      canMove={canMove}
      onMove={(d, to) => void move(d, to)}
      onRefuse={(reason) => onNotice(false, reason)}
      onMore={(b) => void more(b)}
      card={(d) => (
        <>
          <Link href={`/deals/${d.id}`} className="font-medium text-ink hover:underline">
            {d.name}
          </Link>
          <p className="text-xs text-ink-500">{d.company_name ?? d.contact_name ?? 'No contact yet'}</p>
          <p className="flex items-center justify-between text-xs">
            <span className="font-semibold">{formatMoney(d.value, currencyOf(currencies, d.currency))}</span>
            {d.next_deadline && <span className="text-ink-700">Due {formatDateTime(d.next_deadline)}</span>}
          </p>
          <p className="flex flex-wrap items-center gap-1 text-xs text-ink-500">
            {personById(people, d.owner_id)?.name ?? 'No owner'}
            {d.attention_at && <span className="rounded-sm bg-info-subtle px-1 text-info-strong">needs attention</span>}
          </p>
        </>
      )}
    />
  );
}

export interface DealDateField {
  code: string;
  label: string;
  type: string;
}
type CalResponse = { days: { day: string; total: number; items: { id: string; name: string; status: string }[] }[]; total: number };

/**
 * The Calendar view of deals (CRM-33): deals placed on a day by a date field, a month at a time, from the server with the list's filters.
 * The close date and the date fields a company made can be dragged to another day. A day's number is the list for that day.
 */
export function DealCalendar({
  query,
  version,
  fields,
  canEdit,
  onNotice,
  onChanged,
}: {
  query: string;
  version: unknown;
  fields: DealDateField[];
  canEdit: boolean;
  onNotice: (ok: boolean, text: string) => void;
  onChanged: () => void;
}) {
  const [month, setMonth] = useState(istMonth());
  const [field, setField] = useState('close');
  const [data, setData] = useState<CalResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [dayList, setDayList] = useState<{ day: string; deals: Deal[] } | null>(null);
  const custom = fields.find((f) => f.code === field);
  const editable = canEdit && (field === 'close' || custom?.type === 'date');

  const load = useCallback(async () => {
    const { from, to } = monthRange(month);
    try {
      setData(await api<CalResponse>(`/deals/calendar?${query}&cal_field=${field}&cal_from=${from}&cal_to=${to}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [query, month, field]);
  useEffect(() => {
    // Loading the month when the month, field or filters change is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, version]);

  const days: Record<string, CalDay> = Object.fromEntries((data?.days ?? []).map((d) => [d.day, { total: d.total, items: d.items.map((i) => ({ id: i.id, label: i.name, draggable: editable })) }]));
  const openDay = async (day: string) => {
    try {
      const r = await api<Page>(`/deals?${query}&cal_field=${field}&cal_from=${day}&cal_to=${day}&take=50`);
      setDayList({ day, deals: r.deals });
    } catch (err) {
      onNotice(false, err instanceof Error ? err.message : 'Could not load that day');
    }
  };
  const move = async (id: string, toDay: string) => {
    const body = field === 'close' ? { expected_close_date: toDay } : { custom: { [field]: toDay } };
    try {
      await api(`/deals/${id}`, { method: 'PUT', body });
      onNotice(true, `Moved to ${toDay.split('-').reverse().join('-')}.`);
      onChanged();
      void load();
    } catch (err) {
      onNotice(false, err instanceof Error ? err.message : 'Could not move it');
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <label className="flex w-fit items-center gap-2 text-sm text-ink-500">
        Place deals by
        <select aria-label="Date field" className="h-9 rounded-md border border-line bg-surface px-3 text-base text-ink" value={field} onChange={(e) => setField(e.target.value)}>
          <option value="close">Expected close date</option>
          <option value="created">Created date</option>
          <option value="next">Next to-do</option>
          {fields.map((f) => (
            <option key={f.code} value={f.code}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      {error ? (
        <ErrorState error={error} what="calendar" onRetry={() => void load()} />
      ) : !data ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading calendar…
        </div>
      ) : (
        <>
          <MonthCalendar month={month} onMonth={setMonth} days={days} onOpen={(id) => window.location.assign(`/deals/${id}`)} onMore={(d) => void openDay(d)} onMove={editable ? (id, d) => void move(id, d) : undefined} />
          <p role="status" className="text-sm text-ink-500">
            {data.total === 0 ? 'No deals fall in this month for this date. Try another month or date field.' : `${data.total.toLocaleString('en-IN')} deal${data.total === 1 ? '' : 's'} this month.`}
            {editable && ' Drag a deal to another day to change its date.'}
          </p>
        </>
      )}
      {dayList && (
        <Modal title={`Deals on ${dayList.day.split('-').reverse().join('-')}`} onClose={() => setDayList(null)}>
          <ul className="flex flex-col gap-1">
            {dayList.deals.map((d) => (
              <li key={d.id}>
                <Link href={`/deals/${d.id}`} className="text-primary hover:underline">
                  {d.name}
                </Link>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}
