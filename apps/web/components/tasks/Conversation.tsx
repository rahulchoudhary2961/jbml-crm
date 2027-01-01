'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Timer } from 'lucide-react';
import { PersonAvatar } from '@/app/(workspace)/tasks/task-ui';
import { RowMenu, type RowAction } from '@/components/crm/RowMenu';
import { Button, confirmAction, fieldBase, fieldClass, Labeled, Modal, Tabs } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { refreshLive } from '@/lib/live';
import { activePeople, api, AUTO_DELETE, autoDeleteText, describeEvent, formatDateTime, peopleIn, personById, STATUS_LABEL, timeAgo, type ChatEvent, type Person, type Project, type TaskStatus } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { MessageBox } from './MessageBox';
import { PeoplePicker } from './PeoplePicker';
import { InviteGuests } from './ProjectGuests';

interface Message {
  id: string; author_id: string; body: string; parent_id: string | null; mentions: string[]; created_at: string; edited_at: string | null; deleted: boolean;
  kind: 'text' | 'event'; event: ChatEvent | null; expires_at: string | null;
}
export interface ChatView {
  chat: {
    id: string; kind: 'direct' | 'group'; name: string | null; created_by: string;
    /** What a record's own chat is about, when the person may open it. */
    record: { type: string; id: string; name: string; link: string } | null;
    project: { id: string; name: string; may_invite: boolean; may_manage: boolean; has_guests: boolean } | null;
    project_main: boolean; auto_delete_hours: number | null; may_write: boolean; may_expire: boolean;
  };
  members: { user_id: string; last_read_at: string; muted: boolean }[];
  messages: Message[];
  tasks: { id: string; number: number; title: string; status: TaskStatus; source_message_id: string }[];
  event_tasks: { id: string; number: number; title: string }[];
  event_meetings: { id: string; title: string; starts_at: string }[];
  before: string | null;
}

// Real-time push (Socket.IO) comes later; until then the screen checks every few seconds.
const POLL_MS = 4000;

