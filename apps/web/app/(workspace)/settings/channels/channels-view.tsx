'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, StatusChip, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, ApiError } from '@/lib/api';
import { useAccess } from '@/lib/access';
import { CHANNEL_LABEL, type ChannelKind, type ChannelSetting } from '@/lib/channels';
import { formatDateTime } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Widget {
  id: string;
  key: string;
  name: string;
  title: string;
  greeting: string;
  accent: 'blue' | 'green' | 'purple' | 'orange' | 'ink';
  ask_contact: boolean;
  is_active: boolean;
  conversations: number;
}
interface Sent {
  id: string;
  channel: ChannelKind;
  to_address: string;
  body: string | null;
  created_at: string;
}

const ACCENTS: { id: Widget['accent']; label: string; swatch: string }[] = [
  { id: 'blue', label: 'Blue', swatch: 'bg-primary' },
  { id: 'green', label: 'Green', swatch: 'bg-success' },
  { id: 'purple', label: 'Purple', swatch: 'bg-ai' },
  { id: 'orange', label: 'Orange', swatch: 'bg-warning' },
  { id: 'ink', label: 'Black', swatch: 'bg-ink' },
];
const ABOUT: Record<ChannelKind, string> = {
  whatsapp: 'Messages to your WhatsApp Business number.',
  email: 'Emails to your sales address, as threads.',
  sms: 'Text messages to your number.',
  telephony: 'Calls in and out: the call log, click to call and missed calls.',
  website_chat: 'Our own chat on your website. It needs no provider.',
  instagram: 'Direct messages to your Instagram account.',
  facebook: 'Messages to your Facebook page.',
};

/**
 * Settings → Channels (phase 9). Each channel is switched on with a provider. No real provider is connected yet, so the choice is
 * "Test (no real sending)", which records what would be sent, or "Not set up". The website chat is ours and works for real.
 */
