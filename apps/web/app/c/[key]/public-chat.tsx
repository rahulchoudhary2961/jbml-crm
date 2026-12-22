'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/components/ui/cn';

interface Info {
  company: string;
  title: string;
  greeting: string;
  accent: 'blue' | 'green' | 'purple' | 'orange' | 'ink';
  ask_contact: boolean;
  online: boolean;
}
interface Msg {
  id: string;
  direction: 'in' | 'out';
  body: string;
  created_at: string;
  agent: string | null;
}
type Phase = 'loading' | 'missing' | 'offline' | 'ready' | 'error';

const ACCENT: Record<Info['accent'], string> = { blue: 'bg-primary', green: 'bg-success', purple: 'bg-ai', orange: 'bg-warning', ink: 'bg-ink' };
const POLL_MS = 3000;
const input = 'w-full rounded-md border border-line bg-surface px-3 py-2 text-base focus-visible:outline-none focus-visible:ring';

/** Calls the public chat API on this site (same origin as the page). The visitor's token travels in a header. */
async function call<T>(path: string, token: string | null, body?: unknown): Promise<T> {
  const res = await fetch(`/api/public/chat/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Chat-Token': token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((Array.isArray(data.message) ? data.message.join(', ') : data.message) || 'Something went wrong. Please try again.'), { status: res.status });
  return data as T;
}
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode: the chat lasts this page */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* nothing kept */ } },
};
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/**
 * The website chat as a visitor sees it (CRM-14): inside the embed's frame, or opened on its own. The visitor's thread is kept by a
 * token in this browser; replies from the team arrive every few seconds.
 */
export function PublicChat({ chatKey }: { chatKey: string }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [token, setToken] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [who, setWho] = useState({ name: '', phone: '', email: '' });
  const [honey, setHoney] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const storeKey = `crm-chat:${chatKey}`;
  // Inside the embed's frame or on its own: known only in the browser, so it is read after the first render (no hydration mismatch).
  const [embedded, setEmbedded] = useState(false);

  useEffect(() => {
    // Loading the chat's look and any thread this browser already has is what this effect is for.
    setEmbedded(window.parent !== window);
    call<Info>(encodeURIComponent(chatKey), null)
      .then((i) => {
        setInfo(i);
        setPhase(i.online ? 'ready' : 'offline');
        setToken(store.get(storeKey));
      })
      .catch((e: { status?: number }) => setPhase(e.status === 404 ? 'missing' : 'error'));
  }, [chatKey, storeKey]);

  const poll = useCallback(async () => {
    if (!token) return;
    try {
      const last = messages.at(-1)?.id;
      const r = await call<{ messages: Msg[] }>(`${encodeURIComponent(chatKey)}/messages${last ? `?after=${last}` : ''}`, token);
      if (r.messages.length) setMessages((m) => [...m, ...r.messages.filter((x) => !m.some((y) => y.id === x.id))]);
    } catch (e) {
      // A thread that is gone (the chat was removed): start again.
      if ((e as { status?: number }).status === 404) {
        store.del(storeKey);
        setToken(null);
        setMessages([]);
      }
    }
  }, [token, messages, chatKey, storeKey]);
  useEffect(() => {
    if (!token) return;
    // Asking for new replies every few seconds while the chat is open is what this effect is for.
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => clearInterval(t);
  }, [token, poll]);
  useEffect(() => bottom.current?.scrollIntoView({ block: 'nearest' }), [messages.length]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      if (!token) {
        const r = await call<{ token: string; messages: Msg[] }>(`${encodeURIComponent(chatKey)}/start`, null, { text, name: who.name || undefined, phone: who.phone || undefined, email: who.email || undefined, website: honey || undefined });
        store.set(storeKey, r.token);
        setToken(r.token);
        setMessages(r.messages);
      } else {
        const r = await call<{ messages: Msg[] }>(`${encodeURIComponent(chatKey)}/messages`, token, { text });
        setMessages(r.messages);
      }
      setText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send');
    } finally {
      setBusy(false);
    }
  };

  const accent = ACCENT[info?.accent ?? 'blue'];
  return (
    <div className={cn('flex h-dvh flex-col bg-surface text-ink', !embedded && 'mx-auto max-w-md border-x border-line')}>
      <header className={cn('flex items-center justify-between gap-2 px-4 py-3 text-white', accent)}>
        <div className="min-w-0">
          <p className="truncate text-md font-semibold">{info?.title ?? 'Chat'}</p>
          <p className="truncate text-sm opacity-90">{info?.company ?? ''}</p>
        </div>
        {embedded && (
          <button type="button" aria-label="Close the chat" className="rounded-md px-2 py-1 text-lg hover:bg-scrim" onClick={() => window.parent.postMessage({ type: 'crm-chat-close', key: chatKey }, '*')}>
            ×
          </button>
        )}
      </header>
      {phase === 'loading' ? (
        <p role="status" className="p-6 text-center text-base text-ink-500">Loading…</p>
      ) : phase === 'missing' ? (
        <p role="status" className="p-6 text-center text-base text-ink-500">This chat is not available.</p>
      ) : phase === 'error' ? (
        <p role="alert" className="p-6 text-center text-base text-danger-text">We could not load the chat. Please refresh the page.</p>
      ) : phase === 'offline' ? (
        <p role="status" className="p-6 text-center text-base text-ink-500">Chat is switched off right now. Please try again later.</p>
      ) : (
        <>
          <ol className="flex flex-1 flex-col gap-2 overflow-y-auto bg-surface-subtle p-3" aria-label="Messages" aria-live="polite">
            <li className="max-w-[85%] self-start rounded-lg border border-line bg-surface px-3 py-2 text-base">{info?.greeting}</li>
            {messages.map((m) => (
              <li key={m.id} className={cn('flex max-w-[85%] flex-col rounded-lg px-3 py-2 text-base', m.direction === 'in' ? cn('self-end text-white', accent) : 'self-start border border-line bg-surface')}>
                <span className="whitespace-pre-wrap break-words">{m.body}</span>
                <span className={cn('text-xs', m.direction === 'in' ? 'opacity-80' : 'text-ink-500')}>{m.agent ? `${m.agent} · ` : ''}{time(m.created_at)}</span>
              </li>
            ))}
            <div ref={bottom} />
          </ol>
          <form onSubmit={send} className="flex flex-col gap-2 border-t border-line p-3">
            {!token && info?.ask_contact && (
              <div className="grid grid-cols-1 gap-2">
                <input className={input} aria-label="Your name" placeholder="Your name" value={who.name} maxLength={200} onChange={(e) => setWho({ ...who, name: e.target.value })} />
                <input className={input} aria-label="Mobile number" placeholder="Mobile number (+91)" inputMode="tel" value={who.phone} maxLength={30} onChange={(e) => setWho({ ...who, phone: e.target.value })} />
                <input className={input} aria-label="Email" placeholder="Email" type="email" value={who.email} maxLength={200} onChange={(e) => setWho({ ...who, email: e.target.value })} />
              </div>
            )}
            <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" value={honey} onChange={(e) => setHoney(e.target.value)} />
            {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
            <div className="flex gap-2">
              <textarea
                aria-label="Your message"
                className={cn(input, 'min-h-11 flex-1 resize-none')}
                rows={2}
                maxLength={4000}
                placeholder="Type a message…"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) void send(e);
                }}
              />
              <button type="submit" disabled={busy || !text.trim()} className={cn('self-end rounded-md px-4 py-2 text-base font-medium text-white disabled:opacity-50', accent)}>
                Send
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
