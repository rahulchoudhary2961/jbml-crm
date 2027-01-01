'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ProjectForm } from '@/components/tasks/ProjectForm';
import { linkButton, projectHref } from '@/components/tasks/ProjectHead';
import { GuestMark, ProjectPicture } from '@/components/tasks/ProjectPicture';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { RowMenu } from '@/components/crm/RowMenu';
import { Button, fieldBase, fieldClass, Labeled, Modal, Tabs } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { useMe } from '@/lib/session';
import { activePeople, api, formatDay, personById, type Person, type Project, type ProjectDetail } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, PersonAvatar, StateBox } from '../tasks/task-ui';

type Which = 'mine' | 'all' | 'archived' | 'closed';
const TABS: { id: Which; label: string }[] = [{ id: 'mine', label: 'My projects' }, { id: 'all', label: 'All projects' }, { id: 'archived', label: 'Archived' }];
const QUERY: Record<Which, string> = { mine: 'mine=1', all: '', archived: 'archived=1', closed: '' };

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
  const [edit, setEdit] = useState<ProjectDetail | null>(null);
  const account = useMe();
  const guest = account?.role === 'guest';
  const admin = account?.role === 'owner' || account?.role === 'admin';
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
  const change = async (p: Project) => {
    try { setEdit(await api<ProjectDetail>(`/projects/${p.id}`)); setNotice(''); } catch (err) { setNotice(err instanceof Error ? err.message : 'Could not open the project'); }
  };
  const copy = async (p: Project) => {
    const link = `${window.location.origin}/projects/${p.id}`;
    try { await navigator.clipboard.writeText(link); setNotice(`Link to “${p.name}” copied.`); } catch { setNotice(`Copy this link: ${link}`); }
  };
  const create = <Button variant="primary" onClick={() => setCreating(true)}>New project</Button>;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Projects</h1>
          <p className="text-base text-ink-500">Tasks with a common goal, their own board and their own people.</p>
        </div>
        {!guest && <div className="flex flex-wrap gap-2"><Link href="/tasks/reports" className={linkButton}>Reports</Link>{create}</div>}
      </div>
      {!guest && <Tabs tabs={admin ? [...TABS, { id: 'closed', label: 'Private projects of others' }] : TABS} value={which} onChange={(v) => { setList(null); setWhich(v as Which); }} label="Projects shown" idPrefix="projects" />}
      {which !== 'closed' && <input type="search" aria-label="Search projects" placeholder="Search name, goal or tag" className={cn(fieldBase, 'w-full md:w-72')} value={text} onChange={(e) => setText(e.target.value)} />}
      {notice && <p role="alert" className="break-all text-base text-ink-700">{notice}</p>}
      <div {...(guest ? {} : { role: 'tabpanel', 'aria-labelledby': `projects-${which}` })} aria-busy={!list && !error}>
        {which === 'closed' ? <ClosedProjects people={people} /> : error ? <ErrorState error={error} what="projects" onRetry={() => void load()} />
          : !list ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading projects…</div>
          : !list.length && search ? <StateBox title="No projects match" action={<Button onClick={() => setText('')}>Clear search</Button>}>Try another word.</StateBox>
          : !list.length && which === 'archived' ? <StateBox title="Nothing archived">A finished project can be put away here with everything in it.</StateBox>
          : !list.length && guest ? <StateBox title="No projects">The projects you are invited to show here.</StateBox>
          : !list.length ? <StateBox title={which === 'mine' ? 'You are in no project yet' : 'No projects yet'} action={create}>{which === 'mine' ? 'Create one, or look under All projects for one to join.' : 'Projects group tasks on a board with their own columns and members.'}</StateBox>
          : (
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {list.map((p) => {
                const done = p.task_count - (p.open_count ?? 0);
                const share = p.task_count ? Math.round((done / p.task_count) * 100) : 0;
                return (
                  <li key={p.id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-surface p-4">
                    <div className="flex items-center gap-2">
                      <ProjectPicture id={p.id} name={p.name} avatarId={p.avatar_id} guests={p.has_guests} />
                      <Link href={projectHref(p.id)} className="min-w-0 flex-1 break-words text-md font-semibold hover:underline">{p.name}</Link>
                      {p.has_guests && <GuestMark />}
                      {p.is_private && <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-semibold text-ink-700">Private</span>}
                      <RowMenu name={p.name} actions={[...(p.my_role === 'owner' || p.my_role === 'moderator' || admin ? [{ label: 'Edit', onSelect: () => void change(p) }] : []), { label: 'Copy link', onSelect: () => void copy(p) }]} />
                    </div>
                    {p.goal && <p className="line-clamp-2 break-words text-base text-ink-700">{p.goal}</p>}
                    {!!p.tags?.length && <p className="flex flex-wrap gap-1">{p.tags.map((t) => <span key={t} className="rounded-full bg-surface-muted px-2 text-xs font-medium text-ink-700">{t}</span>)}</p>}
                    <div className="mt-auto h-1 overflow-hidden rounded-full bg-surface-track" aria-hidden="true"><div className="h-full bg-success" style={{ width: `${share}%` }} /></div>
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
      {creating && <ProjectForm people={people} me={me} onClose={() => setCreating(false)} onSaved={(p) => router.push(projectHref(p.id))} />}
      {edit && <ProjectForm project={edit} people={people} me={me} onClose={() => setEdit(null)} onSaved={() => void load()} />}
    </div>
  );
}

/** For admins: private projects they are not in, by name and owner only, so that one whose owner has left can be given to someone else (24633004). */
function ClosedProjects({ people }: { people: Person[] }) {
  const [list, setList] = useState<{ id: string; name: string; owner_id: string | null }[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [chosen, setChosen] = useState<{ id: string; name: string; owner_id: string | null } | null>(null);
  const [owner, setOwner] = useState('');
  const [failed, setFailed] = useState('');
  const [busy, once] = useOnce();
  const load = useCallback(() => api<{ projects: NonNullable<typeof list> }>('/projects/closed').then((d) => { setList(d.projects); setError(null); }).catch(setError), []);
  useEffect(() => { void load(); }, [load]);
  if (error) return <ErrorState error={error} what="private projects" onRetry={() => void load()} />;
  if (!list) return <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading projects…</div>;
  if (!list.length) return <StateBox title="None">You are in every private project of the company, or there are none.</StateBox>;
  return (
    <>
      <p className="mb-3 text-base text-ink-500">What is in them stays closed to you. You can name another owner, for example when the owner has left.</p>
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {list.map((p) => {
          const o = personById(people, p.owner_id);
          return <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-base"><span className="min-w-0"><span className="break-words font-medium">{p.name}</span><span className="block text-sm text-ink-500">Owner: {o?.name ?? 'nobody'}{o?.status === 'deactivated' && ' · deactivated'}</span></span><Button size="sm" onClick={() => { setChosen(p); setOwner(''); setFailed(''); }}>Change owner</Button></li>;
        })}
      </ul>
      {chosen && (
        <Modal title={`New owner of “${chosen.name}”`} onClose={() => setChosen(null)}>
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { try { await api(`/projects/${chosen.id}/owner`, { method: 'PUT', body: { user_id: owner } }); setChosen(null); await load(); } catch (err) { setFailed(err instanceof Error ? err.message : 'Could not change the owner'); } }); }}>
            <Labeled label="Project owner"><select required className={fieldClass} value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Choose a person</option>{activePeople(people).filter((p) => p.id !== chosen.owner_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Labeled>
            <p className="text-sm text-ink-500">The new owner gets full access to the project. The owner now becomes a moderator.</p>
            {failed && <p role="alert" className="text-sm text-danger-text">{failed}</p>}
            <div className="flex justify-end gap-2"><Button onClick={() => setChosen(null)}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!owner}>Save changes</Button></div>
          </form>
        </Modal>
      )}
    </>
  );
}
