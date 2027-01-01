'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { RowMenu } from '@/components/crm/RowMenu';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { refreshAccess } from '@/lib/access';
import { activePeople, api, personById, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../task-ui';

type MemberType = 'user' | 'department' | 'project' | 'group';
interface Member { type: MemberType; id: string; name: string | null }
interface Role { id: string; name: string; system_key: 'full' | 'supervisor' | 'employee' | null; rights: Record<string, boolean>; members: Member[] }
interface Named { id: string; name: string }
interface Data { roles: Role[]; groups: { section: string; title: string; rights: Record<string, string> }[]; predefined: Named[]; departments: Named[]; projects: Named[] }

const ABOUT: Record<string, string> = {
  full: 'Any action with tasks, and these permissions. Owners and admins always have it.',
  supervisor: 'Heads of departments have it automatically. They always see, edit and pass on their people’s tasks, whatever is set here.',
  employee: 'Everyone has it automatically. Without the view permissions, people see only the tasks they take part in.',
};
const keyOf = (m: { type: string; id: string }) => `${m.type}:${m.id}`;

/** Access permissions of tasks (TSK-14): one column of roles, and what the chosen one allows. */
export function TaskAccessView() {
  const { people } = useTaskBasics();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [active, setActive] = useState<string | null>(null);
  const [rights, setRights] = useState<Record<string, boolean>>({});
  const [members, setMembers] = useState<Member[]>([]);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [naming, setNaming] = useState<{ role?: Role; copy?: Role } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [busy, once] = useOnce();

  const show = useCallback((r: Role) => { setActive(r.id); setRights(r.rights); setMembers(r.members); }, []);
  const load = useCallback(() => {
    api<Data>('/task-roles').then((d) => { setData(d); show(d.roles.find((r) => r.system_key === 'employee') ?? d.roles[0]); setError(null); }).catch(setError);
  }, [show]);
  useEffect(load, [load]);

  const role = data?.roles.find((r) => r.id === active);
  const full = role?.system_key === 'full';
  const dirty = !!role && (Object.keys(rights).some((k) => !!rights[k] !== !!role.rights[k]) || members.map(keyOf).sort().join() !== role.members.map(keyOf).sort().join());
  /** Takes the answer of a change; someone who took the permission from themselves is shown the door. */
  const take = (r: Data & { id?: string; out_of_reach?: boolean }, open?: string) => {
    void refreshAccess();
    if (r.out_of_reach) return load();
    setData(r);
    show(r.roles.find((x) => x.id === (open ?? active)) ?? r.roles[r.roles.length - 1]);
  };
  const fail = (e: unknown) => setNote({ text: e instanceof Error ? e.message : 'Could not save', bad: true });
  const choose = async (r: Role) => {
    if (r.id === active) return;
    if (dirty && !(await confirmAction(`Leave “${role!.name}” without saving your changes?`))) return;
    setNote(null);
    show(r);
  };
  const save = async () => {
    try {
      take(await api<Data>(`/task-roles/${role!.id}`, { method: 'PUT', body: { ...(full ? {} : { rights }), ...(role!.system_key === 'employee' ? {} : { members: members.map(({ type, id }) => ({ type, id })) }) } }));
      setNote({ text: 'Saved. It holds from now on.' });
    } catch (e) {
      fail(e);
    }
  };
  const remove = async (r: Role) => {
    if (!(await confirmAction(`Delete the role “${r.name}”? People keep what their other roles allow.`))) return;
    api<Data>(`/task-roles/${r.id}`, { method: 'DELETE' }).then((d) => take(d, d.roles?.[0]?.id)).catch(fail);
  };

  return (
    <div className="mx-auto flex w-full max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/tasks" className="text-sm text-primary hover:underline">← Tasks</Link>
          <h1 className="text-3xl font-semibold">Access permissions</h1>
          <p className="text-base text-ink-500">Who can see, change, assign and delete tasks. A person with several roles has everything any of them allows. Projects have permissions of their own.</p>
        </div>
        {data && <Button variant="primary" onClick={() => setNaming({})}>Create role</Button>}
      </div>
      {error ? <ErrorState error={error} what="access permissions" onRetry={load} /> : !data || !role ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading access permissions…</div> : (
        <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-3">
          <nav aria-label="Roles" className="flex flex-col gap-2">
            {data.roles.map((r) => (
              <div key={r.id} className={cn('flex items-center gap-2 rounded-lg border bg-surface px-3 py-2', r.id === active ? 'border-primary' : 'border-line')}>
                <button type="button" aria-current={r.id === active} className="min-w-0 flex-1 text-left" onClick={() => void choose(r)}>
                  <span className="block break-words text-md font-semibold">{r.name}</span>
                  <span className="block text-sm text-ink-500">{r.system_key === 'employee' ? 'All employees' : r.members.length ? `Given to ${r.members.length}` : r.system_key === 'supervisor' ? 'Heads of departments' : r.system_key === 'full' ? 'Owners and admins' : 'Given to nobody yet'}</span>
                </button>
                <RowMenu name={r.name} actions={[
                  { label: 'Copy', onSelect: () => setNaming({ copy: r }) },
                  { label: 'Rename', onSelect: () => setNaming({ role: r }) },
                  ...(r.system_key ? [] : [{ label: 'Delete', danger: true, onSelect: () => void remove(r) }]),
                ]} />
              </div>
            ))}
            {data.roles.length === 3 && <StateBox title="No roles of your own yet">The three standard ones suit most companies. Copy one to change only what you need.</StateBox>}
          </nav>
          <div className="flex min-w-0 flex-col gap-4 md:col-span-2">
            <section aria-labelledby="who-h" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
              <h2 id="who-h" className="text-md font-semibold">Who has “{role.name}”</h2>
              {role.system_key && <p className="text-base text-ink-700">{ABOUT[role.system_key]}</p>}
              {role.system_key !== 'employee' && (
                <div className="flex flex-wrap items-center gap-2">
                  {members.map((m) => (
                    <span key={keyOf(m)} className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-1 text-sm">
                      {m.type === 'user' ? personById(people, m.id)?.name ?? 'Someone who has left' : m.name}
                      {m.type !== 'user' && m.type !== 'group' && <span className="text-ink-500">· {m.type}</span>}
                      <button type="button" aria-label={`Take the role from ${m.name ?? personById(people, m.id)?.name ?? 'this person'}`} className="inline-flex h-5 w-5 items-center justify-center rounded text-ink-500 hover:bg-surface-muted" onClick={() => setMembers(members.filter((x) => x !== m))}><X size={12} aria-hidden /></button>
                    </span>
                  ))}
                  <Button size="sm" onClick={() => setChoosing(true)}><Plus size={14} aria-hidden /> Add</Button>
                </div>
              )}
            </section>
            {data.groups.map((g, i) => (
              <fieldset key={g.title + i} disabled={full} className="rounded-lg border border-line bg-surface p-4">
                <legend className="px-1 text-md font-semibold">{g.section === g.title ? g.title : `${g.section} · ${g.title.toLowerCase()}`}</legend>
                <div className="flex flex-col divide-y divide-line">
                  {Object.entries(g.rights).map(([k, label]) => (
                    <label key={k} className="flex items-center justify-between gap-3 py-2 text-base">
                      {label}
                      <input type="checkbox" role="switch" className="h-4 w-4 shrink-0" checked={full || !!rights[k]} onChange={(e) => setRights({ ...rights, [k]: e.target.checked })} />
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-line bg-surface p-2">
              <span role={note?.bad ? 'alert' : 'status'} className={cn('flex-1 text-base', note?.bad ? 'text-danger-text' : 'text-ink-500')}>{note?.bad ? note.text : dirty ? 'You have changes that are not saved.' : note?.text}</span>
              {dirty && <Button onClick={() => { show(role); setNote(null); }}>Cancel</Button>}
              <Button variant="primary" disabled={!dirty} loading={busy} onClick={() => void once(save)}>Save</Button>
            </div>
          </div>
        </div>
      )}
      {naming && data && (
        <NameDialog
          title={naming.role ? 'Rename role' : naming.copy ? `Copy “${naming.copy.name}”` : 'Create role'} start={naming.role?.name ?? (naming.copy ? `${naming.copy.name} (copy)` : '')} onClose={() => setNaming(null)}
          onSave={async (name) => {
            if (naming.role) take(await api<Data>(`/task-roles/${naming.role.id}`, { method: 'PUT', body: { name } }), naming.role.id);
            else { const r = await api<Data & { id: string }>('/task-roles', { method: 'POST', body: { name, copy_of: naming.copy?.id } }); take(r, r.id); }
            setNote(null);
          }}
        />
      )}
      {choosing && data && <ChooseDialog data={data} people={people} members={members} onClose={() => setChoosing(false)} onAdd={(m) => setMembers([...members, m])} onTake={(k) => setMembers(members.filter((x) => keyOf(x) !== k))} />}
    </div>
  );
}

function NameDialog({ title, start, onClose, onSave }: { title: string; start: string; onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState(start);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  return (
    <Modal title={title} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => { try { await onSave(name.trim()); onClose(); } catch (err) { setError(err instanceof Error ? err.message : 'Could not save'); } }); }}>
        <Labeled label="Name of the role"><input required maxLength={100} className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} /></Labeled>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>Save</Button></div>
      </form>
    </Modal>
  );
}

const SHOWN = 30;
/** People, departments, projects and predefined groups in one searchable list. */
function ChooseDialog({ data, people, members, onClose, onAdd, onTake }: { data: Data; people: Person[]; members: Member[]; onClose: () => void; onAdd: (m: Member) => void; onTake: (key: string) => void }) {
  const [q, setQ] = useState('');
  const word = q.trim().toLowerCase();
  const all: [string, Member[]][] = [
    ['Groups', data.predefined.map((g) => ({ type: 'group', ...g }))],
    ['Employees', activePeople(people).map((p) => ({ type: 'user', id: p.id, name: p.name }))],
    ['Departments', data.departments.map((d) => ({ type: 'department', ...d }))],
    ['Projects', data.projects.map((p) => ({ type: 'project', ...p }))],
  ];
  const found = all.map(([t, list]) => [t, list.filter((m) => !word || m.name!.toLowerCase().includes(word))] as const).filter(([, l]) => l.length);
  const on = new Set(members.map(keyOf));
  return (
    <Modal title="Give this role to" onClose={onClose}>
      <input type="search" aria-label="Find a person, department or project" placeholder="Find a person, department or project" className={fieldClass} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="flex max-h-96 flex-col gap-3 overflow-y-auto">
        {found.map(([t, list]) => (
          <fieldset key={t} className="flex flex-col gap-1">
            <legend className="text-sm font-medium text-ink-700">{t}</legend>
            {list.slice(0, SHOWN).map((m) => (
              <label key={keyOf(m)} className="flex items-center gap-2 text-base">
                <input type="checkbox" className="h-4 w-4" checked={on.has(keyOf(m))} onChange={() => (on.has(keyOf(m)) ? onTake(keyOf(m)) : onAdd(m))} />
                {m.name}
              </label>
            ))}
            {list.length > SHOWN && <p className="text-sm text-ink-500">{list.length - SHOWN} more. Type a name to find them.</p>}
          </fieldset>
        ))}
        {!found.length && <p className="text-base text-ink-500">Nothing has that name.</p>}
      </div>
      <div className="flex justify-end"><Button variant="primary" onClick={onClose}>Done</Button></div>
    </Modal>
  );
}
