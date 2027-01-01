'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { RowMenu, type RowAction } from '@/components/crm/RowMenu';
import { NewTaskDialog } from '@/components/tasks/NewTaskDialog';
import { PeoplePicker } from '@/components/tasks/PeoplePicker';
import { ProjectCalendar } from '@/components/tasks/ProjectCalendar';
import { MoveChatIn, NewRoom, ProjectChats } from '@/components/tasks/ProjectChats';
import { ProjectFeed } from '@/components/tasks/ProjectFeed';
import { InviteGuests } from '@/components/tasks/ProjectGuests';
import { ProjectFiles } from '@/components/tasks/ProjectFiles';
import { GroupPicker, ProjectForm } from '@/components/tasks/ProjectForm';
import { mayCreate, ProjectHead, type ProjectTab } from '@/components/tasks/ProjectHead';
import { CardHead, panelClass } from '@/components/tasks/TaskCards';
import { Tick } from '@/components/tasks/TaskFields';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, KpiTile, Modal, Tabs } from '@/components/ui';
import { api, formatDay, hoursText, peopleIn, personById, type Person, type ProjectDetail, type ProjectRole } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, PersonAvatar, StateBox } from '../../tasks/task-ui';
import { TasksView } from '../../tasks/tasks-view';

const TABS: ProjectTab[] = ['chat', 'overview', 'list', 'calendar', 'feed', 'files'];
const ROLE: Record<ProjectRole, string> = { owner: 'Owner', moderator: 'Moderator', member: 'Member' };