/** One conversation (COL-03): messages, threads, read receipts, tasks from messages (TSK-06), and what happened in the project. Give it the chat's id as `key`. */
export function Conversation({ chatId, people, me, title, note, onBack, onChanged, onPeople, onGone, actions = [] }: {
  chatId: string; people: Person[]; me: string; title?: string; note?: ReactNode; onBack?: () => void; onChanged?: () => void; /** Someone was added, invited or taken out. */ onPeople?: () => void; onGone: (why?: string) => void; actions?: RowAction[];
}) {
  const [view, setView] = useState<ChatView | null>(null);
  const [items, setItems] = useState<Message[]>([]);
  const [before, setBefore] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState('');
  const [threadOf, setThreadOf] = useState<string | null>(null);
  const [threadDraft, setThreadDraft] = useState('');
  const [dialog, setDialog] = useState<'people' | 'expire' | 'move' | null>(null);
  const [taskFrom, setTaskFrom] = useState<Message | null>(null);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, once] = useOnce();
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const first = useRef(true);
  const last = useRef('');
  // The newest of what the parent gave, without starting to load again each time it draws itself.
  const tell = useRef({ onChanged, onGone });
  useEffect(() => { tell.current = { onChanged, onGone }; });

  const load = useCallback(async () => {
    try {
      const v = await api<ChatView>(`/chats/${chatId}/messages`);
      setView(v);
      setNow(Date.now());
      const fresh = new Set(v.messages.map((m) => m.id));
      setItems((was) => (v.before ? [...was.filter((m) => !fresh.has(m.id) && (!m.expires_at || Date.parse(m.expires_at) > Date.now())), ...v.messages].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)) : v.messages));
      if (first.current) { setBefore(v.before); first.current = false; }
      const newest = v.messages.at(-1)?.id ?? '';
      if (newest !== last.current && document.visibilityState === 'visible') {
        last.current = newest;
        await api(`/chats/${chatId}/read`, { method: 'POST' });
        void refreshLive();
        tell.current.onChanged?.();
      }
    } catch (err) {
      if (first.current) tell.current.onGone(err instanceof Error ? err.message : 'Could not open the chat');
    }
  }, [chatId]);
  useEffect(() => {
    // Loading the chat, and looking for news every few seconds, is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const shown = new Set(items.map((m) => m.id));
  // A reply whose first message has deleted itself stands by itself.
  const top = items.filter((m) => !m.parent_id || !shown.has(m.parent_id));
  const newest = top.at(-1)?.id;
  useEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [newest]);

  const attempt = async (fn: () => Promise<unknown>, failed = 'That did not work. Try again.') => {
    try { await fn(); setNotice(''); await load(); return true; } catch (err) { setNotice(err instanceof Error ? err.message : failed); return false; }
  };
  const older = () => once(() => attempt(async () => {
    const el = scroller.current;
    const from = el ? el.scrollHeight - el.scrollTop : 0;
    atEnd.current = false;
    const v = await api<ChatView>(`/chats/${chatId}/messages?before=${encodeURIComponent(before!)}`);
    setBefore(v.before);
    // What those messages speak of is known only to their own page.
    setView((w) => w && { ...w, tasks: [...w.tasks, ...v.tasks], event_tasks: [...w.event_tasks, ...v.event_tasks], event_meetings: [...w.event_meetings, ...v.event_meetings] });
    setItems((was) => { const have = new Set(was.map((m) => m.id)); return [...v.messages.filter((m) => !have.has(m.id)), ...was].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)); });
    requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - from; });
  }));
  const send = (body: string, parentId?: string) => once(async () => {
    if (!body.trim()) return false;
    if (!parentId) atEnd.current = true;
    return attempt(async () => { await api(`/chats/${chatId}/messages`, { method: 'POST', body: { body, parent_id: parentId } }); onChanged?.(); }, 'Could not send');
  });

  if (!view) return <section aria-label="Conversation" className="flex min-w-0 flex-1"><p role="status" className="m-auto text-ink-500">Loading…</p></section>;

  const name = (id: string | null | undefined) => personById(people, id)?.name ?? 'Someone';
  const { chat } = view;
  const others = view.members.filter((m) => m.user_id !== me);
  const muted = view.members.find((m) => m.user_id === me)?.muted ?? false;
  const replies = (id: string) => items.filter((m) => m.parent_id === id);
  const seenBy = (m: Message) => others.filter((o) => new Date(o.last_read_at) >= new Date(m.created_at));
  const lastMine = [...top].reverse().find((m) => m.author_id === me && m.kind === 'text');
  const heading = title ?? (chat.kind === 'group' ? chat.name ?? 'Group' : name(others[0]?.user_id));
  const write = people.filter((p) => p.status !== 'deactivated' && p.id !== me && view.members.some((m) => m.user_id === p.id));

  const menu: RowAction[] = [
    ...actions,
    { label: muted ? 'Unmute' : 'Mute', onSelect: () => void attempt(async () => { await api(`/chats/${chatId}/mute`, { method: 'PUT', body: { muted: !muted } }); onChanged?.(); }) },
    ...(chat.may_expire ? [{ label: 'Auto-delete messages', onSelect: () => setDialog('expire') }] : []),
    ...(chat.kind === 'group' && !chat.project && !chat.record && chat.created_by === me ? [{ label: 'Add chat to project', onSelect: () => setDialog('move') }] : []),
    ...(chat.kind === 'group' && !chat.project_main ? [{ label: 'Leave', danger: true, onSelect: async () => { if (await confirmAction('Leave this chat?')) void attempt(async () => { await api(`/chats/${chatId}/leave`, { method: 'POST' }); onGone(); }); } }] : []),
  ];

  const renderBody = (m: Message) =>
    m.deleted ? <span className="italic text-ink-500">Message deleted</span>
      : m.body.split(/(@[\p{L}\p{N}._-]+)/u).map((part, i) => (part.startsWith('@') && m.mentions.length ? <span key={i} className="font-medium text-primary">{part}</span> : <span key={i}>{part}</span>));

  const renderEvent = (m: Message) => {
    const e = m.event!;
    const task = e.task_id && view.event_tasks.find((t) => t.id === e.task_id);
    const meeting = e.meeting_id && view.event_meetings.find((t) => t.id === e.meeting_id);
    const said = describeEvent(e, m.author_id, (id) => (id === me ? 'you' : name(id)));
    const project = chat.project?.id;
    return (
      <li key={m.id} className="break-words text-center text-sm text-ink-500">
        {e.by_system && e.type !== 'joined' && e.type !== 'left' ? 'The system' : <span className="font-medium">{m.author_id === me ? 'You' : name(m.author_id)}</span>} {said}
        {task && <>: <Link href={`/tasks/${task.id}`} className="text-primary hover:underline">#{task.number} {task.title}</Link></>}
        {meeting && <>: <Link href={`/projects/${project}?tab=calendar&meeting=${meeting.id}`} className="text-primary hover:underline">{meeting.title}</Link>, {formatDateTime(meeting.starts_at)}</>}
        {e.type === 'post' && project && <> · <Link href={`/projects/${project}?tab=feed`} className="text-primary hover:underline">Open the feed</Link></>}
        <span title={formatDateTime(m.created_at)}> · {timeAgo(m.created_at, now)}</span>
      </li>
    );
  };

  // A render function, not a component: a component defined here would remount on every poll.
  const renderMessage = (m: Message, inThread = false): ReactNode => {
    if (m.kind === 'event') return renderEvent(m);
    const task = view.tasks.find((t) => t.source_message_id === m.id);
    const count = inThread ? 0 : replies(m.id).length;
    return (
      <li key={m.id} className="group flex gap-3">
        <PersonAvatar person={personById(people, m.author_id)} size="md" />
        <div className="min-w-0 flex-1">
          <p className="text-sm">
            <span className="font-semibold">{name(m.author_id)}</span>
            <span className="text-ink-500" title={formatDateTime(m.created_at)}> · {timeAgo(m.created_at, now)}{m.edited_at && !m.deleted ? ' · edited' : ''}</span>
            {m.expires_at && <span className="ml-1 inline-flex align-middle text-ink-500" title={`Deletes itself on ${formatDateTime(m.expires_at)}`}><Timer size={12} aria-label="Deletes itself" /></span>}
          </p>
          {editing?.id === m.id ? (
            <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (await attempt(() => api(`/messages/${m.id}`, { method: 'PUT', body: { body: editing.body } }), 'Could not edit')) setEditing(null); }}>
              <input autoFocus aria-label="Edit message" className={cn(fieldBase, 'min-w-0 flex-1')} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
              <Button size="sm" type="submit">Save</Button>
              <Button size="sm" onClick={() => setEditing(null)}>Cancel</Button>
            </form>
          ) : <p className="whitespace-pre-wrap break-words text-base text-ink-700">{renderBody(m)}</p>}
          {task && <Link href={`/tasks/${task.id}`} className="mt-1 inline-block rounded-sm bg-info-faint px-2 text-sm text-info-strong hover:underline">Task #{task.number}: {task.title} · {STATUS_LABEL[task.status]}</Link>}
          {!m.deleted && (
            <div className="mt-1 flex flex-wrap gap-3 text-sm text-ink-500">
              {!inThread && (chat.may_write || count > 0) && <button type="button" aria-expanded={threadOf === m.id} className="hover:text-ink hover:underline" onClick={() => { setThreadOf(threadOf === m.id ? null : m.id); setThreadDraft(''); }}>{count ? `${count} repl${count === 1 ? 'y' : 'ies'}` : 'Reply in thread'}</button>}
              {!task && <button type="button" className="hover:text-ink hover:underline" onClick={() => setTaskFrom(m)}>Create task</button>}
              {m.author_id === me && (
                <>
                  <button type="button" className="hover:text-ink hover:underline" onClick={() => setEditing({ id: m.id, body: m.body })}>Edit</button>
                  <button type="button" className="hover:text-danger-text hover:underline" onClick={async () => { if (await confirmAction('Delete this message?')) void attempt(() => api(`/messages/${m.id}`, { method: 'PUT', body: { delete: true } })); }}>Delete</button>
                </>
              )}
            </div>
          )}
          {!inThread && threadOf === m.id && (
            <div className="mt-2 flex flex-col gap-2 border-l-2 border-line pl-3">
              <ul className="flex flex-col gap-2">{replies(m.id).map((r) => renderMessage(r, true))}</ul>
              {chat.may_write && (
                <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (await send(threadDraft, m.id)) setThreadDraft(''); }}>
                  <input aria-label="Reply in thread" placeholder="Reply…" className={cn(fieldBase, 'min-w-0 flex-1')} value={threadDraft} onChange={(e) => setThreadDraft(e.target.value)} />
                  <Button size="sm" type="submit">Reply</Button>
                </form>
              )}
            </div>
          )}
        </div>
      </li>
    );
  };

  return (
    <section aria-label="Conversation" className="flex min-w-0 flex-1 flex-col">
      <header className={cn('flex items-center gap-2 border-b border-line px-4 py-2', chat.project_main && (chat.project?.has_guests ? 'bg-success-subtle' : 'bg-info-faint'))}>
        {onBack && <Button size="sm" className="md:hidden" onClick={onBack} aria-label="Back to chats">←</Button>}
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-1 font-semibold"><span className="truncate">{heading}</span>{chat.auto_delete_hours && <Timer size={14} className="shrink-0 text-ink-500" aria-label={`Messages are deleted after ${autoDeleteText(chat.auto_delete_hours)}`} />}</h2>
          <p className="truncate text-xs text-ink-500">{view.members.map((m) => name(m.user_id)).join(', ')}</p>
          {chat.record && <Link href={chat.record.link} className="text-sm text-primary hover:underline">Open {chat.record.name}</Link>}
          {note}
        </div>
        {chat.kind === 'group' && <Button size="sm" onClick={() => setDialog('people')}>People</Button>}
        <RowMenu name={heading} actions={menu} />
      </header>
      {notice && <p role="alert" className="border-b border-danger-line bg-danger-faint px-4 py-2 text-sm text-danger-strong">{notice} <button type="button" onClick={() => setNotice('')} className="underline">Dismiss</button></p>}
      <div ref={scroller} tabIndex={0} aria-label="Messages" className="min-h-0 flex-1 overflow-y-auto px-4 py-3 focus-visible:outline-none focus-visible:ring focus-visible:ring-inset" onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {before && <div className="mb-3 text-center"><Button size="sm" loading={busy} onClick={() => void older()}>Show earlier messages</Button></div>}
        {top.length === 0 ? <p className="text-base text-ink-500">No messages yet. Say hello.</p> : <ul className="flex flex-col gap-4">{top.map((m) => <Fragment key={m.id}>{renderMessage(m)}</Fragment>)}</ul>}
        {lastMine && others.length > 0 && <p className="mt-2 text-right text-xs text-ink-500">{chat.kind === 'direct' ? (seenBy(lastMine).length ? 'Seen' : 'Sent') : `Seen by ${seenBy(lastMine).length} of ${others.length}`}</p>}
      </div>
      {chat.may_write ? (
        <form className="flex items-end gap-2 border-t border-line p-3" onSubmit={async (e) => { e.preventDefault(); if (await send(draft)) setDraft(''); }}>
          <MessageBox value={draft} onChange={setDraft} people={write} />
          <Button type="submit" variant="primary" disabled={!draft.trim()}>Send</Button>
        </form>
      ) : <p className="border-t border-line p-3 text-base text-ink-500">Only some people of this project may write here.</p>}

      {dialog === 'people' && (
        <Modal title="People in this chat" onClose={() => setDialog(null)}>
          <ChatPeople
            view={view} people={people} me={me}
            onInvited={() => { void load(); onChanged?.(); onPeople?.(); }}
            onAdd={async (ids, history) => { await api(`/chats/${chatId}/members`, { method: 'POST', body: { user_ids: ids, show_history: history } }); setDialog(null); await load(); onChanged?.(); onPeople?.(); }}
            onRemove={async (userId) => { await api(`/chats/${chatId}/members/${userId}`, { method: 'DELETE' }); await load(); onChanged?.(); }}
          />
        </Modal>
      )}
      {dialog === 'expire' && <AutoDelete chatId={chatId} hours={chat.auto_delete_hours} onClose={() => setDialog(null)} onDone={async () => { setDialog(null); await load(); onChanged?.(); }} />}
      {dialog === 'move' && <MoveToProject chatId={chatId} members={view.members.map((m) => m.user_id)} people={people} onClose={() => setDialog(null)} />}
      {taskFrom && <TaskFromMessage message={taskFrom} people={activePeople(peopleIn(people, chat.project?.id))} me={me} projectId={chat.project?.id} onClose={() => setTaskFrom(null)} onDone={async () => { setTaskFrom(null); await load(); }} />}
    </section>
  );
}

