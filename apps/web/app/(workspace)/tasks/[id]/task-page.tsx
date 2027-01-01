'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BellOff, Pause, Play, Repeat as RepeatIcon, Star } from 'lucide-react';
import { CustomFieldInputs } from '@/components/crm/CustomFieldInputs';
import { RowMenu } from '@/components/crm/RowMenu';
import { NewTaskDialog, type TaskDefaults } from '@/components/tasks/NewTaskDialog';
import { PeoplePicker } from '@/components/tasks/PeoplePicker';
import { RecordLink } from '@/components/tasks/RecordLink';
import { newRepeat, RepeatFields } from '@/components/tasks/RepeatFields';
import { CardHead, ChecklistCards, FilesCard, LinksCard, panelClass, RemindersCard, ResultsCard, TimeCard, type Run } from '@/components/tasks/TaskCards';
import { areaClass, Tick } from '@/components/tasks/TaskFields';
import { TaskPicker } from '@/components/tasks/TaskPicker';
import { Clock } from '@/components/tasks/TimerPill';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, fieldClass, Labeled, Modal, StatusChip } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatCustomValue, recordNamesFor, useCustomFields } from '@/lib/custom-fields';
import { daysBetween, draftOfTask, endAfter, readTags } from '@/lib/task-form';
import { refreshTimer } from '@/lib/task-timer';
import {
  api, describeHistory, describeRepeat, formatDate, formatDateTime, formatDay, fromIstInput, hoursText, personById, PRIORITY_LABEL, RELATED_LABEL, relatedHref, STATUS_LABEL, STATUS_TONE, timeAgo, toIstInput,
  type Person, type Repeat, type TaskDetail, type TaskPriority, type TaskStatus,
} from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, PersonAvatar, StateBox } from '../task-ui';

type Dialog = 'deadline' | 'complete' | 'back' | 'people' | 'settings' | 'repeat' | 'parent' | null;

