'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ErrorState, PersonAvatar } from '@/app/(workspace)/tasks/task-ui';
import { istDay, istMonth, MonthCalendar, monthRange, type CalDay } from '@/components/crm/MonthCalendar';
import { Button, confirmAction, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, formatDateTime, formatDay, fromIstInput, peopleIn, personById, shiftDay, toIstInput, todayIst, type Person, type ProjectDetail, type ProjectMeeting } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { PeoplePicker } from './PeoplePicker';
import { areaClass } from './TaskFields';

const time = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
const ANSWER = { yes: 'Will attend', no: 'Will not attend', invited: 'No answer yet' } as const;
const SHOWN = 3;

/** The meetings of a project by month, in India time (25977611). `meeting` is the one the address asks for. */
export function ProjectCalendar({ project, people, me, meeting, creating, onCreating, onOpen }: { project: ProjectDetail; people: Person[]; me: string; meeting: string | null; creating: boolean; onCreating: (on: boolean) => void; onOpen: (id: string | null) => void }) {
  const { id, can } = project;
  const [month, setMonth] = useState(istMonth);
  const [list, setList] = useState<ProjectMeeting[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [day, setDay] = useState<string | null>(null);
  const [one, setOne] = useState<ProjectMeeting | null>(null);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const load = useCallback(async () => {
    try {
      const { from, to } = monthRange(month);
      setList((await api<{ meetings: ProjectMeeting[] }>(`/projects/${id}/meetings?from=${from}&to=${to}`)).meetings);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [id, month]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  useEffect(() => {
    if (!meeting) return;
    let gone = false;
    api<ProjectMeeting>(`/projects/${id}/meetings/${meeting}`).then((m) => { if (!gone) setOne(m); }).catch((e) => { if (!gone) { setNotice(e instanceof Error ? e.message : 'The meeting could not be opened'); onOpen(null); } });
    return () => { gone = true; };
  }, [id, meeting, onOpen]);

  if (error && !list) return <ErrorState error={error} what="calendar" onRetry={() => void load()} />;
  const days: Record<string, CalDay> = {};
  const { from, to } = monthRange(month);
  const onDay = (d: string) => (list ?? []).filter((m) => istDay(m.starts_at) <= d && istDay(new Date(Date.parse(m.ends_at) - 1)) >= d);
  for (let d = from; d <= to; d = shiftDay(d, 1)) {
    const all = onDay(d);
    if (all.length) days[d] = { total: all.length, items: all.slice(0, SHOWN).map((m) => ({ id: m.id, label: `${istDay(m.starts_at) === d ? time.format(new Date(m.starts_at)) : '…'} ${m.title}` })) };
  }
  const open = meeting && one?.id === meeting ? one : null;
  const close = () => { onOpen(null); setEditing(false); };
  const may = can.calendar_add && !project.archived_at && project.members.some((m) => m.user_id === me);
  return (
    <div className="flex flex-col gap-3">
      {may && <div><Button variant="primary" onClick={() => onCreating(true)}>New meeting</Button></div>}
      {notice && <p role="alert" className="text-base text-danger-text">{notice}</p>}
      {!list && <p role="status" className="text-base text-ink-500">Loading the calendar…</p>}
      <MonthCalendar month={month} onMonth={(m) => { setList(null); setMonth(m); }} days={days} onOpen={(m) => { setNotice(''); onOpen(m); }} onMore={setDay} />
      {list && !list.length && <p className="text-base text-ink-500">No meetings this month.{may ? ' Each new one gets a chat of its own for the people you invite.' : ''}</p>}
      {day && (
        <Modal title={formatDay(day)} onClose={() => setDay(null)}>
          <ul className="divide-y divide-line">{onDay(day).map((m) => <li key={m.id}><button type="button" className="w-full py-2 text-left text-base hover:underline" onClick={() => { setDay(null); onOpen(m.id); }}>{time.format(new Date(m.starts_at))} {m.title}</button></li>)}</ul>
        </Modal>
      )}
      {(creating || (open && editing)) && <MeetingForm project={project} people={people} me={me} meeting={editing ? open : null} onClose={() => { onCreating(false); setEditing(false); }} onSaved={(m) => { onCreating(false); setEditing(false); setOne(m); setMonth(istDay(m.starts_at).slice(0, 7)); void load(); onOpen(m.id); }} />}
      {open && !editing && !creating && (
        <MeetingCard m={open} people={people} me={me} projectId={id} archived={!!project.archived_at} onClose={close} onEdit={() => setEditing(true)} onChanged={(m) => { setOne(m); void load(); }} onGone={() => { close(); void load(); }} />
      )}
    </div>
  );
}

function MeetingCard({ m, people, me, projectId, archived, onClose, onEdit, onChanged, onGone }: { m: ProjectMeeting; people: Person[]; me: string; projectId: string; archived: boolean; onClose: () => void; onEdit: () => void; onChanged: (m: ProjectMeeting) => void; onGone: () => void }) {
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const url = `/projects/${projectId}/meetings/${m.id}`;
  const mine = m.people.find((p) => p.user_id === me);
  const run = (fn: () => Promise<void>) => void once(async () => { setError(''); try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : 'That did not work. Try again.'); } });
  const answer = (a: 'yes' | 'no') => run(async () => onChanged(await api<ProjectMeeting>(`${url}/answer`, { method: 'PUT', body: { answer: a } })));
  return (
    <Modal title={m.title} onClose={onClose}>
      <p className="text-base">{formatDateTime(m.starts_at)} – {istDay(m.starts_at) === istDay(m.ends_at) ? time.format(new Date(m.ends_at)) : formatDateTime(m.ends_at)} IST</p>
      {m.location && <p className="break-words text-base"><span className="text-ink-500">Where: </span>{/^https?:\/\/\S+$/.test(m.location) ? <a href={m.location} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{m.location}</a> : m.location}</p>}
      {m.description && <p className="whitespace-pre-wrap break-words text-base text-ink-700">{m.description}</p>}
      <ul className="flex flex-col gap-2" aria-label="Invited">
        {m.people.map((p) => <li key={p.user_id} className="flex items-center gap-2 text-base"><PersonAvatar person={personById(people, p.user_id)} /><span className="min-w-0 flex-1 truncate">{personById(people, p.user_id)?.name ?? 'Someone'}{p.user_id === m.created_by && <span className="text-ink-500"> · organiser</span>}</span><span className={cn('text-sm', p.answer === 'yes' ? 'text-success-strong' : p.answer === 'no' ? 'text-danger-text' : 'text-ink-500')}>{ANSWER[p.answer]}</span></li>)}
      </ul>
      {mine && !archived && <div className="flex flex-wrap items-center gap-2"><Button size="sm" aria-pressed={mine.answer === 'yes'} variant={mine.answer === 'yes' ? 'primary' : undefined} disabled={busy} onClick={() => answer('yes')}>I will attend</Button><Button size="sm" aria-pressed={mine.answer === 'no'} variant={mine.answer === 'no' ? 'primary' : undefined} disabled={busy} onClick={() => answer('no')}>I will not</Button></div>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {m.in_chat && m.chat_id && <Link href={`/projects/${projectId}?tab=chat&chat=${m.chat_id}`} className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-subtle">Meeting chat</Link>}
        {m.may_edit && !archived && <Button onClick={onEdit}>Edit</Button>}
        {m.may_edit && <Button variant="danger" disabled={busy} onClick={() => run(async () => { if (await confirmAction('Cancel this meeting? Everyone invited is told. Its chat stays.', { confirmLabel: 'Cancel meeting', cancelLabel: 'Keep it' })) { await api(url, { method: 'DELETE' }); onGone(); } })}>Cancel meeting</Button>}
      </div>
    </Modal>
  );
}

function MeetingForm({ project, people, me, meeting, onClose, onSaved }: { project: ProjectDetail; people: Person[]; me: string; meeting: ProjectMeeting | null; onClose: () => void; onSaved: (m: ProjectMeeting) => void }) {
  const [f, setF] = useState(() => ({
    title: meeting?.title ?? '', starts: toIstInput(meeting?.starts_at ?? null) || `${todayIst()}T18:00`, ends: toIstInput(meeting?.ends_at ?? null) || `${todayIst()}T19:00`, location: meeting?.location ?? '', description: meeting?.description ?? '',
    user_ids: meeting?.people.map((p) => p.user_id).filter((u) => u !== meeting.created_by) ?? [],
  }));
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const organiser = meeting?.created_by ?? me;
  const inside = peopleIn(people, project.id).filter((p) => project.members.some((m) => m.user_id === p.id));
  // Moving the start keeps the length of the meeting.
  const start = (v: string) => { const a = fromIstInput(v), b = fromIstInput(f.starts), c = fromIstInput(f.ends); set({ starts: v, ...(a && b && c ? { ends: toIstInput(new Date(Date.parse(a) + Date.parse(c) - Date.parse(b)).toISOString()) } : {}) }); };
  return (
    <Modal title={meeting ? 'Edit meeting' : 'New meeting'} onClose={onClose} wide>
      <form className="flex flex-col gap-3" onSubmit={(e) => {
        e.preventDefault();
        void once(async () => {
          const body = { title: f.title, starts_at: fromIstInput(f.starts), ends_at: fromIstInput(f.ends), location: f.location || null, description: f.description || null, user_ids: f.user_ids };
          try { onSaved(await api<ProjectMeeting>(`/projects/${project.id}/meetings${meeting ? `/${meeting.id}` : ''}`, { method: meeting ? 'PATCH' : 'POST', body })); } catch (err) { setError(err instanceof Error ? err.message : 'Could not save the meeting'); }
        });
      }}>
        <Labeled label="Title"><input required maxLength={200} className={fieldClass} value={f.title} onChange={(e) => set({ title: e.target.value })} /></Labeled>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Labeled label="Starts (IST)"><input required type="datetime-local" className={fieldClass} value={f.starts} onChange={(e) => start(e.target.value)} /></Labeled>
          <Labeled label="Ends (IST)"><input required type="datetime-local" min={f.starts} className={fieldClass} value={f.ends} onChange={(e) => set({ ends: e.target.value })} /></Labeled>
        </div>
        <Labeled label="Place or link"><input maxLength={300} className={fieldClass} value={f.location} onChange={(e) => set({ location: e.target.value })} /></Labeled>
        <Labeled label="Description"><textarea maxLength={5000} className={cn(areaClass, 'min-h-16')} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Labeled>
        <PeoplePicker label="Invite people of the project" people={inside} value={f.user_ids} onChange={(user_ids) => set({ user_ids })} exclude={[organiser]} />
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!f.title.trim()}>{meeting ? 'Save' : 'Create meeting'}</Button></div>
      </form>
    </Modal>
  );
}