function ChatPeople({ view, people: everyone, me, onAdd, onRemove, onInvited }: { view: ChatView; people: Person[]; me: string; onAdd: (ids: string[], history: boolean) => Promise<void>; onRemove: (id: string) => Promise<void>; onInvited: () => void }) {
  const { chat } = view;
  const people = peopleIn(everyone, chat.project?.id);
  const [tab, setTab] = useState<'employees' | 'guests'>('employees');
  const [ids, setIds] = useState<string[]>([]);
  const [history, setHistory] = useState(true);
  const [error, setError] = useState('');
  const [inProject, setInProject] = useState<string[] | null>(null);
  const [busy, once] = useOnce();
  const projectId = chat.project?.id;
  useEffect(() => {
    if (projectId) api<{ members: { user_id: string }[] }>(`/projects/${projectId}`).then((p) => setInProject(p.members.map((m) => m.user_id))).catch(() => {});
  }, [projectId]);
  const run = (fn: () => Promise<void>) => void once(async () => {
    setError('');
    try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : 'Could not change the people'); }
  });
  const inside = new Set(view.members.map((m) => m.user_id));
  // Without the right to invite, only people of the project can be added to its chats.
  const isGuest = (id: string) => personById(people, id)?.role === 'guest';
  const choices = activePeople(people).filter((p) => !inside.has(p.id) && !(chat.project_main && p.role === 'guest') && (!projectId || chat.project?.may_invite || inProject?.includes(p.id)));
  const joining = projectId && inProject ? ids.filter((u) => !inProject.includes(u)) : [];
  const name = (id: string) => personById(people, id)?.name ?? 'Someone';
  const guests = view.members.filter((m) => isGuest(m.user_id));
  const shown = !chat.project_main ? view.members : tab === 'guests' ? guests : view.members.filter((m) => !isGuest(m.user_id));
  return (
    <div className="flex flex-col gap-4" {...(chat.project_main ? { role: 'tabpanel', 'aria-labelledby': `chat-people-${tab}` } : {})}>
      {chat.project_main && <Tabs idPrefix="chat-people" label="People of the project" value={tab} onChange={(t) => setTab(t as typeof tab)} tabs={[{ id: 'employees', label: 'Employees', count: view.members.length - guests.length }, { id: 'guests', label: 'Guests', count: guests.length || undefined }]} />}
      {chat.project_main && tab === 'guests' && !shown.length && <p className="text-base text-ink-500">No guest has joined yet.</p>}
      {shown.length > 0 && <ul className="flex flex-col divide-y divide-line" aria-label="In this chat">
        {shown.map((m) => (
          <li key={m.user_id} className="flex items-center justify-between gap-2 py-1 text-base">
            <span className="flex min-w-0 items-center gap-2"><PersonAvatar person={personById(people, m.user_id)} /><span className="truncate">{name(m.user_id)}{m.user_id === me && ' (you)'}{isGuest(m.user_id) && <span className="text-success-strong"> · guest</span>}</span></span>
            {m.user_id !== me && !chat.project_main && (chat.created_by === me || chat.record || chat.project?.may_manage) && <Button size="sm" disabled={busy} aria-label={`Take ${name(m.user_id)} out`} onClick={() => run(async () => { if (await confirmAction(`Take ${name(m.user_id)} out of this chat?`)) await onRemove(m.user_id); })}>Take out</Button>}
          </li>
        ))}
      </ul>}
      {chat.project_main && tab === 'employees' && <p className="text-sm text-ink-500">Everyone in the project is in its main chat. <Link href={`/projects/${projectId}?tab=overview`} className="text-primary hover:underline">Change the people of the project</Link></p>}
      {chat.project_main && tab === 'guests' && chat.project?.may_invite && <InviteGuests projectId={projectId!} people={people} onInvited={onInvited} />}
      {(!chat.project_main || (chat.project?.may_invite && tab === 'employees')) && (
        <>
          <PeoplePicker label="Add people" people={choices} value={ids} onChange={setIds} />
          {!chat.project_main && <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />Show them the earlier messages</label>}
          {chat.record && <p className="text-sm text-ink-500">People you add also become observers of the record, so they can open it. Taking someone out leaves them an observer.</p>}
          {joining.length > 0 && <p role="status" className="rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong">{joining.map(name).join(', ')} {joining.length === 1 ? 'is' : 'are'} not in the project yet. Adding them here gives them access to the entire project “{chat.project?.name}”.</p>}
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <div><Button variant="primary" disabled={!ids.length || busy} onClick={() => run(() => onAdd(ids, history))}>{chat.project_main ? 'Invite' : 'Add'}</Button></div>
        </>
      )}
    </div>
  );
}

