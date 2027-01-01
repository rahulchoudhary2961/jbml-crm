'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Camera } from 'lucide-react';
import { Button, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { apiUpload } from '@/lib/documents';
import { readTags } from '@/lib/task-form';
import { activePeople, api, type Person, type Project, type ProjectAction, type ProjectDetail, type ProjectNews, type ProjectTool, type ProjectWho } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { AutoDeleteSelect } from './Conversation';
import { PeoplePicker } from './PeoplePicker';
import { ProjectPicture } from './ProjectPicture';
import { areaClass, Tick } from './TaskFields';

const ASKS: [string, [ProjectAction, string, string?][]][] = [
  ['General', [['invite', 'Invite new project members'], ['write', 'Send messages to the main chat']]],
  ['Tasks', [['view_own', 'View tasks where the user is an assignee'], ['view', 'View project tasks', 'All tasks, also those they take no part in'], ['move', 'Sort and move project tasks'], ['create', 'Create new project tasks'], ['edit', 'Edit project tasks', 'And manage sprints'], ['delete', 'Delete project tasks']]],
  ['Feed', [['post_view', 'View feed posts'], ['post_premod', 'Submit premoderated posts', 'They appear once the owner or a moderator approves them'], ['post_create', 'Create new posts', 'Without approval'], ['post_hide', 'Hide posts', 'Hide or approve the posts of others'], ['post_moderate', 'Moderate posts', 'Edit and delete any post'],
    ['comment_view', 'View comments'], ['comment_premod', 'Add comments', 'Reviewed before they are published'], ['comment_create', 'Add comments without approval'], ['comment_moderate', 'Moderate comments', 'Hide, approve or delete the comments of others']]],
  ['Calendar', [['calendar_view', 'View the calendar'], ['calendar_add', 'Add meetings'], ['calendar_edit', 'Change the meetings of others']]],
  ['Files', [['files_view', 'View files'], ['files_add', 'Add files'], ['files_delete', 'Delete the files of others']]],
];
const WHO: Record<ProjectWho, string> = { all: 'All members', moderators: 'Owner and moderators', owner: 'Only the owner' };
// The same defaults as PROJECT_ACTIONS in the API.
const USUAL = Object.fromEntries(ASKS.flatMap(([, l]) => l).map(([a]) => [a, ['edit', 'delete', 'invite', 'post_hide', 'post_moderate', 'comment_moderate', 'calendar_edit', 'files_delete'].includes(a) ? 'moderators' : 'all'])) as Record<ProjectAction, ProjectWho>;
const NEWS: [ProjectNews, string][] = [['members', 'Someone joins or leaves'], ['task_created', 'A task is added'], ['task_done', 'A task is completed'], ['meetings', 'A meeting is added'], ['posts', 'A post is published in the feed']];
const TOOLS: [ProjectTool, string][] = [['chat', 'Main chat'], ['tasks', 'Tasks'], ['files', 'Files'], ['calendar', 'Calendar'], ['feed', 'Feed']];
const MAX_PICTURE = 2 * 1024 * 1024;

/** Departments and the people of other projects, beside single colleagues. */
export function GroupPicker({ departments, projects, onChange, exclude }: { departments: string[]; projects: string[]; onChange: (v: { department_ids: string[]; project_ids: string[] }) => void; exclude?: string }) {
  const [choices, setChoices] = useState<{ departments: { id: string; name: string }[]; projects: { id: string; name: string }[] } | null>(null);
  useEffect(() => { api<NonNullable<typeof choices>>('/task-templates/choices').then(setChoices).catch(() => setChoices({ departments: [], projects: [] })); }, []);
  const other = choices?.projects.filter((p) => p.id !== exclude) ?? [];
  const pick = (label: string, list: { id: string; name: string }[], value: string[], set: (v: string[]) => void) => list.length > 0 && (
    <div className="flex flex-col gap-1">
      <span className="text-sm font-medium text-ink-700">{label}</span>
      <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto">
        {list.map((d) => (
          <label key={d.id} className={cn('inline-flex cursor-pointer items-center gap-2 rounded-full border px-2 py-1 text-sm', value.includes(d.id) ? 'border-primary bg-surface-subtle' : 'border-line bg-surface')}>
            <input type="checkbox" className="h-4 w-4" checked={value.includes(d.id)} onChange={() => set(value.includes(d.id) ? value.filter((x) => x !== d.id) : [...value, d.id])} />{d.name}
          </label>
        ))}
      </div>
    </div>
  );
  return (
    <>
      {pick('Departments and teams (whoever joins one later joins the project too)', choices?.departments ?? [], departments, (department_ids) => onChange({ department_ids, project_ids: projects }))}
      {pick('Everyone from another project', other, projects, (project_ids) => onChange({ department_ids: departments, project_ids }))}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <details className="rounded-md border border-line p-3"><summary className="text-base font-medium">{title}</summary><div className="mt-3 flex flex-col gap-3">{children}</div></details>;
}

/** Makes a project, or changes one (TSK-03, TSK-18; 25991003). Who may do what, its privacy and its main tool are for its owner. */
export function ProjectForm({ project, people, me, onClose, onSaved }: { project?: ProjectDetail; people: Person[]; me: string; onClose: () => void; onSaved: (p: ProjectDetail) => void }) {
  const owns = !project || project.can.permissions;
  const wasOwner = project?.members.find((m) => m.role === 'owner')?.user_id ?? me;
  const [f, setF] = useState({
    name: project?.name ?? '', goal: project?.goal ?? '', description: project?.description ?? '', start_date: project?.start_date ?? '', due_date: project?.due_date ?? '', tags: project?.tags.join(', ') ?? '',
    is_private: project?.is_private ?? false, permissions: project?.permissions ?? USUAL, member_ids: [] as string[], moderator_ids: [] as string[], department_ids: [] as string[], project_ids: [] as string[],
    owner_id: project ? wasOwner : '', default_tool: project?.default_tool ?? 'chat' as ProjectTool, history_for_new: project?.history_for_new ?? true,
    notify: project?.notify ?? { members: true, task_created: true, task_done: true, meetings: true, posts: true }, auto_delete: project?.auto_delete_hours ? String(project.auto_delete_hours) : '',
  });
  const [picture, setPicture] = useState<{ file: File; url: string } | 'none' | null>(null);
  const [known, setKnown] = useState<string[]>([]);
  /** The project is there, but its picture did not go in. */
  const [made, setMade] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const owner = f.owner_id || me;
  useEffect(() => { api<{ projects: Project[] }>('/projects?archived=all').then((d) => setKnown([...new Set(d.projects.flatMap((p) => p.tags ?? []))].sort())).catch(() => {}); }, []);

  const choose = (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return setError('Choose a PNG, JPEG or WebP picture');
    if (file.size > MAX_PICTURE) return setError('Choose a picture of at most 2 MB');
    setError('');
    setPicture({ file, url: URL.createObjectURL(file) });
  };
  const save = async () => {
    setError('');
    const changedPermissions = JSON.stringify(f.permissions) !== JSON.stringify(project?.permissions ?? USUAL);
    const body = {
      name: f.name, goal: f.goal || null, description: f.description || null, start_date: f.start_date || null, due_date: f.due_date || null, tags: readTags(f.tags), history_for_new: f.history_for_new, notify: f.notify,
      ...(f.auto_delete !== (project?.auto_delete_hours ? String(project.auto_delete_hours) : '') ? { auto_delete_hours: f.auto_delete ? Number(f.auto_delete) : null } : {}),
      ...(owns ? { is_private: f.is_private, default_tool: f.default_tool, ...(changedPermissions ? { permissions: f.permissions } : {}) } : {}),
      ...(owner !== (project ? wasOwner : me) ? { owner_id: owner } : {}),
      ...(project ? {} : { member_ids: f.member_ids, moderator_ids: f.moderator_ids, department_ids: f.department_ids, project_ids: f.project_ids }),
    };
    let p = made;
    try {
      // The picture of a project that changes hands goes first: afterwards it may not be this person's to change.
      if (project && picture) await sendPicture(project.id);
      p ??= await api<ProjectDetail>(project ? `/projects/${project.id}` : '/projects', { method: project ? 'PUT' : 'POST', body });
    } catch (err) {
      return setError(err instanceof Error ? err.message : 'Could not save the project');
    }
    if (!project && picture) {
      try { await sendPicture(p.id); } catch (err) {
        setMade(p);
        return setError(`The project is made, but its picture could not be saved: ${err instanceof Error ? err.message : 'try another one'}`);
      }
    }
    onSaved(p);
    onClose();
  };
  const sendPicture = (id: string) => (picture === 'none' ? api(`/projects/${id}/picture`, { method: 'DELETE' }) : picture ? apiUpload(`/projects/${id}/picture`, picture.file) : Promise.resolve());

  const tagsNow = readTags(f.tags);
  return (
    <Modal title={project ? 'Edit project' : 'New project'} onClose={() => { if (made) onSaved(made); onClose(); }} wide>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
        <div className="flex items-center gap-3">
          <ProjectPicture id={project?.id} name={f.name} avatarId={picture === 'none' ? null : project?.avatar_id} src={picture && picture !== 'none' ? picture.url : null} size="lg" />
          <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-line px-3 text-base font-medium focus-within:ring hover:bg-surface-subtle"><Camera size={16} aria-hidden />Project picture<input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} /></label>
          {(picture ? picture !== 'none' : project?.avatar_id) && <Button size="sm" onClick={() => setPicture(project?.avatar_id ? 'none' : null)}>Remove</Button>}
        </div>
        <Labeled label="Project name"><input required maxLength={200} className={fieldClass} value={f.name} onChange={(e) => set({ name: e.target.value })} /></Labeled>
        <Labeled label="Project goal"><input maxLength={1000} placeholder="What should be true when it is finished?" className={fieldClass} value={f.goal} onChange={(e) => set({ goal: e.target.value })} /></Labeled>
        <Labeled label="Description"><textarea maxLength={10000} className={cn(areaClass, 'min-h-20')} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Labeled>
        <Labeled label="Project owner">
          <select className={fieldClass} value={owner} onChange={(e) => set({ owner_id: e.target.value, moderator_ids: f.moderator_ids.filter((u) => u !== e.target.value), member_ids: f.member_ids.filter((u) => u !== e.target.value) })}>
            {people.filter((p) => p.id === wasOwner || (p.role !== 'guest' && activePeople([p]).length)).map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === me ? ' (you)' : ''}</option>)}
          </select>
        </Labeled>
        {owner !== wasOwner && <p role="status" className="text-sm text-ink-500">{project ? 'The new owner gets full access. The owner now becomes a moderator.' : 'They run the project and can edit it. You stay in it as a member.'}</p>}
        {!project && (
          <>
            <PeoplePicker label="Moderators (they help the owner run it)" people={people} value={f.moderator_ids} onChange={(moderator_ids) => set({ moderator_ids, member_ids: f.member_ids.filter((u) => !moderator_ids.includes(u)) })} exclude={[owner]} />
            <PeoplePicker label="Project members" people={people} value={f.member_ids} onChange={(member_ids) => set({ member_ids })} exclude={[owner, me, ...f.moderator_ids]} />
            <GroupPicker departments={f.department_ids} projects={f.project_ids} onChange={set} />
          </>
        )}
        {owns && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-ink-700">Privacy</legend>
            {([[false, 'Public', 'The project and its content are visible to all employees. Anyone can join.'], [true, 'Private', 'The project and its content are hidden. People join by invitation only.']] as const).map(([v, label, hint]) => (
              <label key={label} className="flex items-start gap-2 text-base"><input type="radio" name="privacy" className="mt-1" checked={f.is_private === v} onChange={() => set({ is_private: v })} /><span>{label}<span className="block text-sm text-ink-500">{hint}</span></span></label>
            ))}
          </fieldset>
        )}
        {owns && <Labeled label="Default tool"><select className={fieldClass} value={f.default_tool} onChange={(e) => set({ default_tool: e.target.value as ProjectTool })}>{TOOLS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>}
        {owns && (
          <Section title="Access permissions">
            {ASKS.map(([title, list]) => (
              <fieldset key={title} className="flex flex-col gap-2">
                <legend className="mb-1 text-base font-semibold">{title}</legend>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {list.map(([a, label, hint]) => (
                    <label key={a} className="flex flex-col gap-1">
                      <span className="text-sm font-medium text-ink-700">{label}</span>
                      <select className={fieldClass} value={f.permissions[a]} onChange={(e) => set({ permissions: { ...f.permissions, [a]: e.target.value as ProjectWho } })}>{(Object.keys(WHO) as ProjectWho[]).map((w) => <option key={w} value={w}>{WHO[w]}</option>)}</select>
                      {hint && <span className="text-sm text-ink-500">{hint}</span>}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            <div><Button size="sm" onClick={() => set({ permissions: USUAL })}>Restore default settings</Button></div>
          </Section>
        )}
        <Section title="Chat and project notifications">
          <Tick checked={f.history_for_new} onChange={(history_for_new) => set({ history_for_new })} hint="Otherwise they read what is written after they join.">New members see the earlier messages</Tick>
          <p className="text-sm font-medium text-ink-700">Write in the main chat when</p>
          {NEWS.map(([k, label]) => <Tick key={k} checked={f.notify[k]} onChange={(v) => set({ notify: { ...f.notify, [k]: v } })}>{label}</Tick>)}
        </Section>
        <Section title="Additional settings">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Labeled label="Start"><input type="date" className={fieldClass} value={f.start_date} onChange={(e) => set({ start_date: e.target.value })} /></Labeled>
            <Labeled label="End"><input type="date" min={f.start_date || undefined} className={fieldClass} value={f.due_date} onChange={(e) => set({ due_date: e.target.value })} /></Labeled>
          </div>
          <Labeled label="Tags (comma separated)"><input className={fieldClass} value={f.tags} onChange={(e) => set({ tags: e.target.value })} /></Labeled>
          {known.some((t) => !tagsNow.includes(t)) && <div className="flex flex-wrap gap-1">{known.filter((t) => !tagsNow.includes(t)).slice(0, 20).map((t) => <button key={t} type="button" className="rounded-full border border-line px-2 text-sm hover:bg-surface-subtle" onClick={() => set({ tags: [...tagsNow, t].join(', ') })}>+ {t}</button>)}</div>}
          <Labeled label="Auto-delete messages of the main chat after"><AutoDeleteSelect value={f.auto_delete} onChange={(auto_delete) => set({ auto_delete })} /></Labeled>
        </Section>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          {made ? <Button onClick={() => { onSaved(made); onClose(); }}>Continue without a picture</Button> : <Button onClick={onClose}>Cancel</Button>}
          <Button type="submit" variant="primary" loading={busy} disabled={!f.name.trim()}>{made ? 'Try the picture again' : project ? 'Save changes' : 'Create project'}</Button>
        </div>
      </form>
    </Modal>
  );
}
