'use client';

import { useState } from 'react';
import { Button, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { readTags } from '@/lib/task-form';
import { api, type Person, type ProjectAction, type ProjectDetail, type ProjectWho } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { PeoplePicker } from './PeoplePicker';
import { areaClass, Tick } from './TaskFields';

const ASKS: [ProjectAction, string][] = [['view', 'See all tasks'], ['create', 'Add tasks'], ['move', 'Move cards on the board'], ['edit', 'Change any task and manage sprints'], ['delete', 'Delete tasks'], ['invite', 'Add people']];
const WHO: Record<ProjectWho, string> = { all: 'Everyone in the project', moderators: 'Owner and moderators', owner: 'Only the owner' };
const USUAL: Record<ProjectAction, ProjectWho> = { view: 'all', create: 'all', move: 'all', edit: 'moderators', delete: 'moderators', invite: 'moderators' };

/** Makes a project, or changes one (TSK-03, TSK-18). Who may do what, and whether it is private, is for its owner. */
export function ProjectForm({ project, people, me, onClose, onSaved }: { project?: ProjectDetail; people: Person[]; me: string; onClose: () => void; onSaved: (p: ProjectDetail) => void }) {
  const owner = !project || project.can.permissions;
  const [f, setF] = useState({
    name: project?.name ?? '', goal: project?.goal ?? '', description: project?.description ?? '', start_date: project?.start_date ?? '', due_date: project?.due_date ?? '', tags: project?.tags.join(', ') ?? '',
    is_private: project?.is_private ?? false, permissions: project?.permissions ?? USUAL, member_ids: [] as string[], moderator_ids: [] as string[],
  });
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const save = async () => {
    setError('');
    const body = {
      name: f.name, goal: f.goal || null, description: f.description || null, start_date: f.start_date || null, due_date: f.due_date || null, tags: readTags(f.tags),
      ...(owner ? { is_private: f.is_private, permissions: f.permissions } : {}),
      ...(project ? {} : { member_ids: f.member_ids, moderator_ids: f.moderator_ids }),
    };
    try {
      const p = await api<ProjectDetail>(project ? `/projects/${project.id}` : '/projects', { method: project ? 'PUT' : 'POST', body });
      onSaved(p);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the project');
    }
  };
  return (
    <Modal title={project ? 'Edit project' : 'New project'} onClose={onClose} wide>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
        <Labeled label="Project name"><input required maxLength={200} className={fieldClass} value={f.name} onChange={(e) => set({ name: e.target.value })} /></Labeled>
        <Labeled label="Goal"><input maxLength={1000} placeholder="What should be true when it is finished?" className={fieldClass} value={f.goal} onChange={(e) => set({ goal: e.target.value })} /></Labeled>
        <Labeled label="Description"><textarea maxLength={10000} className={cn(areaClass, 'min-h-20')} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Labeled>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Labeled label="Start"><input type="date" className={fieldClass} value={f.start_date} onChange={(e) => set({ start_date: e.target.value })} /></Labeled>
          <Labeled label="End"><input type="date" min={f.start_date || undefined} className={fieldClass} value={f.due_date} onChange={(e) => set({ due_date: e.target.value })} /></Labeled>
          <Labeled label="Tags (comma separated)"><input className={fieldClass} value={f.tags} onChange={(e) => set({ tags: e.target.value })} /></Labeled>
        </div>
        {!project && (
          <>
            <PeoplePicker label="Moderators (they help you run it)" people={people} value={f.moderator_ids} onChange={(moderator_ids) => set({ moderator_ids, member_ids: f.member_ids.filter((u) => !moderator_ids.includes(u)) })} exclude={[me]} />
            <PeoplePicker label="Members" people={people} value={f.member_ids} onChange={(member_ids) => set({ member_ids })} exclude={[me, ...f.moderator_ids]} />
          </>
        )}
        {owner && <Tick checked={f.is_private} onChange={(is_private) => set({ is_private })} hint="Only its members can find it and see its tasks.">Private project</Tick>}
        {owner && (
          <details className="rounded-md border border-line p-3">
            <summary className="text-base font-medium">Who may do what</summary>
            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
              {ASKS.map(([a, label]) => (
                <Labeled key={a} label={label}>
                  <select className={fieldClass} value={f.permissions[a]} onChange={(e) => set({ permissions: { ...f.permissions, [a]: e.target.value as ProjectWho } })}>
                    {(Object.keys(WHO) as ProjectWho[]).map((w) => <option key={w} value={w}>{WHO[w]}</option>)}
                  </select>
                </Labeled>
              ))}
            </div>
          </details>
        )}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!f.name.trim()}>{project ? 'Save' : 'Create project'}</Button></div>
      </form>
    </Modal>
  );
}
