'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Skeleton } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { rupees } from '@/lib/deals';
import { formatDateTime } from '@/lib/tasks';
import { ErrorState } from '@/app/(workspace)/tasks/task-ui';

export type TimelineParent = 'contact' | 'company' | 'invoice' | 'item';
interface Line {
  id: string;
  kind: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  body: string | null;
  user_id: string | null;
  user_name: string | null;
  old_owner: string | null;
  new_owner: string | null;
  created_at: string;
}
const LOG_TYPES: [string, string][] = [['note', 'Note'], ['call', 'Call'], ['meeting', 'Meeting'], ['email', 'Email'], ['whatsapp', 'WhatsApp']];
const LOGGED_LABEL: Record<string, string> = { note: 'Note', call: 'Call', meeting: 'Meeting', email: 'Email', whatsapp: 'WhatsApp message' };
const STATUS_WORDS: Record<string, string> = { draft: 'Draft', sent: 'Sent', viewed: 'Viewed', accepted: 'Accepted', rejected: 'Rejected', paid: 'Paid', partial: 'Partly paid', unpaid: 'Not paid', cancelled: 'Cancelled', overdue: 'Overdue' };
const word = (v: string | null) => (v ? (STATUS_WORDS[v] ?? v) : 'blank');

/** One line in words: what happened, without the person (shown beside it). */
export function describeLine(l: Line): string {
  switch (l.kind) {
    case 'created':
      return l.new_value ? `Created (source: ${l.new_value})` : 'Created';
    case 'deleted':
      return 'Moved to the recycle bin';
    case 'restored':
      return 'Restored from the recycle bin';
    case 'owner_change':
      return `Owner changed from ${l.old_owner ?? 'nobody'} to ${l.new_owner ?? 'nobody'}`;
    case 'field':
      return `${l.field}: ${l.old_value || 'blank'} → ${l.new_value || 'blank'}`;
    case 'status_change':
      return `${l.field}: ${word(l.old_value)} → ${word(l.new_value)}`;
    case 'payment':
      return `Payment of ${rupees(Number(l.new_value))} received${l.body ? ` by ${l.body.replace('_', ' ')}` : ''}`;
    case 'activity':
      return l.body ?? 'Activity';
    default:
      return LOGGED_LABEL[l.kind] ?? l.kind;
  }
}

/**
 * The timeline of a contact, company, quote or invoice (CRM-34): changes with who made them, notes, and logged calls, meetings and
 * messages, newest first, fifty at a time. Open the screen states by reading the code: loading shows placeholders, a failure or a
 * missing right shows the shared error box with a retry, a record with only its creation line says so.
 */
export function RecordTimeline({ type, id, canEdit, refreshKey = '' }: { type: TimelineParent; id: string; canEdit: boolean; refreshKey?: string }) {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [more, setMore] = useState(false);
  const [logType, setLogType] = useState('note');
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const saving = useRef(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ lines: Line[]; next: string | null }>(`/history/${type}/${id}`);
      setLines(r.lines);
      setNext(r.next);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [type, id]);
  useEffect(() => {
    setLines(null);
    void load();
  }, [load, refreshKey]);

  const showMore = async () => {
    if (!next) return;
    setMore(true);
    try {
      const r = await api<{ lines: Line[]; next: string | null }>(`/history/${type}/${id}?cursor=${encodeURIComponent(next)}`);
      setLines((cur) => [...(cur ?? []), ...r.lines]);
      setNext(r.next);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not load more');
    } finally {
      setMore(false);
    }
  };

  return (
    <section aria-label="Timeline" className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="text-sm font-semibold">Timeline</h3>
      {canEdit && (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            // One save at a time: a double click must not log the note twice.
            if (!text.trim() || saving.current) return;
            saving.current = true;
            try {
              await api(`/history/${type}/${id}`, { method: 'POST', body: { type: logType, body: text } });
              setText('');
              setNotice('');
              await load();
            } catch (err) {
              setNotice(err instanceof Error ? err.message : 'Could not save');
            } finally {
              saving.current = false;
            }
          }}
        >
          <div className="flex flex-wrap gap-1">
            {LOG_TYPES.map(([t, label]) => (
              <button key={t} type="button" aria-pressed={logType === t} onClick={() => setLogType(t)} className={cn('rounded-full border px-2.5 py-0.5 text-xs', logType === t ? 'border-ink bg-ink text-white' : 'border-line')}>
                {label}
              </button>
            ))}
          </div>
          <textarea aria-label="Add to the timeline" className="min-h-14 rounded-md border border-line bg-surface px-3 py-2 text-base" value={text} onChange={(e) => setText(e.target.value)} placeholder={logType === 'note' ? 'Write a note…' : `What was said on the ${logType === 'whatsapp' ? 'WhatsApp chat' : logType}?`} />
          <div>
            <Button type="submit" size="sm" variant="primary">Save to timeline</Button>
          </div>
        </form>
      )}
      {notice && <p role="alert" className="text-sm text-danger-text">{notice}</p>}
      {error ? (
        <ErrorState error={error} onRetry={() => void load()} what="timeline" />
      ) : lines === null ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-3/4" />
        </div>
      ) : (
        <>
          {lines.length <= 1 && <p className="text-sm text-ink-500">Nothing has happened here yet. Notes, calls and changes will appear below.</p>}
          <ul className="flex flex-col gap-2">
            {lines.map((l) => (
              <li key={l.id} className="rounded-md border border-line bg-surface p-2 text-sm">
                <div className="flex flex-wrap justify-between gap-1 text-xs text-ink-500">
                  <span>{l.user_name ?? 'The system'}</span>
                  <time dateTime={l.created_at}>{formatDateTime(l.created_at)}</time>
                </div>
                <p className="font-medium">{describeLine(l)}</p>
                {['note', 'call', 'meeting', 'email', 'whatsapp'].includes(l.kind) && l.body && <p className="whitespace-pre-wrap text-ink-700">{l.body}</p>}
              </li>
            ))}
          </ul>
          {next && (
            <div>
              <Button size="sm" loading={more} onClick={() => void showMore()}>Show older</Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
