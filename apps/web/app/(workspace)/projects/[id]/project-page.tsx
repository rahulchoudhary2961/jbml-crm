'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RowMenu, type RowAction } from '@/components/crm/RowMenu';
import { NewTaskDialog } from '@/components/tasks/NewTaskDialog';
import { PeoplePicker } from '@/components/tasks/PeoplePicker';
import { ProjectForm } from '@/components/tasks/ProjectForm';
import { mayCreate, ProjectHead, projectHref } from '@/components/tasks/ProjectHead';
import { CardHead, panelClass } from '@/components/tasks/TaskCards';
import { Tick } from '@/components/tasks/TaskFields';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, KpiTile, Modal } from '@/components/ui';
import { fileSize } from '@/lib/activities';
import { apiFile, saveBlob } from '@/lib/documents';
import { api, formatDate, formatDay, hoursText, personById, type Person, type ProjectDetail, type ProjectRole } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, PersonAvatar, StateBox } from '../../tasks/task-ui';
import { TasksView } from '../../tasks/tasks-view';

const ROLE: Record<ProjectRole, string> = { owner: 'Owner', moderator: 'Moderator', member: 'Member' };

/** One project: overview, task list and files (TSK-03, TSK-18). The board, Gantt and Scrum tabs are pages of their own. */
export function ProjectPage({ id }: { id: string }) {
  const router = useRouter();
  const asked = useSearchParams().get('tab');
  const tab = asked === 'list' || asked === 'files' ? asked : 'overview';
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<'edit' | 'task' | 'people' | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, once] = useOnce();
  const { people, me, projects } = useTaskBasics();
  const load = useCallback(async () => {
    try {
      setProject(await api<ProjectDetail>(`/projects/${id}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [id]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, tab]);

  /** Runs one change; the API answers with the project as it is now. */
  const run = (fn: () => Promise<unknown>) =>
    once(async () => {
      try {
        const r = (await fn()) as Partial<ProjectDetail> & { left?: boolean };
        setNotice('');
        if (r?.left) router.push('/projects');
        else if (r?.can) setProject(r as ProjectDetail);
        return true;
      } catch (err) {
        setNotice(err instanceof Error ? err.message : 'Could not save the change');
        return false;
      }
    });

  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="project" onRetry={() => void load()} /></div>;
  if (!project) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading project…</div>;

  const url = `/projects/${id}`;
  const mine = project.members.find((m) => m.user_id === me)?.role;
  const put = (body: Record<string, unknown>) => run(() => api(url, { method: 'PUT', body }));
  const chat = () => run(async () => {
    const c = await api<{ id: string }>(`${url}/chat`, { method: 'POST' });
    router.push(`/messenger?chat=${c.id}`);
  });
  const menu: RowAction[] = [
    ...(project.can.settings ? [{ label: 'Edit project', onSelect: () => setDialog('edit') }] : []),
    ...(project.can.permissions ? [{ label: project.archived_at ? 'Restore project' : 'Archive project', onSelect: () => void put({ archived: !project.archived_at }) }] : []),
    ...(mine && mine !== 'owner' ? [{ label: 'Leave project', onSelect: async () => { if (await confirmAction(`Leave “${project.name}”?${project.is_private ? ' It is private: someone has to add you again.' : ''}`)) void run(() => api(`${url}/members/${me}`, { method: 'DELETE' })); } }] : []),
    ...(project.can.permissions ? [{ label: 'Delete project', danger: true, onSelect: async () => { if (await confirmAction(`Delete “${project.name}” for good? Only an empty project can be deleted.`)) void run(async () => { await api(url, { method: 'DELETE' }); router.push('/projects'); }); } }] : []),
  ];

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <ProjectHead project={project} tab={tab} people={people} projects={projects}>
        {mine ? <Button disabled={busy} onClick={() => void chat()}>Project chat</Button> : !project.archived_at && !project.is_private && <Button disabled={busy} onClick={() => void run(() => api(`${url}/join`, { method: 'POST' }))}>Join</Button>}
        {mayCreate(project) && <Button variant="primary" onClick={() => setDialog('task')}>New task</Button>}
        {menu.length > 0 && <RowMenu name={project.name} actions={menu} />}
      </ProjectHead>
      {notice && <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">{notice}</p>}

      {tab === 'list' && <TasksView key={version} projectId={id} canCreate={mayCreate(project)} />}
      {tab === 'files' && <Files id={id} people={people} />}
      {tab === 'overview' && (
        <>
          <div className="flex flex-wrap gap-3">
            <KpiTile label="Open tasks" value={project.open_count} />
            <KpiTile label="Done" value={project.done_count} delta={project.task_count ? `${Math.round((project.done_count / project.task_count) * 100)}% of all` : undefined} />
            <KpiTile label="Overdue" value={project.overdue_count} />
            <KpiTile label="Time recorded" value={hoursText(project.time_spent)} />
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <section className={`${panelClass} lg:col-span-2`} aria-labelledby="about-h">
              <CardHead id="about-h" title="About">{project.can.settings && <Button size="sm" onClick={() => setDialog('edit')}>Edit</Button>}</CardHead>
              <dl className="flex flex-col gap-3 text-base">
                <div><dt className="text-ink-500">Goal</dt><dd className="break-words">{project.goal ?? 'No goal written yet.'}</dd></div>
                {project.description && <div><dt className="text-ink-500">Description</dt><dd className="whitespace-pre-wrap break-words">{project.description}</dd></div>}
                <div><dt className="text-ink-500">Dates</dt><dd>{project.start_date || project.due_date ? `${formatDay(project.start_date)} – ${formatDay(project.due_date)}` : 'Not set'}</dd></div>
                {project.tags.length > 0 && <div><dt className="text-ink-500">Tags</dt><dd>{project.tags.join(', ')}</dd></div>}
              </dl>
              {project.task_count === 0 && mayCreate(project) && <div className="mt-4"><StateBox title="No tasks yet" action={<Button variant="primary" onClick={() => setDialog('task')}>Add the first task</Button>}>Tasks you add show on the list, the board and the Gantt chart.</StateBox></div>}
            </section>
            <section className={panelClass} aria-labelledby="who-h">
              <CardHead id="who-h" title={`People · ${project.members.length}`}>{project.can.invite && <Button size="sm" onClick={() => setDialog('people')}>+ Add</Button>}</CardHead>
              <ul className="flex flex-col gap-2">
                {project.members.map((m) => {
                  const p = personById(people, m.user_id);
                  const name = p?.name ?? 'Someone';
                  const role = (r: ProjectRole) => run(() => api(`${url}/members/${m.user_id}`, { method: 'PATCH', body: { role: r } }));
                  const remove = project.can.settings && m.role !== 'owner' && m.user_id !== me && (m.role === 'member' || project.can.permissions);
                  return (
                    <li key={m.user_id} className="flex items-center gap-2 text-base">
                      <PersonAvatar person={p} size="md" />
                      <span className="min-w-0 flex-1"><span className="block truncate">{name}</span><span className="text-sm text-ink-500">{ROLE[m.role]}{p?.status === 'deactivated' && ' · deactivated'}</span></span>
                      {m.role !== 'owner' && (project.can.permissions || remove) && (
                        <RowMenu
                          name={name}
                          actions={[
                            ...(project.can.permissions ? [
                              { label: m.role === 'moderator' ? 'Make a member' : 'Make a moderator', onSelect: () => void role(m.role === 'moderator' ? 'member' : 'moderator') },
                              { label: 'Make the owner', onSelect: async () => { if (await confirmAction(`Hand the project over to ${name}? The owner now becomes a moderator.`)) void role('owner'); } },
                            ] : []),
                            ...(remove ? [{ label: 'Remove', danger: true, onSelect: async () => { if (await confirmAction(`Remove ${name} from the project?`)) void run(() => api(`${url}/members/${m.user_id}`, { method: 'DELETE' })); } }] : []),
                          ]}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>
        </>
      )}

      {dialog === 'edit' && <ProjectForm project={project} people={people} me={me} onClose={() => setDialog(null)} onSaved={setProject} />}
      {dialog === 'people' && <AddPeople project={project} people={people} notice={notice} onClose={() => setDialog(null)} onAdd={(body) => run(() => api(`${url}/members`, { method: 'POST', body }))} />}
      <NewTaskDialog open={dialog === 'task'} onClose={() => setDialog(null)} onCreated={() => { void load(); setVersion((v) => v + 1); }} people={people} me={me} projects={projects} defaults={{ project_id: id }} />
    </div>
  );
}

function AddPeople({ project, people, notice, onClose, onAdd }: { project: ProjectDetail; people: Person[]; notice: string; onClose: () => void; onAdd: (b: { user_ids: string[]; role: string }) => Promise<boolean | undefined> }) {
  const [ids, setIds] = useState<string[]>([]);
  const [moderator, setModerator] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <Modal title="Add people" onClose={onClose}>
      <PeoplePicker label="Colleagues" people={people} value={ids} onChange={setIds} exclude={project.members.map((m) => m.user_id)} />
      {project.can.permissions && <Tick checked={moderator} onChange={setModerator}>Add them as moderators</Tick>}
      {failed && notice && <p role="alert" className="text-sm text-danger-text">{notice}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!ids.length} onClick={async () => { const ok = await onAdd({ user_ids: ids, role: moderator ? 'moderator' : 'member' }); if (ok) onClose(); else setFailed(true); }}>Add</Button>
      </div>
    </Modal>
  );
}

interface ProjectFile { id: string; task_id: string; task_number: number; task_title: string; name: string; type: string; size: number; added_by: string; added_at: string }
function Files({ id, people }: { id: string; people: Person[] }) {
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const load = useCallback(() => {
    api<{ files: ProjectFile[] }>(`/projects/${id}/files`).then((d) => { setFiles(d.files); setError(null); }).catch(setError);
  }, [id]);
  useEffect(load, [load]);
  if (error) return <ErrorState error={error} what="files" onRetry={load} />;
  if (!files) return <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading files…</div>;
  if (!files.length) return <StateBox title="No files yet" action={<Link href={projectHref(id, 'list')} className="text-primary hover:underline">Open the task list</Link>}>Files added to the tasks of this project are gathered here.</StateBox>;
  return (
    <>
      {notice && <p role="alert" className="text-base text-danger-text">{notice}</p>}
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {files.map((f) => (
          <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-base">
            <span className="min-w-0">
              <button type="button" className="break-all text-left font-medium hover:underline" onClick={() => apiFile(`/tasks/${f.task_id}/files/${f.id}`).then((b) => { saveBlob(b, f.name); setNotice(''); }).catch((e) => setNotice(e instanceof Error ? e.message : 'Could not open the file'))}>{f.name}</button>
              <span className="block text-sm text-ink-500">On <Link href={`/tasks/${f.task_id}`} className="text-primary hover:underline">#{f.task_number} {f.task_title}</Link></span>
            </span>
            <span className="text-sm text-ink-500">{fileSize(f.size)} · {personById(people, f.added_by)?.name ?? 'Someone'}, {formatDate(f.added_at)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
