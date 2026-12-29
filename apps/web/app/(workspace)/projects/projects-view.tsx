'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ProjectForm } from '@/components/tasks/ProjectForm';
import { linkButton, projectHref } from '@/components/tasks/ProjectHead';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, fieldBase, Tabs } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, formatDay, personById, type Project } from '@/lib/tasks';
import { ErrorState, PersonAvatar, StateBox } from '../tasks/task-ui';

type Which = 'mine' | 'all' | 'archived';
const TABS: { id: Which; label: string }[] = [{ id: 'mine', label: 'My projects' }, { id: 'all', label: 'All projects' }, { id: 'archived', label: 'Archived' }];
const QUERY: Record<Which, string> = { mine: 'mine=1', all: '', archived: 'archived=1' };

/** All projects a person can find (TSK-03, TSK-18). */
export function ProjectsView() {
  const router = useRouter();
  const [which, setWhich] = useState<Which>('mine');
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [list, setList] = useState<Project[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [creating, setCreating] = useState(false);
  const { people, me } = useTaskBasics();
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const d = await api<{ projects: Project[] }>(`/projects?${QUERY[which]}&search=${encodeURIComponent(search)}`);
      if (mine !== asked.current) return;
      setList(d.projects);
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(err);
    }
  }, [which, search]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  useEffect(() => {
    const t = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const join = async (p: Project) => {
    try {
      await api(`/projects/${p.id}/join`, { method: 'POST' });
      router.push(projectHref(p.id));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not join the project');
    }
  };
  const create = <Button variant="primary" onClick={() => setCreating(true)}>New project</Button>;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Projects</h1>
          <p className="text-base text-ink-500">Tasks with a common goal, their own board and their own people.</p>
        </div>
        <div className="flex flex-wrap gap-2"><Link href="/tasks/reports" className={linkButton}>Reports</Link>{create}</div>
      </div>
      <Tabs tabs={TABS} value={which} onChange={(v) => { setList(null); setWhich(v as Which); }} label="Projects shown" idPrefix="projects" />
      <input type="search" aria-label="Search projects" placeholder="Search name, goal or tag" className={cn(fieldBase, 'w-full md:w-72')} value={text} onChange={(e) => setText(e.target.value)} />
      {notice && <p role="alert" className="text-base text-danger-text">{notice}</p>}
      <div role="tabpanel" aria-labelledby={`projects-${which}`} aria-busy={!list && !error}>
        {error ? <ErrorState error={error} what="projects" onRetry={() => void load()} />
          : !list ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading projects…</div>
          : !list.length && search ? <StateBox title="No projects match" action={<Button onClick={() => setText('')}>Clear search</Button>}>Try another word.</StateBox>
          : !list.length && which === 'archived' ? <StateBox title="Nothing archived">A finished project can be put away here with everything in it.</StateBox>
          : !list.length ? <StateBox title={which === 'mine' ? 'You are in no project yet' : 'No projects yet'} action={create}>{which === 'mine' ? 'Create one, or look under All projects for one to join.' : 'Projects group tasks on a board with their own columns and members.'}</StateBox>
          : (
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {list.map((p) => {
                const done = p.task_count - (p.open_count ?? 0);
                const share = p.task_count ? Math.round((done / p.task_count) * 100) : 0;
                return (
                  <li key={p.id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-surface p-4">
                    <div className="flex items-start justify-between gap-2">
                      <Link href={projectHref(p.id)} className="min-w-0 break-words text-md font-semibold hover:underline">{p.name}</Link>
                      {p.is_private && <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-semibold text-ink-700">Private</span>}
                    </div>
                    {p.goal && <p className="line-clamp-2 break-words text-base text-ink-700">{p.goal}</p>}
                    {!!p.tags?.length && <p className="flex flex-wrap gap-1">{p.tags.map((t) => <span key={t} className="rounded-full bg-surface-muted px-2 text-xs font-medium text-ink-700">{t}</span>)}</p>}
                    <div className="mt-auto h-1.5 overflow-hidden rounded-full bg-surface-track" aria-hidden="true"><div className="h-full bg-success" style={{ width: `${share}%` }} /></div>
                    <p className="text-sm text-ink-500">
                      {done} of {p.task_count} done{p.due_date ? ` · due ${formatDay(p.due_date)}` : ''}
                      {!!p.overdue_count && <span className="font-medium text-danger-text"> · {p.overdue_count} overdue</span>}
                    </p>
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm text-ink-500"><PersonAvatar person={personById(people, p.owner_id)} />{p.member_ids?.length ?? 0} member{p.member_ids?.length === 1 ? '' : 's'}</span>
                      {p.my_role || p.archived_at ? <Link href={projectHref(p.id, 'board')} className="text-base text-primary hover:underline">Open board</Link> : <Button size="sm" onClick={() => void join(p)}>Join</Button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
      </div>
      {creating && <ProjectForm people={people} me={me} onClose={() => setCreating(false)} onSaved={(p) => router.push(projectHref(p.id, 'board'))} />}
    </div>
  );
}
