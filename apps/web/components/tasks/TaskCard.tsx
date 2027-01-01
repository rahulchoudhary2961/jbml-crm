'use client';

import Link from 'next/link';
import { Paperclip, Repeat, Star, Timer } from 'lucide-react';
import { Avatar } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { describeDeadline, personById, STATUS_LABEL, type Person, type TaskCard, type TaskStatus } from '@/lib/tasks';
import { Clock } from './TimerPill';

export const DEADLINE_TONE = { danger: 'text-danger-text font-medium', warning: 'text-warning-strong font-medium', default: 'text-ink-700', muted: 'text-ink-500' };

export function TaskCardView({ task, people, now, statuses, onMove, moveOptions, still }: {
  task: TaskCard;
  people: Person[];
  now: number;
  statuses?: TaskStatus[];
  onMove?: (to: TaskStatus) => void;
  /** Board columns to offer instead of statuses (project boards). */
  moveOptions?: { id: string; name: string; current: boolean; onSelect: () => void }[];
  /** A board the person may not change: the card stays where it is. */
  still?: boolean;
}) {
  const dl = describeDeadline(task, now);
  const owner = personById(people, task.responsible_id);
  const pct = task.checklist_total ? Math.round((task.checklist_done / task.checklist_total) * 100) : 0;
  const running = (task.timer_user_ids?.length ?? 0) > 0;
  return (
    <article
      draggable={!still}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', task.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      className={cn('group flex flex-col gap-2 rounded-lg border bg-surface p-3', !still && 'cursor-grab', running ? 'border-success' : 'border-line')}
    >
      {task.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {task.tags.map((tag) => <span key={tag} className="rounded-full bg-surface-muted px-2 text-xs font-medium text-ink-700">{tag}</span>)}
        </div>
      )}
      <Link href={`/tasks/${task.id}`} className={cn('break-words text-md font-semibold hover:underline', task.status === 'done' ? 'text-ink-500 line-through' : 'text-ink')}>
        {task.title}
        {task.favourite && <Star size={12} aria-label="Favourite" className="ml-1 inline fill-current text-warning" />}
        {task.repeats && <Repeat size={12} aria-label="Repeats" className="ml-1 inline text-ink-500" />}
      </Link>
      {task.priority === 'high' && task.status !== 'done' && <span className="text-xs font-semibold text-danger-text">High priority</span>}
      {task.checklist_total > 0 && (
        <div className="flex items-center gap-2">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-track" aria-hidden="true">
            <div className="h-full bg-success" style={{ width: `${pct}%` }} />
          </div>
          <span className="text-xs text-ink-500" aria-label={`Checklist: ${task.checklist_done} of ${task.checklist_total}`}>{task.checklist_done}/{task.checklist_total}</span>
        </div>
      )}
      {running && (
        <span className="inline-flex w-fit items-center gap-1 rounded-full bg-success-subtle px-2 py-0.5 text-xs font-semibold text-success-strong">
          <Timer size={12} aria-hidden /> Timer running{task.my_timer_since && <> · <Clock since={task.my_timer_since} /></>}
        </span>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-sm">
        <span className="flex items-center gap-2">
          <Avatar size="sm" initials={owner?.initials ?? '?'} tone={owner?.role === 'guest' ? 'success' : owner ? 'info' : 'neutral'} label={owner ? `${owner.name}${owner.role === 'guest' ? ', guest' : ''}` : 'Unknown person'} />
          <span className={cn('whitespace-nowrap', DEADLINE_TONE[dl.tone])}>{dl.text}</span>
        </span>
        <span className="flex items-center gap-2 whitespace-nowrap text-ink-500">
          {!!task.file_count && <span className="inline-flex items-center" aria-label={`${task.file_count} files`}><Paperclip size={12} aria-hidden />{task.file_count}</span>}
          {task.unread_count ? <span className={cn('rounded-full px-1 text-2xs font-semibold text-white', task.loud_count ? 'bg-danger' : 'bg-ink-500')} aria-label={`${task.unread_count} new in its chat`}>{task.unread_count}</span> : null}
          {task.comment_count === 0 ? 'No messages' : `${task.comment_count} message${task.comment_count === 1 ? '' : 's'}`}
        </span>
      </div>
      {!still && (moveOptions || (statuses && onMove)) && (
        // Keyboard and touch way to move a card: always there on a phone, on hover or focus with a mouse.
        <label className="flex items-center gap-2 text-xs text-ink-500 md:sr-only md:group-focus-within:not-sr-only md:group-focus-within:flex md:group-hover:not-sr-only md:group-hover:flex">
          Move to
          <select
            className="h-7 min-w-0 flex-1 rounded-md border border-line bg-surface px-1 text-xs"
            value={moveOptions ? moveOptions.find((o) => o.current)?.id : task.status}
            onChange={(e) => {
              if (moveOptions) moveOptions.find((o) => o.id === e.target.value)?.onSelect();
              else onMove?.(e.target.value as TaskStatus);
            }}
          >
            {moveOptions ? moveOptions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>) : statuses!.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
      )}
    </article>
  );
}
