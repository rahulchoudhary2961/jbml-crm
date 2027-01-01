'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Labeled, Modal, Tabs, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { TaskChats } from '@/components/tasks/TaskChats';
import { api } from '@/lib/api';
import { useLive } from '@/lib/live';
import { useOnce } from '@/lib/use-once';
import { activePeople, formatDateTime, personById, STATUS_LABEL, timeAgo, type Person, type TaskStatus } from '@/lib/tasks';
import { ErrorState, PeoplePicker, PersonAvatar, StateBox } from '../tasks/task-ui';

interface ChatSummary {
  id: string;
  kind: 'direct' | 'group';
  name: string | null;
  member_ids: string[];
  muted: boolean;
  unread: number;
  last_message_at: string;
  last_message: { body: string; author_id: string; created_at: string; deleted: boolean } | null;
}
interface Message {
  id: string;
  author_id: string;
  body: string;
  parent_id: string | null;
  mentions: string[];
  created_at: string;
  edited_at: string | null;
  deleted: boolean;
}
interface ChatView {
  /** `record`: what a record's own chat is about, when the person may open it. */
  chat: { id: string; kind: 'direct' | 'group'; name: string | null; created_by: string; record: { type: string; id: string; name: string; link: string } | null };
  members: { user_id: string; last_read_at: string; muted: boolean }[];
  messages: Message[];
  tasks: { id: string; number: number; title: string; status: TaskStatus; source_message_id: string }[];
}

// Real-time push (Socket.IO) comes later; until then the screen checks every few seconds.
const POLL_MESSAGES_MS = 4000;
const POLL_CHATS_MS = 10000;

/** Messenger: the person's chats, and the chats of their tasks (25844487). */
export function MessengerView() {
  const router = useRouter();
  const params = useSearchParams();
  const live = useLive();
  const tab = params.get('tab') === 'tasks' ? 'tasks' : 'chats';
  const count = (n: number) => (n ? n : undefined);
  return (
    <div className="flex flex-col gap-3">
      <Tabs idPrefix="messenger" label="Kinds of chats" value={tab} onChange={(t) => router.replace(t === 'tasks' ? '/messenger?tab=tasks' : '/messenger')} tabs={[{ id: 'chats', label: 'Chats', count: count(live.unreadChats) }, { id: 'tasks', label: 'Tasks', count: count(live.unreadTasks) }]} />
      <div role="tabpanel" aria-labelledby={`messenger-${tab}`}>
        {tab === 'tasks' ? <TaskChats active={params.get('task')} onOpen={(id) => router.replace(`/messenger?tab=tasks${id ? `&task=${id}` : ''}`)} /> : <Chats />}
      </div>
    </div>
  );
}