function AutoDelete({ chatId, hours, onClose, onDone }: { chatId: string; hours: number | null; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState(hours ? String(hours) : '');
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  return (
    <Modal title="Auto-delete messages" onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { try { await api(`/chats/${chatId}/auto-delete`, { method: 'PUT', body: { hours: value ? Number(value) : null } }); onDone(); } catch (err) { setError(err instanceof Error ? err.message : 'Could not save'); } }); }}>
        <Labeled label="Delete new messages after"><AutoDeleteSelect value={value} onChange={setValue} /></Labeled>
        <p className="text-sm text-ink-500">This counts for messages sent from now on. Earlier ones stay, or keep the time they had. Everyone in the chat is told about the change.</p>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={value === (hours ? String(hours) : '')}>Save</Button></div>
      </form>
    </Modal>
  );
}
export function AutoDeleteSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select className={fieldClass} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Never</option>
      {AUTO_DELETE.map(([h, label]) => <option key={h} value={h}>{label}</option>)}
      {value && !AUTO_DELETE.some(([h]) => String(h) === value) && <option value={value}>{value} hours</option>}
    </select>
  );
}

/** A group chat goes into one of the person's projects (26002835). */
function MoveToProject({ chatId, members, people, onClose }: { chatId: string; members: string[]; people: Person[]; onClose: () => void }) {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [id, setId] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  useEffect(() => { api<{ projects: Project[] }>('/projects?mine=1').then((d) => setProjects(d.projects)).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the projects')); }, []);
  const joining = members.filter((u) => id && !projects?.find((p) => p.id === id)?.member_ids?.includes(u));
  return (
    <Modal title="Add chat to project" onClose={onClose}>
      {projects && !projects.length ? <p className="text-base text-ink-700">You are in no project yet. <Link href="/projects" className="text-primary hover:underline">Open projects</Link></p> : (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { try { await api(`/projects/${id}/chats/move`, { method: 'POST', body: { chat_id: chatId } }); router.push(`/projects/${id}?tab=chat&chat=${chatId}`); } catch (err) { setError(err instanceof Error ? err.message : 'Could not move the chat'); } }); }}>
          <Labeled label="Project"><select required className={fieldClass} value={id} onChange={(e) => setId(e.target.value)}><option value="">{projects ? 'Choose a project' : 'Loading…'}</option>{projects?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Labeled>
          <p className="text-sm text-ink-500">The chat is then found inside the project, no longer in the list of chats.</p>
          {joining.length > 0 && <p role="status" className="rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong">{joining.map((u) => personById(people, u)?.name ?? 'Someone').join(', ')} will get access to the entire project.</p>}
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!id}>Add to project</Button></div>
        </form>
      )}
    </Modal>
  );
}

