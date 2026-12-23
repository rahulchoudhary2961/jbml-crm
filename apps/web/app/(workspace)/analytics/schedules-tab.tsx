'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, fieldClass, confirmAction } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { hasRight, useAccess } from '@/lib/access';
import { formatDay, type Pipeline } from '@/lib/deals';
import { REPORT_LABEL, SCHEDULE_PERIOD_LABEL, WEEKDAYS, type Schedule } from '@/lib/reports';
import { activePeople, personById, type Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { Loading } from './report-filters';

interface Message {
  id: string;
  schedule_name: string | null;
  to_email: string;
  subject: string;
  status: string;
  created_at: string;
}
interface Draft {
  id: string | null;
  name: string;
  report: Schedule['report'];
  period: Schedule['period'];
  pipeline_id: string;
  weekday: number;
  send_time: string;
  recipient_ids: string[];
}

const when = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 330 * 60000).toISOString();
  return `${formatDay(d.slice(0, 10))}, ${d.slice(11, 16)} IST`;
};

/** Dashboards and reports sent by email on a weekday and time in IST (CRM-43). */
export function SchedulesTab({ people, pipelines, me }: { people: Person[]; pipelines: Pipeline[]; me: string | null }) {
  const access = useAccess();
  const manager = hasRight(access, 'crm_settings');
  const [data, setData] = useState<{ schedules: Schedule[]; limit: number } | null>(null);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api('/reports/schedules'));
      setError(null);
      if (manager) setMessages((await api<{ messages: Message[] }>('/reports/outbox')).messages);
    } catch (err) {
      setError(err);
    }
  }, [manager]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const active = activePeople(people);
  const nameOf = (id: string) => personById(people, id)?.name ?? 'Former member';
  const blank = (): Draft => ({ id: null, name: '', report: 'dashboard', period: 'last_7_days', pipeline_id: '', weekday: 1, send_time: '09:00', recipient_ids: me ? [me] : [] });
  const full = data ? data.schedules.length >= data.limit : false;

  const submit = async () => {
    if (!draft) return;
    setFormError('');
    setBusy(true);
    try {
      const body = { name: draft.name, report: draft.report, period: draft.period, pipeline_id: draft.report === 'deals_funnel' && draft.pipeline_id ? draft.pipeline_id : null, weekday: draft.weekday, send_time: draft.send_time, recipient_ids: draft.recipient_ids };
      await api(draft.id ? `/reports/schedules/${draft.id}` : '/reports/schedules', { method: draft.id ? 'PUT' : 'POST', body });
      setDraft(null);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError && err.status === 402 ? `Limit reached. ${err.message}` : err instanceof Error ? err.message : 'Could not save the schedule.');
    } finally {
      setBusy(false);
    }
  };
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setNote('');
    try {
      await fn();
      setNote(done);
      await load();
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'That did not work. Try again.');
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-ink-500">
          Each report is emailed on the weekday and time you choose (IST). The numbers are the ones the schedule&apos;s owner can see. Until an email service is connected, messages are saved to the sent list below instead of being delivered.
        </p>
        <Button variant="primary" disabled={full} onClick={() => { setFormError(''); setDraft(blank()); }}>New schedule</Button>
      </div>
      {full && <p role="status" className="text-sm text-warning-strong">Limit reached: a company can have {data?.limit} scheduled reports. Delete one to add another.</p>}
      {note && <p role="status" className="text-sm text-ink-700">{note}</p>}

      {error ? (
        <ErrorState error={error} what="schedules" onRetry={() => void load()} />
      ) : !data ? (
        <Loading what="schedules" />
      ) : data.schedules.length === 0 ? (
        <StateBox title="No scheduled reports yet" action={<Button onClick={() => { setFormError(''); setDraft(blank()); }}>New schedule</Button>}>
          Send yourself the sales dashboard every Monday at 9:00, or share a funnel with the team.
        </StateBox>
      ) : (
        <ul className="flex flex-col gap-2">
          {data.schedules.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3">
              <div className="min-w-0">
                <p className="font-semibold">{s.name}{!s.enabled && <span className="ml-2 text-sm font-normal text-ink-500">(paused)</span>}</p>
                <p className="text-sm text-ink-500">
                  {REPORT_LABEL[s.report]} · {SCHEDULE_PERIOD_LABEL[s.period]} · {WEEKDAYS[s.weekday - 1]} at {s.send_time} IST
                </p>
                <p className="text-sm text-ink-500">To {s.recipient_ids.map(nameOf).join(', ')}</p>
                <p className="text-sm text-ink-500">
                  {s.last_run ? (s.last_run.status === 'failed' ? <span className="text-danger-text">Last send failed: {s.last_run.error}</span> : `Last sent ${when(s.last_run.claimed_at)} to ${s.last_run.recipients}`) : 'Not sent yet'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void act(() => api(`/reports/schedules/${s.id}/send-now`, { method: 'POST' }), `Sent “${s.name}” now.`)}>Send now</Button>
                <Button size="sm" onClick={() => void act(() => api(`/reports/schedules/${s.id}`, { method: 'PUT', body: { enabled: !s.enabled } }), s.enabled ? 'Paused.' : 'Resumed.')}>{s.enabled ? 'Pause' : 'Resume'}</Button>
                <Button size="sm" onClick={() => { setFormError(''); setDraft({ id: s.id, name: s.name, report: s.report, period: s.period, pipeline_id: s.pipeline_id ?? '', weekday: s.weekday, send_time: s.send_time, recipient_ids: s.recipient_ids }); }}>Edit</Button>
                <Button size="sm" variant="danger" onClick={async () => { if (await confirmAction(`Delete “${s.name}”?`)) void act(() => api(`/reports/schedules/${s.id}`, { method: 'DELETE' }), 'Deleted.'); }}>Delete</Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {manager && messages && (
        <section aria-labelledby="sent-h" className="rounded-lg border border-line bg-surface p-4">
          <h2 id="sent-h" className="mb-2 text-md font-semibold">Sent list</h2>
          {messages.length === 0 ? (
            <p className="text-sm text-ink-500">Nothing has been sent yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-ink-500"><tr><th scope="col" className="p-1 text-left font-medium">When</th><th scope="col" className="p-1 text-left font-medium">To</th><th scope="col" className="p-1 text-left font-medium">Subject</th><th scope="col" className="p-1 text-left font-medium">Status</th><th /></tr></thead>
              <tbody className="divide-y divide-line-subtle">
                {messages.map((m) => (
                  <tr key={m.id}>
                    <td className="p-1">{when(m.created_at)}</td>
                    <td className="p-1">{m.to_email}</td>
                    <td className="p-1">{m.subject}</td>
                    <td className="p-1">{m.status === 'queued' ? 'Saved, not delivered' : m.status === 'sent' ? 'Delivered' : 'Failed'}</td>
                    <td className="p-1 text-right"><Button size="sm" onClick={() => void api<{ subject: string; html: string }>(`/reports/outbox/${m.id}`).then(setPreview).catch((e) => setNote(e.message))}>View</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {draft && (
        <Modal title={draft.id ? 'Edit scheduled report' : 'New scheduled report'} onClose={() => setDraft(null)}>
          <Labeled label="Name"><input className={fieldClass} value={draft.name} maxLength={100} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Labeled>
          <Labeled label="Report">
            <select className={fieldClass} value={draft.report} onChange={(e) => setDraft({ ...draft, report: e.target.value as Schedule['report'] })}>
              {Object.entries(REPORT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Labeled>
          {draft.report === 'deals_funnel' && (
            <Labeled label="Pipeline">
              <select className={fieldClass} value={draft.pipeline_id} onChange={(e) => setDraft({ ...draft, pipeline_id: e.target.value })}>
                <option value="">Default pipeline</option>
                {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Labeled>
          )}
          <Labeled label="Period covered">
            <select className={fieldClass} value={draft.period} onChange={(e) => setDraft({ ...draft, period: e.target.value as Schedule['period'] })}>
              {Object.entries(SCHEDULE_PERIOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Labeled>
          <div className="grid grid-cols-2 gap-3">
            <Labeled label="Day">
              <select className={fieldClass} value={draft.weekday} onChange={(e) => setDraft({ ...draft, weekday: Number(e.target.value) })}>
                {WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
              </select>
            </Labeled>
            <Labeled label="Time (IST)"><input type="time" className={fieldClass} value={draft.send_time} onChange={(e) => setDraft({ ...draft, send_time: e.target.value })} /></Labeled>
          </div>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-medium text-ink-700">Send to</legend>
            {manager ? (
              active.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-base">
                  <input type="checkbox" checked={draft.recipient_ids.includes(p.id)} onChange={(e) => setDraft({ ...draft, recipient_ids: e.target.checked ? [...draft.recipient_ids, p.id] : draft.recipient_ids.filter((x) => x !== p.id) })} />
                  {p.name}
                </label>
              ))
            ) : (
              <p className="text-base">You. Sending to others needs the CRM settings right.</p>
            )}
          </fieldset>
          {formError && <p role="alert" className="text-sm text-danger-text">{formError}</p>}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setDraft(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void submit()}>Save</Button>
          </div>
        </Modal>
      )}
      {preview && (
        <Modal title={preview.subject} wide onClose={() => setPreview(null)}>
          <iframe title="Email preview" sandbox="" srcDoc={preview.html} className="h-96 w-full rounded-md border border-line" />
        </Modal>
      )}
    </div>
  );
}