/** Chats (COL-03): one-to-one and group chats, threads, read receipts, tasks from messages (TSK-06). */
function Chats() {
  const router = useRouter();
  const params = useSearchParams();
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState('');
  const [activeId, setActiveId] = useState<string | null>(params.get('chat'));
  const [view, setView] = useState<ChatView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState('');
  const [threadOf, setThreadOf] = useState<string | null>(null);
  const [threadDraft, setThreadDraft] = useState('');
  const [newOpen, setNewOpen] = useState<'direct' | 'group' | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [taskFrom, setTaskFrom] = useState<Message | null>(null);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastCount = useRef(0);

  const name = useCallback((id: string | null | undefined) => personById(people, id)?.name ?? 'Someone', [people]);
  const chatTitle = useCallback(
    (c: { kind: string; name: string | null; member_ids?: string[] }) =>
      c.kind === 'group' ? (c.name ?? 'Group') : name((c.member_ids ?? []).find((m) => m !== me)),
    [me, name],
  );

  const loadChats = useCallback(async () => {
    try {
      setChats((await api<{ chats: ChatSummary[] }>('/chats')).chats);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  const loadChat = useCallback(async () => {
    if (!activeId) return;
    try {
      const v = await api<ChatView>(`/chats/${activeId}/messages`);
      setView(v);
      setNow(Date.now());
      // Reading the chat marks it read.
      void api(`/chats/${activeId}/read`, { method: 'POST' }).catch(() => {});
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not open the chat');
      setActiveId(null);
    }
  }, [activeId]);

  // Loading data from the API (and polling it) is what these effects are for.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadChats();
    api<{ people: Person[]; me: string }>('/people').then((d) => { setPeople(d.people); setMe(d.me); }).catch(() => {});
    const t = setInterval(() => void loadChats(), POLL_CHATS_MS);
    return () => clearInterval(t);
  }, [loadChats]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadChat();
    const t = setInterval(() => void loadChat(), POLL_MESSAGES_MS);
    return () => clearInterval(t);
  }, [loadChat]);

  // Scroll to the newest message when new ones arrive.
  useEffect(() => {
    const top = view?.messages.filter((m) => !m.parent_id).length ?? 0;
    if (top !== lastCount.current) bottomRef.current?.scrollIntoView({ block: 'end' });
    lastCount.current = top;
  }, [view]);

  const open = (id: string) => {
    setActiveId(id);
    setView(null);
    setThreadOf(null);
    router.replace(`/messenger?chat=${id}`);
  };

  const sending = useRef(false);
  const send = async (body: string, parentId?: string) => {
    if (!activeId || !body.trim() || sending.current) return;
    sending.current = true;
    try {
      await api(`/chats/${activeId}/messages`, { method: 'POST', body: { body, parent_id: parentId } });
      await Promise.all([loadChat(), loadChats()]);
      return true;
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not send');
      return false;
    } finally {
      sending.current = false;
    }
  };

  const shownChats = useMemo(() => (chats ?? []).filter((c) => !filter.trim() || chatTitle(c).toLowerCase().includes(filter.trim().toLowerCase())), [chats, filter, chatTitle]);
  const active = chats?.find((c) => c.id === activeId);
  const top = view?.messages.filter((m) => !m.parent_id) ?? [];
  const replies = (id: string) => view?.messages.filter((m) => m.parent_id === id) ?? [];
  const others = view?.members.filter((m) => m.user_id !== me) ?? [];
  const seenBy = (m: Message) => others.filter((o) => new Date(o.last_read_at) >= new Date(m.created_at));
  const lastMine = [...top].reverse().find((m) => m.author_id === me);

  const renderBody = (m: Message) =>
    m.deleted ? (
      <span className="italic text-ink-500">Message deleted</span>
    ) : (
      m.body.split(/(@[\p{L}\p{N}._-]+)/u).map((part, i) =>
        part.startsWith('@') && m.mentions.length ? <span key={i} className="font-medium text-primary">{part}</span> : <span key={i}>{part}</span>,
      )
    );

  // A render function, not a component: a component defined here would remount on every poll.
  const renderMessage = (m: Message, inThread = false) => {
    const task = view?.tasks.find((t) => t.source_message_id === m.id);
    const count = inThread ? 0 : replies(m.id).length;
    return (
      <li key={m.id} className="group flex gap-3">
        <PersonAvatar person={personById(people, m.author_id)} size="md" />
        <div className="min-w-0 flex-1">
          <p className="text-sm">
            <span className="font-semibold">{name(m.author_id)}</span>
            <span className="text-ink-500" title={formatDateTime(m.created_at)}> · {timeAgo(m.created_at, now)}{m.edited_at && !m.deleted ? ' · edited' : ''}</span>
          </p>
          {editing?.id === m.id ? (
            <form
              className="flex gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await api(`/messages/${m.id}`, { method: 'PUT', body: { body: editing.body } });
                  setEditing(null);
                  await loadChat();
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Could not edit');
                }
              }}
            >
              <input autoFocus aria-label="Edit message" className={cn(fieldBase, 'min-w-0 flex-1')} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
              <Button size="sm" type="submit">Save</Button>
              <Button size="sm" onClick={() => setEditing(null)}>Cancel</Button>
            </form>
          ) : (
            <p className="whitespace-pre-wrap break-words text-base text-ink-700">{renderBody(m)}</p>
          )}
          {task && (
            <Link href={`/tasks/${task.id}`} className="mt-1 inline-block rounded-sm bg-info-faint px-2 text-sm text-info-strong hover:underline">
              Task #{task.number}: {task.title} · {STATUS_LABEL[task.status]}
            </Link>
          )}
          {!m.deleted && (
            <div className="mt-1 flex flex-wrap gap-3 text-sm text-ink-500">
              {!inThread && (
                <button type="button" className="hover:text-ink hover:underline" onClick={() => setThreadOf(threadOf === m.id ? null : m.id)}>
                  {count ? `${count} repl${count === 1 ? 'y' : 'ies'}` : 'Reply in thread'}
                </button>
              )}
              {!task && <button type="button" className="hover:text-ink hover:underline" onClick={() => setTaskFrom(m)}>Create task</button>}
              {m.author_id === me && (
                <>
                  <button type="button" className="hover:text-ink hover:underline" onClick={() => setEditing({ id: m.id, body: m.body })}>Edit</button>
                  <button
                    type="button"
                    className="hover:text-danger-text hover:underline"
                    onClick={async () => {
                      if (!(await confirmAction('Delete this message?'))) return;
                      await api(`/messages/${m.id}`, { method: 'PUT', body: { delete: true } });
                      await loadChat();
                    }}
                  >
                    Delete
                  </button>
                </>
              )}
            </div>
          )}
          {!inThread && threadOf === m.id && (
            <div className="mt-2 flex flex-col gap-2 border-l-2 border-line pl-3">
              <ul className="flex flex-col gap-2">{replies(m.id).map((r) => renderMessage(r, true))}</ul>
              <form
                className="flex gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (await send(threadDraft, m.id)) setThreadDraft('');
                }}
              >
                <input aria-label="Reply in thread" placeholder="Reply…" className={cn(fieldBase, 'min-w-0 flex-1')} value={threadDraft} onChange={(e) => setThreadDraft(e.target.value)} />
                <Button size="sm" type="submit">Reply</Button>
              </form>
            </div>
          )}
        </div>
      </li>
    );
  };

  if (error) return <ErrorState error={error} what="chats" onRetry={() => void loadChats()} />;

  return (
    <div className="flex h-[calc(100vh-10rem)] min-h-96 overflow-hidden rounded-lg border border-line bg-surface">
      {/* Chat list */}
      <aside className={cn('flex w-full shrink-0 flex-col border-r border-line md:w-72', activeId && 'hidden md:flex')} aria-label="Chats">
        <div className="flex flex-col gap-2 border-b border-line p-3">
          <div className="flex items-center justify-between">
            <h1 className="text-lg font-semibold">Messenger</h1>
            <span className="flex gap-1">
              <Button size="sm" onClick={() => setNewOpen('direct')}>New chat</Button>
              <Button size="sm" onClick={() => setNewOpen('group')}>Group</Button>
            </span>
          </div>
          <input type="search" aria-label="Find a chat" placeholder="Find a chat" className={fieldClass} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <ul className="flex-1 overflow-y-auto">
          {chats === null ? (
            <li role="status" className="p-3 text-ink-500">Loading…</li>
          ) : shownChats.length === 0 ? (
            <li className="p-3 text-base text-ink-500">{chats.length ? 'No chat matches.' : 'No chats yet. Start one with a colleague.'}</li>
          ) : (
            shownChats.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => open(c.id)} className={cn('flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left hover:bg-surface-subtle', c.id === activeId && 'bg-surface-subtle')}>
                  {c.kind === 'direct' ? <PersonAvatar person={personById(people, c.member_ids.find((m) => m !== me))} size="md" /> : <span aria-hidden="true" className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-surface-muted text-xs font-semibold">#</span>}
                  <span className="min-w-0 flex-1">
                    <span className="flex justify-between gap-2">
                      <span className={cn('truncate', c.unread ? 'font-semibold' : 'font-medium')}>{chatTitle(c)}</span>
                      {c.last_message && <span className="shrink-0 text-xs text-ink-500">{timeAgo(c.last_message.created_at, now)}</span>}
                    </span>
                    <span className="flex justify-between gap-2">
                      <span className="truncate text-sm text-ink-500">
                        {c.last_message ? (c.last_message.deleted ? 'Message deleted' : `${c.last_message.author_id === me ? 'You: ' : ''}${c.last_message.body}`) : 'No messages yet'}
                      </span>
                      {c.unread > 0 && <span className={cn('shrink-0 rounded-full px-2 text-xs font-semibold', c.muted ? 'bg-surface-muted text-ink-500' : 'bg-primary text-white')}>{c.unread}</span>}
                    </span>
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      </aside>

      {/* Conversation */}
      <section className={cn('flex min-w-0 flex-1 flex-col', !activeId && 'hidden md:flex')} aria-label="Conversation">
        {!activeId ? (
          <div className="m-auto max-w-sm p-6">
            <StateBox title="Pick a chat" action={<Button variant="primary" onClick={() => setNewOpen('direct')}>Start a chat</Button>}>
              Chats are private to the people in them. Type @ and a name to mention someone.
            </StateBox>
          </div>
        ) : !view ? (
          <p role="status" className="m-auto text-ink-500">Loading…</p>
        ) : (
          <>
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
              <div className="flex items-center gap-2">
                <Button size="sm" className="md:hidden" onClick={() => setActiveId(null)} aria-label="Back to chats">←</Button>
                <div>
                  <h2 className="font-semibold">{active ? chatTitle(active) : view.chat.name}</h2>
                  <p className="text-xs text-ink-500">{view.members.map((m) => name(m.user_id)).join(', ')}</p>
                  {view.chat.record && <Link href={view.chat.record.link} className="text-sm text-primary hover:underline">Open {view.chat.record.name}</Link>}
                </div>
              </div>
              <span className="flex flex-wrap gap-2">
                <Button size="sm" disabled title="Calls come in a later release (COL-05)">Call</Button>
                <Button size="sm" onClick={async () => { await api(`/chats/${activeId}/mute`, { method: 'PUT', body: { muted: !active?.muted } }); await loadChats(); }}>
                  {active?.muted ? 'Unmute' : 'Mute'}
                </Button>
                {view.chat.kind === 'group' && (
                  <>
                    <Button size="sm" onClick={() => setAddOpen(true)}>People</Button>
                    <Button size="sm" onClick={async () => { if (!(await confirmAction('Leave this group?'))) return; await api(`/chats/${activeId}/leave`, { method: 'POST' }); setActiveId(null); router.replace('/messenger'); await loadChats(); }}>Leave</Button>
                  </>
                )}
              </span>
            </header>
            {notice && <p role="alert" className="border-b border-danger-line bg-danger-faint px-4 py-2 text-sm text-danger-strong">{notice} <button type="button" onClick={() => setNotice('')} className="underline">Dismiss</button></p>}
            <div className="flex-1 overflow-y-auto px-4 py-3">
              {top.length === 0 ? (
                <p className="text-base text-ink-500">No messages yet. Say hello.</p>
              ) : (
                <ul className="flex flex-col gap-4">{top.map((m) => renderMessage(m))}</ul>
              )}
              {lastMine && (
                <p className="mt-2 text-right text-xs text-ink-500">
                  {view.chat.kind === 'direct'
                    ? seenBy(lastMine).length ? 'Seen' : 'Sent'
                    : `Seen by ${seenBy(lastMine).length} of ${others.length}`}
                </p>
              )}
              <div ref={bottomRef} />
            </div>
            <form
              className="flex flex-col gap-1 border-t border-line p-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await send(draft)) setDraft('');
              }}
            >
              <div className="flex gap-2">
                <button type="button" disabled title="Files and voice notes need file storage, coming in a later release" className="h-9 rounded-md border border-line px-2 text-ink-400">📎</button>
                <textarea
                  aria-label="Message"
                  placeholder="Write a message. Enter to send, Shift+Enter for a new line."
                  className="min-h-9 flex-1 resize-none rounded-md border border-line bg-surface px-3 py-2 text-base"
                  rows={1}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                <Button type="submit" variant="primary">Send</Button>
              </div>
              {view.chat.kind === 'group' && others.length > 0 && (
                <p className="text-xs text-ink-500">Mention: {others.map((o) => `@${personById(people, o.user_id)?.email.split('@')[0] ?? ''}`).join(', ')}</p>
              )}
            </form>
          </>
        )}
      </section>

      {newOpen && (
        <NewChat
          kind={newOpen}
          people={activePeople(people).filter((p) => p.id !== me)}
          onClose={() => setNewOpen(null)}
          onOpen={(id) => { setNewOpen(null); void loadChats(); open(id); }}
        />
      )}
      {addOpen && view && (
        <Modal title="People in this chat" onClose={() => setAddOpen(false)}>
          <AddPeople
            people={activePeople(people).filter((p) => !view.members.some((m) => m.user_id === p.id))}
            members={others.map((o) => ({ id: o.user_id, name: name(o.user_id) }))}
            aboutRecord={!!view.chat.record}
            onAdd={async (ids, history) => { await api(`/chats/${activeId}/members`, { method: 'POST', body: { user_ids: ids, show_history: history } }); setAddOpen(false); await loadChat(); await loadChats(); }}
            onRemove={async (userId) => { await api(`/chats/${activeId}/members/${userId}`, { method: 'DELETE' }); await loadChat(); await loadChats(); }}
          />
        </Modal>
      )}
      {taskFrom && (
        <TaskFromMessage
          message={taskFrom}
          people={activePeople(people)}
          me={me}
          onClose={() => setTaskFrom(null)}
          onDone={async () => { setTaskFrom(null); await loadChat(); }}
        />
      )}
    </div>
  );
}

