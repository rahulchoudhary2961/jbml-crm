'use client';

import Link from 'next/link';
import { BellOff, Check, Flag, Pause, Play, Repeat, Star } from 'lucide-react';
import { PersonFilter } from '@/components/crm/PersonFilter';
import { RowMenu } from '@/components/crm/RowMenu';
import type { ColumnSpec } from '@/components/crm/SavedViews';
import { Avatar, StatusChip } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatCustomValue, type CustomField } from '@/lib/custom-fields';
import { describeDeadline, formatDate, hoursText, personById, PRIORITY_LABEL, RELATED_LABEL, relatedHref, STATUS_LABEL, STATUS_TONE, timeAgo, type Person, type TaskCard } from '@/lib/tasks';
import { DEADLINE_TONE } from './TaskCard';
import { Clock } from './TimerPill';

export const TASK_COLUMNS: ColumnSpec[] = [
  { id: 'responsible', label: 'Responsible' }, { id: 'creator', label: 'Created by' }, { id: 'project', label: 'Project' }, { id: 'deadline', label: 'Deadline' }, { id: 'status', label: 'Status' }, { id: 'priority', label: 'Priority' },
  { id: 'time', label: 'Time' }, { id: 'tags', label: 'Tags' }, { id: 'record', label: 'Linked record' }, { id: 'created', label: 'Created' }, { id: 'completed', label: 'Completed' }, { id: 'activity', label: 'Latest activity' },
];
export const USUAL_COLUMNS = ['responsible', 'deadline', 'status', 'priority', 'time', 'activity'];
/** Columns the server can order by. */
const SORT: Record<string, string> = { title: 'title', responsible: 'responsible', creator: 'creator', project: 'project', deadline: 'deadline', status: 'status', priority: 'priority', time: 'time', tags: 'tags', record: 'record', created: 'created', completed: 'completed', activity: 'updated' };
const sortKey = (id: string) => SORT[id] ?? (id.startsWith('cf_') ? id : undefined);

export interface RowActions {
  toggleDone: (t: TaskCard) => void;
  mark: (t: TaskCard, m: { favourite?: boolean; muted?: boolean; read?: boolean }) => void;
  timer: (t: TaskCard) => void;
  copy?: (t: TaskCard) => void;
  remove: (t: TaskCard) => void;
  person: (id: string) => void;
}

