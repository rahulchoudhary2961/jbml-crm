'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Hash, Pin } from 'lucide-react';
import { Button, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, describeEvent, formatDateTime, peopleIn, personById, timeAgo, type ChatLast, type Person, type ProjectDetail, type TaskChatRow } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '@/app/(workspace)/tasks/task-ui';
import { AutoDeleteSelect, Conversation } from './Conversation';
import { PeoplePicker } from './PeoplePicker';
import { TaskChat } from './TaskChat';
import { TaskStatusMark } from './TaskChats';

interface Room { id: string; name: string; project_main: boolean; created_by: string; last_message_at: string; muted: boolean; people: number; unread: number; meeting: { id: string; starts_at: string } | null; last_message: ChatLast | null }
type Open = { kind: 'chat' | 'task'; id: string } | null;
const POLL_MS = 10000;

/** Every chat of a project the person is in: the main one pinned on top, then group, meeting and task chats (25977611). `open` is kept in the address. */
export function ProjectChats({ project, people, me, open, onOpen, onAdd, onGone, onPeople }: { project: ProjectDetail; people: Person[]; me: string; open: Open; onOpen: (o: Open) => void; /** The menu behind the plus. */ onAdd: React.ReactNode; onGone: () => void; onPeople: () => void }) {
  const [rooms, setRooms] = useState<Room[] | null>(null);
  const [tasks, setTasks] = useState<{ chats: TaskChatRow[]; total: number }>({ chats: [], total: 0 });
  const [take, setTake] = useState(40);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [now, setNow] = useState(() => Date.now());
  const id = project.id;
  const load = useCallback(async () => {
    try {
      const [r, ...t] = await Promise.all([api<{ chats: Room[] }>(`/projects/${id}/chats`), ...Array.from({ length: take / 40 }, (_, i) => api<{ chats: TaskChatRow[]; total: number }>(`/task-chats?project_id=${id}&skip=${i * 40}`))]);
      setRooms(r.chats);
      const seen = new Set<string>();
      setTasks({ chats: t.flatMap((p) => p.chats).filter((c) => !seen.has(c.id) && seen.add(c.id)), total: t[0].total });
      setNow(Date.now());
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [id, take]);
  useEffect(() => {
    // Loading the chats, and looking for news, is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  const changed = useCallback(() => void load(), [load]);
  if (error && !rooms) return <ErrorState error={error} what="chats of this project" onRetry={() => void load()} />;

  const main = rooms?.find((r) => r.project_main);
  // On a wide screen the main chat is open from the start; a phone shows the list unless one was asked for.
  const current = open ?? (main ? { kind: 'chat' as const, id: main.id } : null);
  const name = (u: string) => (u === me ? 'You' : personById(people, u)?.name ?? 'Someone');
  const word = search.trim().toLowerCase();
  const hit = (t: string) => !word || t.toLowerCase().includes(word);
  const last = (m: ChatLast | null) => (!m ? 'No messages yet' : m.event ? `${name(m.author_id)} ${describeEvent(m.event, m.author_id, (u) => (u === me ? 'you' : name(u)))}` : m.deleted ? 'Message deleted' : `${name(m.author_id)}: ${m.body}`);
  const row = (o: NonNullable<Open>, icon: React.ReactNode, title: string, line: string, at: string, unread: number, muted: boolean, special = false) => (
    <li key={o.id}>
      <button type="button" aria-current={current?.id === o.id ? 'true' : undefined} onClick={() => onOpen(o)} className={cn('flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring focus-visible:ring-inset', special && (project.has_guests ? 'bg-success-subtle' : 'bg-info-faint'), current?.id === o.id && (!special ? 'bg-surface-active' : project.has_guests ? 'bg-success-line' : 'bg-info-subtle'))}>
        {icon}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1"><span className={cn('min-w-0 flex-1 truncate text-base', unread ? 'font-semibold' : 'font-medium')}>{title}</span>{special && <Pin size={12} className="shrink-0 text-ink-500" aria-label="Pinned" />}<span className="shrink-0 text-xs text-ink-500">{timeAgo(at, now)}</span></span>
          <span className="flex items-center gap-1"><span className="min-w-0 flex-1 truncate text-sm text-ink-500">{line}</span>{unread > 0 && <span aria-label={`${unread} new`} className={cn('shrink-0 rounded-full px-2 text-xs font-semibold', muted ? 'bg-surface-muted text-ink-500' : special ? 'bg-primary text-white' : 'bg-success text-white')}>{unread}</span>}</span>
        </span>
      </button>
    </li>
  );
  const dot = (icon: React.ReactNode) => <span aria-hidden className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-muted text-ink-700">{icon}</span>;
  const shownRooms = rooms?.filter((r) => hit(r.name)) ?? [];
  const shownTasks = tasks.chats.filter((t) => hit(t.title));
  const room = current?.kind === 'chat' ? rooms?.find((r) => r.id === current.id) : undefined;

  return (
    <div className="flex h-[calc(100vh-16rem)] min-h-96 overflow-hidden rounded-lg border border-line bg-surface">
      <aside aria-label="Chats of this project" className={cn('flex w-full shrink-0 flex-col border-r border-line md:w-72', open && 'hidden md:flex')}>
        <div className="flex items-center gap-2 border-b border-line p-3">
          <input type="search" aria-label="Find a chat in this project" placeholder="Find a chat" className={fieldClass} value={search} onChange={(e) => setSearch(e.target.value)} />
          {onAdd}
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {!rooms ? <li role="status" className="p-3 text-base text-ink-500">Loading chats…</li> : (
            <>
              {shownRooms.map((r) => row({ kind: 'chat', id: r.id }, dot(r.meeting ? <CalendarDays size={16} /> : <Hash size={16} />), r.name, r.meeting && !r.last_message ? `Meeting, ${formatDateTime(r.meeting.starts_at)}` : last(r.last_message), r.last_message_at, r.unread, r.muted, r.project_main))}
              {shownTasks.map((t) => row({ kind: 'task', id: t.id }, <TaskStatusMark status={t.status} overdue={t.is_overdue} />, t.title, `Task #${t.number}`, t.activity_at, t.unread, t.muted || !t.loud))}
              {!shownRooms.length && !shownTasks.length && <li className="p-3 text-base text-ink-500">Nothing matches.</li>}
              {tasks.chats.length < tasks.total && <li className="p-3 text-center"><Button size="sm" onClick={() => setTake(take + 40)}>Show more task chats</Button></li>}
            </>
          )}
        </ul>
      </aside>
      <div className={cn('min-w-0 flex-1', open ? 'flex' : 'hidden md:flex')}>
        {current?.kind === 'task' ? (
          <TaskChat
            key={current.id} taskId={current.id} people={people} me={me} onSeen={changed} className="flex-1"
            head={<header className="flex items-center gap-2 border-b border-line px-4 py-2"><Button size="sm" className="md:hidden" onClick={() => onOpen(null)} aria-label="Back to chats">←</Button><h2 className="min-w-0 flex-1 truncate font-semibold">{tasks.chats.find((t) => t.id === current.id)?.title ?? 'Task'}</h2><Link href={`/tasks/${current.id}`} className="text-base text-primary hover:underline">Open the task</Link></header>}
          />
        ) : current ? (
          <Conversation
            key={current.id} chatId={current.id} people={people} me={me} onBack={() => onOpen(null)} onChanged={changed} onPeople={onPeople}
            onGone={() => { if (current.id === main?.id) onGone(); else { onOpen(null); void load(); } }}
            note={room?.meeting && <Link href={`/projects/${id}?tab=calendar&meeting=${room.meeting.id}`} className="text-sm text-primary hover:underline">Meeting, {formatDateTime(room.meeting.starts_at)}</Link>}
          />
        ) : null}
      </div>
    </div>
  );
}

/** A group chat for part of the project. Whoever is not in the project yet joins it, after the warning. */
export function NewRoom({ project, people, me, onClose, onMade }: { project: ProjectDetail; people: Person[]; me: string; onClose: () => void; onMade: (id: string) => void }) {
  const [name, setName] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [expire, setExpire] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const inside = new Set(project.members.map((m) => m.user_id));
  const joining = ids.filter((u) => !inside.has(u));
  return (
    <Modal title="New group chat" onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { try { onMade((await api<{ id: string }>(`/projects/${project.id}/chats`, { method: 'POST', body: { name, member_ids: ids, auto_delete_hours: expire ? Number(expire) : null } })).id); } catch (err) { setError(err instanceof Error ? err.message : 'Could not create the chat'); } }); }}>
        <Labeled label="Name"><input required maxLength={100} placeholder="Designers" className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} /></Labeled>
        <PeoplePicker label="People (only they see this chat)" people={peopleIn(people, project.id).filter((p) => p.id !== me && (project.can.invite || inside.has(p.id)))} value={ids} onChange={setIds} />
        {joining.length > 0 && <p role="status" className="rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong">{joining.map((u) => personById(people, u)?.name).join(', ')} {joining.length === 1 ? 'is' : 'are'} not in the project yet and will get access to the entire project.</p>}
        <Labeled label="Auto-delete messages after"><AutoDeleteSelect value={expire} onChange={setExpire} /></Labeled>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>Create chat</Button></div>
      </form>
    </Modal>
  );
}

