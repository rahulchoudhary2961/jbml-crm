'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RowMenu } from '@/components/crm/RowMenu';
import { newRepeat, RepeatFields } from '@/components/tasks/RepeatFields';
import { TaskFields, Tick } from '@/components/tasks/TaskFields';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, Modal, StatusChip, Tabs } from '@/components/ui';
import { draftOfTemplate, emptyDraft, templateBody } from '@/lib/task-form';
import { api, describeRepeat, formatDateTime, personById, STATUS_LABEL, STATUS_TONE, type Person, type Project, type TaskDetail, type TaskStatus, type TaskTemplate } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../task-ui';

interface Run { run_key: string; created_at: string; id: string | null; number: number | null; title: string | null; status: TaskStatus | null; responsible_id: string | null; completed_at: string | null }

/** Task templates and recurring tasks (TSK-07). */
export function TemplatesView() {
  const router = useRouter();
  const recurring = useSearchParams().get('tab') === 'recurring';
  const [data, setData] = useState<{ recurring: boolean; list: TaskTemplate[]; may: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<TaskTemplate | 'new' | null>(null);
  const [history, setHistory] = useState<TaskTemplate | null>(null);
  const [busy, once] = useOnce();
  const { people, me, projects } = useTaskBasics();
  const load = useCallback(async () => {
    try {
      const r = await api<{ templates: TaskTemplate[]; can_create: boolean }>(`/task-templates?recurring=${recurring ? 1 : 0}`);
      setData({ recurring, list: r.templates, may: r.can_create });
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [recurring]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const act = (fn: () => Promise<unknown>) => once(async () => {
    try {
      await fn();
      setNotice('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Something went wrong');
    }
    await load();
  });
  const create = data?.may && <Button variant="primary" onClick={() => setEdit('new')}>{recurring ? 'New recurring task' : 'New template'}</Button>;
  const list = data?.recurring === recurring ? data.list : null;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <nav aria-label="Breadcrumb" className="text-sm text-ink-500"><Link href="/tasks" className="text-primary hover:underline">My tasks</Link> / Templates</nav>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-3xl font-semibold">Templates and recurring tasks</h1><p className="text-base text-ink-500">Write a task once, then use it again or let it repeat by itself.</p></div>
        {create}
      </div>
      <Tabs tabs={[{ id: 'templates', label: 'Templates' }, { id: 'recurring', label: 'Recurring tasks' }]} value={recurring ? 'recurring' : 'templates'} onChange={(t) => router.replace(t === 'recurring' ? '/tasks/templates?tab=recurring' : '/tasks/templates')} label="Kind of template" idPrefix="templates" />
      {notice && <p role="alert" className="text-base text-danger-text">{notice}</p>}
      <div role="tabpanel" aria-labelledby={`templates-${recurring ? 'recurring' : 'templates'}`} aria-busy={!list && !error}>
        {error ? <ErrorState error={error} what="templates" onRetry={() => void load()} />
          : !list ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading templates…</div>
          : !list.length ? <StateBox title={recurring ? 'No recurring tasks yet' : 'No templates yet'} action={create}>{recurring ? 'Good for what comes back every week or month, like a GST return or a stock count.' : 'You can also open a task and choose “Save as a template” in its menu.'}</StateBox>
          : (
            <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
              {list.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 break-words text-md font-semibold">{t.title}{t.repeat && <StatusChip tone={t.paused ? 'neutral' : t.last_error ? 'danger' : 'success'}>{t.paused ? 'Paused' : t.last_error ? 'Needs attention' : 'Running'}</StatusChip>}</p>
                    <p className="text-sm text-ink-500">
                      {t.repeat ? `${describeRepeat(t.repeat)}${t.next_run_at && !t.paused ? ` · next ${formatDateTime(t.next_run_at)}` : t.repeat.kind !== 'on_close' && !t.paused ? ' · finished' : ''} · made ${t.runs} time${t.runs === 1 ? '' : 's'}` : `By ${personById(people, t.created_by)?.name ?? 'someone who has left'}`}
                    </p>
                    {t.last_error && <p className="text-sm text-danger-text">The last copy could not be made: {t.last_error}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    {t.repeat && t.can_edit && <Button size="sm" disabled={busy} onClick={() => void act(() => api(`/task-templates/${t.id}`, { method: 'PUT', body: { paused: !t.paused } }))}>{t.paused ? 'Resume' : 'Pause'}</Button>}
                    <Button size="sm" disabled={busy} onClick={() => void act(async () => { const n = await api<TaskDetail>(`/task-templates/${t.id}/tasks`, { method: 'POST', body: {} }); router.push(`/tasks/${n.id}`); })}>{t.repeat ? 'Make one now' : 'Create a task'}</Button>
                    <RowMenu name={t.title} actions={[
                      ...(t.repeat ? [{ label: 'Tasks made so far', onSelect: () => setHistory(t) }] : []),
                      ...(t.can_edit ? [{ label: 'Edit', onSelect: () => setEdit(t) }] : []), ...(t.can_delete ? [{ label: 'Delete', danger: true, onSelect: async () => { if (await confirmAction(`Delete “${t.title}”? Tasks already made from it stay.`)) void act(() => api(`/task-templates/${t.id}`, { method: 'DELETE' })); } }] : [{ label: 'Tasks made so far', onSelect: () => setHistory(t) }].slice(t.repeat ? 1 : 0)),
                    ]} />
                  </div>
                </li>
              ))}
            </ul>
          )}
      </div>
      {edit && <TemplateDialog template={edit === 'new' ? null : edit} recurring={recurring} people={people} me={me} projects={projects} onClose={() => setEdit(null)} onSaved={(r) => { if (r !== recurring) router.replace(r ? '/tasks/templates?tab=recurring' : '/tasks/templates'); else void load(); }} />}
      {history && <History template={history} people={people} onClose={() => setHistory(null)} />}
    </div>
  );
}

function TemplateDialog({ template, recurring, people, me, projects, onClose, onSaved }: { template: TaskTemplate | null; recurring: boolean; people: Person[]; me: string; projects: Project[]; onClose: () => void; onSaved: (recurring: boolean) => void }) {
  const [draft, setDraft] = useState(() => (template ? draftOfTemplate(template.title, template.data) : emptyDraft({ responsible_id: recurring ? me : '' })));
  const [repeat, setRepeat] = useState(template ? template.repeat : recurring ? newRepeat() : null);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const save = async () => {
    setError('');
    // An unchanged schedule is not sent, so the next date stays as it is.
    const same = !!template && JSON.stringify(repeat) === JSON.stringify(template.repeat);
    try {
      await api(template ? `/task-templates/${template.id}` : '/task-templates', { method: template ? 'PUT' : 'POST', body: { title: draft.title, data: templateBody(draft), ...(same ? {} : { repeat }) } });
      onSaved(!!repeat);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the template');
    }
  };
  return (
    <Modal title={template ? 'Edit template' : recurring ? 'New recurring task' : 'New template'} onClose={onClose} wide>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
        <TaskFields draft={draft} onChange={setDraft} mode="template" people={people} me={me} projects={projects} />
        <Tick checked={!!repeat} onChange={(on) => setRepeat(on ? newRepeat() : null)}>Make this task again by itself</Tick>
        {repeat && <RepeatFields value={repeat} onChange={setRepeat} />}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="sticky -bottom-4 -mb-4 flex justify-end gap-2 border-t border-line bg-surface py-3"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

function History({ template, people, onClose }: { template: TaskTemplate; people: Person[]; onClose: () => void }) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ history: Run[] }>(`/task-templates/${template.id}`).then((d) => setRuns(d.history)).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the history'));
  }, [template.id]);
  return (
    <Modal title={`Made from “${template.title}”`} onClose={onClose} wide>
      {error ? <p role="alert" className="text-base text-danger-text">{error}</p> : !runs ? <p role="status" className="text-ink-500">Loading…</p> : !runs.length ? <p className="text-base text-ink-500">Nothing made yet.</p> : (
        <ul className="divide-y divide-line">
          {runs.map((r) => (
            <li key={r.run_key} className="flex flex-wrap items-center justify-between gap-2 py-2 text-base">
              {r.id ? <Link href={`/tasks/${r.id}`} className="text-primary hover:underline">#{r.number} {r.title}</Link> : <span className="text-ink-500">Skipped, deleted, or not open to you</span>}
              <span className="flex items-center gap-2 text-sm text-ink-500">{r.responsible_id && personById(people, r.responsible_id)?.name} · {formatDateTime(r.created_at)}{r.status && <StatusChip tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</StatusChip>}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
