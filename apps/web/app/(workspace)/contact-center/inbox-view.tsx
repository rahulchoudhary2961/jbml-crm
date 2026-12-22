'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, StatusChip, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { useAccess } from '@/lib/access';
import { CHANNEL_LABEL, MESSAGE_CHANNELS, customerName, seconds, waited, type ChannelSetting, type ConversationView, type InboxPage, type MessageChannel } from '@/lib/channels';
import { activePeople, formatDateTime, personById, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../tasks/task-ui';

const POLL_MS = 5000;
type Who = 'all' | 'mine' | 'unassigned';
const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

/**
 * The contact center inbox (CRM-13, CRM-14): every conversation from WhatsApp, email, SMS, the website chat, Instagram and Facebook in
 * one list, each linked to its lead or deal. Open a conversation to read it, reply, take it, give it to a colleague, link it, or close
 * it. The list and the open conversation refresh every few seconds.
 */
export function InboxView() {
  const access = useAccess();
  const router = useRouter();
  const params = useSearchParams();
  const openId = params.get('open');
  const [status, setStatus] = useState<'open' | 'closed'>('open');
  const [who, setWho] = useState<Who>('all');
  const [channel, setChannel] = useState<'' | MessageChannel>('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState<InboxPage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState('');
  const [settings, setSettings] = useState<{ channels: ChannelSetting[]; simulate: boolean } | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ status, who, take: '100' });
      if (channel) qs.set('channel', channel);
      if (q) qs.set('search', q);
      setPage(await api<InboxPage>(`/inbox?${qs}`));
      setError(null);
      setNow(Date.now());
    } catch (err) {
      setError(err);
    }
  }, [status, who, channel, q]);

  useEffect(() => {
    // Loading the list, and asking again every few seconds while the page is open, is what this effect is for.
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    api<{ people: Person[]; me: string }>('/people').then((d) => { setPeople(d.people); setMe(d.me); }).catch(() => {});
    api<{ channels: ChannelSetting[]; simulate: boolean }>('/channels').then(setSettings).catch(() => {});
  }, []);

  const open = (id: string | null) => router.replace(id ? `/contact-center?open=${id}` : '/contact-center', { scroll: false });
  const canSettings = !access || access.rights.crm_settings === true;
  const enabled = settings?.channels.filter((c) => c.enabled && c.provider) ?? [];
  const rows = page?.conversations ?? [];

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Contact center</h1>
          <p className="text-base text-ink-500">Messages from every channel in one place, each with its lead or deal.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {settings?.simulate && canSettings && (
            <Button onClick={() => setSimulating(true)} title="Development only: pretend a customer wrote or called through a test provider">
              Simulate incoming
            </Button>
          )}
          {canSettings && (
            <Link href="/settings/channels" className="inline-flex h-9 items-center rounded-md border border-line px-3 text-sm font-medium hover:bg-surface-subtle">
              Channel settings
            </Link>
          )}
        </div>
      </div>

      {error ? (
        <ErrorState error={error} onRetry={() => void load()} what="conversations" />
      ) : page === null ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3" aria-busy="true">
          <div className="flex flex-col gap-2">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
          </div>
          <Skeleton className="h-96 w-full lg:col-span-2" />
        </div>
      ) : page.counts.all_count === 0 ? (
        <StateBox
          title="No conversations yet"
          action={canSettings ? <Link href="/settings/channels" className="text-primary hover:underline">Set up your channels</Link> : undefined}
        >
          {enabled.length
            ? `When a customer writes on ${enabled.map((c) => c.label).join(', ')}, the conversation appears here with its lead or deal.`
            : 'Switch on WhatsApp, email, the website chat or another channel, and customers’ messages appear here with their lead or deal.'}
        </StateBox>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <section aria-label="Conversations" className={cn('flex min-w-0 flex-col gap-2', openId && 'hidden lg:flex')}>
            <div className="flex gap-1" role="tablist" aria-label="Status">
              {(['open', 'closed'] as const).map((s) => (
                <button key={s} type="button" role="tab" aria-selected={status === s} onClick={() => setStatus(s)} className={cn('rounded-full border px-3 py-1 text-sm', status === s ? 'border-ink bg-ink text-white' : 'border-line')}>
                  {s === 'open' ? `Open · ${page.counts.open}` : 'Closed'}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <select aria-label="Whose" className={cn(field, 'flex-1')} value={who} onChange={(e) => setWho(e.target.value as Who)}>
                <option value="all">Everyone&apos;s</option>
                <option value="mine">Mine · {page.counts.mine}</option>
                <option value="unassigned">Nobody&apos;s · {page.counts.unassigned}</option>
              </select>
              <select aria-label="Channel" className={cn(field, 'flex-1')} value={channel} onChange={(e) => setChannel(e.target.value as MessageChannel | '')}>
                <option value="">All channels</option>
                {MESSAGE_CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
              </select>
            </div>
            <input type="search" aria-label="Search conversations" placeholder="Search a name, number, email or message" className={field} value={search} onChange={(e) => setSearch(e.target.value)} />
            {rows.length === 0 ? (
              <StateBox title="Nothing matches" action={<Button onClick={() => { setSearch(''); setQ(''); setWho('all'); setChannel(''); }}>Clear the filters</Button>}>
                {status === 'open' ? 'No open conversations match. Try the closed ones, or clear the filters.' : 'No closed conversations match.'}
              </StateBox>
            ) : (
              <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
                {rows.map((c) => (
                  <li key={c.id} className="min-w-0">
                    <button type="button" onClick={() => open(c.id)} aria-current={c.id === openId ? 'true' : undefined} className={cn('flex w-full min-w-0 flex-col items-stretch gap-1 p-3 text-left hover:bg-surface-subtle', c.id === openId && 'bg-surface-subtle')}>
                      <span className="flex items-center justify-between gap-2">
                        <span className={cn('truncate text-md', c.unread ? 'font-semibold' : 'font-medium')}>{customerName(c)}</span>
                        {c.unread > 0 && <span className="rounded-full bg-primary px-2 text-xs font-semibold text-white" aria-label={`${c.unread} unread`}>{c.unread}</span>}
                      </span>
                      <span className="truncate text-sm text-ink-700">{c.last_direction === 'out' ? 'You: ' : ''}{c.last_preview}</span>
                      <span className="flex flex-wrap items-center gap-2 text-xs text-ink-500">
                        <span className="rounded-sm bg-surface-muted px-1">{CHANNEL_LABEL[c.channel]}</span>
                        {c.blocked && <span className="rounded-sm bg-warning-subtle px-1">Exceptions list</span>}
                        {c.waiting_since && c.status === 'open' ? <span className="text-danger-text">Waiting {waited(c.waiting_since, now)}</span> : <span>{formatDateTime(c.last_message_at)}</span>}
                        <span>· {personById(people, c.assigned_to)?.name ?? 'Nobody'}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-label="Conversation" className={cn('lg:col-span-2', !openId && 'hidden lg:block')}>
            {openId ? (
              <Conversation key={openId} id={openId} people={people} me={me} onBack={() => open(null)} onChanged={() => void load()} />
            ) : (
              <StateBox title="Choose a conversation">Pick one on the left to read it and reply.</StateBox>
            )}
          </section>
        </div>
      )}
      {simulating && settings && <SimulateDialog channels={settings.channels} onClose={() => setSimulating(false)} onDone={(id) => { setSimulating(false); void load(); if (id) open(id); }} />}
    </div>
  );
}

function Conversation({ id, people, me, onBack, onChanged }: { id: string; people: Person[]; me: string; onBack: () => void; onChanged: () => void }) {
  const [v, setV] = useState<ConversationView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [text, setText] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [linking, setLinking] = useState(false);
  const [sending, once] = useOnce();
  const bottom = useRef<HTMLDivElement>(null);
  const lastCount = useRef(0);

  const load = useCallback(async () => {
    try {
      setV(await api<ConversationView>(`/inbox/${id}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [id]);
  useEffect(() => {
    // Loading the conversation, and new messages every few seconds, is what this effect is for.
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    if (v && v.messages.length !== lastCount.current) {
      lastCount.current = v.messages.length;
      bottom.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [v]);

  const act = async (fn: () => Promise<ConversationView | unknown>, ok: string) => {
    setNotice(null);
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'conversation' in r) setV(r as ConversationView);
      else await load().catch(() => {});
      setNotice({ ok: true, text: ok });
      onChanged();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Something went wrong' });
    }
  };
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    void once(async () => {
      setNotice(null);
      try {
        setV(await api<ConversationView>(`/inbox/${id}/reply`, { method: 'POST', body: { text } }));
        setText('');
        onChanged();
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not send' });
      }
    });
  };

  if (error) return <ErrorState error={error} onRetry={() => void load()} what="conversation" />;
  if (!v) return <Skeleton className="h-96 w-full" />;
  const c = v.conversation;
  const name = (uid: string | null) => personById(people, uid)?.name ?? 'Nobody';
  const recordHref = v.record ? (v.record.type === 'lead' ? `/leads?open=${v.record.id}` : `/deals/${v.record.id}`) : null;

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <button type="button" className="text-sm text-primary hover:underline lg:hidden" onClick={onBack}>← All conversations</button>
          <h2 className="truncate text-lg font-semibold">{customerName(c)}</h2>
          <p className="text-sm text-ink-500">
            {CHANNEL_LABEL[c.channel]}
            {c.customer_phone ? ` · ${c.customer_phone}` : ''}
            {c.customer_email ? ` · ${c.customer_email}` : ''}
            {c.subject ? ` · ${c.subject}` : ''}
          </p>
          <p className="text-sm">
            {v.record ? (
              v.record.name ? <Link href={recordHref!} className="text-primary hover:underline">{v.record.type === 'lead' ? 'Lead' : 'Deal'}: {v.record.name}</Link> : <span className="text-ink-500">Linked to a {v.record.type} you cannot open</span>
            ) : c.blocked ? (
              <span className="text-warning-strong">This sender is on the exceptions list, so no lead was made.</span>
            ) : (
              <span className="text-ink-500">Not linked to a lead or deal</span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip tone={c.status === 'open' ? 'info' : 'neutral'}>{c.status === 'open' ? 'Open' : 'Closed'}</StatusChip>
          {!c.accepted_at && c.status === 'open' && <Button size="sm" variant="primary" onClick={() => void act(() => api(`/inbox/${id}/accept`, { method: 'POST' }), 'You took this conversation.')}>Take it</Button>}
          {c.status === 'open'
            ? <Button size="sm" onClick={() => void act(() => api(`/inbox/${id}/close`, { method: 'POST' }), 'Closed. A new message opens it again.')}>Close</Button>
            : <Button size="sm" onClick={() => void act(() => api(`/inbox/${id}/reopen`, { method: 'POST' }), 'Opened again.')}>Reopen</Button>}
          <Button size="sm" onClick={() => setLinking(true)}>{v.record ? 'Change link' : 'Link to a record'}</Button>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <Labeled label="Handled by">
          <select className={cn(field, 'w-48')} value={c.assigned_to ?? ''} onChange={(e) => void act(() => api(`/inbox/${id}/assign`, { method: 'PUT', body: { user_id: e.target.value || null } }), e.target.value ? `Given to ${name(e.target.value)}.` : 'Nobody handles it now.')}>
            <option value="">Nobody</option>
            {activePeople(people).map((p) => <option key={p.id} value={p.id}>{p.id === me ? `${p.name} (you)` : p.name}</option>)}
          </select>
        </Labeled>
        <p className="text-ink-500">
          {c.waiting_since && c.status === 'open' ? <span className="text-danger-text">Waiting {waited(c.waiting_since)}</span> : 'Nobody waiting'}
          {' · '}First reply {c.response_seconds === null ? 'not yet' : `after ${seconds(c.response_seconds)}`}
          {c.accepted_at ? ` · Taken by ${name(c.accepted_by)}` : ''}
        </p>
      </div>
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-sm text-ink-700' : 'text-sm text-danger-text'}>{notice.text}</p>}
      <ol className="flex max-h-[55vh] flex-col gap-2 overflow-y-auto rounded-md bg-surface-subtle p-3" aria-label="Messages">
        {v.messages.map((m) => (
          <li key={m.id} className={cn('flex max-w-[85%] flex-col gap-1 rounded-lg px-3 py-2 text-base', m.direction === 'out' ? 'self-end bg-ink text-white' : 'self-start border border-line bg-surface')}>
            <span className="whitespace-pre-wrap break-words">{m.body}</span>
            <span className={cn('text-xs', m.direction === 'out' ? 'text-surface-active' : 'text-ink-500')}>
              {m.direction === 'out' ? `${name(m.author_id)} · ` : ''}
              {formatDateTime(m.created_at)}
              {m.status === 'failed' ? ' · not sent' : ''}
            </span>
          </li>
        ))}
        <div ref={bottom} />
      </ol>
      {v.can_reply ? (
        <form onSubmit={send} className="flex flex-col gap-2">
          <textarea
            aria-label="Reply"
            className="min-h-20 rounded-md border border-line bg-surface px-3 py-2 text-base"
            value={text}
            maxLength={4000}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(e);
            }}
            placeholder={`Reply on ${CHANNEL_LABEL[c.channel]}…`}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-ink-500">Ctrl + Enter sends</span>
            <Button type="submit" variant="primary" loading={sending} disabled={!text.trim()}>Send</Button>
          </div>
        </form>
      ) : (
        <p className="rounded-md border border-line bg-surface-subtle p-3 text-sm text-ink-700">
          {c.blocked ? 'Replies are off for senders on the exceptions list.' : `${CHANNEL_LABEL[c.channel]} is not set up, so replies cannot be sent. An admin can switch it on in Settings → Channels.`}
        </p>
      )}
      {linking && <LinkDialog id={id} onClose={() => setLinking(false)} onDone={(r) => { setLinking(false); setV(r); setNotice({ ok: true, text: 'Linked.' }); onChanged(); }} />}
    </div>
  );
}

function LinkDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (v: ConversationView) => void }) {
  const [type, setType] = useState<'lead' | 'deal'>('lead');
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ search, take: '10' });
        const r = type === 'lead' ? await api<{ leads: { id: string; name: string }[] }>(`/leads?${qs}`) : await api<{ deals: { id: string; name: string }[] }>(`/deals?${qs}`);
        setFound('leads' in r ? r.leads : r.deals);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not search');
      }
    }, 300);
    return () => clearTimeout(t);
  }, [type, search]);
  const pick = async (rid: string) => {
    try {
      onDone(await api<ConversationView>(`/inbox/${id}/link`, { method: 'PUT', body: { type, id: rid } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not link');
    }
  };
  return (
    <Modal title="Link to a lead or deal" onClose={onClose}>
      <div className="flex gap-2">
        <select aria-label="Kind of record" className={field} value={type} onChange={(e) => setType(e.target.value as 'lead' | 'deal')}>
          <option value="lead">Lead</option>
          <option value="deal">Deal</option>
        </select>
        <input type="search" aria-label="Search" className={cn(field, 'flex-1')} placeholder="Search by name" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
      </div>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {found === null ? <Skeleton className="h-24 w-full" /> : found.length === 0 ? <p className="text-sm text-ink-500">Nothing matches.</p> : (
        <ul className="divide-y divide-line rounded-md border border-line">
          {found.map((r) => (
            <li key={r.id}><button type="button" className="w-full p-2 text-left text-sm hover:bg-surface-subtle" onClick={() => void pick(r.id)}>{r.name}</button></li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/** Development only: pretend a customer wrote or called, through a channel that uses the test provider. */
function SimulateDialog({ channels, onClose, onDone }: { channels: ChannelSetting[]; onClose: () => void; onDone: (conversationId: string | null) => void }) {
  const usable = channels.filter((c) => c.enabled && c.provider === 'test');
  const [f, setF] = useState({ channel: usable[0]?.kind ?? '', name: 'Priya Sharma', phone: '98765 43210', email: 'priya@example.in', subject: '', text: 'Hello, do you deliver to Pune?', status: 'missed', duration: '0' });
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const call = f.channel === 'telephony';
  const go = (e: React.FormEvent) => {
    e.preventDefault();
    void once(async () => {
      setError('');
      try {
        const body = call ? { channel: 'telephony', from: f.phone, status: f.status, duration: Number(f.duration) || 0 } : { channel: f.channel, name: f.name, phone: f.phone, email: f.email, subject: f.subject, text: f.text };
        const r = await api<{ conversationId?: string }>('/channels/simulate', { method: 'POST', body });
        onDone(r.conversationId ?? null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not simulate');
      }
    });
  };
  return (
    <Modal title="Simulate incoming" onClose={onClose}>
      <p className="text-sm text-ink-500">Development only. A message or call arrives through a channel&apos;s test provider, exactly as a real provider would deliver it.</p>
      {usable.length === 0 ? (
        <StateBox title="No channel uses the test provider">Switch a channel on with “Test (no real sending)” in Settings → Channels first.</StateBox>
      ) : (
        <form onSubmit={go} className="flex flex-col gap-3">
          <Labeled label="Channel">
            <select className={fieldClass} value={f.channel} onChange={set('channel')}>
              {usable.map((c) => <option key={c.kind} value={c.kind}>{c.label}</option>)}
            </select>
          </Labeled>
          {!call && <Labeled label="Name"><input className={fieldClass} value={f.name} onChange={set('name')} /></Labeled>}
          {(call || f.channel !== 'email') && <Labeled label="Phone"><input className={fieldClass} value={f.phone} onChange={set('phone')} /></Labeled>}
          {!call && (f.channel === 'email' || f.channel === 'website_chat') && <Labeled label="Email"><input className={fieldClass} value={f.email} onChange={set('email')} /></Labeled>}
          {f.channel === 'email' && <Labeled label="Subject"><input className={fieldClass} value={f.subject} onChange={set('subject')} /></Labeled>}
          {call ? (
            <div className="grid grid-cols-2 gap-3">
              <Labeled label="Call">
                <select className={fieldClass} value={f.status} onChange={set('status')}>
                  <option value="missed">Missed</option>
                  <option value="answered">Answered</option>
                </select>
              </Labeled>
              <Labeled label="Seconds"><input type="number" min={0} className={fieldClass} value={f.duration} onChange={set('duration')} /></Labeled>
            </div>
          ) : (
            <Labeled label="Message"><textarea className="min-h-20 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.text} onChange={set('text')} /></Labeled>
          )}
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy}>Send it in</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
