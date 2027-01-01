'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { RowMenu } from '@/components/crm/RowMenu';
import { NewTaskDialog } from '@/components/tasks/NewTaskDialog';
import { TemplateAccessDialog } from '@/components/tasks/TemplateAccess';
import { TemplateDialog } from '@/components/tasks/TemplateDialog';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, Modal, StatusChip, Tabs } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, describeRepeat, formatDateTime, personById, STATUS_LABEL, STATUS_TONE, type Person, type TaskStatus, type TaskTemplate, type TemplateAccess } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../task-ui';

interface Run { run_key: string; created_at: string; id: string | null; number: number | null; title: string | null; status: TaskStatus | null; responsible_id: string | null; completed_at: string | null }

type Filters = { q: string; creator: string; assignee: string; project: string; tag: string; kind: '' | 'new' | 'main' | 'sub' };
const NONE: Filters = { q: '', creator: '', assignee: '', project: '', tag: '', kind: '' };
const assignees = (t: TaskTemplate) => (t.data.responsible_ids as string[] | undefined) ?? (t.data.responsible_id ? [t.data.responsible_id as string] : []);

/** Task templates and recurring tasks (TSK-07). `?open=` opens one of them for editing. */
export function TemplatesView() {
  const router = useRouter();
  const params = useSearchParams();
  const recurring = params.get('tab') === 'recurring';
  const wanted = params.get('open');
  const [data, setData] = useState<{ list: TaskTemplate[]; may: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<{ template: TaskTemplate | null; parent?: TaskTemplate } | null>(null);
  const [history, setHistory] = useState<TaskTemplate | null>(null);
  const [granting, setGranting] = useState<{ template: TaskTemplate; access: TemplateAccess[] } | null>(null);
  const [using, setUsing] = useState<string | null>(null);
  const use = useMemo(() => (using ? { template_id: using } : undefined), [using]);
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
  const [f, setF] = useState<Filters>(NONE);
  const [workday, setWorkday] = useState<string>();
  const [busy, once] = useOnce();
  const { people, me, projects } = useTaskBasics();
  const load = useCallback(async () => {
    try {
      const r = await api<{ templates: TaskTemplate[]; can_create: boolean }>('/task-templates');
      setData({ list: r.templates, may: r.can_create });
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    api<{ workday_start: string }>('/tasks/defaults').then((d) => setWorkday(d.workday_start)).catch(() => {});
  }, [load]);
  const all = data?.list;
  const tab = recurring ? '/tasks/templates?tab=recurring' : '/tasks/templates';
  const asked = wanted ? all?.find((t) => t.id === wanted) : undefined;
  const editing = edit ?? (asked?.can_edit ? { template: asked } : null);
  const close = () => { setEdit(null); if (wanted) router.replace(tab); };
  const act = (fn: () => Promise<unknown>) => once(async () => {
    try {
      await fn();
      setNotice('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Something went wrong');
    }
    await load();
  });
  const set = (p: Partial<Filters>) => setF({ ...f, ...p });
  const narrowed = JSON.stringify(f) !== JSON.stringify(NONE);
  const tags = [...new Set((all ?? []).flatMap((t) => (t.data.tags as string[]) ?? []))].sort();
  const word = f.q.trim().toLowerCase();
  const inTab = all?.filter((t) => (recurring ? !!t.repeat : !t.repeat));
  const found = inTab?.filter((t) => (!word || t.title.toLowerCase().includes(word) || String(t.data.description ?? '').toLowerCase().includes(word)) && (!f.creator || t.created_by === f.creator) && (!f.assignee || assignees(t).includes(f.assignee))
    && (!f.project || t.data.project_id === f.project) && (!f.tag || ((t.data.tags as string[]) ?? []).includes(f.tag))
    && (!f.kind || (f.kind === 'new' ? t.for_new_users : f.kind === 'sub' ? !!t.parent_id : !!all?.some((x) => x.parent_id === t.id))));
  // Without a filter the subtask templates wait under their main one.
  const list = narrowed ? found : found?.filter((t) => !t.parent_id || !inTab?.some((x) => x.id === t.parent_id));
  const create = data?.may && <Button variant="primary" onClick={() => setEdit({ template: null })}>{recurring ? 'New recurring task' : 'New template'}</Button>;
  const pick = 'h-9 min-w-0 rounded-md border border-line bg-surface px-2 text-base focus-visible:outline-none focus-visible:ring';

  const row = (t: TaskTemplate, depth = 0): React.ReactNode => {
    const subs = all?.filter((x) => x.parent_id === t.id) ?? [];
    const open = unfolded.has(t.id);
    const who = assignees(t).map((u) => personById(people, u)?.name ?? 'someone who has left').join(', ');
    return (
      <li key={t.id} className={cn(depth > 0 && 'border-t border-line')}>
        <div className={cn('flex flex-wrap items-center justify-between gap-3 px-4 py-3', depth > 0 && 'bg-surface-subtle pl-10')}>
          <div className="flex min-w-0 flex-1 items-start gap-2">
            {subs.length > 0 && !narrowed && (
              <button type="button" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the subtask templates of ${t.title}`} className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-line hover:bg-surface-subtle" onClick={() => setUnfolded(new Set(open ? [...unfolded].filter((x) => x !== t.id) : [...unfolded, t.id]))}>
                {open ? <Minus size={14} aria-hidden /> : <Plus size={14} aria-hidden />}
              </button>
            )}
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 break-words text-md font-semibold">
                {t.can_edit ? <button type="button" className="text-left hover:underline" onClick={() => setEdit({ template: t })}>{t.title}</button> : t.title}
                {t.repeat && <StatusChip tone={t.paused ? 'neutral' : t.last_error ? 'danger' : 'success'}>{t.paused ? 'Paused' : t.last_error ? 'Needs attention' : 'Running'}</StatusChip>}
                {t.for_new_users && <StatusChip tone="info">For new employees</StatusChip>}
              </p>
              <p className="text-sm text-ink-500">
                {t.repeat ? `${describeRepeat(t.repeat)}${t.next_run_at && !t.paused ? ` · next ${formatDateTime(t.next_run_at)}` : t.repeat.kind !== 'on_close' && !t.paused ? ' · finished' : ''} · made ${t.runs} time${t.runs === 1 ? '' : 's'}` : `By ${personById(people, t.created_by)?.name ?? 'someone who has left'}`}
                {who && ` · for ${who}`}{subs.length > 0 && ` · ${subs.length} subtask template${subs.length === 1 ? '' : 's'}`}{narrowed && t.parent_id && ` · under ${all?.find((x) => x.id === t.parent_id)?.title ?? 'another template'}`}{t.file_count > 0 && ` · ${t.file_count} file${t.file_count === 1 ? '' : 's'}`}
              </p>
              {t.last_error && <p className="text-sm text-danger-text">The last copy could not be made: {t.last_error}</p>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {t.repeat && t.can_edit && <Button size="sm" disabled={busy} onClick={() => void act(() => api(`/task-templates/${t.id}`, { method: 'PUT', body: { paused: !t.paused } }))}>{t.paused ? 'Resume recurrence' : 'Pause recurrence'}</Button>}
            <Button size="sm" onClick={() => setUsing(t.id)}>Create a task</Button>
            <RowMenu name={t.title} actions={[
              { label: 'Create using template', onSelect: () => setUsing(t.id) },
              ...(t.can_edit ? [{ label: 'Edit', onSelect: () => setEdit({ template: t }) }] : []),
              ...(t.can_edit && data?.may && !t.for_new_users ? [{ label: 'Add subtask template', onSelect: () => setEdit({ template: null, parent: t }) }] : []),
              ...(t.can_edit ? [{ label: 'Access permissions', onSelect: () => void act(async () => setGranting({ template: t, access: (await api<{ access: TemplateAccess[] }>(`/task-templates/${t.id}`)).access })) }] : []),
              ...(t.repeat || t.for_new_users ? [{ label: 'History', onSelect: () => setHistory(t) }] : []),
              ...(t.can_delete ? [{ label: 'Delete', danger: true, onSelect: async () => { if (await confirmAction(`Delete “${t.title}”? Tasks already made from it stay${subs.length ? ', and its subtask templates become templates of their own' : ''}.`)) void act(() => api(`/task-templates/${t.id}`, { method: 'DELETE' })); } }] : []),
            ]} />
          </div>
        </div>
        {open && !narrowed && <ul>{subs.map((x) => row(x, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <nav aria-label="Breadcrumb" className="text-sm text-ink-500"><Link href="/tasks" className="text-primary hover:underline">My tasks</Link> / Templates</nav>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-3xl font-semibold">Templates and recurring tasks</h1><p className="text-base text-ink-500">Write a task once, then use it again or let it repeat by itself.</p></div>
        {create}
      </div>
      <Tabs tabs={[{ id: 'templates', label: 'Templates' }, { id: 'recurring', label: 'Recurring tasks' }]} value={recurring ? 'recurring' : 'templates'} onChange={(t) => router.replace(t === 'recurring' ? '/tasks/templates?tab=recurring' : '/tasks/templates')} label="Kind of template" idPrefix="templates" />
      {!!inTab?.length && (
        <div role="group" aria-label="Filter the templates" className="flex flex-wrap items-center gap-2">
          <input type="search" aria-label="Search templates" placeholder="Search templates" className={cn(pick, 'w-full md:w-72')} value={f.q} onChange={(e) => set({ q: e.target.value })} />
          <select aria-label="Made by" className={pick} value={f.creator} onChange={(e) => set({ creator: e.target.value })}><option value="">Made by anyone</option>{people.filter((p) => inTab.some((t) => t.created_by === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <select aria-label="Assignee" className={pick} value={f.assignee} onChange={(e) => set({ assignee: e.target.value })}><option value="">Any assignee</option>{people.filter((p) => inTab.some((t) => assignees(t).includes(p.id))).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <select aria-label="Project" className={pick} value={f.project} onChange={(e) => set({ project: e.target.value })}><option value="">Any project</option>{projects.filter((p) => inTab.some((t) => t.data.project_id === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          {tags.length > 0 && <select aria-label="Tag" className={pick} value={f.tag} onChange={(e) => set({ tag: e.target.value })}><option value="">Any tag</option>{tags.map((t) => <option key={t}>{t}</option>)}</select>}
          {!recurring && <select aria-label="Kind" className={pick} value={f.kind} onChange={(e) => set({ kind: e.target.value as Filters['kind'] })}><option value="">All kinds</option><option value="main">With subtask templates</option><option value="sub">Subtask templates</option><option value="new">For new employees</option></select>}
          {narrowed && <Button variant="ghost" onClick={() => setF(NONE)}>Clear</Button>}
        </div>
      )}
      {notice && <p role="alert" className="text-base text-danger-text">{notice}</p>}
      {asked && !asked.can_edit && <p role="status" className="text-base text-ink-700">You can use “{asked.title}” but not change it.</p>}
      <div role="tabpanel" aria-labelledby={`templates-${recurring ? 'recurring' : 'templates'}`} aria-busy={!list && !error}>
        {error ? <ErrorState error={error} what="templates" onRetry={() => void load()} />
          : !list ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading templates…</div>
          : !inTab?.length ? <StateBox title={recurring ? 'No recurring tasks yet' : 'No templates yet'} action={create}>{recurring ? 'Good for what comes back every week or month, like a GST return or a stock count.' : 'You can also open a task and choose “Save as a template” in its menu.'}</StateBox>
          : !list.length ? <StateBox title="No templates match" action={<Button onClick={() => setF(NONE)}>Clear filters</Button>}>Try another word or filter.</StateBox>
          : <ul className="divide-y divide-line rounded-lg border border-line bg-surface">{list.map((t) => row(t))}</ul>}
      </div>
      {editing && all && (
        <TemplateDialog
          key={editing.template?.id ?? editing.parent?.id ?? 'new'} template={editing.template} parent={editing.parent} recurring={recurring && !editing.parent} all={all} people={people} me={me} projects={projects} workday={workday} onClose={close}
          onSub={data?.may ? (main) => { if (wanted) router.replace(tab); setEdit({ template: null, parent: main }); } : undefined}
          onSaved={(r) => { void load(); if (editing.parent) setUnfolded(new Set([...unfolded, editing.parent.id])); else if (r !== recurring) router.replace(r ? '/tasks/templates?tab=recurring' : '/tasks/templates'); }}
        />
      )}
      {history && <History template={history} people={people} onClose={() => setHistory(null)} />}
      {granting && <TemplateAccessDialog title={`Access permissions of “${granting.template.title}”`} value={granting.access} people={people} onClose={() => setGranting(null)} onDone={async (access) => { await api(`/task-templates/${granting.template.id}`, { method: 'PUT', body: { access } }); await load(); }} />}
      <NewTaskDialog open={!!using} onClose={() => setUsing(null)} onCreated={(t) => router.push(`/tasks/${t.id}`)} people={people} me={me} projects={projects} defaults={use} />
    </div>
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