function NewChat({ kind, people, onClose, onOpen }: { kind: 'direct' | 'group'; people: Person[]; onClose: () => void; onOpen: (id: string) => void }) {
  const [name, setName] = useState('');
  const [ids, setIds] = useState<string[]>([]);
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
            try { onOpen((await api<{ id: string }>('/chats/group', { method: 'POST', body: { name, member_ids: ids } })).id); } catch (err) { setError(err instanceof Error ? err.message : 'Could not create'); }
          });
        }}>
          <Labeled label="Group name"><input autoFocus required className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Sales team" /></Labeled>
          <PeoplePicker label="Members" people={people} value={ids} onChange={setIds} />
          <div><Button type="submit" variant="primary" disabled={busy}>Create group</Button></div>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    </Modal>
  );
}

function AddPeople({ people, members, aboutRecord, onAdd, onRemove }: { people: Person[]; members: { id: string; name: string }[]; aboutRecord: boolean; onAdd: (ids: string[], history: boolean) => Promise<void>; onRemove: (id: string) => Promise<void> }) {
  const [ids, setIds] = useState<string[]>([]);
  const [history, setHistory] = useState(true);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const run = (fn: () => Promise<void>) =>
    void once(async () => {
      setError('');
      try {
        await fn();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not change the people');
      }
    });
  return (
    <div className="flex flex-col gap-4">
      {members.length > 0 && (
        <ul className="flex flex-col divide-y divide-line" aria-label="In this chat">
          {members.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-2 py-1 text-base">
              {m.name}
              <Button size="sm" disabled={busy} aria-label={`Take ${m.name} out`} onClick={() => run(async () => { if (await confirmAction(`Take ${m.name} out of this chat?`)) await onRemove(m.id); })}>Take out</Button>
            </li>
          ))}
        </ul>
      )}
      <PeoplePicker label="Add people" people={people} value={ids} onChange={setIds} />
      <label className="flex items-center gap-2 text-base">
        <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />
        Show them the earlier messages
      </label>
      {aboutRecord && <p className="text-sm text-ink-500">People you add also become observers of the record, so they can open it. Taking someone out leaves them an observer.</p>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div><Button variant="primary" disabled={!ids.length || busy} onClick={() => run(() => onAdd(ids, history))}>Add</Button></div>
    </div>
  );
}

function TaskFromMessage({ message, people, me, onClose, onDone }: { message: Message; people: Person[]; me: string; onClose: () => void; onDone: () => void }) {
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
          await api(`/messages/${message.id}/task`, { method: 'POST', body: { title, responsible_id: owner, deadline: deadline ? new Date(`${deadline}:00+05:30`).toISOString() : undefined } });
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
