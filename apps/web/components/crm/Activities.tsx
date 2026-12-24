'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { removeJob, runJobs, sendJob, type ActivityFile, type FileJob } from '@/lib/activities';
import { api } from '@/lib/api';
import { activePeople, formatDateTime, personById, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '@/app/(workspace)/tasks/task-ui';
import { FailedFiles, FormFiles, useCardFiles, useStrayDropGuard } from './ActivityFiles';
import { ClientField, contactName, type ClientContact, type ClientValue } from './ClientPicker';

interface TemplateChoice {
  id: string;
  name: string;
  scope: 'personal' | 'shared';
}

export type ActivityParent = 'lead' | 'deal' | 'contact' | 'company' | 'invoice' | 'item';
type Kind = 'call' | 'meeting' | 'todo' | 'email';
type Color = 'none' | 'red' | 'orange' | 'green' | 'blue';

export interface Activity {
  id: string;
  kind: Kind | 'incoming';
  incoming_kind: 'missed_call' | 'email' | 'chat' | 'payment' | 'enquiry' | null;
  subject: string;
  description: string | null;
  deadline: string | null;
  responsible_id: string;
  responsible_name: string | null;
  completed_at: string | null;
  color: Color;
  add_to_calendar: boolean;
  location: string | null;
  video_link: string | null;
  auto_complete: boolean;
  customer_ids: string[];
  invitee_ids: string[];
  postponed_count: number;
  reminders: number[];
  files: ActivityFile[];
}

const KIND_LABEL: Record<Kind, string> = { call: 'Call', meeting: 'Meeting', todo: 'To-do', email: 'Email' };
const INCOMING_LABEL: Record<string, string> = { missed_call: 'Missed call', email: 'Email received', chat: 'Chat', payment: 'Payment received', enquiry: 'New enquiry' };
const COLOR_LABEL: Record<Color, string> = { none: 'No colour', red: 'Red', orange: 'Orange', green: 'Green', blue: 'Blue' };
// Whole class names, so the style sheet keeps them.
const COLOR_BAR: Record<Color, string> = { none: 'border-l-line', red: 'border-l-danger', orange: 'border-l-warning', green: 'border-l-success', blue: 'border-l-info' };
const PRESETS = [
  { minutes: 0, label: 'At the time' },
  { minutes: 15, label: '15 minutes before' },
  { minutes: 60, label: '1 hour before' },
  { minutes: 1440, label: '1 day before' },
];
const POSTPONE = [
  { minutes: 60, label: '1 hour' },
  { minutes: 1440, label: '1 day' },
  { minutes: 3 * 1440, label: '3 days' },
  { minutes: 7 * 1440, label: '1 week' },
];
const IST = 'Asia/Kolkata';

/** "2026-12-21T10:00": a date and time on an Indian clock, the way a date-time input holds it. */
function toIstInput(d: Date | string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(d));
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return `${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}`;
}
const fromIstInput = (v: string) => new Date(`${v}:00+05:30`).toISOString();

export function describeOffset(minutes: number): string {
  if (minutes === 0) return 'At the time';
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? '' : 's'} before`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? '' : 's'} before`;
  return `${minutes} minute${minutes === 1 ? '' : 's'} before`;
}

/**
 * Activities on a CRM record (CRM-31), after Bitrix24's activities: calls, meetings, to-dos and logged emails with a
 * deadline, reminders, a colour and files, plus incoming items that wait until someone deals with them. Anyone who can see the
 * record sees them; changing them takes the right to edit the record.
 */
