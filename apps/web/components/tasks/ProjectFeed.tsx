'use client';

import { useCallback, useEffect, useState } from 'react';
import { ErrorState, PersonAvatar, StateBox } from '@/app/(workspace)/tasks/task-ui';
import { RowMenu, type RowAction } from '@/components/crm/RowMenu';
import { Button, confirmAction, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, formatDateTime, personById, timeAgo, type Person, type ProjectDetail } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { areaClass } from './TaskFields';

type State = 'pending' | 'published' | 'hidden';
interface Comment { id: string; author_id: string; body: string; status: State; created_at: string; edited_at: string | null }
interface Post extends Comment { comments: Comment[] }
const MARK: Record<State, string> = { published: '', pending: 'Waits for approval', hidden: 'Hidden' };
const PAGE = 20;

/** The feed of a project: posts and comments, with approval where the owner asks for it (25990819). */
export function ProjectFeed({ project, people, me }: { project: ProjectDetail; people: Person[]; me: string }) {
  const { can, id } = project;
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [more, setMore] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const [only, setOnly] = useState(false);
  const [take, setTake] = useState(PAGE);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, once] = useOnce();
  const load = useCallback(async () => {
    try {
      const pages = await Promise.all(Array.from({ length: take / PAGE }, (_, i) => api<{ posts: Post[]; more: boolean; waiting: number }>(`/projects/${id}/posts?skip=${i * PAGE}${only ? '&waiting=1' : ''}`)));
      const seen = new Set<string>();
      setPosts(pages.flatMap((p) => p.posts).filter((p) => !seen.has(p.id) && seen.add(p.id)));
      setMore(pages.at(-1)!.more);
      setWaiting(pages[0].waiting);
      setNow(Date.now());
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [id, take, only]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const run = (fn: () => Promise<unknown>, said = '') => once(async () => {
    try { await fn(); setNotice(said ? { text: said } : null); await load(); return true; } catch (err) { setNotice({ text: err instanceof Error ? err.message : 'That did not work. Try again.', bad: true }); return false; }
  });
  const url = `/projects/${id}/posts`;
  const open = !project.archived_at;
  const mayPost = open && (can.post_create || can.post_premod);
  const decides = can.post_hide || can.comment_moderate;
  if (error && !posts) return <ErrorState error={error} what="feed" onRetry={() => void load()} />;
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      {mayPost && (
        <form className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4" onSubmit={async (e) => {
          e.preventDefault();
          if (await run(async () => { await api(url, { method: 'POST', body: { body: draft } }); }, can.post_create ? '' : 'Your post was sent. It shows to everyone once the owner or a moderator approves it.')) setDraft('');
        }}>
          <textarea aria-label="New post" placeholder="Write something for everyone in the project" maxLength={20000} className={cn(areaClass, 'min-h-20')} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm text-ink-500">{can.post_create ? '' : 'Posts are approved before everyone sees them.'}</span><Button type="submit" variant="primary" loading={busy} disabled={!draft.trim()}>{can.post_create ? 'Publish' : 'Send for approval'}</Button></div>
        </form>
      )}
      {decides && (waiting > 0 || only) && <div><Button size="sm" aria-pressed={only} onClick={() => { setOnly(!only); setTake(PAGE); }}>{only ? 'Show the whole feed' : `${waiting} waiting for approval`}</Button></div>}
      {notice && <p role={notice.bad ? 'alert' : 'status'} className={cn('rounded-md border p-3 text-base', notice.bad ? 'border-danger-line bg-danger-faint text-danger-strong' : 'border-info-line bg-info-faint text-info-strong')}>{notice.text}</p>}
      {!posts ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading the feed…</div>
        : !posts.length ? <StateBox title={only ? 'Nothing waits for approval' : 'No posts yet'}>{only ? 'Everything has been decided.' : mayPost ? 'Write the first one above. Everyone in the project can read it.' : 'What the people of this project publish shows here.'}</StateBox>
        : (
          <ul className="flex flex-col gap-4">
            {posts.map((p) => (
              <li key={p.id} className={cn('flex flex-col gap-3 rounded-lg border bg-surface p-4', p.status === 'pending' ? 'border-warning-line' : 'border-line')}>
                <Entry
                  x={p} what="post" people={people} me={me} now={now} max={20000} mayEdit={open && (p.author_id === me || can.post_moderate)}
                  onSave={(body) => run(() => api(`${url}/${p.id}`, { method: 'PATCH', body: { body } }))}
                  onDecide={open && can.post_hide ? (status) => void run(() => api(`${url}/${p.id}`, { method: 'PATCH', body: { status } })) : undefined}
                  onDelete={p.author_id === me || can.post_moderate ? async () => { if (await confirmAction(`Delete this post${p.comments.length ? ' and its comments' : ''}?`)) void run(() => api(`${url}/${p.id}`, { method: 'DELETE' })); } : undefined}
                />
                {can.comment_view && (p.comments.length > 0 || (open && p.status === 'published' && (can.comment_create || can.comment_premod))) && (
                  <div className="flex flex-col gap-3 border-t border-line-subtle pt-3">
                    {p.comments.map((c) => (
                      <Entry
                        key={c.id} x={c} what="comment" people={people} me={me} now={now} max={5000} mayEdit={open && c.author_id === me}
                        onSave={(body) => run(() => api(`${url}/${p.id}/comments/${c.id}`, { method: 'PATCH', body: { body } }))}
                        onDecide={open && can.comment_moderate ? (status) => void run(() => api(`${url}/${p.id}/comments/${c.id}`, { method: 'PATCH', body: { status } })) : undefined}
                        onDelete={c.author_id === me || can.comment_moderate ? async () => { if (await confirmAction('Delete this comment?')) void run(() => api(`${url}/${p.id}/comments/${c.id}`, { method: 'DELETE' })); } : undefined}
                      />
                    ))}
                    {open && p.status === 'published' && (can.comment_create || can.comment_premod) && <NewComment review={!can.comment_create} onSend={(body) => run(() => api(`${url}/${p.id}/comments`, { method: 'POST', body: { body } }), can.comment_create ? '' : 'Your comment was sent and shows once it is approved.')} />}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      {more && <div className="text-center"><Button loading={busy} onClick={() => setTake(take + PAGE)}>Show older posts</Button></div>}
    </div>
  );
}

function NewComment({ review, onSend }: { review: boolean; onSend: (body: string) => Promise<boolean | undefined> }) {
  const [text, setText] = useState('');
  return (
    <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (text.trim() && (await onSend(text))) setText(''); }}>
      <input aria-label="Add a comment" placeholder={review ? 'Add a comment (approved before it shows)' : 'Add a comment'} maxLength={5000} className={cn(fieldBase, 'min-w-0 flex-1')} value={text} onChange={(e) => setText(e.target.value)} />
      <Button type="submit" disabled={!text.trim()}>Send</Button>
    </form>
  );
}

function Entry({ x, what, people, me, now, max, mayEdit, onSave, onDecide, onDelete }: {
  x: Comment; what: 'post' | 'comment'; people: Person[]; me: string; now: number; max: number; mayEdit: boolean;
  onSave: (body: string) => Promise<boolean | undefined>; onDecide?: (s: 'published' | 'hidden') => void; onDelete?: () => void;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const person = personById(people, x.author_id);
  const name = person?.name ?? 'Someone';
  const menu: RowAction[] = [
    ...(mayEdit ? [{ label: 'Edit', onSelect: () => setEdit(x.body) }] : []),
    ...(onDecide && x.status === 'published' ? [{ label: 'Hide', onSelect: () => onDecide('hidden') }] : []),
    ...(onDecide && x.status === 'hidden' ? [{ label: 'Show again', onSelect: () => onDecide('published') }] : []),
    ...(onDelete ? [{ label: 'Delete', danger: true, onSelect: onDelete }] : []),
  ];
  return (
    <div className="flex gap-3">
      <PersonAvatar person={person} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm"><span className="font-semibold">{x.author_id === me ? 'You' : name}</span><span className="text-ink-500" title={formatDateTime(x.created_at)}> · {timeAgo(x.created_at, now)}{x.edited_at ? ' · edited' : ''}</span>{x.status !== 'published' && <span className={cn('ml-2 rounded-full px-2 py-0.5 text-xs font-semibold', x.status === 'pending' ? 'bg-warning-subtle text-warning-strong' : 'bg-surface-muted text-ink-700')}>{MARK[x.status]}</span>}</p>
          {menu.length > 0 && <RowMenu name={`this ${what}`} actions={menu} />}
        </div>
        {edit !== null ? (
          <form className="mt-1 flex flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); if (await onSave(edit)) setEdit(null); }}>
            <textarea autoFocus aria-label={`Edit ${what}`} maxLength={max} className={cn(areaClass, 'min-h-16')} value={edit} onChange={(e) => setEdit(e.target.value)} />
            <div className="flex gap-2"><Button size="sm" type="submit" variant="primary" disabled={!edit.trim()}>Save</Button><Button size="sm" onClick={() => setEdit(null)}>Cancel</Button></div>
          </form>
        ) : <p className="whitespace-pre-wrap break-words text-base text-ink-700">{x.body}</p>}
        {onDecide && x.status === 'pending' && edit === null && <div className="mt-2 flex gap-2"><Button size="sm" variant="primary" onClick={() => onDecide('published')}>Approve</Button><Button size="sm" onClick={() => onDecide('hidden')}>Hide</Button></div>}
      </div>
    </div>
  );
}
