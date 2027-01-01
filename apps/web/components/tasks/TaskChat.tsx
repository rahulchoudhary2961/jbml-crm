'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BellOff, Paperclip, Pin, Star, X } from 'lucide-react';
import { RowMenu } from '@/components/crm/RowMenu';
import { ErrorState, PersonAvatar } from '@/app/(workspace)/tasks/task-ui';
import { Button, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { fileSize } from '@/lib/activities';
import { apiFile, saveBlob } from '@/lib/documents';
import { refreshLive } from '@/lib/live';
import { sendTaskFile, sortTaskFiles } from '@/lib/task-form';
import { activePeople, api, describeHistory, formatDateTime, formatDay, peopleIn, personById, type Person, type TaskChatItem, type TaskChatMessage, type TaskChatView, type TaskDetail } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { MessageBox } from './MessageBox';

const POLL_MS = 5000;
const time = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** The chat of one task (TSK-05): its messages and its changes, newest at the bottom. Give it the task's id as `key`. `version` changes when the task was changed beside it. */
export function TaskChat({ taskId, people, me, version, onTask, onSeen, head, className }: {
  taskId: string; people: Person[]; me: string; version?: unknown; onTask?: (t: TaskDetail) => void; onSeen?: () => void; head?: React.ReactNode; className?: string;
}) {
  const [view, setView] = useState<TaskChatView | null>(null);
  const [items, setItems] = useState<TaskChatItem[]>([]);
  const [before, setBefore] = useState<string | null>(null);
  const [since, setSince] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [reply, setReply] = useState<TaskChatMessage | null>(null);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [only, setOnly] = useState<'pinned' | 'favourites' | null>(null);
  const [busy, once] = useOnce();
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const first = useRef(true);
  const last = useRef('');

  const load = useCallback(async () => {
    try {
      const v = await api<TaskChatView>(`/tasks/${taskId}/chat`);
      setView(v);
      const fresh = new Set(v.items.map((i) => i.id));
      // What is not on the newest page is older than it.
      setItems((was) => [...was.filter((i) => !fresh.has(i.id)), ...v.items]);
      if (first.current) { setBefore(v.before); setSince(v.task.last_read_at); first.current = false; }
      setError(null);
      const newest = v.items.at(-1)?.id ?? '';
      if (newest !== last.current && document.visibilityState === 'visible') {
        last.current = newest;
        await api(`/tasks/${taskId}/marks`, { method: 'PUT', body: { read: true } });
        void refreshLive();
        onSeen?.();
      }
    } catch (err) {
      setError(err);
    }
  }, [taskId, onSeen]);
  useEffect(() => {
    // Loading the chat, and looking for news every few seconds, is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load, version]);

  const newest = items.at(-1)?.id;
  useEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current && !only) el.scrollTop = el.scrollHeight;
  }, [newest, only]);

  const attempt = async (fn: () => Promise<unknown>) => {
    try { await fn(); setNotice(''); await load(); return true; } catch (err) { setNotice(err instanceof Error ? err.message : 'That did not work. Try again.'); return false; }
  };
  const older = () => once(() => attempt(async () => {
    const el = scroller.current;
    const from = el ? el.scrollHeight - el.scrollTop : 0;
    const v = await api<TaskChatView>(`/tasks/${taskId}/chat?before=${encodeURIComponent(before!)}`);
    setBefore(v.before);
    setItems((was) => { const have = new Set(was.map((i) => i.id)); return [...v.items.filter((i) => !have.has(i.id)), ...was]; });
    requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - from; });
  }));
  const attach = (given: File[]) => {
    const { good, problems } = sortTaskFiles(given, files.length);
    setFiles([...files, ...good]);
    setNotice(problems.join(' '));
  };
  const send = () => once(async () => {
    if (!draft.trim() && !files.length) return;
    atEnd.current = true;
    await attempt(async () => {
      const ids: string[] = [];
      for (const f of files) {
        const t = await sendTaskFile(taskId, f, undefined, undefined, true);
        ids.push(t.files.filter((x) => x.name === f.name && x.added_by === me && !x.comment_id && !ids.includes(x.id)).sort((a, b) => b.added_at.localeCompare(a.added_at))[0].id);
      }
      const t = await api<TaskDetail>(`/tasks/${taskId}/comments`, { method: 'POST', body: { body: draft, parent_id: reply?.id ?? null, file_ids: ids } });
      setDraft(''); setFiles([]); setReply(null);
      onTask?.(t);
    });
  });
  const change = (m: TaskChatMessage, body: Record<string, unknown>) => attempt(() => api(`/tasks/${taskId}/comments/${m.id}`, { method: 'PUT', body }));
  const name = (id: string | null | undefined) => personById(people, id)?.name ?? 'Someone';

  if (error && !view) return <div className={className}>{head}<div className="p-4"><ErrorState error={error} onRetry={() => void load()} what="chat" /></div></div>;

  const text = (m: TaskChatMessage) => {
    const mentioned = people.filter((p) => m.mentions.includes(p.id));
    return m.body.split(/(@[\p{L}\p{N}._-]+)/u).map((part, i) => {
      const handle = part.startsWith('@') ? part.slice(1).toLowerCase() : null;
      const hit = handle && mentioned.find((p) => p.email.split('@')[0].toLowerCase() === handle || p.name.split(' ')[0].toLowerCase() === handle);
      return hit ? <span key={i} className="font-medium text-primary" title={hit.name}>{part}</span> : <span key={i}>{part}</span>;
    });
  };
  const message = (m: TaskChatMessage) => {
    const mine = m.author_id === me;
    return (
      <li key={m.id} className={cn('flex gap-2', mine && 'flex-row-reverse')}>
        {!mine && <PersonAvatar person={personById(people, m.author_id)} size="md" />}
        <div className={cn('min-w-0 max-w-full rounded-lg px-3 py-2', mine ? 'bg-info-faint' : 'bg-surface-subtle', editing?.id === m.id && 'flex-1')}>
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm text-ink-500">
              <span className="font-semibold text-ink">{mine ? 'You' : name(m.author_id)}</span> <span title={formatDateTime(m.created_at)}>{time.format(new Date(m.created_at))}</span>{m.edited_at && !m.deleted && ' · edited'}
              {m.pinned && <Pin size={12} className="ml-1 inline" aria-label="Pinned" />}{m.favourite && <Star size={12} className="ml-1 inline fill-current text-warning" aria-label="Favourite" />}
            </p>
            {!m.deleted && (
              <RowMenu
                name="this message"
                actions={[
                  { label: 'Reply', onSelect: () => setReply(m) },
                  { label: m.pinned ? 'Unpin' : 'Pin for everyone', onSelect: () => void change(m, { pinned: !m.pinned }) },
                  { label: m.favourite ? 'Remove from favourites' : 'Add to favourites', onSelect: () => void change(m, { favourite: !m.favourite }) },
                  ...(view?.task.may_work && m.body && !m.is_summary ? [{ label: 'Make it a status summary', onSelect: () => void attempt(async () => onTask?.(await api<TaskDetail>(`/tasks/${taskId}/results`, { method: 'POST', body: { comment_id: m.id } }))) }] : []),
                  ...(mine && m.body ? [{ label: 'Edit', onSelect: () => setEditing({ id: m.id, body: m.body }) }] : []),
                  ...(mine ? [{ label: 'Delete', danger: true, onSelect: async () => { if (await confirmAction(`Delete this message${m.files.length ? ' and its files' : ''}?`)) void attempt(() => api(`/tasks/${taskId}/comments/${m.id}`, { method: 'DELETE' })); } }] : []),
                ]}
              />
            )}
          </div>
          {m.parent && (
            <p className="my-1 border-l-2 border-primary pl-2 text-sm text-ink-500"><span className="font-medium">{name(m.parent.author_id)}</span><span className="block truncate">{m.parent.deleted ? 'Message deleted' : m.parent.body || 'File'}</span></p>
          )}
          {editing?.id === m.id ? (
            <form className="flex flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); if (await change(m, { body: editing.body })) setEditing(null); }}>
              <MessageBox label="Edit message" autoFocus value={editing.body} onChange={(body) => setEditing({ id: m.id, body })} people={activePeople(peopleIn(people, view?.task.project_id))} onEscape={() => setEditing(null)} />
              <div className="flex gap-2"><Button size="sm" type="submit" variant="primary" disabled={!editing.body.trim()}>Save</Button><Button size="sm" onClick={() => setEditing(null)}>Cancel</Button></div>
            </form>
          ) : m.deleted ? <p className="text-base italic text-ink-500">Message deleted</p> : m.body && <p className="whitespace-pre-wrap break-words text-base text-ink-700">{text(m)}</p>}
          {m.files.map((f) => (
            <button key={f.id} type="button" className="mt-1 flex max-w-full items-center gap-1 text-left text-base text-primary hover:underline" onClick={() => void attempt(async () => saveBlob(await apiFile(`/tasks/${taskId}/files/${f.id}`), f.name))}>
              <Paperclip size={12} aria-hidden className="shrink-0" /><span className="truncate">{f.name}</span><span className="shrink-0 text-sm text-ink-500">{fileSize(f.size)}</span>
            </button>
          ))}
          {m.is_summary && <p className="text-sm text-success-strong">Status summary</p>}
        </div>
      </li>
    );
  };

  const kept = only && view ? view[only] : null;
  const firstNew = since ? items.find((i) => i.created_at > since && (i.kind === 'message' ? i.author_id : i.actor_id) !== me)?.id : undefined;
  return (
    <section aria-label="Task chat" className={cn('flex min-h-0 min-w-0 flex-col', className)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); attach([...e.dataTransfer.files]); } }}>
      {head}
      {view && (view.pinned.length > 0 || view.favourites.length > 0 || view.task.muted || only) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-sm">
          {(['pinned', 'favourites'] as const).filter((k) => view[k].length || only === k).map((k) => (
            <button key={k} type="button" aria-pressed={only === k} className={cn('inline-flex items-center gap-1 rounded-full border border-line px-2 py-1 hover:bg-surface-subtle', only === k && 'bg-surface-active font-medium')} onClick={() => setOnly(only === k ? null : k)}>
              {k === 'pinned' ? <Pin size={12} aria-hidden /> : <Star size={12} aria-hidden />}{k === 'pinned' ? 'Pinned' : 'Favourites'} {view[k].length}
            </button>
          ))}
          {view.task.muted && <span className="inline-flex items-center gap-1 text-ink-500"><BellOff size={12} aria-hidden />Muted: only mentions reach you</span>}
        </div>
      )}
      <div ref={scroller} tabIndex={0} aria-label="Messages" className="min-h-0 flex-1 overflow-y-auto px-4 py-3 focus-visible:outline-none focus-visible:ring focus-visible:ring-inset" onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {!view ? <p role="status" className="text-base text-ink-500">Loading messages…</p> : kept ? (
          kept.length ? <ul className="flex flex-col gap-3">{kept.map(message)}</ul> : <p className="text-base text-ink-500">{only === 'pinned' ? 'Nothing is pinned.' : 'No favourite messages here.'}</p>
        ) : (
          <>
            {before && <div className="mb-3 text-center"><Button size="sm" loading={busy} onClick={() => void older()}>Show earlier messages</Button></div>}
            <ul className="flex flex-col gap-3">
              {items.flatMap((i, n) => {
                const out: React.ReactNode[] = [];
                if (!n || dayOf(items[n - 1].created_at) !== dayOf(i.created_at)) out.push(<li key={`d${i.id}`} className="text-center text-sm text-ink-500">{formatDay(dayOf(i.created_at))}</li>);
                if (i.id === firstNew && n) out.push(<li key="new" className="border-t border-primary pt-1 text-center text-sm text-primary">New</li>);
                out.push(i.kind === 'message' ? message(i) : <li key={i.id} className="break-words text-center text-sm text-ink-500"><span className="font-medium">{i.actor_id === me ? 'You' : name(i.actor_id)}</span> {describeHistory(i, people)} · <span title={formatDateTime(i.created_at)}>{time.format(new Date(i.created_at))}</span></li>);
                return out;
              })}
            </ul>
            {!items.some((i) => i.kind === 'message') && <p className="mt-3 text-center text-base text-ink-500">No messages yet. Everyone on this task reads what you write here.</p>}
          </>
        )}
      </div>
      {notice && <p role="alert" className="border-t border-danger-line bg-danger-faint px-4 py-2 text-sm text-danger-strong">{notice} <button type="button" className="underline" onClick={() => setNotice('')}>Dismiss</button></p>}
      <form className="flex flex-col gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        {reply && (
          <p className="flex items-center gap-2 border-l-2 border-primary pl-2 text-sm text-ink-500"><span className="min-w-0 flex-1 truncate">Reply to {name(reply.author_id)}: {reply.body || 'File'}</span><button type="button" aria-label="Do not reply" onClick={() => setReply(null)}><X size={14} aria-hidden /></button></p>
        )}
        {files.map((f, i) => <p key={`${f.name}${i}`} className="flex items-center gap-2 text-sm"><Paperclip size={12} aria-hidden /><span className="min-w-0 flex-1 truncate">{f.name}</span><button type="button" aria-label={`Take out ${f.name}`} onClick={() => setFiles(files.filter((_, n) => n !== i))}><X size={14} aria-hidden /></button></p>)}
        <div className="flex items-end gap-2">
          <label className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md border border-line focus-within:ring hover:bg-surface-subtle" title="Attach files">
            <Paperclip size={16} aria-hidden />
            <input type="file" multiple className="sr-only" aria-label="Attach files" onChange={(e) => { attach([...(e.target.files ?? [])]); e.target.value = ''; }} />
          </label>
          <MessageBox value={draft} onChange={setDraft} people={activePeople(peopleIn(people, view?.task.project_id)).filter((p) => p.id !== me)} onFiles={attach} onEscape={() => setReply(null)} />
          <Button type="submit" variant="primary" loading={busy} disabled={!draft.trim() && !files.length}>Send</Button>
        </div>
      </form>
    </section>
  );
}
