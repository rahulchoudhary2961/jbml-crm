'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Timer } from 'lucide-react';
import { AutoDeleteSelect, Conversation } from '@/components/tasks/Conversation';
import { ProjectForm } from '@/components/tasks/ProjectForm';
import { projectHref } from '@/components/tasks/ProjectHead';
import { ProjectPicture } from '@/components/tasks/ProjectPicture';
import { TaskChats } from '@/components/tasks/TaskChats';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, Labeled, Modal, Tabs, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { useLive } from '@/lib/live';
import { useGuest } from '@/lib/session';
import { activePeople, describeEvent, personById, timeAgo, type ChatLast, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, PeoplePicker, PersonAvatar, StateBox } from '../tasks/task-ui';

interface ChatSummary {
  id: string;
  kind: 'direct' | 'group';
  name: string | null;
  member_ids: string[];
  muted: boolean;
  unread: number;
  /** New in the other chats of the project this is the main chat of. */
  other_unread: number;
  project_id: string | null;
  avatar_id: string | null;
  has_guests: boolean;
  auto_delete_hours: number | null;
  last_message_at: string;
  last_message: ChatLast | null;
}
type Tab = 'chats' | 'projects' | 'tasks';
const POLL_MS = 10000;

/** Messenger: the person's chats, the main chats of their projects (25977611), and the chats of their tasks (25844487). */
export function MessengerView() {
  const router = useRouter();
  const params = useSearchParams();
  const live = useLive();
  const asked = params.get('tab');
  const tab: Tab = asked === 'tasks' || asked === 'projects' ? asked : 'chats';
  const count = (n: number) => (n ? n : undefined);
  return (
    <div className="flex flex-col gap-3">
      <Tabs idPrefix="messenger" label="Kinds of chats" value={tab} onChange={(t) => router.replace(t === 'chats' ? '/messenger' : `/messenger?tab=${t}`)} tabs={[{ id: 'chats', label: 'Chats', count: count(live.unreadChats) }, { id: 'projects', label: 'Projects' }, { id: 'tasks', label: 'Tasks', count: count(live.unreadTasks) }]} />
      <div role="tabpanel" aria-labelledby={`messenger-${tab}`}>
        {tab === 'tasks' ? <TaskChats active={params.get('task')} onOpen={(id) => router.replace(`/messenger?tab=tasks${id ? `&task=${id}` : ''}`)} />
          : <Chats key={tab} projects={tab === 'projects'} activeId={params.get('chat')} onOpen={(id) => router.replace(`/messenger?${new URLSearchParams({ ...(tab === 'projects' ? { tab } : {}), ...(id ? { chat: id } : {}) })}`)} />}
      </div>
    </div>
  );
}