/** The task list (TSK-02, TSK-16): chosen columns, sorting, a tick for group actions, and one round button that completes a task. */
export function TaskTable({ tasks, people, now, columns, fields, names, selected, onSelect, sort, dir, onSort, actions }: {
  tasks: TaskCard[];
  people: Person[];
  now: number;
  columns: ColumnSpec[];
  fields: CustomField[];
  names: Record<string, string>;
  selected: Set<string>;
  /** Without it nothing can be ticked: a guest has no group actions. */
  onSelect?: (ids: Set<string>) => void;
  sort: string;
  dir: string;
  onSort: (sort: string, dir: string) => void;
  actions: RowActions;
}) {
  const all = tasks.length > 0 && tasks.every((t) => selected.has(t.id));
  const head = (id: string, label: string) => {
    const key = sortKey(id);
    if (!key) return label;
    const on = sort === key;
    return (
      <button type="button" className="inline-flex items-center gap-1 font-medium hover:underline" onClick={() => (on && dir === 'desc' ? onSort('', '') : onSort(key, on ? 'desc' : 'asc'))}>
        {label}
        {on && <span aria-hidden>{dir === 'desc' ? '↓' : '↑'}</span>}
      </button>
    );
  };
  const ariaSort = (id: string) => (sortKey(id) && sort === sortKey(id) ? (dir === 'desc' ? 'descending' : 'ascending') : undefined);
  const who = (id: string | null | undefined) => {
    const p = personById(people, id);
    if (!p) return '—';
    return (
      <PersonFilter name={p.name} onFilter={() => actions.person(p.id)}>
        <Avatar size="sm" initials={p.initials} tone={p.role === 'guest' ? 'success' : 'info'} label="" aria-hidden />
        <span className="text-sm text-ink-700">{p.name}</span>
      </PersonFilter>
    );
  };
  const cell = (t: TaskCard, id: string) => {
    switch (id) {
      case 'responsible': return t.flow_waiting ? <span className="text-ink-500">Waiting in a flow</span> : who(t.responsible_id);
      case 'creator': return who(t.created_by);
      case 'project': return t.project_id ? <Link href={`/projects/${t.project_id}`} className="hover:underline">{t.project_name ?? 'Project'}</Link> : '—';
      case 'deadline': {
        const dl = describeDeadline(t, now);
        return <span className={DEADLINE_TONE[dl.tone]}>{dl.text}</span>;
      }
      case 'status': return <StatusChip tone={STATUS_TONE[t.status]}>{STATUS_LABEL[t.status]}</StatusChip>;
      case 'priority': return <span className={cn('font-medium', t.priority === 'high' ? 'text-danger-text' : t.priority === 'low' ? 'text-ink-500' : 'text-ink-700')}>{PRIORITY_LABEL[t.priority]}</span>;
      case 'time': return (
        <span className="inline-flex items-center gap-1">
          {t.my_timer_since ? <span className="font-medium text-success-strong"><Clock since={t.my_timer_since} base={t.time_spent} /></span> : t.time_spent ? hoursText(t.time_spent) : '—'}
          {!!t.time_estimate_minutes && <span className="text-ink-500"> of {hoursText(t.time_estimate_minutes * 60)}</span>}
          {t.status !== 'done' && t.status !== 'review' && (
            <button type="button" aria-label={t.my_timer_since ? `Stop the timer on ${t.title}` : `Start the timer on ${t.title}`} title={t.my_timer_since ? 'Stop the timer' : 'Start the timer'} className="inline-flex h-6 w-6 items-center justify-center rounded text-ink-500 hover:bg-surface-muted hover:text-ink" onClick={() => actions.timer(t)}>
              {t.my_timer_since ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />}
            </button>
          )}
        </span>
      );
      case 'tags': return t.tags.length ? <span className="flex flex-wrap gap-1">{t.tags.map((x) => <span key={x} className="rounded-full bg-surface-muted px-2 text-xs">{x}</span>)}</span> : '—';
      case 'record': {
        const href = relatedHref(t);
        return href && t.related_name ? <Link href={href} className="text-primary hover:underline">{RELATED_LABEL[t.related_type!]}: {t.related_name}</Link> : '—';
      }
      case 'created': return formatDate(t.created_at);
      case 'completed': return t.completed_at ? formatDate(t.completed_at) : '—';
      case 'activity': return t.last_activity_at ? timeAgo(t.last_activity_at, now) : '—';
      default: {
        const f = fields.find((x) => x.code === id);
        return (f && formatCustomValue(f, t.custom?.[id], { people, names })) || '—';
      }
    }
  };
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="bg-surface-subtle text-ink-500">
          <tr>
            {onSelect && <th className="w-8 p-3"><input type="checkbox" className="h-4 w-4" aria-label="Select every task shown" checked={all} onChange={() => onSelect(all ? new Set() : new Set(tasks.map((t) => t.id)))} /></th>}
            <th className="p-3 text-left font-medium" aria-sort={ariaSort('title')}>{head('title', 'Task')}</th>
            {columns.map((c) => <th key={c.id} className="whitespace-nowrap p-3 text-left font-medium" aria-sort={ariaSort(c.id)}>{head(c.id, c.label)}</th>)}
            <th className="w-10 p-3"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {tasks.map((t) => {
            const done = t.status === 'done';
            const on = selected.has(t.id);
            const about = [`#${t.number}`, t.parent_name && `under ${t.parent_name}`, t.related_name && t.related_type ? `${RELATED_LABEL[t.related_type] ?? 'Record'} · ${t.related_name}` : t.project_name, t.checklist_total > 0 && `${t.checklist_done}/${t.checklist_total}`, t.comment_count > 0 && `${t.comment_count} comment${t.comment_count === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
            return (
              <tr key={t.id} className={cn('hover:bg-surface-subtle', on && 'bg-info-faint')}>
                {onSelect && <td className="p-3">
                  <input type="checkbox" className="h-4 w-4" checked={on} aria-label={`Select ${t.title}`} onChange={() => { const s = new Set(selected); if (on) s.delete(t.id); else s.add(t.id); onSelect(s); }} />
                </td>}
                <td className="min-w-64 p-3">
                  <div className="flex items-start gap-2">
                    <button
                      type="button" onClick={() => actions.toggleDone(t)} aria-label={done ? `Reopen ${t.title}` : `Complete ${t.title}`} title={done ? 'Reopen' : 'Complete'}
                      className={cn('mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', done ? 'border-success bg-success text-white' : 'border-ink-500 text-transparent hover:border-success hover:text-success')}
                    >
                      <Check size={12} aria-hidden />
                    </button>
                    <div className="min-w-0">
                      <Link href={`/tasks/${t.id}`} className={cn('font-medium hover:underline', done ? 'text-ink-500 line-through' : 'text-ink')}>{t.title}</Link>
                      {!!t.unread_count && <span className={cn('ml-2 rounded-full px-1 text-2xs font-semibold text-white', t.loud_count ? 'bg-danger' : 'bg-ink-500')} title={`${t.unread_count} new in its chat`}>{t.unread_count}<span className="sr-only"> new comments</span></span>}
                      {t.favourite && <Star size={12} aria-label="Favourite" className="ml-1 inline fill-current text-warning" />}
                      {t.repeats && <Repeat size={12} aria-label="Repeats" className="ml-1 inline text-ink-500" />}
                      {t.is_milestone && <Flag size={12} aria-label="Milestone" className="ml-1 inline text-ink-500" />}
                      {t.muted && <BellOff size={12} aria-label="Muted" className="ml-1 inline text-ink-500" />}
                      <p className="text-xs text-ink-500">{about}</p>
                    </div>
                  </div>
                </td>
                {columns.map((c) => <td key={c.id} className="whitespace-nowrap p-3 text-ink-700">{cell(t, c.id)}</td>)}
                <td className="p-3">
                  <RowMenu
                    name={t.title}
                    actions={[
                      { label: t.favourite ? 'Remove from favourites' : 'Add to favourites', onSelect: () => actions.mark(t, { favourite: !t.favourite }) },
                      { label: t.muted ? 'Unmute' : 'Mute notifications', onSelect: () => actions.mark(t, { muted: !t.muted }) },
                      ...(t.unread_count ? [{ label: 'Mark as read', onSelect: () => actions.mark(t, { read: true }) }] : []),
                      ...(actions.copy ? [{ label: 'Copy the task', onSelect: () => actions.copy!(t) }] : []),
                      { label: 'Delete', danger: true, onSelect: () => actions.remove(t) },
                    ]}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
