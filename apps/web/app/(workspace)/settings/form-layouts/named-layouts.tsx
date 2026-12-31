'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, confirmAction, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { refreshFormLayouts, type RecordKind } from '@/lib/form-layouts';
import { activePeople, type Person } from '@/lib/tasks';
import { ErrorState } from '../../tasks/task-ui';

export interface NamedLayout {
  id: string;
  name: string;
  pipeline_id: string | null;
  for_everyone: boolean;
  user_ids: string[];
  department_ids: string[];
}
interface Listed {
  layouts: NamedLayout[];
  max: number;
}

/** The layouts an admin made for chosen employees (ADM-13): add, hand out, rename, delete, and open one to arrange its fields. */
export function NamedLayouts({ entity, pipelines, pipelineId, openId, onOpen }: { entity: RecordKind; pipelines: { id: string; name: string }[]; pipelineId: string; openId: string | null; onOpen: (l: NamedLayout | null) => void }) {
  const [data, setData] = useState<Listed | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<NamedLayout | 'new' | null>(null);
  const [problem, setProblem] = useState('');

  const load = useCallback(() => {
    Promise.all([api<Listed>(`/form-layouts/named?entity=${entity}`), api<{ people: Person[] }>('/people'), api<{ departments: { id: string; name: string }[] }>('/departments')])
      .then(([d, p, dep]) => {
        setDepartments(dep.departments);
        setData(d);
        setPeople(activePeople(p.people));
        setError(null);
      })
      .catch(setError);
  }, [entity]);
  useEffect(() => {
    // Loading the layouts when the kind of record changes is what this effect is for.
    load();
  }, [load]);

  const who = (l: NamedLayout) => {
    if (l.for_everyone) return 'Everyone';
    const names = [
      ...l.department_ids.map((id) => departments.find((d) => d.id === id)?.name ?? 'Department'),
      ...l.user_ids.map((id) => people.find((p) => p.id === id)?.name ?? 'Former member'),
    ];
    return names.length === 0 ? 'Nobody yet' : names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
  };
  const remove = async (l: NamedLayout) => {
    if (!(await confirmAction(`Delete the layout “${l.name}”? The people who have it go back to the layout they had without it. No record changes.`))) return;
    setProblem('');
    try {
      setData(await api<Listed>(`/form-layouts/named/${l.id}`, { method: 'DELETE' }));
      refreshFormLayouts();
      if (openId === l.id) onOpen(null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not delete the layout');
    }
  };

  return (
    <section aria-labelledby="named-layouts" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="named-layouts" className="text-md font-semibold">Layouts for chosen people</h2>
          <p className="text-sm text-ink-500">Give a team a form with only the fields it needs. They can switch to the standard layout on the form at any time.</p>
        </div>
        <Button disabled={!data || data.layouts.length >= data.max} onClick={() => setEditing('new')}>New layout</Button>
      </div>
      {data && data.layouts.length >= data.max && <p className="text-sm text-ink-500">You have reached the limit of {data.max} layouts. Delete one to add another.</p>}
      {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
      {error ? (
        <ErrorState error={error} what="layouts" onRetry={load} />
      ) : !data ? (
        <Skeleton className="h-10 w-full" />
      ) : data.layouts.length === 0 ? (
        <p className="text-sm text-ink-500">None yet. Everyone sees the company layout{entity === 'deal' ? ' of the pipeline' : ''}, or their own.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {data.layouts.map((l) => (
            <li key={l.id} className={cn('flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-2', openId === l.id && 'bg-surface-muted')}>
              <span className="min-w-40 flex-1">
                <span className="font-medium">{l.name}</span>
                <span className="block text-sm text-ink-500">
                  {entity === 'deal' ? `${l.pipeline_id ? (pipelines.find((p) => p.id === l.pipeline_id)?.name ?? 'Pipeline') : 'Every pipeline'} · ` : ''}
                  {who(l)}
                </span>
              </span>
              <Button size="sm" aria-pressed={openId === l.id} aria-label={`Arrange the fields of ${l.name}`} onClick={() => onOpen(openId === l.id ? null : l)}>{openId === l.id ? 'Back to the company layout' : 'Arrange fields'}</Button>
              <Button size="sm" aria-label={`Name and people of ${l.name}`} onClick={() => setEditing(l)}>Name and people</Button>
              <Button size="sm" variant="danger" aria-label={`Delete ${l.name}`} onClick={() => void remove(l)}>Delete</Button>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <LayoutDialog
          entity={entity}
          layout={editing === 'new' ? null : editing}
          people={people}
          departments={departments}
          pipelines={pipelines}
          pipelineId={pipelineId}
          onClose={() => setEditing(null)}
          onSaved={(d, id) => {
            setData(d);
            setEditing(null);
            refreshFormLayouts();
            const made = id && d.layouts.find((l) => l.id === id);
            if (made) onOpen(made);
          }}
        />
      )}
    </section>
  );
}

function LayoutDialog({ entity, layout, people, departments, pipelines, pipelineId, onClose, onSaved }: { entity: RecordKind; layout: NamedLayout | null; people: Person[]; departments: { id: string; name: string }[]; pipelines: { id: string; name: string }[]; pipelineId: string; onClose: () => void; onSaved: (d: Listed, id?: string) => void }) {
  const [name, setName] = useState(layout?.name ?? '');
  const [pipeline, setPipeline] = useState(pipelineId);
  const [everyone, setEveryone] = useState(layout?.for_everyone ?? false);
  const [picked, setPicked] = useState<Set<string>>(new Set(layout?.user_ids ?? []));
  const [find, setFind] = useState('');
  const [teams, setTeams] = useState<string[]>(layout?.department_ids ?? []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = people.filter((p) => p.name.toLowerCase().includes(find.trim().toLowerCase()));

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    // People who left are dropped from the list when it is saved.
    const body = { name, for_everyone: everyone, user_ids: people.filter((p) => picked.has(p.id)).map((p) => p.id), department_ids: teams };
    try {
      if (layout) onSaved(await api<Listed>(`/form-layouts/named/${layout.id}`, { method: 'PUT', body }));
      else {
        const d = await api<Listed & { id: string }>('/form-layouts/named', { method: 'POST', body: { ...body, entity, pipeline_id: entity === 'deal' && pipeline ? pipeline : undefined } });
        onSaved(d, d.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the layout');
      setBusy(false);
    }
  };
  return (
    <Modal title={layout ? 'Name and people' : 'New layout'} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Labeled label="Name of the layout">
          <input className={fieldClass} value={name} maxLength={60} placeholder="Call centre" onChange={(e) => setName(e.target.value)} />
        </Labeled>
        {!layout && entity === 'deal' && pipelines.length > 1 && (
          <Labeled label="Pipeline">
            <select className={fieldClass} value={pipeline} onChange={(e) => setPipeline(e.target.value)}>
              <option value="">Every pipeline</option>
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </Labeled>
        )}
        <label className="flex items-center gap-2 text-base">
          <input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />
          Everyone, including people who join later
        </label>
        {departments.length > 0 && (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-medium text-ink-700">Departments that get it, with the departments under them ({teams.length})</legend>
            <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border border-line p-2">
              {departments.map((d) => (
                <label key={d.id} className="flex items-center gap-2 text-base">
                  <input type="checkbox" checked={teams.includes(d.id)} onChange={(e) => setTeams(e.target.checked ? [...teams, d.id] : teams.filter((x) => x !== d.id))} />
                  {d.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {!everyone && (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium text-ink-700">People who get it ({picked.size})</legend>
            {people.length > 8 && <input type="search" aria-label="Search people" placeholder="Search people" className={fieldClass} value={find} onChange={(e) => setFind(e.target.value)} />}
            <div className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-md border border-line p-2">
              {shown.length === 0 && <p className="text-sm text-ink-500">Nobody matches.</p>}
              {shown.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-base">
                  <input
                    type="checkbox"
                    checked={picked.has(p.id)}
                    onChange={(e) => {
                      const next = new Set(picked);
                      if (e.target.checked) next.add(p.id);
                      else next.delete(p.id);
                      setPicked(next);
                    }}
                  />
                  {p.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {!layout && <p className="text-sm text-ink-500">It starts as a copy of the company layout. Next you arrange its fields.</p>}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>{layout ? 'Save' : 'Create layout'}</Button>
        </div>
      </form>
    </Modal>
  );
}