/** One of the person's own group chats goes into this project. */
export function MoveChatIn({ project, people, onClose, onMoved }: { project: ProjectDetail; people: Person[]; onClose: () => void; onMoved: (id: string) => void }) {
  const [list, setList] = useState<{ id: string; name: string; joining: string[] }[] | null>(null);
  const [id, setId] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  useEffect(() => { api<{ chats: NonNullable<typeof list> }>(`/projects/${project.id}/chats/movable`).then((d) => setList(d.chats)).catch((e) => setError(e instanceof Error ? e.message : 'Could not load your chats')); }, [project.id]);
  const joining = list?.find((c) => c.id === id)?.joining ?? [];
  return (
    <Modal title="Move chat to project" onClose={onClose}>
      {list?.length === 0 ? <p className="text-base text-ink-700">You have no group chat to move. Only chats you made yourself can move, and not the chat of a CRM record.</p> : (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { try { await api(`/projects/${project.id}/chats/move`, { method: 'POST', body: { chat_id: id } }); onMoved(id); } catch (err) { setError(err instanceof Error ? err.message : 'Could not move the chat'); } }); }}>
          <Labeled label="Chat"><select required className={fieldClass} value={id} onChange={(e) => setId(e.target.value)}><option value="">{list ? 'Choose a chat' : 'Loading…'}</option>{list?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Labeled>
          {joining.length > 0 && <p role="status" className="rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong">{joining.map((u) => personById(people, u)?.name ?? 'Someone').join(', ')} will get access to the entire project.</p>}
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!id}>Move</Button></div>
        </form>
      )}
    </Modal>
  );
}
