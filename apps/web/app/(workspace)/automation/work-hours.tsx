'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Skeleton, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { ErrorState } from '../tasks/task-ui';

type Hours = { days: number[]; start: string; end: string; days_off: { day: string; name: string }[]; can_edit: boolean };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const dayText = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Company working hours and days off (IST), used by rules kept to working hours and "wait for the owner's working day". */
export function WorkHours() {
  const [h, setH] = useState<Hours | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [day, setDay] = useState('');
  const [name, setName] = useState('');

  const load = useCallback(async () => {
    try {
      setH(await api<Hours>('/automation/work-schedule'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    // Loading the schedule from the API when the tab opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (error) return <ErrorState error={error} onRetry={() => void load()} what="working hours" />;
  if (!h) return <div role="status" aria-label="Loading working hours" className="flex flex-col gap-2"><Skeleton className="h-9 w-96" /><Skeleton className="h-9 w-64" /></div>;

  const save = async () => {
    try {
      setH(await api<Hours>('/automation/work-schedule', { method: 'PUT', body: { days: h.days, start: h.start, end: h.end, days_off: h.days_off } }));
      setNotice('Working hours saved.');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not save');
    }
  };
  const ro = !h.can_edit;

  return (
    <section className="flex max-w-2xl flex-col gap-4" aria-label="Working hours">
      <p className="text-base text-ink-500">Rules set to “keep to working hours” run inside these hours (India time). A run that falls on a day off moves to the next working day.</p>
      {ro && <p role="status" className="rounded-lg border border-line bg-surface-subtle p-3 text-base">Changing these needs the “Change other CRM settings” permission.</p>}
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-ink-700">Working days</legend>
        <div className="flex flex-wrap gap-3">
          {DAYS.map((d, i) => (
            <label key={d} className="flex items-center gap-1 text-base">
              <input type="checkbox" disabled={ro} checked={h.days.includes(i + 1)} onChange={(e) => setH({ ...h, days: e.target.checked ? [...h.days, i + 1].sort() : h.days.filter((x) => x !== i + 1) })} /> {d}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-3">
        <Labeled label="Starts (IST)"><input type="time" disabled={ro} className={cn(fieldBase, 'w-32')} value={h.start} onChange={(e) => setH({ ...h, start: e.target.value })} /></Labeled>
        <Labeled label="Ends (IST)"><input type="time" disabled={ro} className={cn(fieldBase, 'w-32')} value={h.end} onChange={(e) => setH({ ...h, end: e.target.value })} /></Labeled>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-ink-700">Days off</legend>
        {!h.days_off.length && <p className="text-base text-ink-500">No days off yet. Add holidays such as Republic Day or Diwali.</p>}
        <ul className="flex flex-col gap-1">
          {h.days_off.map((d) => (
            <li key={d.day} className="flex items-center gap-3 text-base">
              <span className="w-28">{dayText(d.day)}</span>
              <span className="flex-1">{d.name}</span>
              {!ro && <Button size="sm" variant="ghost" onClick={() => setH({ ...h, days_off: h.days_off.filter((x) => x.day !== d.day) })}>Remove</Button>}
            </li>
          ))}
        </ul>
        {!ro && (
          <div className="flex flex-wrap items-end gap-2">
            <Labeled label="Date"><input type="date" className={cn(fieldBase, 'w-40')} value={day} onChange={(e) => setDay(e.target.value)} /></Labeled>
            <Labeled label="Name"><input className={cn(fieldBase, 'w-56')} value={name} onChange={(e) => setName(e.target.value)} placeholder="Diwali" /></Labeled>
            <Button size="sm" disabled={!day || h.days_off.some((x) => x.day === day)} onClick={() => { setH({ ...h, days_off: [...h.days_off, { day, name }].sort((a, b) => a.day.localeCompare(b.day)) }); setDay(''); setName(''); }}>Add day off</Button>
          </div>
        )}
      </fieldset>
      {!ro && <Button variant="primary" className="self-start" onClick={() => void save()}>Save working hours</Button>}
      {notice && <p role="status" className="text-base">{notice}</p>}
    </section>
  );
}