/** Task page (TSK-05, TSK-11, TSK-13 to TSK-15). What the person may not do is shown but not offered; the server checks every change again. */
export function TaskPage({ id }: { id: string }) {
  const router = useRouter();
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [title, setTitle] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [custom, setCustom] = useState<Record<string, unknown> | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [comment, setComment] = useState('');
  const [form, setForm] = useState<TaskDefaults | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showHistory, setShowHistory] = useState(false);
  const { people, me, projects } = useTaskBasics();
  const fields = useCustomFields('task');

  const load = useCallback(async () => {
    try {
      const t = await api<TaskDetail>(`/tasks/${id}`);
      setTask(t);
      setNow(Date.now());
      setError(null);
      // Opening the task reads its comments.
      if (t.unread_count) void api(`/tasks/${id}/marks`, { method: 'PUT', body: { read: true } }).catch(() => {});
    } catch (err) {
      setError(err);
    }
  }, [id]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  useEffect(() => {
    if (task && fields?.some((f) => f.type === 'record')) void recordNamesFor(fields, [task]).then(setNames);
  }, [task, fields]);

  /** Every change goes through the API, which records it in the task history and answers with the task as it is now. */
  const inFlight = useRef(false);
  const run: Run = async (fn) => {
    // One change at a time: a double click must not post a comment twice.
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      const r = (await fn()) as Partial<TaskDetail> & { out_of_reach?: boolean };
      if (r?.out_of_reach) setGone(true);
      else if (r?.rights) {
        setTask(r as TaskDetail);
        setNow(Date.now());
      }
      setNotice(null);
      return true;
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : 'Could not save the change', bad: true });
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const update = (body: Record<string, unknown>) => run(() => api<TaskDetail>(`/tasks/${id}`, { method: 'PUT', body }));

  if (gone) {
    return (
      <div className="mx-auto max-w-design">
        <StateBox title="The task has been passed on" action={<Link href="/tasks" className="text-primary hover:underline">Back to my tasks</Link>}>Your change is saved. The task is now somewhere you cannot open it.</StateBox>
      </div>
    );
  }
  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} onRetry={() => void load()} what="task" /></div>;
  if (!task) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading task…</div>;

  const r = task.rights;
  const work = r.work || r.edit;
  const done = task.status === 'done';
  const review = task.status === 'review';
  const name = (uid: string | null | undefined) => personById(people, uid)?.name ?? 'Someone';
  const mayDate = r.edit || (r.responsible && task.allow_deadline_change);
  const mayPass = r.pass;
  const following = task.watcher_ids.includes(me);
  const cards = { task, people, me, run, busy };
  const onError = (text: string) => setNotice({ text, bad: true });

  const status = async (to: TaskStatus) => {
    const before = task.status;
    const ok = await run(async () => {
      const t = await api<TaskDetail>(`/tasks/${id}`, { method: 'PUT', body: { status: to } });
      return t;
    });
    void refreshTimer();
    if (ok && to === 'done' && before !== 'review' && task.needs_approval && !r.approve) setNotice({ text: `Sent to ${name(task.created_by)} for approval.` });
    return ok;
  };
  const complete = () => {
    if (task.require_result && !task.results.length && !r.no_summary) return setDialog('complete');
    void status('done');
  };
  const timer = async () => {
    await run(() => api(`/tasks/${id}/timer`, { method: task.my_timer_since ? 'DELETE' : 'POST' }));
    void refreshTimer();
  };
  const mark = (m: { favourite?: boolean; muted?: boolean }) =>
    run(async () => {
      await api(`/tasks/${id}/marks`, { method: 'PUT', body: m });
      setTask({ ...task, ...m });
    });
  const remove = async () => {
    if (!(await confirmAction(`Delete this task${task.subtasks.length ? ' and its subtasks' : ''}? It stays in the recycle bin for 30 days.`))) return;
    if (await run(async () => { await api(`/tasks/${id}`, { method: 'DELETE' }); })) {
      void refreshTimer();
      router.push(task.project_id ? `/board?project=${task.project_id}` : '/tasks');
    }
  };
  const template = () => run(async () => {
    await api('/task-templates', { method: 'POST', body: { from_task_id: id } });
  }).then((ok) => ok && setNotice({ text: 'Saved as a template. Find it under Templates in My tasks.' }));

  const renderComment = (body: string, mentions: string[]) => {
    const mentioned = people.filter((p) => mentions.includes(p.id));
    return body.split(/(@[\p{L}\p{N}._-]+)/u).map((part, i) => {
      const handle = part.startsWith('@') ? part.slice(1).toLowerCase() : null;
      const hit = handle && mentioned.find((p) => p.email.split('@')[0].toLowerCase() === handle || p.name.split(' ')[0].toLowerCase() === handle);
      return hit ? <span key={i} className="font-medium text-primary" title={hit.name}>{part}</span> : <span key={i}>{part}</span>;
    });
  };
  const record = relatedHref(task);
  const filled = (fields ?? []).filter((f) => formatCustomValue(f, task.custom?.[f.code], { people, names }));
  const rules = [task.needs_approval && `Needs review by ${name(task.created_by)}`, task.require_result && 'Needs a summary', task.auto_complete && 'Completes with its subtasks', task.skip_weekends && 'Skips days off', !task.allow_deadline_change && 'The deadline is fixed'].filter(Boolean) as string[];

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <nav aria-label="Breadcrumb" className="text-sm text-ink-500">
        {task.project_id && task.project_name ? <Link href={`/board?project=${task.project_id}`} className="text-primary hover:underline">{task.project_name ?? 'Project'}</Link> : <Link href="/tasks" className="text-primary hover:underline">My tasks</Link>}
        {task.parent_task_id && <> / <Link href={`/tasks/${task.parent_task_id}`} className="text-primary hover:underline">Task #{task.parent_number ?? '…'}</Link></>}
        {' / '}Task #{task.number}
      </nav>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          {title !== null ? (
            <form className="flex flex-wrap gap-2" onSubmit={async (e) => { e.preventDefault(); if (!title.trim() || title === task.title || (await update({ title }))) setTitle(null); }}>
              <input autoFocus aria-label="Task title" maxLength={500} className={cn(fieldClass, 'text-xl md:w-96')} value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setTitle(null)} />
              <Button type="submit" disabled={busy}>Save</Button>
              <Button onClick={() => setTitle(null)}>Cancel</Button>
            </form>
          ) : (
            <h1 className="flex flex-wrap items-center gap-2 text-3xl font-semibold">
              {r.edit ? <button type="button" className={cn('break-words text-left hover:underline', done && 'text-ink-500 line-through')} onClick={() => setTitle(task.title)} title="Rename">{task.title}</button> : <span className={cn('break-words', done && 'text-ink-500 line-through')}>{task.title}</span>}
              <StatusChip tone={STATUS_TONE[task.status]}>{STATUS_LABEL[task.status]}</StatusChip>
              {task.is_overdue && <StatusChip tone="danger">Overdue</StatusChip>}
            </h1>
          )}
          <p className="text-base text-ink-500">
            Created by {name(task.created_by)} on {formatDate(task.created_at)}
            {task.deadline ? ` · deadline ${formatDateTime(task.deadline)}` : ' · no deadline'}
            {done && task.completed_at && ` · completed ${formatDateTime(task.completed_at)}${task.completed_by ? ` by ${name(task.completed_by)}` : ''}`}
            {task.source_chat_id && <> · <Link href={`/messenger?chat=${task.source_chat_id}`} className="text-primary hover:underline">from a chat message</Link></>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {task.my_timer_since && <span className="inline-flex h-9 items-center gap-2 rounded-md bg-success-subtle px-3 text-base font-semibold text-success-strong"><span aria-hidden className="h-2 w-2 rounded-full bg-success" /><Clock since={task.my_timer_since} /></span>}
          {(task.my_timer_since || (r.work && !done && !review)) && <Button disabled={busy} leadingIcon={task.my_timer_since ? <Pause size={14} /> : <Play size={14} />} onClick={() => void timer()}>{task.my_timer_since ? 'Pause timer' : 'Start timer'}</Button>}
          <button type="button" aria-pressed={!!task.favourite} title={task.favourite ? 'Remove from favourites' : 'Add to favourites'} aria-label="Favourite" className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-line hover:bg-surface-subtle" onClick={() => void mark({ favourite: !task.favourite })}>
            <Star size={16} aria-hidden className={cn(task.favourite && 'fill-current text-warning')} />
          </button>
          <RowMenu
            name="this task"
            actions={[
              { label: task.muted ? 'Unmute notifications' : 'Mute notifications', onSelect: () => void mark({ muted: !task.muted }) },
              { label: following ? 'Stop following' : 'Follow this task', onSelect: () => void run(() => api(`/tasks/${id}/participants`, { method: 'PUT', body: { watcher_ids: following ? task.watcher_ids.filter((u) => u !== me) : [...task.watcher_ids, me] } })) },
              { label: 'Copy the task', onSelect: () => setForm({ draft: draftOfTask(task) }) },
              { label: 'Save as a template', onSelect: () => void template() },
              ...(!task.template_id && r.edit ? [{ label: 'Repeat this task', onSelect: () => setDialog('repeat') }] : []),
              ...(r.edit ? [{ label: task.parent_task_id ? 'Change the parent task' : 'Put under another task', onSelect: () => setDialog('parent') }] : []),
              ...(r.delete ? [{ label: 'Delete', danger: true, onSelect: () => void remove() }] : []),
            ]}
          />
          {review && r.approve ? (
            <>
              <Button disabled={busy} onClick={() => setDialog('back')}>Send back</Button>
              <Button variant="primary" disabled={busy} onClick={() => void status('done')}>Accept</Button>
            </>
          ) : review ? (
            work && <Button disabled={busy} onClick={() => void status('in_progress')}>Take back to work</Button>
          ) : done ? (
            work && <Button disabled={busy} onClick={() => void status('in_progress')}>Reopen</Button>
          ) : (
            work && (
              <>
                {task.status !== 'in_progress' && <Button disabled={busy} onClick={() => void status('in_progress')}>Start</Button>}
                <Button variant="primary" disabled={busy} onClick={complete}>Complete</Button>
              </>
            )
          )}
        </div>
      </div>
      {notice && <p role={notice.bad ? 'alert' : 'status'} className={cn('rounded-md border p-3 text-base', notice.bad ? 'border-danger-line bg-danger-faint text-danger-strong' : 'border-info-line bg-info-faint text-info-strong')}>{notice.text}</p>}
      {review && <p className="rounded-md border border-info-line bg-info-faint p-3 text-base text-info-strong">{r.approve ? 'This task is finished and waits for you: accept it, or send it back with what is missing.' : `Finished, and waiting for ${name(task.created_by)} to accept it.`}</p>}
      {task.flow_waiting && <p className="rounded-md border border-info-line bg-info-faint p-3 text-base text-info-strong">Waiting in the flow “{task.flow_name}” to be given to someone. <Link href="/tasks/flows" className="underline">Open flows</Link></p>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <section className={panelClass} aria-labelledby="desc-h">
            <CardHead id="desc-h" title="Description">{description === null && r.edit && <Button size="sm" onClick={() => setDescription(task.description ?? '')}>Edit</Button>}</CardHead>
            {description !== null ? (
              <form className="flex flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); if ((description || null) === task.description || (await update({ description }))) setDescription(null); }}>
                <textarea autoFocus aria-label="Description" className={cn(areaClass, 'min-h-32')} value={description} onChange={(e) => setDescription(e.target.value)} />
                <div className="flex gap-2"><Button type="submit" size="sm" variant="primary" disabled={busy}>Save</Button><Button size="sm" onClick={() => setDescription(null)}>Cancel</Button></div>
              </form>
            ) : task.description ? <p className="whitespace-pre-wrap break-words text-base text-ink-700">{task.description}</p> : <p className="text-base text-ink-500">No description yet.</p>}
          </section>

          <ChecklistCards {...cards} />
          <ResultsCard {...cards} onError={onError} />

          <section className={panelClass} aria-labelledby="sub-h">
            <CardHead id="sub-h" title={`Subtasks${task.subtasks.length ? ` · ${task.subtasks.filter((s) => s.status === 'done').length} of ${task.subtasks.length} done` : ''}`}>
              {work && <Button size="sm" onClick={() => setForm({ parent_task_id: task.id, project_id: task.project_id ?? undefined })}>+ Subtask</Button>}
            </CardHead>
            {task.subtasks.length === 0 ? <p className="text-base text-ink-500">No subtasks. Break big work into smaller tasks with their own owners.</p> : (
              <ul className="divide-y divide-line">
                {task.subtasks.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <Link href={`/tasks/${s.id}`} className="break-words text-base text-primary hover:underline">{s.title}</Link>
                    <span className="flex items-center gap-2 text-sm text-ink-500">
                      {name(s.responsible_id)}{s.deadline && ` · ${formatDate(s.deadline)}`}
                      <StatusChip tone={s.is_overdue ? 'danger' : STATUS_TONE[s.status]}>{s.is_overdue ? 'Overdue' : STATUS_LABEL[s.status]}</StatusChip>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <FilesCard {...cards} onError={onError} />

          <section className={panelClass} aria-labelledby="com-h">
            <CardHead id="com-h" title={`Comments · ${task.comments.length}`} />
            {task.comments.length === 0 && <p className="mb-2 text-base text-ink-500">No comments yet.</p>}
            <ul className="flex flex-col gap-3">
              {task.comments.map((c) => (
                <li key={c.id} className="flex gap-3">
                  <PersonAvatar person={personById(people, c.author_id)} size="md" />
                  <div className="min-w-0">
                    <p className="text-base"><span className="font-semibold">{name(c.author_id)}</span><span className="text-ink-500"> · {timeAgo(c.created_at, now)}</span></p>
                    <p className="whitespace-pre-wrap break-words text-base text-ink-700">{renderComment(c.body, c.mentions)}</p>
                    {work && (task.results.some((x) => x.comment_id === c.id) ? <span className="text-sm text-success-strong">Status summary</span> : <button type="button" className="text-sm text-primary hover:underline" disabled={busy} onClick={() => void run(() => api(`/tasks/${id}/results`, { method: 'POST', body: { comment_id: c.id } }))}>Use as the status summary</button>)}
                  </div>
                </li>
              ))}
            </ul>
            <form className="mt-3 flex flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); if (comment.trim() && (await run(() => api(`/tasks/${id}/comments`, { method: 'POST', body: { body: comment } })))) setComment(''); }}>
              <CommentBox value={comment} onChange={setComment} people={people.filter((p) => p.id !== me && p.status !== 'deactivated')} />
              <div><Button type="submit" size="sm" variant="primary" disabled={busy || !comment.trim()}>Post comment</Button></div>
            </form>
          </section>

          <section className={panelClass} aria-labelledby="hist-h">
            <CardHead id="hist-h" title={`History · ${task.history.length}`}><Button size="sm" onClick={() => setShowHistory((s) => !s)} aria-expanded={showHistory}>{showHistory ? 'Hide' : 'Show'}</Button></CardHead>
            {showHistory && (
              <ul className="flex flex-col gap-2 text-sm">
                {task.history.map((h) => (
                  <li key={h.id} className="flex flex-wrap justify-between gap-x-3">
                    <span className="min-w-0 break-words"><span className="font-medium">{name(h.actor_id)}</span> {describeHistory(h, people)}</span>
                    <span className="whitespace-nowrap text-ink-500">{formatDateTime(h.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className="flex min-w-0 flex-col gap-4">
          <section className={panelClass} aria-label="Task details">
            <dl className="flex flex-col divide-y divide-line text-base">
              <Row label="Responsible">
                {mayPass ? (
                  <select className={fieldClass} value={task.responsible_id} disabled={busy} onChange={(e) => void update({ responsible_id: e.target.value })} aria-label="Responsible">
                    {people.filter((p) => p.status !== 'deactivated' || p.id === task.responsible_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                ) : name(task.responsible_id)}
              </Row>
              <Row label="Created by">
                {r.admin || r.creator ? (
                  <select className={fieldClass} value={task.created_by} disabled={busy} onChange={async (e) => { const to = e.target.value; if (await confirmAction(`Make ${name(to)} the creator? They then decide on approval and the deadline.`)) void update({ created_by: to }); else setTask({ ...task }); }} aria-label="Created by">
                    {people.filter((p) => p.status !== 'deactivated' || p.id === task.created_by).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                ) : name(task.created_by)}
              </Row>
              <Row label="Participants">{task.helper_ids.length ? task.helper_ids.map(name).join(', ') : '—'}</Row>
              <Row label="Observers">
                <span className="mr-2">{task.watcher_ids.length ? task.watcher_ids.map(name).join(', ') : '—'}</span>
                {r.people && <Button size="sm" onClick={() => setDialog('people')}>Change people</Button>}
              </Row>
              <Row label="Deadline">
                <span className="mr-2">{task.deadline ? formatDateTime(task.deadline) : 'None'}</span>
                {mayDate && !done && <Button size="sm" onClick={() => setDialog('deadline')}>Change</Button>}
              </Row>
              <Row label="Status">
                {work ? (
                  <select className={fieldClass} value={task.status} disabled={busy} onChange={(e) => { const s = e.target.value as TaskStatus; if (s === 'done') complete(); else void status(s); }} aria-label="Status">
                    {(Object.keys(STATUS_LABEL) as TaskStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                  </select>
                ) : STATUS_LABEL[task.status]}
              </Row>
              <Row label="Priority">
                {r.edit ? (
                  <select className={fieldClass} value={task.priority} disabled={busy} onChange={(e) => void update({ priority: e.target.value as TaskPriority })} aria-label="Priority">
                    {(Object.keys(PRIORITY_LABEL) as TaskPriority[]).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
                  </select>
                ) : PRIORITY_LABEL[task.priority]}
              </Row>
              <Row label="Project">
                {task.parent_task_id || !r.edit ? (task.project_id && !task.project_name ? 'A private project' : task.project_id ? <Link href={`/projects/${task.project_id}`} className="text-primary hover:underline">{task.project_name ?? 'Project'}</Link> : '—') : (
                  <select className={fieldClass} value={task.project_id ?? ''} disabled={busy} onChange={(e) => void update({ project_id: e.target.value || null })} aria-label="Project">
                    <option value="">No project</option>
                    {task.project_id && !projects.some((p) => p.id === task.project_id) && <option value={task.project_id}>{task.project_name ?? 'This project'}</option>}
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                )}
              </Row>
              {task.stage_name && <Row label="Column">{task.stage_name}</Row>}
              {task.sprint_name && <Row label="Sprint">{task.sprint_name}</Row>}
              {task.flow_name && <Row label="Flow">{task.flow_name}</Row>}
              {task.story_points !== null && task.story_points !== undefined && <Row label="Story points">{task.story_points}</Row>}
              {(task.plan_start || task.plan_end) && <Row label="Planned">{formatDay(task.plan_start)} – {formatDay(task.plan_end)}</Row>}
              <Row label="Linked to">
                {task.related_id && !task.related_name ? 'A record you cannot open' : record ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <Link href={record} className="text-primary hover:underline">{RELATED_LABEL[task.related_type!]}: {task.related_name}</Link>
                    {r.edit && <Button size="sm" variant="ghost" aria-label="Remove the linked record" onClick={() => void update({ related_type: null, related_id: null })}>×</Button>}
                  </span>
                ) : r.edit ? <RecordLink value={null} onChange={(v) => v && void update({ related_type: v.type, related_id: v.id })} /> : '—'}
              </Row>
              <Row label="Tags">
                {work ? (
                  <input
                    aria-label="Tags (comma separated)" className={fieldClass} defaultValue={task.tags.join(', ')} key={task.tags.join()} placeholder="Comma separated"
                    onBlur={(e) => { const tags = readTags(e.target.value); if (tags.join() !== task.tags.join()) void update({ tags }); }}
                    onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                  />
                ) : task.tags.join(', ') || '—'}
              </Row>
              {task.same_tasks.length > 0 && <Row label="Given to others too">{task.same_tasks.map((x) => <Link key={x.id} href={`/tasks/${x.id}`} className="block text-primary hover:underline">{name(x.responsible_id)} · {STATUS_LABEL[x.status]}</Link>)}</Row>}
              {rules.length > 0 && <Row label="Rules">{rules.map((x) => <span key={x} className="block">{x}</span>)}</Row>}
              {task.template_repeat && <Row label="Repeats"><RepeatIcon size={12} aria-hidden className="mr-1 inline" />{describeRepeat(task.template_repeat)} <Link href="/tasks/templates?tab=recurring" className="text-primary hover:underline">Open</Link></Row>}
              {task.muted && <Row label="Muted"><BellOff size={12} aria-hidden className="mr-1 inline" />You get no notifications</Row>}
            </dl>
            {r.edit && <Button size="sm" className="mt-3" onClick={() => setDialog('settings')}>Control, planning and time</Button>}
          </section>

          {!!fields?.length && (
            <section className={panelClass} aria-labelledby="cf-h">
              <CardHead id="cf-h" title="Custom fields">{work && custom === null && <Button size="sm" onClick={() => setCustom(task.custom ?? {})}>Edit</Button>}</CardHead>
              {custom ? (
                <form className="flex flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); if (await update({ custom })) setCustom(null); }}>
                  <CustomFieldInputs entity="task" values={custom} onChange={setCustom} heading={null} />
                  <div className="flex gap-2"><Button type="submit" size="sm" variant="primary" disabled={busy}>Save</Button><Button size="sm" onClick={() => setCustom(null)}>Cancel</Button></div>
                </form>
              ) : filled.length ? (
                <dl className="flex flex-col divide-y divide-line text-base">{filled.map((f) => <Row key={f.code} label={f.label}>{formatCustomValue(f, task.custom?.[f.code], { people, names })}</Row>)}</dl>
              ) : <p className="text-base text-ink-500">Nothing filled in.</p>}
            </section>
          )}
          <TimeCard {...cards} />
          <LinksCard {...cards} />
          <RemindersCard {...cards} />
        </aside>
      </div>

      <NewTaskDialog open={!!form} onClose={() => setForm(null)} onCreated={(t) => (form?.parent_task_id ? void load() : router.push(`/tasks/${t.id}`))} people={people} me={me} projects={projects} defaults={form ?? undefined} />
      {dialog === 'deadline' && <DeadlineDialog task={task} onClose={() => setDialog(null)} onSave={(body) => update(body)} notice={notice} />}
      {dialog === 'complete' && <TextDialog title="What was done?" label="Status summary" hint="This task asks for a summary before it is completed." save="Save and complete" required onClose={() => setDialog(null)} onSave={async (body) => (await run(() => api(`/tasks/${id}/results`, { method: 'POST', body: { body } }))) && status('done')} />}
      {dialog === 'back' && (
        <TextDialog
          title="Send the task back" label="What is missing" hint={`${name(task.responsible_id)} gets this as a comment.`} save="Send back" onClose={() => setDialog(null)}
          onSave={async (body) => (!body || (await run(() => api(`/tasks/${id}/comments`, { method: 'POST', body: { body } })))) && status('in_progress')}
        />
      )}
      {dialog === 'people' && <PeopleDialog task={task} people={people} onClose={() => setDialog(null)} onSave={(body) => run(() => api(`/tasks/${id}/participants`, { method: 'PUT', body }))} />}
      {dialog === 'settings' && <SettingsDialog task={task} onClose={() => setDialog(null)} onSave={update} notice={notice} />}
      {dialog === 'repeat' && <RepeatDialog onClose={() => setDialog(null)} onSave={(repeat) => run(async () => { await api('/task-templates', { method: 'POST', body: { from_task_id: id, repeat } }); return api(`/tasks/${id}`); })} notice={notice} />}
      {dialog === 'parent' && (
        <Modal title="Parent task" onClose={() => setDialog(null)}>
          <div className="flex min-h-72 flex-col gap-3">
            <TaskPicker label="Find the parent task" exclude={[task.id, ...task.subtasks.map((s) => s.id)]} onPick={(t) => { setDialog(null); void update({ parent_task_id: t.id }); }} />
            {task.parent_task_id && <Button className="self-start" onClick={() => { setDialog(null); void update({ parent_task_id: null }); }}>Take it out of “{task.parent_title ?? 'its parent'}”</Button>}
          </div>
        </Modal>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-3 items-center gap-2 py-2">
      <dt className="text-ink-500">{label}</dt>
      <dd className="col-span-2 min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

/** A comment box that offers people after "@": pick with the mouse or the arrow keys and Enter. Ctrl+Enter posts. */
function CommentBox({ value, onChange, people }: { value: string; onChange: (v: string) => void; people: Person[] }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [word, setWord] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const found = word === null ? [] : people.filter((p) => p.name.toLowerCase().includes(word) || p.email.toLowerCase().startsWith(word)).slice(0, 6);
  const look = (el: HTMLTextAreaElement) => {
    const m = /(?:^|\s)@([\p{L}\p{N}._-]*)$/u.exec(el.value.slice(0, el.selectionStart));
    setWord(m ? m[1].toLowerCase() : null);
    setAt(0);
  };
  const pick = (p: Person) => {
    const el = box.current;
    if (!el) return;
    const before = el.value.slice(0, el.selectionStart).replace(/@[\p{L}\p{N}._-]*$/u, `@${p.email.split('@')[0]} `);
    onChange(before + el.value.slice(el.selectionStart));
    setWord(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(before.length, before.length); });
  };
  return (
    <div className="relative">
      <textarea
        ref={box} aria-label="Write a comment" placeholder="Write a comment. Type @ to mention someone." className={cn(areaClass, 'min-h-16')} value={value}
        onChange={(e) => { onChange(e.target.value); look(e.target); }}
        onBlur={() => setWord(null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) return e.currentTarget.form?.requestSubmit();
          if (!found.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length); }
          else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(found[at]); }
          else if (e.key === 'Escape') setWord(null);
        }}
      />
      {found.length > 0 && (
        <ul role="listbox" aria-label="People to mention" className="absolute left-0 top-full z-10 mt-1 w-64 rounded-md border border-line bg-surface p-1 shadow-sm">
          {found.map((p, i) => <li key={p.id} role="option" aria-selected={i === at} className={cn('cursor-pointer rounded px-2 py-1 text-base', i === at && 'bg-surface-subtle')} onMouseDown={(e) => { e.preventDefault(); pick(p); }}>{p.name} <span className="text-sm text-ink-500">@{p.email.split('@')[0]}</span></li>)}
        </ul>
      )}
    </div>
  );
}

type Note = { text: string; bad?: boolean } | null;
const Failed = ({ show, notice }: { show: boolean; notice: Note }) => (show && notice?.bad ? <p role="alert" className="text-sm text-danger-text">{notice.text}</p> : null);

function DeadlineDialog({ task, onClose, onSave, notice }: { task: TaskDetail; onClose: () => void; onSave: (b: Record<string, unknown>) => Promise<boolean>; notice: Note }) {
  const [date, setDate] = useState(toIstInput(task.deadline));
  const [reason, setReason] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, once] = useOnce();
  const bound = !task.rights.edit;
  return (
    <Modal title="Change the deadline" onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { const ok = await onSave({ deadline: fromIstInput(date), ...(reason.trim() ? { deadline_reason: reason.trim() } : {}) }); setFailed(!ok); if (ok) onClose(); }); }}>
        <Labeled label="Deadline (IST)"><input type="datetime-local" className={fieldClass} value={date} max={bound && task.deadline_max_date ? toIstInput(task.deadline_max_date) : undefined} onChange={(e) => setDate(e.target.value)} /></Labeled>
        <Labeled label={`Reason${bound && task.deadline_reason_required ? '' : ' (optional)'}`}><input className={fieldClass} maxLength={500} required={bound && task.deadline_reason_required} value={reason} onChange={(e) => setReason(e.target.value)} /></Labeled>
        {bound && (task.deadline_max_changes !== null || task.deadline_max_date) && (
          <p className="text-sm text-ink-500">
            {task.deadline_max_changes !== null && `You have moved it ${task.deadline_changes} of ${task.deadline_max_changes} times. `}
            {task.deadline_max_date && `The latest it can be is ${formatDateTime(task.deadline_max_date)}.`}
          </p>
        )}
        <Failed show={failed} notice={notice} />
        <div className="flex justify-end gap-2">
          {date && !bound && <Button onClick={() => setDate('')}>No deadline</Button>}
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function TextDialog({ title, label, hint, save, required, onClose, onSave }: { title: string; label: string; hint: string; save: string; required?: boolean; onClose: () => void; onSave: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const [busy, once] = useOnce();
  return (
    <Modal title={title} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { await onSave(text.trim()); onClose(); }); }}>
        <Labeled label={label}><textarea className={cn(areaClass, 'min-h-24')} required={required} value={text} onChange={(e) => setText(e.target.value)} /></Labeled>
        <p className="text-sm text-ink-500">{hint}</p>
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={required && !text.trim()}>{save}</Button></div>
      </form>
    </Modal>
  );
}

function PeopleDialog({ task, people, onClose, onSave }: { task: TaskDetail; people: Person[]; onClose: () => void; onSave: (b: { helper_ids: string[]; watcher_ids: string[] }) => Promise<boolean> }) {
  const [helper_ids, setHelpers] = useState(task.helper_ids);
  const [watcher_ids, setWatchers] = useState(task.watcher_ids);
  return (
    <Modal title="Participants and observers" onClose={onClose}>
      <PeoplePicker label="Participants (they help with the work)" people={people} value={helper_ids} onChange={setHelpers} exclude={[task.responsible_id]} />
      <PeoplePicker label="Observers (they follow it)" people={people} value={watcher_ids} onChange={setWatchers} exclude={[task.responsible_id]} />
      <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => { void onSave({ helper_ids, watcher_ids }); onClose(); }}>Save</Button></div>
    </Modal>
  );
}

function SettingsDialog({ task, onClose, onSave, notice }: { task: TaskDetail; onClose: () => void; onSave: (b: Record<string, unknown>) => Promise<boolean>; notice: Note }) {
  const est = task.time_estimate_minutes ?? 0;
  const [s, setS] = useState({
    needs_approval: !!task.needs_approval, require_result: task.require_result, auto_complete: task.auto_complete, skip_weekends: task.skip_weekends, allow_deadline_change: task.allow_deadline_change, deadline_reason_required: task.deadline_reason_required, is_milestone: !!task.is_milestone,
    max: task.deadline_max_changes?.toString() ?? '', last: toIstInput(task.deadline_max_date), h: est >= 60 ? String(Math.floor(est / 60)) : '', m: est % 60 ? String(est % 60) : '', start: task.plan_start ?? '', end: task.plan_end ?? '', points: task.story_points?.toString() ?? '',
  });
  const [failed, setFailed] = useState(false);
  const [busy, once] = useOnce();
  const set = (p: Partial<typeof s>) => setS({ ...s, ...p });
  const save = async () => {
    const { max, last, h, m, start, end, points, ...flags } = s;
    const ok = await onSave({ ...flags, deadline_max_changes: max ? Number(max) : null, deadline_max_date: fromIstInput(last), time_estimate_minutes: (Number(h) || 0) * 60 + (Number(m) || 0) || null, plan_start: start || null, plan_end: end || null, story_points: points === '' ? null : Number(points) });
    setFailed(!ok);
    if (ok) onClose();
  };
  return (
    <Modal title="Control, planning and time" onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
        <Tick checked={s.needs_approval} onChange={(needs_approval) => set({ needs_approval })} hint="Completed work waits in review until the creator accepts it.">Needs approval</Tick>
        <Tick checked={s.require_result} onChange={(require_result) => set({ require_result })}>Needs a status summary</Tick>
        <Tick checked={s.auto_complete} onChange={(auto_complete) => set({ auto_complete })}>Complete together with its subtasks</Tick>
        <Tick checked={s.skip_weekends} onChange={(skip_weekends) => set({ skip_weekends })}>Skip days off</Tick>
        <Tick checked={s.allow_deadline_change} onChange={(allow_deadline_change) => set({ allow_deadline_change })}>The responsible person may move the deadline</Tick>
        {s.allow_deadline_change && (
          <div className="ml-6 flex flex-col gap-3">
            <Tick checked={s.deadline_reason_required} onChange={(deadline_reason_required) => set({ deadline_reason_required })}>They must give a reason</Tick>
            <Labeled label="At most this many times"><input type="number" min={1} max={100} placeholder="No limit" className={fieldClass} value={s.max} onChange={(e) => set({ max: e.target.value })} /></Labeled>
            <Labeled label="Not later than (IST)"><input type="datetime-local" className={fieldClass} value={s.last} onChange={(e) => set({ last: e.target.value })} /></Labeled>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 border-t border-line pt-3">
          <Labeled label="Planned start"><input type="date" className={fieldClass} value={s.start} onChange={(e) => set({ start: e.target.value })} /></Labeled>
          <Labeled label="Planned end"><input type="date" className={fieldClass} value={s.end} min={s.start || undefined} onChange={(e) => set({ end: e.target.value })} /></Labeled>
          <Labeled label="Or how many days it takes"><input type="number" min={1} max={3650} className={fieldClass} disabled={!s.start} value={daysBetween(s.start, s.end)} onChange={(e) => set({ end: endAfter(s.start, Number(e.target.value)) })} /></Labeled>
          <span />
          <Labeled label="Planned hours"><input type="number" min={0} max={9999} className={fieldClass} value={s.h} onChange={(e) => set({ h: e.target.value })} /></Labeled>
          <Labeled label="and minutes"><input type="number" min={0} max={59} className={fieldClass} value={s.m} onChange={(e) => set({ m: e.target.value })} /></Labeled>
          <Labeled label="Story points"><input type="number" min={0} max={1000} className={fieldClass} value={s.points} onChange={(e) => set({ points: e.target.value })} /></Labeled>
        </div>
        <Tick checked={s.is_milestone} onChange={(is_milestone) => set({ is_milestone })}>A milestone on the Gantt chart</Tick>
        {est > 0 && <p className="text-sm text-ink-500">{hoursText(task.time_spent ?? 0)} of {hoursText(est * 60)} used so far.</p>}
        <Failed show={failed} notice={notice} />
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

function RepeatDialog({ onClose, onSave, notice }: { onClose: () => void; onSave: (r: Repeat) => Promise<boolean>; notice: Note }) {
  const [value, setValue] = useState(newRepeat);
  const [failed, setFailed] = useState(false);
  const [busy, once] = useOnce();
  return (
    <Modal title="Repeat this task" onClose={onClose} wide>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { const ok = await onSave(value); setFailed(!ok); if (ok) onClose(); }); }}>
        <p className="text-base text-ink-700">New copies keep the title, people, checklists, subtasks and rules. The deadline is as many working days after each copy as it is on this task.</p>
        <RepeatFields value={value} onChange={setValue} />
        <Failed show={failed} notice={notice} />
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Start repeating</Button></div>
      </form>
    </Modal>
  );
}
