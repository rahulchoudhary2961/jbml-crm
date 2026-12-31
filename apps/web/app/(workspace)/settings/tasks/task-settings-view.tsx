'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, fieldBase, Labeled } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { useAccess } from '@/lib/access';
import { api } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '../../tasks/task-ui';

interface TaskSettings { default_deadline_days: number; escalate_after_hours: number }

/** Company-wide task settings: the usual deadline (TSK-13) and when an overdue task goes to the department head (TSK-08). */
export function TaskSettingsView() {
  const access = useAccess();
  const admin = !!access && access.role !== 'member';
  const [f, setF] = useState<{ days: string; hours: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, once] = useOnce();
  const show = (d: TaskSettings) => setF({ days: String(d.default_deadline_days), hours: String(d.escalate_after_hours) });
  const load = useCallback(() => {
    api<TaskSettings>('/task-settings').then((d) => { show(d); setError(null); }).catch(setError);
  }, []);
  useEffect(load, [load]);
  const save = async () => {
    try {
      show(await api<TaskSettings>('/task-settings', { method: 'PUT', body: { default_deadline_days: Number(f!.days), escalate_after_hours: Number(f!.hours) } }));
      setNote({ text: 'Saved.' });
    } catch (err) {
      setNote({ text: err instanceof Error ? err.message : 'Could not save', bad: true });
    }
  };
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">← Settings</Link>
        <h1 className="text-3xl font-semibold">Task settings</h1>
        <p className="text-base text-ink-500">They hold for the whole company. Working days follow the <Link href="/automation?entity=hours" className="text-primary hover:underline">working hours and days off</Link>.</p>
      </div>
      {error ? <ErrorState error={error} what="settings" onRetry={load} /> : !f ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading settings…</div> : (
        <form className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
          <Labeled label="A new task is due after this many working days"><input type="number" required min={1} max={365} disabled={!admin} className={cn(fieldBase, 'w-32')} value={f.days} onChange={(e) => { setF({ ...f, days: e.target.value }); setNote(null); }} /></Labeled>
          <Labeled label="Tell the department head when a task is overdue by this many hours"><input type="number" required min={1} max={720} disabled={!admin} className={cn(fieldBase, 'w-32')} value={f.hours} onChange={(e) => { setF({ ...f, hours: e.target.value }); setNote(null); }} /></Labeled>
          <p className="text-sm text-ink-500">Heads are chosen under <Link href="/settings/departments" className="text-primary hover:underline">Departments</Link>.</p>
          {admin ? <div className="flex items-center gap-3"><Button type="submit" variant="primary" loading={busy}>Save</Button>{note && <p role={note.bad ? 'alert' : 'status'} className={cn('text-base', note.bad ? 'text-danger-text' : 'text-success-strong')}>{note.text}</p>}</div> : access && <p className="text-sm text-ink-500">Only an owner or admin can change these.</p>}
        </form>
      )}
    </div>
  );
}