/** One project: chats, overview, task list, calendar, feed and files (TSK-03, TSK-18). The board, Gantt and Scrum tabs are pages of their own. */
export function ProjectPage({ id }: { id: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const asked = TABS.find((t) => t === params.get('tab'));
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<'edit' | 'task' | 'people' | 'room' | 'move' | 'meeting' | null>(null);
  const [said, setSaid] = useState('');
  const [version, setVersion] = useState(0);
  const [busy, once] = useOnce();
  const { people: everyone, me, projects } = useTaskBasics();
  const people = useMemo(() => peopleIn(everyone, id), [everyone, id]);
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
  }, [load, asked]);
  const go = useCallback((q: Record<string, string>, push = false) => router[push ? 'push' : 'replace'](`/projects/${id}?${new URLSearchParams(q)}`), [router, id]);
  const openMeeting = useCallback((m: string | null) => go({ tab: 'calendar', ...(m ? { meeting: m } : {}) }), [go]);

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
  // The tool chosen for the project, or the overview for someone who cannot open that one.
  const tool = project.default_tool === 'tasks' ? 'list' : project.default_tool;
  const may = { chat: project.in_chat, list: true, overview: true, calendar: project.can.calendar_view, feed: project.can.post_view, files: project.can.files_view } as Record<string, boolean>;
  const tab: ProjectTab = asked && (asked !== 'chat' || may.chat) ? asked : !asked && may[tool] && mine ? tool : 'overview';
  const put = (body: Record<string, unknown>) => run(() => api(url, { method: 'PUT', body }));
  const copy = async () => {
    const link = `${window.location.origin}/projects/${id}`;
    try { await navigator.clipboard.writeText(link); setSaid(project.is_private ? 'Link copied. Only people in the project can open it.' : 'Link copied. Colleagues who open it can join by themselves.'); } catch { setSaid(`Copy this link: ${link}`); }
  };
  const open = !project.archived_at && !!mine;
  const add: RowAction[] = [
    ...(mayCreate(project) ? [{ label: 'New task', onSelect: () => setDialog('task') }] : []),
    ...(open && project.can.calendar_add && project.can.calendar_view ? [{ label: 'New meeting', onSelect: () => { setDialog('meeting'); go({ tab: 'calendar' }, true); } }] : []),
    ...(open ? [{ label: 'New group chat', onSelect: () => setDialog('room') }] : []),
    ...(open && project.can.invite ? [{ label: 'Move chat to project', onSelect: () => setDialog('move') }] : []),
  ];
  const menu: RowAction[] = [
    { label: 'Copy link', onSelect: () => void copy() },
    ...(project.can.settings ? [{ label: 'Edit project', onSelect: () => setDialog('edit') }] : []),
    ...(project.can.permissions ? [{ label: project.archived_at ? 'Restore project' : 'Archive project', onSelect: () => void put({ archived: !project.archived_at }) }] : []),
    ...(mine && mine !== 'owner' ? [{ label: 'Leave project', onSelect: async () => { if (await confirmAction(`Leave “${project.name}”?${project.is_private ? ' It is private: someone has to add you again.' : ''}`)) void run(() => api(`${url}/members/${me}`, { method: 'DELETE' })); } }] : []),
    ...(project.can.permissions ? [{ label: 'Delete project', danger: true, onSelect: async () => { if (await confirmAction(`Delete “${project.name}” for good? Only an empty project can be deleted.`)) void run(async () => { await api(url, { method: 'DELETE' }); router.push('/projects'); }); } }] : []),
  ];

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <ProjectHead project={project} tab={tab} people={people} projects={projects}>
        {!mine && !project.archived_at && !project.is_private && <Button disabled={busy} onClick={() => void run(() => api(`${url}/join`, { method: 'POST' }))}>Join</Button>}
        {mayCreate(project) && <Button variant="primary" onClick={() => setDialog('task')}>New task</Button>}
        {add.length > 1 && <RowMenu name="Add to the project" icon={<Plus size={16} aria-hidden />} actions={add} />}
        {menu.length > 0 && <RowMenu name={project.name} actions={menu} />}
      </ProjectHead>
      {notice && <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">{notice}</p>}

      {said && <p role="status" className="break-all rounded-md border border-info-line bg-info-faint p-3 text-base text-info-strong">{said} <button type="button" className="underline" onClick={() => setSaid('')}>Dismiss</button></p>}

      {tab === 'chat' && (
        <ProjectChats
          project={project} people={people} me={me} open={params.get('task') ? { kind: 'task', id: params.get('task')! } : params.get('chat') ? { kind: 'chat', id: params.get('chat')! } : null}
          onOpen={(o) => go({ tab: 'chat', ...(o ? { [o.kind]: o.id } : {}) })} onGone={() => void load()} onPeople={() => void load()}
          onAdd={add.length > 0 && <RowMenu name="Add a chat, task or meeting" icon={<Plus size={16} aria-hidden />} actions={add} />}
        />
      )}
      {tab === 'calendar' && <ProjectCalendar project={project} people={people} me={me} meeting={params.get('meeting')} creating={dialog === 'meeting'} onCreating={(on) => setDialog(on ? 'meeting' : null)} onOpen={openMeeting} />}
      {tab === 'feed' && <ProjectFeed project={project} people={people} me={me} />}
      {tab === 'list' && <TasksView key={version} projectId={id} canCreate={mayCreate(project)} />}
      {tab === 'files' && <ProjectFiles project={project} people={people} />}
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
                <div><dt className="text-ink-500">Privacy</dt><dd>{project.is_private ? 'Private: people join by invitation only' : 'Public: every employee can see it and join'}</dd></div>
                {project.departments.length > 0 && <div><dt className="text-ink-500">Departments whose new people join by themselves</dt><dd>{project.departments.map((d) => d.name).join(', ')}</dd></div>}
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
                      <span className="min-w-0 flex-1"><span className="block truncate">{name}</span><span className="text-sm text-ink-500">{p?.role === 'guest' ? <span className="text-success-strong">Guest</span> : ROLE[m.role]}{p?.status === 'deactivated' && ' · deactivated'}</span></span>
                      {m.role !== 'owner' && (project.can.permissions || project.can.settings || remove) && (
                        <RowMenu
                          name={name}
                          actions={[
                            ...(project.can.permissions && p?.role !== 'guest' ? [
                              { label: m.role === 'moderator' ? 'Make a member' : 'Make a moderator', onSelect: () => void role(m.role === 'moderator' ? 'member' : 'moderator') },
                            ] : []),
                            ...(project.can.settings && p?.role !== 'guest' ? [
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
      {dialog === 'room' && <NewRoom project={project} people={people} me={me} onClose={() => setDialog(null)} onMade={(c) => { setDialog(null); void load(); go({ tab: 'chat', chat: c }, true); }} />}
      {dialog === 'move' && <MoveChatIn project={project} people={people} onClose={() => setDialog(null)} onMoved={(c) => { setDialog(null); void load(); go({ tab: 'chat', chat: c }, true); }} />}
      {dialog === 'people' && <AddPeople project={project} people={everyone} notice={notice} onInvited={() => void load()} onClose={() => setDialog(null)} onAdd={(body) => run(() => api(`${url}/members`, { method: 'POST', body }))} />}
      <NewTaskDialog open={dialog === 'task'} onClose={() => setDialog(null)} onCreated={() => { void load(); setVersion((v) => v + 1); }} people={people} me={me} projects={projects} defaults={{ project_id: id }} />
    </div>
  );
}

function AddPeople({ project, people, notice, onClose, onAdd, onInvited }: { project: ProjectDetail; people: Person[]; notice: string; onInvited: () => void; onClose: () => void; onAdd: (b: { user_ids: string[]; department_ids: string[]; project_ids: string[]; role: string }) => Promise<boolean | undefined> }) {
  const [ids, setIds] = useState<string[]>([]);
  const [groups, setGroups] = useState({ department_ids: [] as string[], project_ids: [] as string[] });
  const [moderator, setModerator] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<'employees' | 'guests'>('employees');
  const tabs = <Tabs idPrefix="add-people" label="Who to add" value={tab} onChange={(t) => setTab(t as typeof tab)} tabs={[{ id: 'employees', label: 'Employees' }, { id: 'guests', label: 'Guests' }]} />;
  if (tab === 'guests') return <Modal title="Add people" onClose={onClose}>{tabs}<div role="tabpanel" aria-labelledby="add-people-guests"><InviteGuests projectId={project.id} people={people} onInvited={onInvited} /></div></Modal>;
  return (
    <Modal title="Add people" onClose={onClose}>
      {tabs}
      <PeoplePicker label="Colleagues" people={people} value={ids} onChange={setIds} exclude={project.members.map((m) => m.user_id)} />
      <GroupPicker departments={groups.department_ids} projects={groups.project_ids} exclude={project.id} onChange={setGroups} />
      {project.can.permissions && <Tick checked={moderator} onChange={setModerator}>Add them as moderators</Tick>}
      {failed && notice && <p role="alert" className="text-sm text-danger-text">{notice}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!ids.length && !groups.department_ids.length && !groups.project_ids.length} onClick={async () => { const ok = await onAdd({ user_ids: ids, ...groups, role: moderator ? 'moderator' : 'member' }); if (ok) onClose(); else setFailed(true); }}>Add</Button>
      </div>
    </Modal>
  );
}