export function Activities({ type, id, people: given, canEdit, onChanged }: { type: ActivityParent; id: string; people?: Person[]; canEdit: boolean; onChanged?: () => void }) {
  // The team, for names and for choosing who is responsible: given by the screen, or loaded here.
  const [loaded, setLoaded] = useState<Person[]>([]);
  useEffect(() => {
    if (given) return;
    api<{ people: Person[] }>('/people').then((d) => setLoaded(d.people)).catch(() => undefined);
  }, [given]);
  const people = given ?? loaded;
  const [items, setItems] = useState<Activity[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<Activity | 'new' | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [nowMs] = useState(() => Date.now());
  const [busy, once] = useOnce();
  useStrayDropGuard(canEdit);

  const load = useCallback(() => {
    api<{ activities: Activity[] }>(`/crm-activities?type=${type}&id=${id}`)
      .then((d) => {
        setItems(d.activities);
        setError(null);
      })
      .catch(setError);
  }, [type, id]);
  useEffect(() => {
    // Loading the record's activities when it opens is what this effect is for.
    setItems(null);
    load();
  }, [load]);

  const done = (msg: string) => {
    setNotice(msg);
    setProblem('');
    load();
    onChanged?.();
  };
  const act = (fn: () => Promise<unknown>, msg: string) =>
    once(async () => {
      setNotice('');
      setProblem('');
      try {
        await fn();
        done(msg);
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'That did not work');
      }
    });

  const open = (items ?? []).filter((a) => !a.completed_at);
  const finished = (items ?? []).filter((a) => a.completed_at);

  return (
    <section className="flex flex-col gap-2" aria-label="Activities">
      <div className="flex items-center justify-between">
        <h3 className="text-md font-semibold">Activities</h3>
        {canEdit && (
          <Button size="sm" onClick={() => setEditing('new')}>
            Add activity
          </Button>
        )}
      </div>
      {notice && (
        <p role="status" className="text-sm text-success-strong">
          {notice}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-sm text-danger-text">
          {problem}
        </p>
      )}
      {error ? (
        <ErrorState error={error} onRetry={load} what="activities" />
      ) : items === null ? (
        <div role="status" aria-label="Loading activities" className="flex flex-col gap-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : items.length === 0 ? (
        <StateBox title="No activities yet">
          Schedule a call, a meeting or a to-do so the next step is never forgotten. Things that arrive on their own, like a payment, show up here too.
        </StateBox>
      ) : (
        <>
          {open.length === 0 && <p className="text-sm text-ink-500">Nothing is waiting. Everything here is done.</p>}
          <ul className="flex flex-col gap-2">
            {open.map((a) => (
              <OpenActivity key={a.id} a={a} people={people} canEdit={canEdit} nowMs={nowMs} busy={busy} act={act} onEdit={() => setEditing(a)} onChanged={done} />
            ))}
          </ul>
          {finished.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-ink-500">Done ({finished.length})</summary>
              <ul className="mt-1 flex flex-col gap-1">
                {finished.map((a) => (
                  <DoneActivity key={a.id} a={a} people={people} canEdit={canEdit} onChanged={done} />
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {editing && (
        <ActivityForm
          type={type}
          id={id}
          activity={editing === 'new' ? null : editing}
          people={people}
          onClose={() => setEditing(null)}
          onSaved={done}
        />
      )}
    </section>
  );
}

const labelOf = (a: Activity) => (a.kind === 'incoming' ? INCOMING_LABEL[a.incoming_kind ?? 'enquiry'] : KIND_LABEL[a.kind]);

/** An open activity's card: what it is, its files, and what can be done with it. */
function OpenActivity({
  a,
  people,
  canEdit,
  nowMs,
  busy,
  act,
  onEdit,
  onChanged,
}: {
  a: Activity;
  people: Person[];
  canEdit: boolean;
  nowMs: number;
  busy: boolean;
  act: (fn: () => Promise<unknown>, msg: string) => Promise<unknown>;
  onEdit: () => void;
  onChanged: (msg: string) => void;
}) {
  const incoming = a.kind === 'incoming';
  const overdue = !incoming && !!a.deadline && new Date(a.deadline).getTime() < nowMs;
  const [asking, setAsking] = useState(false);
  const files = useCardFiles(a, { people, canEdit: canEdit && !incoming, onChanged });
  return (
    <li {...files.card} className={cn('flex flex-col gap-1 rounded-md border border-l-4 border-line p-2 text-sm', COLOR_BAR[a.color], files.over && 'bg-info-faint ring')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">{labelOf(a)}</span>
        <span className="font-medium">{a.subject}</span>
        <span className={overdue ? 'text-danger-text' : 'text-ink-500'}>{incoming ? 'Waiting for you' : `${overdue ? 'Overdue, ' : 'Due '}${formatDateTime(a.deadline)}`}</span>
      </div>
      {a.description && <p className="whitespace-pre-wrap text-ink-700">{a.description}</p>}
      <p className="text-xs text-ink-500">
        {a.responsible_name ?? personById(people, a.responsible_id)?.name ?? 'Someone'}
        {a.location ? ` · ${a.location}` : ''}
        {a.add_to_calendar ? ' · on the calendar' : ''}
        {a.auto_complete ? ' · done when the stage changes' : ''}
        {a.reminders.length ? ` · Reminder: ${a.reminders.map(describeOffset).join(', ').toLowerCase()}` : ''}
        {a.postponed_count ? ` · postponed ${a.postponed_count}×` : ''}
      </p>
      {a.video_link && (
        <a className="w-fit text-primary hover:underline" href={a.video_link} target="_blank" rel="noopener noreferrer">
          Join the video call
        </a>
      )}
      {files.list}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(() => api(`/crm-activities/${a.id}/complete`, { method: 'POST' }), `Done: ${a.subject}`)}>
            Done
          </Button>
          {!incoming && (
            <select
              aria-label={`Postpone ${a.subject}`}
              className="h-8 rounded-md border border-line bg-surface px-2 text-sm"
              value=""
              disabled={busy}
              onChange={(e) => {
                const minutes = Number(e.target.value);
                if (minutes) void act(() => api(`/crm-activities/${a.id}/postpone`, { method: 'POST', body: { minutes } }), `Postponed: ${a.subject}`);
              }}
            >
              <option value="">Postpone…</option>
              {POSTPONE.map((p) => (
                <option key={p.minutes} value={p.minutes}>
                  By {p.label}
                </option>
              ))}
            </select>
          )}
          {!incoming && (
            <Button size="sm" onClick={onEdit}>
              Edit
            </Button>
          )}
          {files.attach}
          {asking ? (
            <span className="flex items-center gap-1">
              <span>{a.files.length ? 'Delete this and its files?' : 'Delete this?'}</span>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void act(() => api(`/crm-activities/${a.id}`, { method: 'DELETE' }), 'Deleted.')}>
                Yes, delete
              </Button>
              <Button size="sm" onClick={() => setAsking(false)}>
                Keep
              </Button>
            </span>
          ) : (
            <Button size="sm" onClick={() => setAsking(true)}>
              Delete
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** A finished one: a line, with its files. More can still be added, like the notes of a meeting that is over. */
function DoneActivity({ a, people, canEdit, onChanged }: { a: Activity; people: Person[]; canEdit: boolean; onChanged: (msg: string) => void }) {
  const files = useCardFiles(a, { people, canEdit: canEdit && a.kind !== 'incoming', onChanged });
  return (
    <li {...files.card} className={cn('flex flex-col gap-1 rounded text-ink-500', files.over && 'bg-info-faint ring')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="line-through">{a.subject}</span>
        <span>{labelOf(a)} · done {formatDateTime(a.completed_at)}</span>
        {files.attach}
      </div>
      {files.list}
    </li>
  );
}

function ActivityForm({
  type,
  id,
  activity,
  people,
  onClose,
  onSaved,
}: {
  type: ActivityParent;
  id: string;
  activity: Activity | null;
  people: Person[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [kind, setKind] = useState<Kind>((activity?.kind as Kind) ?? 'call');
  const [subject, setSubject] = useState(activity?.subject ?? '');
  const [description, setDescription] = useState(activity?.description ?? '');
  const [deadline, setDeadline] = useState(() => toIstInput(activity?.deadline ?? new Date(Date.now() + 3 * 24 * 3600 * 1000)));
  const [reminders, setReminders] = useState<number[]>(activity?.reminders ?? []);
  const [custom, setCustom] = useState({ n: '', unit: '60' });
  const [color, setColor] = useState<Color>(activity?.color ?? 'none');
  const [calendar, setCalendar] = useState(activity?.add_to_calendar ?? false);
  const [location, setLocation] = useState(activity?.location ?? '');
  const [video, setVideo] = useState(activity?.video_link ?? '');
  const [auto, setAuto] = useState(activity?.auto_complete ?? false);
  const [responsible, setResponsible] = useState(activity?.responsible_id ?? '');
  const [invitees, setInvitees] = useState<Set<string>>(new Set(activity?.invitee_ids ?? []));
  // The customer already involved, by name. It is saved only when it was changed here, so one this person cannot see stays on the activity.
  const [customer, setCustomer] = useState<ClientValue>({ contact: null, company: null });
  const [customerChanged, setCustomerChanged] = useState(false);
  const involved = activity?.customer_ids[0];
  useEffect(() => {
    if (!involved) return;
    let live = true;
    api<ClientContact>(`/contacts/${involved}`)
      .then((c) => live && setCustomer((v) => (v.contact ? v : { ...v, contact: { id: c.id, name: contactName(c) } })))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [involved]);
  const [log, setLog] = useState(false);
  // Files wait here until the activity is saved: a new one has nothing to add them to yet, and Cancel must undo a removal.
  const [kept, setKept] = useState<ActivityFile[]>(activity?.files ?? []);
  const [chosen, setChosen] = useState<File[]>([]);
  const [progress, setProgress] = useState('');
  // The activity is saved but some of its files are not: only those are left to do.
  const [left, setLeft] = useState<{ jobs: FileJob[]; msg: string } | null>(null);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const team = activePeople(people);
  const [templates, setTemplates] = useState<TemplateChoice[]>([]);
  const [templateNote, setTemplateNote] = useState('');
  useEffect(() => {
    // Templates for this kind of record, offered when logging an email.
    if (kind !== 'email' || activity) return;
    let live = true;
    api<{ templates: TemplateChoice[] }>(`/email-templates?record_type=${type}&record_id=${id}`)
      .then((d) => live && setTemplates(d.templates))
      .catch(() => live && setTemplates([]));
    return () => {
      live = false;
    };
  }, [kind, activity, type, id]);
  /** Fills the subject and description from the template, as the server renders them for this record. Both stay editable. */
  const useTemplate = async (templateId: string) => {
    setError('');
    setTemplateNote('');
    if (!templateId) return;
    try {
      const r = await api<{ subject: string; body: string; empty: string[] }>(`/email-templates/${templateId}/render`, { method: 'POST', body: { record_type: type, record_id: id } });
      setSubject(r.subject);
      setDescription(r.body);
      setTemplateNote(r.empty.length ? `Nothing to fill in for ${r.empty.join(', ')}, so it was left out.` : 'Filled in from the template. Edit it before you save.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not use that template');
    }
  };

  const toggleReminder = (m: number) => setReminders((r) => (r.includes(m) ? r.filter((x) => x !== m) : [...r, m].sort((a, b) => a - b)));
  const addCustom = () => {
    const m = Math.round(Number(custom.n) * Number(custom.unit));
    if (!Number.isFinite(m) || m < 0 || m > 30 * 1440) return setError('A reminder can be set up to 30 days before.');
    setError('');
    setReminders((r) => (r.includes(m) ? r : [...r, m].sort((a, b) => a - b)));
    setCustom({ ...custom, n: '' });
  };

  /** The files of an activity that is saved. When all went well the form closes; if not it stays with what is left, or says so on the record once it was closed. */
  const doFiles = async (jobs: FileJob[], msg: string) => {
    const failed = await runJobs(jobs, (n) => setProgress(jobs.length === 1 ? 'Saving the file…' : `Saving file ${n} of ${jobs.length}…`));
    setProgress('');
    if (failed.length && shown.current) return setLeft({ jobs: failed, msg });
    onSaved([msg, ...failed.map((f) => `“${f.name}” was not ${f.what}. ${f.problem}`)].join(' '));
    if (shown.current) onClose();
  };

  const save = async () => {
    setError('');
    if (!log && !deadline) return setError('Choose a deadline.');
    if (reminders.length > 5) return setError('An activity can have at most 5 reminders.');
    const body: Record<string, unknown> = {
      kind,
      subject: subject.trim() || undefined,
      description: description.trim() || null,
      deadline: deadline ? fromIstInput(deadline) : undefined,
      reminders,
      color,
      add_to_calendar: calendar,
      location: location.trim() || null,
      video_link: video.trim() || null,
      auto_complete: auto,
      responsible_id: responsible || undefined,
      invitee_ids: [...invitees],
      ...(customerChanged ? { customer_ids: customer.contact ? [customer.contact.id] : [] } : {}),
    };
    try {
      let savedId = activity?.id ?? '';
      if (activity) {
        await api(`/crm-activities/${activity.id}`, { method: 'PUT', body: { ...body, subject: subject.trim() || 'Contact customer' } });
      } else {
        savedId = (await api<Activity>('/crm-activities', { method: 'POST', body: { ...body, type, id, log: log || undefined, ...(log ? { deadline: undefined, reminders: [] } : {}) } })).id;
      }
      // Removals first: they make room for the new ones.
      const gone = (activity?.files ?? []).filter((f) => !kept.includes(f));
      await doFiles([...gone.map((f) => removeJob(savedId, f)), ...chosen.map((f) => sendJob(savedId, f))], activity ? 'Saved.' : log ? 'Logged.' : 'Activity added.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };

  if (left) {
    const close = () => {
      onSaved(left.msg);
      onClose();
    };
    return (
      <Modal title="Some files need another try" onClose={close}>
        <div role="alert" className="flex flex-col gap-2">
          <p className="text-base">The activity is saved, but not all of its files are.</p>
          <FailedFiles
            jobs={left.jobs}
            disabled={busy}
            onForget={(j) => {
              const jobs = left.jobs.filter((x) => x !== j);
              if (jobs.length) setLeft({ ...left, jobs });
              else close();
            }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" autoFocus disabled={busy} onClick={() => void once(() => doFiles(left.jobs, left.msg))}>
            {busy ? progress || 'Saving…' : 'Try again'}
          </Button>
          <Button disabled={busy} onClick={close}>Close without {left.jobs.length === 1 ? 'it' : 'them'}</Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={activity ? 'Edit activity' : 'Add activity'} onClose={onClose} wide>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Labeled label="Type">
          <select className={fieldClass} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </Labeled>
        <Labeled label="Subject">
          <input className={fieldClass} value={subject} placeholder="Contact customer" maxLength={200} onChange={(e) => setSubject(e.target.value)} />
        </Labeled>
      </div>
      {kind === 'email' && !activity && templates.length > 0 && (
        <Labeled label="Use a template">
          <select className={fieldClass} defaultValue="" onChange={(e) => void useTemplate(e.target.value)}>
            <option value="">No template</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}{t.scope === 'shared' ? '' : ' (only me)'}
              </option>
            ))}
          </select>
        </Labeled>
      )}
      {templateNote && <p role="status" className="text-sm text-ink-500">{templateNote}</p>}
      <Labeled label="Description">
        <textarea className={cn(fieldClass, 'h-20 py-2')} value={description} maxLength={5000} onChange={(e) => setDescription(e.target.value)} />
      </Labeled>
      <FormFiles kept={kept} chosen={chosen} onKept={setKept} onChosen={setChosen} disabled={busy} />
      {!activity && (
        <label className="flex items-center gap-2 text-base">
          <input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} />
          It already happened. Just log it as done.
        </label>
      )}
      {!log && (
        <>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Labeled label="Deadline (IST)">
              <input type="datetime-local" className={fieldClass} value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </Labeled>
            <Labeled label="Responsible">
              <select className={fieldClass} value={responsible} onChange={(e) => setResponsible(e.target.value)}>
                <option value="">Me</option>
                {team.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Labeled>
          </div>
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-medium text-ink-700">Reminders</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {PRESETS.map((p) => (
                <label key={p.minutes} className="flex items-center gap-2 text-base">
                  <input type="checkbox" checked={reminders.includes(p.minutes)} onChange={() => toggleReminder(p.minutes)} />
                  {p.label}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-base">
              <input aria-label="Custom reminder amount" inputMode="numeric" className="h-9 w-20 rounded-md border border-line bg-surface px-2" value={custom.n} onChange={(e) => setCustom({ ...custom, n: e.target.value.replace(/\D/g, '') })} />
              <select aria-label="Custom reminder unit" className="h-9 rounded-md border border-line bg-surface px-2" value={custom.unit} onChange={(e) => setCustom({ ...custom, unit: e.target.value })}>
                <option value="1">minutes</option>
                <option value="60">hours</option>
                <option value="1440">days</option>
              </select>
              before
              <Button size="sm" disabled={!custom.n} onClick={addCustom}>
                Add reminder
              </Button>
            </div>
            {reminders.filter((m) => !PRESETS.some((p) => p.minutes === m)).length > 0 && (
              <ul className="flex flex-wrap gap-2 text-sm">
                {reminders
                  .filter((m) => !PRESETS.some((p) => p.minutes === m))
                  .map((m) => (
                    <li key={m} className="flex items-center gap-1 rounded-sm bg-surface-subtle px-2 py-0.5">
                      {describeOffset(m)}
                      <button type="button" aria-label={`Remove reminder ${describeOffset(m)}`} className="text-ink-500 hover:text-ink" onClick={() => toggleReminder(m)}>
                        ×
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </fieldset>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Labeled label="Address">
              <input className={fieldClass} value={location} maxLength={300} onChange={(e) => setLocation(e.target.value)} />
            </Labeled>
            <Labeled label="Video call link">
              <input className={fieldClass} value={video} placeholder="https://" maxLength={500} onChange={(e) => setVideo(e.target.value)} />
            </Labeled>
            <Labeled label="Colour">
              <select className={fieldClass} value={color} onChange={(e) => setColor(e.target.value as Color)}>
                {(Object.keys(COLOR_LABEL) as Color[]).map((c) => (
                  <option key={c} value={c}>
                    {COLOR_LABEL[c]}
                  </option>
                ))}
              </select>
            </Labeled>
            <ClientField label="Customer involved" value={customer} onChange={(v) => { setCustomer(v); setCustomerChanged(true); }} />
          </div>
          {team.length > 1 && (
            <fieldset className="flex flex-col gap-1">
              <legend className="text-sm font-medium text-ink-700">Colleagues invited</legend>
              <div className="flex max-h-28 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
                {team.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-base">
                    <input
                      type="checkbox"
                      checked={invitees.has(p.id)}
                      onChange={() => setInvitees((s) => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })}
                    />
                    {p.name}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <label className="flex items-center gap-2 text-base">
            <input type="checkbox" checked={calendar} onChange={(e) => setCalendar(e.target.checked)} />
            Add to the calendar
          </label>
          {(type === 'lead' || type === 'deal') && (
            <label className="flex items-center gap-2 text-base">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              Complete automatically when the {type === 'lead' ? 'status' : 'stage'} changes
            </label>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void once(save)}>
          {busy ? progress || 'Saving…' : activity ? 'Save' : log ? 'Log it' : 'Add activity'}
        </Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Modal>
  );
}
