'use client';

import { useEffect, useState } from 'react';
import { fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { useGuest } from '@/lib/session';
import { activePeople, api, peopleIn, toIstInput, type Person, type Project } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

/** One line to add a task: type and press Enter, with who, when and where beside it (design screen 07). */
export function QuickAdd({ people, me, projects, projectId, onAdded, onError }: { people: Person[]; me: string; projects: Project[]; projectId?: string; onAdded: () => void; onError: (m: string) => void }) {
  const [title, setTitle] = useState('');
  const [who, setWho] = useState('');
  const [day, setDay] = useState('');
  // The company's usual deadline stands in the field from the start, as in the full form.
  const [usual, setUsual] = useState('');
  useEffect(() => {
    api<{ deadline: string | null }>('/tasks/defaults').then((d) => { const v = toIstInput(d.deadline).slice(0, 10); setUsual(v); setDay((cur) => cur || v); }).catch(() => {});
  }, []);
  const [project, setProject] = useState('');
  const guest = useGuest();
  // A guest's task is always in a project.
  const inProject = projectId ?? (project || (guest ? projects[0]?.id ?? '' : ''));
  const choices = activePeople(peopleIn(people, inProject));
  const doer = who && choices.some((p) => p.id === who) ? who : '';
  const [busy, once] = useOnce();
  const add = async () => {
    if (!title.trim()) return;
    try {
      await api('/tasks', { method: 'POST', body: { title: title.trim(), responsible_id: doer || undefined, deadline: day ? `${day}T19:00:00+05:30` : undefined, project_id: inProject || undefined } });
      setTitle('');
      setDay(usual);
      onError('');
      onAdded();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not add the task');
    }
  };
  const small = cn(fieldBase, 'min-w-0 px-2 text-sm');
  return (
    <form className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface p-2" onSubmit={(e) => { e.preventDefault(); void once(add); }}>
      <input value={title} maxLength={500} aria-busy={busy} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task and press Enter" aria-label="Quick add task" className="h-9 min-w-48 flex-1 rounded-md px-2 text-base focus-visible:outline-none focus-visible:ring" />
      <select aria-label="Responsible" className={small} value={doer || me} onChange={(e) => setWho(e.target.value)}>
        {choices.map((p) => <option key={p.id} value={p.id}>{p.id === me ? 'Responsible: me' : p.name}</option>)}
      </select>
      <input type="date" aria-label="Deadline" title="Deadline" className={small} value={day} onChange={(e) => setDay(e.target.value)} />
      {!projectId && (
        <select aria-label="Project" className={cn(small, 'max-w-48')} value={inProject} onChange={(e) => setProject(e.target.value)}>
          {!guest && <option value="">Project</option>}
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
    </form>
  );
}