function TaskFromMessage({ message, people, me, projectId, onClose, onDone }: { message: Message; people: Person[]; me: string; projectId?: string; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(message.body.split('\n')[0].slice(0, 120));
  const [owner, setOwner] = useState(me);
  const [deadline, setDeadline] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  return (
    <Modal title="Create a task from this message" onClose={onClose}>
      <blockquote className="border-l-2 border-line pl-3 text-sm text-ink-500">{message.body}</blockquote>
      <form className="flex flex-col gap-3" onSubmit={(e) => {
        e.preventDefault();
        void once(async () => {
          try {
            await api(`/messages/${message.id}/task`, { method: 'POST', body: { title, responsible_id: owner, project_id: projectId, deadline: deadline ? new Date(`${deadline}:00+05:30`).toISOString() : undefined } });
            onDone();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not create the task');
          }
        });
      }}>
        <Labeled label="Task"><input required className={fieldClass} value={title} onChange={(e) => setTitle(e.target.value)} /></Labeled>
        <Labeled label="Responsible">
          <select className={fieldClass} value={owner} onChange={(e) => setOwner(e.target.value)}>
            {people.map((p) => <option key={p.id} value={p.id}>{p.id === me ? `${p.name} (me)` : p.name}</option>)}
          </select>
        </Labeled>
        <Labeled label="Deadline (IST)"><input type="datetime-local" className={fieldClass} value={deadline} onChange={(e) => setDeadline(e.target.value)} /></Labeled>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div><Button type="submit" variant="primary" disabled={busy}>Create task</Button></div>
      </form>
    </Modal>
  );
}
