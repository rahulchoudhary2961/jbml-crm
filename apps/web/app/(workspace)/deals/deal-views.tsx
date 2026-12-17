'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ActivityColumns, BUCKETS, type Bucket, type ColumnData } from '@/components/crm/ActivityColumns';
import { MonthCalendar, istDay, istMonth, type CalDay } from '@/components/crm/MonthCalendar';
import { Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { rupees, type Deal } from '@/lib/deals';
import { formatDateTime, personById, type Person } from '@/lib/tasks';

/**
 * The Activities view of deals (CRM-33): each open deal under the column of its earliest dated to-do. The server works out the column
 * (deadline_bucket) for every deal, in India time, so the browser's clock never decides it.
 */
export function DealActivityBoard({
  deals,
  people,
  canMove,
  onNotice,
  onChanged,
}: {
  deals: Deal[];
  people: Person[];
  canMove: boolean;
  onNotice: (ok: boolean, text: string) => void;
  onChanged: () => void;
}) {
  const columns: ColumnData<Deal>[] = BUCKETS.map((b) => {
    const cards = deals.filter((d) => d.deadline_bucket === b.id);
    return { id: b.id, total: cards.length, cards };
  });
  const move = async (deal: Deal, to: Bucket) => {
    try {
      const r = await api<{ how: 'moved' | 'created' }>('/crm-activities/move', { method: 'POST', body: { type: 'deal', id: deal.id, bucket: to } });
      const label = BUCKETS.find((b) => b.id === to)!.label;
      onNotice(true, r.how === 'created' ? `Planned a to-do for ${deal.name} in “${label}”.` : `Moved ${deal.name}'s next to-do to “${label}”.`);
      onChanged();
    } catch (err) {
      onNotice(false, err instanceof Error ? err.message : 'Could not move it');
    }
  };
  return (
    <ActivityColumns
      columns={columns}
      nameOf={(d) => d.name}
      canMove={canMove}
      onMove={(d, to) => void move(d, to)}
      onRefuse={(reason) => onNotice(false, reason)}
      card={(d) => (
        <>
          <Link href={`/deals/${d.id}`} className="font-medium text-ink hover:underline">
            {d.name}
          </Link>
          <p className="text-xs text-ink-500">{d.company_name ?? d.contact_name ?? 'No contact yet'}</p>
          <p className="flex items-center justify-between text-xs">
            <span className="font-semibold">{rupees(d.value)}</span>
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

/** The day (India time) a deal sits on for a date field, or null when it has none. */
function dayOf(d: Deal, field: string): string | null {
  if (field === 'close') return d.expected_close_date ? d.expected_close_date.slice(0, 10) : null;
  if (field === 'created') return istDay(d.created_at);
  if (field === 'next') return d.next_deadline ? istDay(d.next_deadline) : null;
  const v = d.custom?.[field];
  if (typeof v !== 'string' || !v) return null;
  return v.length > 10 ? istDay(v) : v.slice(0, 10);
}

/**
 * The Calendar view of deals (CRM-33): the deals on screen placed on a day by a date field, a month at a time. The close date and the
 * date fields a company made can be dragged to another day.
 */
export function DealCalendar({
  deals,
  fields,
  canEdit,
  onNotice,
  onChanged,
}: {
  deals: Deal[];
  fields: DealDateField[];
  canEdit: boolean;
  onNotice: (ok: boolean, text: string) => void;
  onChanged: () => void;
}) {
  const [month, setMonth] = useState(istMonth());
  const [field, setField] = useState('close');
  const [dayList, setDayList] = useState<string | null>(null);
  const custom = fields.find((f) => f.code === field);
  const editable = canEdit && (field === 'close' || custom?.type === 'date');

  const byDay: Record<string, Deal[]> = {};
  for (const d of deals) {
    const day = dayOf(d, field);
    if (day && day.startsWith(month)) (byDay[day] ??= []).push(d);
  }
  const days: Record<string, CalDay> = Object.fromEntries(
    Object.entries(byDay).map(([day, list]) => {
      const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
      return [day, { total: sorted.length, items: sorted.slice(0, 4).map((d) => ({ id: d.id, label: d.name, draggable: editable })) }];
    }),
  );
  const total = Object.values(byDay).reduce((n, l) => n + l.length, 0);

  const move = async (id: string, toDay: string) => {
    const body = field === 'close' ? { expected_close_date: toDay } : { custom: { [field]: toDay } };
    try {
      await api(`/deals/${id}`, { method: 'PUT', body });
      onNotice(true, `Moved to ${toDay.split('-').reverse().join('-')}.`);
      onChanged();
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
      <MonthCalendar
        month={month}
        onMonth={setMonth}
        days={days}
        onOpen={(id) => window.location.assign(`/deals/${id}`)}
        onMore={setDayList}
        onMove={editable ? (id, day) => void move(id, day) : undefined}
      />
      <p role="status" className="text-sm text-ink-500">
        {total === 0 ? 'No deals fall in this month for this date. Try another month or date field.' : `${total.toLocaleString('en-IN')} deal${total === 1 ? '' : 's'} this month.`}
        {editable && ' Drag a deal to another day to change its date.'}
      </p>
      {dayList && (
        <Modal title={`Deals on ${dayList.split('-').reverse().join('-')}`} onClose={() => setDayList(null)}>
          <ul className="flex flex-col gap-1">
            {(byDay[dayList] ?? []).map((d) => (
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
