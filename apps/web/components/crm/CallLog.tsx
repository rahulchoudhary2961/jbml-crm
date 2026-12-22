'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { CHANNEL_LABEL, mmss, type Call, type MessageChannel } from '@/lib/channels';
import { formatDateTime, personById, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '@/app/(workspace)/tasks/task-ui';

interface ConvRow {
  id: string;
  channel: MessageChannel;
  customer_name: string | null;
  status: 'open' | 'closed';
  unread: number;
  last_message_at: string;
  last_preview: string | null;
}

const STATUS: Record<Call['status'], string> = { answered: 'Answered', missed: 'Missed', dialled: 'Dialled', no_answer: 'Not answered' };

/**
 * Calls and conversations on a lead or deal (CRM-15, CRM-13): the call log with durations and recordings, a Call button (click to call
 * through the telephony provider), and the record's conversations in the Contact center.
 */
export function CallLog({ type, id, people, canCall, onChanged }: { type: 'lead' | 'deal'; id: string; people: Person[]; canCall: boolean; onChanged?: () => void }) {
  const [calls, setCalls] = useState<{ calls: Call[]; can_call: boolean } | null>(null);
  const [convs, setConvs] = useState<ConvRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [calling, once] = useOnce();

  const load = useCallback(async () => {
    try {
      const [c, v] = await Promise.all([
        api<{ calls: Call[]; can_call: boolean }>(`/calls?type=${type}&id=${id}&take=20`),
        api<{ conversations: ConvRow[] }>(`/inbox/record/${type}/${id}`),
      ]);
      setCalls(c);
      setConvs(v.conversations);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [type, id]);
  useEffect(() => {
    // Loading the record's calls and conversations is what this effect is for.
    void load();
  }, [load]);

  const call = () =>
    void once(async () => {
      setNotice(null);
      try {
        const r = await api<{ call: Call }>('/calls', { method: 'POST', body: { type, id } });
        setNotice({ ok: true, text: `Calling ${r.call.to_number}. Your phone rings first.` });
        await load();
        onChanged?.();
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not call' });
      }
    });

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby={`calls-${id}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={`calls-${id}`} className="text-md font-semibold">Calls and messages</h2>
        {canCall && calls?.can_call && (
          <Button size="sm" variant="primary" loading={calling} onClick={call}>
            Call
          </Button>
        )}
      </div>
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-sm text-ink-700' : 'text-sm text-danger-text'}>{notice.text}</p>}
      {error ? (
        <ErrorState error={error} onRetry={() => void load()} what="calls" />
      ) : !calls || !convs ? (
        <Skeleton className="h-16 w-full" />
      ) : calls.calls.length === 0 && convs.length === 0 ? (
        <p className="text-sm text-ink-500">
          No calls or messages yet.{!calls.can_call && ' Phone calls are not set up, so there is no Call button.'}
        </p>
      ) : (
        <>
          {convs.length > 0 && (
            <ul className="flex flex-col gap-1" aria-label="Conversations">
              {convs.map((c) => (
                <li key={c.id} className="text-sm">
                  <Link href={`/contact-center?open=${c.id}`} className="text-primary hover:underline">
                    {CHANNEL_LABEL[c.channel]}
                    {c.unread ? ` · ${c.unread} new` : ''}
                  </Link>
                  <span className="text-ink-500"> · {c.status === 'open' ? 'open' : 'closed'} · {formatDateTime(c.last_message_at)}</span>
                  {c.last_preview && <p className="truncate text-ink-700">{c.last_preview}</p>}
                </li>
              ))}
            </ul>
          )}
          {calls.calls.length > 0 && (
            <ul className="flex flex-col divide-y divide-line" aria-label="Calls">
              {calls.calls.map((c) => (
                <li key={c.id} className="flex flex-col gap-1 py-2 text-sm">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className={c.status === 'missed' ? 'font-medium text-danger-text' : 'font-medium'}>
                      {c.direction === 'inbound' ? '↙ ' : '↗ '}
                      {STATUS[c.status]} · {c.direction === 'inbound' ? c.from_number : c.to_number}
                    </span>
                    <span className="text-ink-500">{formatDateTime(c.started_at)}</span>
                  </span>
                  <span className="text-ink-500">
                    {c.duration_seconds ? `${mmss(c.duration_seconds)} · ` : ''}
                    {personById(people, c.user_id)?.name ?? (c.direction === 'inbound' && c.status === 'missed' ? 'Nobody answered' : '')}
                    {c.recording_url && (
                      <>
                        {' · '}
                        <a href={c.recording_url} target="_blank" rel="noreferrer" className="text-primary hover:underline">Recording</a>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