/** Chats (COL-03): one-to-one and group chats, and of every project its main chat. */
function Chats({ projects, activeId, onOpen }: { projects: boolean; activeId: string | null; onOpen: (id: string | null) => void }) {
  const router = useRouter();
  const { people, me } = useTaskBasics();
  const guest = useGuest();
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('');
  const [newOpen, setNewOpen] = useState<'direct' | 'group' | 'project' | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      setChats((await api<{ chats: ChatSummary[] }>('/chats')).chats);
      setNow(Date.now());
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    // Loading the chats, and looking for news, is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  const changed = useCallback(() => void load(), [load]);
  const gone = useCallback((why?: string) => { setNotice(why ?? ''); onOpen(null); void load(); }, [load, onOpen]);

  const name = (id: string | null | undefined) => personById(people, id)?.name ?? 'Someone';
  const other = (c: ChatSummary) => c.member_ids.find((m) => m !== me);
  const title = (c: ChatSummary) => (c.kind === 'group' ? (c.name ?? 'Group') : name(other(c)));
  const list = (chats ?? []).filter((c) => !projects || c.project_id);
  const word = filter.trim().toLowerCase();
  const shown = list.filter((c) => !word || title(c).toLowerCase().includes(word));
  const active = chats?.find((c) => c.id === activeId);
  const lastLine = (c: ChatSummary) => {
    const m = c.last_message;
    if (!m) return 'No messages yet';
    const who = m.author_id === me ? 'You' : name(m.author_id);
    return m.event ? `${who} ${describeEvent(m.event, m.author_id, (id) => (id === me ? 'you' : name(id)))}` : m.deleted ? 'Message deleted' : `${m.author_id === me ? 'You: ' : ''}${m.body}`;
  };
  if (error && !chats) return <ErrorState error={error} what="chats" onRetry={() => void load()} />;
  const start = guest ? null : projects ? <Button variant="primary" onClick={() => setNewOpen('project')}>New project</Button> : <Button variant="primary" onClick={() => setNewOpen('direct')}>Start a chat</Button>;

  return (
    <div className="flex h-[calc(100vh-10rem)] min-h-96 overflow-hidden rounded-lg border border-line bg-surface">
      <aside className={cn('flex w-full shrink-0 flex-col border-r border-line md:w-72', activeId && 'hidden md:flex')} aria-label={projects ? 'Projects' : 'Chats'}>
        <div className="flex flex-col gap-2 border-b border-line p-3">
          <div className="flex items-center justify-between">
            <h1 className="text-lg font-semibold">{projects ? 'Projects' : 'Messenger'}</h1>
            {guest ? null : projects ? <Button size="sm" aria-label="New project" onClick={() => setNewOpen('project')}>+</Button> : (
              <span className="flex gap-1">
                <Button size="sm" onClick={() => setNewOpen('direct')}>New chat</Button>
                <Button size="sm" onClick={() => setNewOpen('group')}>Group</Button>
              </span>
            )}
          </div>
          <input type="search" aria-label={projects ? 'Find a project' : 'Find a chat'} placeholder={projects ? 'Find a project' : 'Find a chat'} className={fieldClass} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        {error ? <p role="alert" className="border-b border-danger-line bg-danger-faint px-3 py-2 text-sm text-danger-strong">The list could not be refreshed. Trying again.</p> : null}
        {notice && <p role="alert" className="border-b border-danger-line bg-danger-faint px-3 py-2 text-sm text-danger-strong">{notice} <button type="button" className="underline" onClick={() => setNotice('')}>Dismiss</button></p>}
        <ul className="flex-1 overflow-y-auto">
          {chats === null ? <li role="status" className="p-3 text-ink-500">Loading…</li>
            : shown.length === 0 ? <li className="p-3 text-base text-ink-500">{list.length ? 'Nothing matches.' : projects ? 'You are in no project yet. Every project you join shows here.' : guest ? 'No chats yet. The chats of your projects show here.' : 'No chats yet. Start one with a colleague.'}</li>
            : shown.map((c) => (
              <li key={c.id}>
                <button type="button" aria-current={c.id === activeId ? 'true' : undefined} onClick={() => { setNotice(''); onOpen(c.id); }} className={cn('flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring focus-visible:ring-inset', c.has_guests && 'bg-success-subtle', c.id === activeId && (c.has_guests ? 'bg-success-line' : 'bg-surface-active'))}>
                  {c.project_id ? <ProjectPicture id={c.project_id} name={c.name ?? ''} avatarId={c.avatar_id} guests={c.has_guests} /> : c.kind === 'direct' ? <PersonAvatar person={personById(people, other(c))} size="md" /> : <span aria-hidden="true" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-muted text-xs font-semibold">#</span>}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1">
                      <span className={cn('min-w-0 flex-1 truncate text-base', c.unread || c.other_unread ? 'font-semibold' : 'font-medium')}>{title(c)}</span>
                      {c.auto_delete_hours && <Timer size={12} className="shrink-0 text-ink-500" aria-label="Messages delete themselves" />}
                      {c.last_message && <span className="shrink-0 text-xs text-ink-500">{timeAgo(c.last_message.created_at, now)}</span>}
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="min-w-0 flex-1 truncate text-sm text-ink-500">{lastLine(c)}</span>
                      {c.unread > 0 && <span aria-label={`${c.unread} new`} className={cn('shrink-0 rounded-full px-2 text-xs font-semibold', c.muted ? 'bg-surface-muted text-ink-500' : 'bg-primary text-white')}>{c.unread}</span>}
                      {c.other_unread > 0 && <span aria-label={`${c.other_unread} new in the other chats of the project`} title="New in the other chats of the project" className="shrink-0 rounded-full bg-success px-2 text-xs font-semibold text-white">{c.other_unread}</span>}
                    </span>
                  </span>
                </button>
              </li>
            ))}
        </ul>
      </aside>

      {activeId ? (
        <Conversation
          key={activeId} chatId={activeId} people={people} me={me} onBack={() => onOpen(null)} onChanged={changed} onGone={gone}
          note={active?.project_id && (
            <Link href={projectHref(active.project_id, 'chat')} className="text-sm text-primary hover:underline">Open the project{active.other_unread > 0 && ` · ${active.other_unread} new in its other chats`}</Link>
          )}
        />
      ) : (
        <div className="m-auto hidden max-w-sm p-6 md:block">
          <StateBox title={projects ? 'Pick a project' : 'Pick a chat'} action={start}>{projects ? 'Its main chat opens here. Group, meeting and task chats are inside the project.' : 'Chats are private to the people in them. Type @ and a name to mention someone.'}</StateBox>
        </div>
      )}

      {newOpen === 'project' && <ProjectForm people={people} me={me} onClose={() => setNewOpen(null)} onSaved={(p) => router.push(projectHref(p.id, 'chat'))} />}
      {(newOpen === 'direct' || newOpen === 'group') && <NewChat kind={newOpen} people={activePeople(people).filter((p) => p.id !== me)} onClose={() => setNewOpen(null)} onOpen={(id) => { setNewOpen(null); void load(); onOpen(id); }} />}
    </div>
  );
}

function NewChat({ kind, people, onClose, onOpen }: { kind: 'direct' | 'group'; people: Person[]; onClose: () => void; onOpen: (id: string) => void }) {
  const [name, setName] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [expire, setExpire] = useState('');
  const [error, setError] = useState('');
  // One create at a time: a double click must not make two chats.
  const [busy, once] = useOnce();
  return (
    <Modal title={kind === 'direct' ? 'Chat with…' : 'New group'} onClose={onClose}>
      {people.length === 0 ? (
        <p className="text-base text-ink-700">No colleagues yet. <Link href="/settings/team" className="text-primary underline">Invite people</Link> to chat with them.</p>
      ) : kind === 'direct' ? (
        <ul className="flex flex-col divide-y divide-line">
          {people.map((p) => (
            <li key={p.id}>
              <button type="button" disabled={busy} className="flex w-full items-center gap-2 py-2 text-left hover:bg-surface-subtle" onClick={() => void once(async () => {
                try { onOpen((await api<{ id: string }>('/chats/direct', { method: 'POST', body: { user_id: p.id } })).id); } catch (err) { setError(err instanceof Error ? err.message : 'Could not start'); }
              })}>
                <PersonAvatar person={p} size="md" /> {p.name}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={(e) => {
          e.preventDefault();
          void once(async () => {
            try { onOpen((await api<{ id: string }>('/chats/group', { method: 'POST', body: { name, member_ids: ids, auto_delete_hours: expire ? Number(expire) : null } })).id); } catch (err) { setError(err instanceof Error ? err.message : 'Could not create'); }
          });
        }}>
          <Labeled label="Group name"><input autoFocus required className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Sales team" /></Labeled>
          <PeoplePicker label="Members" people={people} value={ids} onChange={setIds} />
          <Labeled label="Auto-delete messages after"><AutoDeleteSelect value={expire} onChange={setExpire} /></Labeled>
          <div><Button type="submit" variant="primary" disabled={busy}>Create group</Button></div>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    </Modal>
  );
}
