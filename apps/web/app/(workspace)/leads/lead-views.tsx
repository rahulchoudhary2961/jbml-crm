'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityColumns, BUCKETS, type Bucket, type ColumnData } from '@/components/crm/ActivityColumns';
import { MonthCalendar, istMonth, monthRange, type CalDay } from '@/components/crm/MonthCalendar';
import { Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime, personById, type Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';
import type { Lead } from './leads-view';

type Page = { leads: Lead[]; total: number };

/**
 * The Activities view of leads (CRM-33): each lead under the column of its earliest dated to-do. The columns are loaded by the server,
 * a page each, with the same filters as the list, so a column's number is the cards it opens.
 */
export function LeadActivityBoard({
  query,
  version,
  people,
  canMove,
  onOpen,
  onNotice,
}: {
  /** The list's filters as a query string, without a column, sort or paging. */
  query: string;
  /** Changes whenever the list reloads, so the columns follow it. */
  version: unknown;
  people: Person[];
  canMove: boolean;
  onOpen: (id: string) => void;
  onNotice: (tone: 'ok' | 'error', text: string) => void;
}) {
  const [cols, setCols] = useState<Record<Bucket, Page> | null>(null);
  const [error, setError] = useState<unknown>(null);
  // How many cards a column has shown, so a refresh (every minute) keeps what "Show more" opened.
  const shown = useRef(25);

  const load = useCallback(async () => {
    try {
      // One request for all six columns.
      const r = await api<{ columns: Record<Bucket, Page> }>(`/leads/columns?${query}&take=${shown.current}`);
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
    const have = cols?.[b].leads.length ?? 0;
    try {
      const next = await api<Page>(`/leads?${query}&bucket=${b}&take=25&skip=${have}`);
      setCols((c) => (c ? { ...c, [b]: { total: next.total, leads: [...c[b].leads, ...next.leads] } } : c));
      shown.current = Math.max(shown.current, have + next.leads.length);
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Could not load more');
    }
  };

  const move = async (lead: Lead, to: Bucket) => {
    try {
      const r = await api<{ how: 'moved' | 'created' }>('/crm-activities/move', { method: 'POST', body: { type: 'lead', id: lead.id, bucket: to } });
      onNotice('ok', r.how === 'created' ? `Planned a to-do for ${lead.name} in “${BUCKETS.find((b) => b.id === to)!.label}”.` : `Moved ${lead.name}'s next to-do to “${BUCKETS.find((b) => b.id === to)!.label}”.`);
      void load();
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Could not move it');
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
    return <StateBox title="No leads match">No leads still being worked match these filters. Try another view, search or filter.</StateBox>;
  }
  const columns: ColumnData<Lead>[] = BUCKETS.map((b) => ({ id: b.id, total: cols[b.id].total, cards: cols[b.id].leads }));
  return (
    <ActivityColumns
      columns={columns}
      nameOf={(l) => l.name}
      canMove={canMove}
      onMove={(l, to) => void move(l, to)}
      onRefuse={(reason) => onNotice('error', reason)}
      onMore={(b) => void more(b)}
      card={(l) => (
        <>
          <button type="button" onClick={() => onOpen(l.id)} className="text-left font-medium text-ink hover:underline">
            {l.name}
          </button>
          <p className="text-xs text-ink-500">{[l.company_name, l.phone].filter(Boolean).join(' · ') || 'No company or phone'}</p>
          {l.next_deadline && <p className="text-xs text-ink-700">Due {formatDateTime(l.next_deadline)}</p>}
          <p className="flex flex-wrap items-center gap-1 text-xs text-ink-500">
            {personById(people, l.owner_id)?.name ?? 'No owner'}
            {l.attention_at && <span className="rounded-sm bg-info-subtle px-1 text-info-strong">needs attention</span>}
          </p>
        </>
      )}
    />
  );
}

type CalResponse = { days: { day: string; total: number; items: { id: string; name: string; status: string }[] }[]; total: number };
export interface DateField {
  code: string;
  label: string;
  type: string;
}

/**
 * The Calendar view of leads (CRM-33): leads placed on a day by a date field (created, next to-do, or a date field the company made),
 * a month at a time. A date field can be dragged to another day. Each day's number is the list for that day.
 */
export function LeadCalendar({
  query,
  version,
  fields,
  canEdit,
  onOpen,
  onNotice,
  onChanged,
}: {
  query: string;
  version: unknown;
  fields: DateField[];
  canEdit: boolean;
  onOpen: (id: string) => void;
  onNotice: (tone: 'ok' | 'error', text: string) => void;
  onChanged: () => void;
}) {
  const [month, setMonth] = useState(istMonth());
  const [field, setField] = useState('created');
  const [data, setData] = useState<CalResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [dayList, setDayList] = useState<{ day: string; leads: Lead[] } | null>(null);
  const editable = canEdit && fields.find((f) => f.code === field)?.type === 'date';

  const load = useCallback(async () => {
    const { from, to } = monthRange(month);
    try {
      setData(await api<CalResponse>(`/leads/calendar?${query}&cal_field=${field}&cal_from=${from}&cal_to=${to}`));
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
      const r = await api<Page>(`/leads?${query}&cal_field=${field}&cal_from=${day}&cal_to=${day}&take=50`);
      setDayList({ day, leads: r.leads });
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Could not load that day');
    }
  };
  const move = async (id: string, toDay: string) => {
    try {
      await api(`/leads/${id}`, { method: 'PUT', body: { custom: { [field]: toDay } } });
      onNotice('ok', `Moved to ${toDay.split('-').reverse().join('-')}.`);
      onChanged();
      void load();
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Could not move it');
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <label className="flex w-fit items-center gap-2 text-sm text-ink-500">
        Place leads by
        <select aria-label="Date field" className="h-9 rounded-md border border-line bg-surface px-3 text-base text-ink" value={field} onChange={(e) => setField(e.target.value)}>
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
          <MonthCalendar month={month} onMonth={setMonth} days={days} onOpen={onOpen} onMore={(d) => void openDay(d)} onMove={editable ? (id, d) => void move(id, d) : undefined} />
          <p role="status" className="text-sm text-ink-500">
            {data.total === 0 ? 'No leads fall in this month for this date. Try another month or date field.' : `${data.total.toLocaleString('en-IN')} lead${data.total === 1 ? '' : 's'} this month.`}
            {editable && ' Drag a lead to another day to change its date.'}
          </p>
        </>
      )}
      {dayList && (
        <Modal title={`Leads on ${dayList.day.split('-').reverse().join('-')}`} onClose={() => setDayList(null)}>
          <ul className="flex flex-col gap-1">
            {dayList.leads.map((l) => (
              <li key={l.id}>
                <button
                  type="button"
                  className="text-left text-primary hover:underline"
                  onClick={() => {
                    setDayList(null);
                    onOpen(l.id);
                  }}
                >
                  {l.name}
                </button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}
