'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Button, fieldBase, fieldClass, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { activePeople, api, personById, type Person, type TemplateAccess } from '@/lib/tasks';

const keyOf = (a: { type: string; id: string | null }) => `${a.type}:${a.id ?? ''}`;
const KIND: Record<TemplateAccess['type'], string> = { everyone: '', user: '', department: 'department', project: 'project' };
const SHOWN = 20;

/** Who may use a template and who may change it (20883624): all employees, people, departments and projects, each with full or read-only access. */
export function TemplateAccessDialog({ title, value, people, onClose, onDone }: { title: string; value: TemplateAccess[]; people: Person[]; onClose: () => void; onDone: (v: TemplateAccess[]) => Promise<void> | void }) {
  const [list, setList] = useState(value);
  const [choices, setChoices] = useState<{ departments: { id: string; name: string }[]; projects: { id: string; name: string }[] }>({ departments: [], projects: [] });
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<typeof choices>('/task-templates/choices').then(setChoices).catch((e) => setError(e instanceof Error ? e.message : 'The departments and projects could not be loaded')); }, []);
  const word = q.trim().toLowerCase();
  const has = new Set(list.map(keyOf));
  const groups: [string, TemplateAccess[]][] = [
    ['Groups', [{ type: 'everyone', id: null, name: 'All employees', level: 'read' }]],
    ['Employees', activePeople(people).map((p) => ({ type: 'user', id: p.id, name: p.name, level: 'read' }))],
    ['Departments', choices.departments.map((d) => ({ type: 'department', ...d, level: 'read' }))],
    ['Projects', choices.projects.map((p) => ({ type: 'project', ...p, level: 'read' }))],
  ];
  const found = groups.map(([t, l]) => [t, l.filter((a) => !has.has(keyOf(a)) && (!word || a.name!.toLowerCase().includes(word)))] as const).filter(([, l]) => l.length);
  const done = async () => {
    setBusy(true);
    try { await onDone(list); onClose(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save'); } finally { setBusy(false); }
  };
  return (
    <Modal title={title} onClose={onClose} wide>
      <p className="text-base text-ink-500">Full access: change and delete the template. Read only: see it and create tasks from it. Its author and admins always have full access, and so do roles with that permission.</p>
      {list.length === 0 && <p className="text-base">Only its author, admins and roles with permission for all templates can use it.</p>}
      <ul className="divide-y divide-line">
        {list.map((a) => (
          <li key={keyOf(a)} className="flex flex-wrap items-center gap-2 py-2 text-base">
            <span className="min-w-0 flex-1 break-words">{a.type === 'user' ? personById(people, a.id)?.name ?? 'Someone who has left' : a.name}{KIND[a.type] && <span className="text-ink-500"> · {KIND[a.type]}</span>}</span>
            <select aria-label={`Access of ${a.type === 'user' ? personById(people, a.id)?.name : a.name}`} className={cn(fieldBase, 'px-2')} value={a.level} onChange={(e) => setList(list.map((x) => (keyOf(x) === keyOf(a) ? { ...x, level: e.target.value as 'full' | 'read' } : x)))}>
              <option value="read">Read only</option>
              <option value="full">Full access</option>
            </select>
            <button type="button" aria-label={`Take access from ${a.type === 'user' ? personById(people, a.id)?.name : a.name}`} className="inline-flex h-7 w-7 items-center justify-center rounded text-ink-500 hover:bg-surface-muted" onClick={() => setList(list.filter((x) => keyOf(x) !== keyOf(a)))}><X size={14} aria-hidden /></button>
          </li>
        ))}
      </ul>
      {adding ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <input type="search" autoFocus aria-label="Find who gets access" placeholder="Find a person, department or project" className={fieldClass} value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="flex max-h-60 flex-col gap-2 overflow-y-auto">
            {found.map(([t, l]) => (
              <div key={t} role="group" aria-label={t}>
                <p className="text-sm font-medium text-ink-700">{t}</p>
                {l.slice(0, SHOWN).map((a) => <button key={keyOf(a)} type="button" className="block w-full rounded px-2 py-1 text-left text-base hover:bg-surface-subtle" onClick={() => setList([...list, a])}>{a.name}</button>)}
                {l.length > SHOWN && <p className="text-sm text-ink-500">{l.length - SHOWN} more. Type a name to find them.</p>}
              </div>
            ))}
            {!found.length && <p className="text-base text-ink-500">Nobody else has that name.</p>}
          </div>
        </div>
      ) : <Button size="sm" className="self-start" onClick={() => setAdding(true)}>+ Add</Button>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void done()}>Done</Button></div>
    </Modal>
  );
}