export function ChannelsView() {
  const access = useAccess();
  const canChange = !access || access.rights.crm_settings === true;
  const [data, setData] = useState<{ channels: ChannelSetting[]; simulate: boolean } | null>(null);
  const [widgets, setWidgets] = useState<{ widgets: Widget[]; max: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<Widget | 'new' | null>(null);
  const [outbox, setOutbox] = useState<ChannelKind | null>(null);

  const load = useCallback(async () => {
    try {
      const [c, w] = await Promise.all([api<{ channels: ChannelSetting[]; simulate: boolean }>('/channels'), api<{ widgets: Widget[]; max: number }>('/channels/widgets')]);
      setData(c);
      setWidgets(w);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    // Loading the settings when the page opens is what this effect is for.
    void load();
  }, [load]);

  const save = async (kind: ChannelKind, body: { enabled?: boolean; provider?: string | null }) => {
    setNotice(null);
    try {
      setData(await api(`/channels/${kind}`, { method: 'PUT', body }));
      setNotice({ ok: true, text: `${CHANNEL_LABEL[kind]} saved.` });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not save' });
    }
  };
  const removeWidget = async (w: Widget) => {
    if (!(await confirmAction(`Remove the chat “${w.name}”? Its embed code stops working. Its conversations stay in the inbox.`))) return;
    try {
      setWidgets(await api(`/channels/widgets/${w.id}`, { method: 'DELETE' }));
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not remove' });
    }
  };
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">← Settings</Link>
        <h1 className="text-3xl font-semibold">Channels</h1>
        <p className="max-w-2xl text-base text-ink-500">
          Where customers reach you. Their messages and calls go to the Contact center and to their lead or deal. No messaging or phone company is connected yet: “Test (no real sending)” records what would be sent and sends nothing.
        </p>
      </div>
      {!canChange && <p className="rounded-lg border border-line bg-surface-subtle p-3 text-sm text-ink-700">You can see the channels. Only people with the “CRM settings” right can change them.</p>}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-sm text-ink-700' : 'text-sm text-danger-text'}>{notice.text}</p>}

      {error ? (
        <ErrorState error={error} onRetry={() => void load()} what="channels" />
      ) : !data || !widgets ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2" aria-busy="true">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32 w-full" />)}
        </div>
      ) : (
        <>
          {data.channels.every((c) => !c.enabled) && (
            <StateBox title="No channel is on yet">Switch one on below. The website chat works straight away; the others use the test provider until a company is chosen.</StateBox>
          )}
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {data.channels.map((c) => (
              <li key={c.kind} className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-md font-semibold">{c.label}</p>
                    <p className="text-sm text-ink-500">{ABOUT[c.kind]}</p>
                  </div>
                  <StatusChip tone={c.enabled ? 'success' : 'neutral'}>{c.enabled ? 'On' : 'Off'}</StatusChip>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  {c.kind !== 'website_chat' && <Labeled label="Provider">
                    <select className={cn(fieldClass, 'w-56')} value={c.provider ?? ''} disabled={!canChange} onChange={(e) => void save(c.kind, { provider: e.target.value || null, enabled: e.target.value ? c.enabled : false })}>
                      <option value="">Not set up</option>
                      {c.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                  </Labeled>}
                  {canChange && (
                    <Button variant={c.enabled ? 'secondary' : 'primary'} disabled={!c.enabled && !c.provider && c.kind !== 'website_chat'} onClick={() => void save(c.kind, { enabled: !c.enabled })}>
                      {c.enabled ? 'Switch off' : 'Switch on'}
                    </Button>
                  )}
                </div>
                {c.kind !== 'website_chat' && <p className="text-xs text-ink-500">Real providers come when your company chooses one. No passwords or keys are stored until then.</p>}
                {c.provider === 'test' && canChange && (
                  <button type="button" className="self-start text-sm text-primary hover:underline" onClick={() => setOutbox(c.kind)}>
                    What the test provider recorded ({c.sent_by_test})
                  </button>
                )}
              </li>
            ))}
          </ul>

          <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby="chat-h">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 id="chat-h" className="text-lg font-semibold">Website chat</h2>
                <p className="text-sm text-ink-500">Put the code on your website. Visitors chat with you; each chat becomes a lead (or a deal without leads) and shows in the Contact center.</p>
              </div>
              {canChange && <Button variant="primary" disabled={widgets.widgets.length >= widgets.max} onClick={() => setEditing('new')}>New chat</Button>}
            </div>
            {widgets.widgets.length >= widgets.max && <p className="text-sm text-ink-500">You have {widgets.max} chats, the most a company can have.</p>}
            {widgets.widgets.length === 0 ? (
              <StateBox title="No website chat yet" action={canChange ? <Button onClick={() => setEditing('new')}>Make one</Button> : undefined}>
                Make a chat, copy its code into your website, and visitors can talk to you from any page.
              </StateBox>
            ) : (
              <ul className="flex flex-col gap-3">
                {widgets.widgets.map((w) => {
                  const code = `<script src="${origin}/chat-embed.js" data-chat="${w.key}" async></script>`;
                  return (
                    <li key={w.id} className="flex flex-col gap-2 rounded-md border border-line p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="flex items-center gap-2 font-medium">
                          <span className={cn('inline-block h-3 w-3 rounded-full', ACCENTS.find((a) => a.id === w.accent)?.swatch)} aria-hidden />
                          {w.name}
                          {!w.is_active && <StatusChip tone="neutral">Paused</StatusChip>}
                        </p>
                        <span className="flex flex-wrap gap-2">
                          <a href={`/c/${w.key}`} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center rounded-md border border-line px-3 text-sm hover:bg-surface-subtle">Try it</a>
                          {canChange && <Button size="sm" onClick={() => setEditing(w)}>Edit</Button>}
                          {canChange && <Button size="sm" variant="danger" onClick={() => void removeWidget(w)}>Remove</Button>}
                        </span>
                      </div>
                      <p className="text-sm text-ink-500">“{w.greeting}” · {w.conversations} conversation{w.conversations === 1 ? '' : 's'}</p>
                      <label className="flex flex-col gap-1 text-sm font-medium">
                        Code for your website
                        <textarea readOnly className="min-h-16 rounded-md border border-line bg-surface-subtle px-3 py-2 font-mono text-sm font-normal" value={code} onFocus={(e) => e.currentTarget.select()} />
                      </label>
                      <Button size="sm" className="self-start" onClick={() => void navigator.clipboard.writeText(code).then(() => setNotice({ ok: true, text: 'Code copied.' }))}>Copy code</Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
      {editing && <WidgetDialog widget={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={(w) => { setEditing(null); setWidgets(w); void load(); }} />}
      {outbox && <OutboxDialog kind={outbox} onClose={() => setOutbox(null)} />}
    </div>
  );
}

function WidgetDialog({ widget, onClose, onSaved }: { widget: Widget | null; onClose: () => void; onSaved: (w: { widgets: Widget[]; max: number }) => void }) {
  const [f, setF] = useState({ name: widget?.name ?? 'Website', title: widget?.title ?? 'Chat with us', greeting: widget?.greeting ?? 'Hello! How can we help?', accent: widget?.accent ?? 'blue', ask_contact: widget?.ask_contact ?? true, is_active: widget?.is_active ?? true });
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void once(async () => {
      setError('');
      try {
        onSaved(await api(widget ? `/channels/widgets/${widget.id}` : '/channels/widgets', { method: widget ? 'PUT' : 'POST', body: f }));
      } catch (err) {
        setError(err instanceof ApiError && err.status === 402 ? 'You have the most chats a company can have.' : err instanceof Error ? err.message : 'Could not save');
      }
    });
  };
  return (
    <Modal title={widget ? 'Edit chat' : 'New chat'} onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-3">
        <Labeled label="Name (only you see it)"><input className={fieldClass} value={f.name} maxLength={100} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Labeled>
        <Labeled label="Title visitors see"><input className={fieldClass} value={f.title} maxLength={60} onChange={(e) => setF({ ...f, title: e.target.value })} required /></Labeled>
        <Labeled label="Greeting"><textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.greeting} maxLength={300} onChange={(e) => setF({ ...f, greeting: e.target.value })} required /></Labeled>
        <fieldset className="flex flex-wrap gap-3">
          <legend className="mb-1 text-sm font-medium">Colour</legend>
          {ACCENTS.map((a) => (
            <label key={a.id} className="flex items-center gap-1 text-sm">
              <input type="radio" name="accent" checked={f.accent === a.id} onChange={() => setF({ ...f, accent: a.id })} />
              <span className={cn('inline-block h-3 w-3 rounded-full', a.swatch)} aria-hidden /> {a.label}
            </label>
          ))}
        </fieldset>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.ask_contact} onChange={(e) => setF({ ...f, ask_contact: e.target.checked })} /> Ask for a mobile number or email before the first message</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} /> Show the chat on the website</label>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function OutboxDialog({ kind, onClose }: { kind: ChannelKind; onClose: () => void }) {
  const [rows, setRows] = useState<Sent[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<{ messages: Sent[] }>(`/channels/outbox?channel=${kind}`).then((r) => setRows(r.messages)).catch(setError);
  }, [kind]);
  return (
    <Modal title={`${CHANNEL_LABEL[kind]}: recorded, not sent`} onClose={onClose} wide>
      <p className="text-sm text-ink-500">The test provider keeps what it would have sent. Nothing here reached a customer.</p>
      {error ? <ErrorState error={error} onRetry={onClose} what="messages" /> : rows === null ? <Skeleton className="h-24 w-full" /> : rows.length === 0 ? (
        <p className="text-sm text-ink-500">Nothing yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-md border border-line">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-col gap-1 p-2 text-sm">
              <span className="text-ink-500">To {r.to_address} · {formatDateTime(r.created_at)}</span>
              <span className="whitespace-pre-wrap">{r.body ?? (kind === 'telephony' ? 'A call placed' : '')}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
