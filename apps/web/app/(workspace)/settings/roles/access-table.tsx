'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Modal, Skeleton, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { ACTION_LABEL, ENTITY_LABEL, LEVEL_LABEL, type Action, type Entity, type Level, type StageAction, type Switch } from '@/lib/access';
import { ErrorState, StateBox } from '../../tasks/task-ui';
import type { Role, RolesData } from './roles-view';

const SWITCH_LABEL: Record<Switch, string> = { move: 'Move to another stage', automation: 'Manage automation', observer: 'Edit as an observer' };
const STAGE_LABEL: Record<StageAction, string> = { read: 'View', edit: 'Edit', delete: 'Delete', move: 'Move out', enter: 'Move in' };
const YES_NO = new Set<string>(['add', 'import', 'export', 'automation', 'observer']);

/** What one column of the table knows: a role as it is set, or everything one person ends up with. */
export interface AccessSet {
  levels: Partial<Record<Entity, Partial<Record<Action | Switch, Level | null>>>>;
  rights: Record<string, boolean>;
  pipelines: Record<string, Partial<Record<string, Level>>>;
  types: Record<string, Partial<Record<string, Level>>>;
  stages: Partial<Record<Entity, Record<string, Partial<Record<StageAction, Level>>>>>;
  /** Reaches everything whatever is stored (the Administrator role, owners and admins). */
  everything?: boolean;
}
export interface AccessColumn {
  id: string;
  name: string;
  note?: string;
  access: AccessSet;
}
interface Row {
  key: string;
  group: string;
  label: string;
  value: (a: AccessSet) => string;
}

const say = (action: string, level: Level | null | undefined, unset: string) => (level == null ? unset : YES_NO.has(action) ? (level === 'all' ? 'Yes' : 'No') : LEVEL_LABEL[level]);

export const roleAccess = (r: Role): AccessSet => ({
  levels: Object.fromEntries(Object.entries(r.permissions).map(([e, p]) => [e, { ...p, ...r.switches[e as Entity] }])),
  rights: r.rights,
  pipelines: r.pipeline_permissions,
  types: r.type_permissions,
  stages: r.stage_permissions,
  everything: r.system_key === 'administrator',
});

/** Every permission as one line. Lines for single pipelines and stages appear only when a column differs there. */
function rowsOf(data: RolesData, columns: AccessColumn[]): Row[] {
  const rows: Row[] = [];
  const stageRows = (e: Entity, pipelineId?: string) => {
    for (const s of data.stages[e] ?? []) {
      if ((s.pipeline_id ?? undefined) !== pipelineId) continue;
      for (const a of Object.keys(STAGE_LABEL) as StageAction[]) {
        if (!columns.some((c) => c.access.stages[e]?.[s.key]?.[a])) continue;
        const pipeline = pipelineId && data.pipelines.length > 1 ? `${data.pipelines.find((p) => p.id === pipelineId)?.name ?? 'Pipeline'}: ` : '';
        rows.push({ key: `${e}:${s.key}:${a}`, group: ENTITY_LABEL[e], label: `${pipeline}${s.name}: ${STAGE_LABEL[a]}`, value: (x) => (x.everything ? say(a, 'all', '') : say(a, x.stages[e]?.[s.key]?.[a], 'As above')) });
      }
    }
  };
  for (const e of data.entities) {
    const actions: (Action | Switch)[] = [...data.actions, ...(Object.keys(data.roles[0]?.switches[e] ?? {}) as Switch[])];
    for (const a of actions) {
      const label = a in ACTION_LABEL ? ACTION_LABEL[a as Action] : SWITCH_LABEL[a as Switch];
      rows.push({ key: `${e}:${a}`, group: ENTITY_LABEL[e], label, value: (x) => say(a, x.everything ? 'all' : x.levels[e]?.[a], a === 'move' ? 'Same as Edit' : say(a, 'none', '')) });
    }
    if (e === 'deal') {
      for (const p of data.pipelines) {
        for (const a of [...data.actions, 'move'] as (Action | 'move')[]) {
          if (!columns.some((c) => c.access.pipelines[p.id]?.[a] && c.access.pipelines[p.id][a] !== c.access.levels.deal?.[a])) continue;
          rows.push({ key: `p:${p.id}:${a}`, group: 'Deals', label: `${p.name}: ${a === 'move' ? SWITCH_LABEL.move : ACTION_LABEL[a]}`, value: (x) => say(a, x.everything ? 'all' : x.pipelines[p.id]?.[a], 'As above') });
        }
        stageRows('deal', p.id);
      }
    } else stageRows(e);
  }
  for (const t of data.record_types) {
    for (const a of [...data.actions, 'move', 'automation'] as (Action | 'move' | 'automation')[]) {
      const label = a in ACTION_LABEL ? ACTION_LABEL[a as Action] : SWITCH_LABEL[a as Switch];
      const unset = (x: AccessSet) => (a === 'move' ? 'Same as Edit' : a === 'automation' ? (x.rights.automation ? 'Yes' : 'No') : say(a, 'none', ''));
      rows.push({ key: `t:${t.id}:${a}`, group: t.name, label, value: (x) => say(a, x.everything ? 'all' : x.types[t.id]?.[a], unset(x)) });
    }
  }
  for (const [key, label] of Object.entries(data.rights)) {
    // Shown per kind of record above, which is where it is set.
    if (key !== 'automation') rows.push({ key: `r:${key}`, group: 'Settings', label, value: (x) => (x.everything || x.rights[key] ? 'Yes' : 'No') });
  }
  return rows;
}

/** Whether every word typed is somewhere in the text. */
export const matches = (query: string, text: string) => {
  const t = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((w) => t.includes(w));
};

/** Permissions down the side, roles (or one person's access) across the top. */
export function AccessTable({ data, columns, query, label }: { data: RolesData; columns: AccessColumn[]; query: string; label: string }) {
  const rows = rowsOf(data, columns).filter((r) => matches(query, `${r.group} ${r.label}`));
  if (columns.length === 0) return <StateBox title="No roles shown">Choose at least one role under “Show or hide roles”.</StateBox>;
  if (rows.length === 0) return <StateBox title="No permission matches">Try another word, like “export” or “deals view”.</StateBox>;
  return (
    // Focusable, so the keyboard can scroll it sideways.
    <div role="region" aria-label={label} tabIndex={0} className="max-h-[70vh] overflow-auto rounded-lg border border-line bg-surface focus-visible:outline-none focus-visible:ring">
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-10 bg-surface-subtle text-ink-500">
          <tr>
            <th scope="col" className="min-w-48 p-2 text-left font-medium">Permission</th>
            {columns.map((c) => (
              <th key={c.id} scope="col" className="min-w-36 p-2 text-left font-medium text-ink">
                {c.name}
                {c.note && <span className="block font-normal text-ink-500">{c.note}</span>}
              </th>
            ))}
          </tr>
        </thead>
        {[...new Set(rows.map((r) => r.group))].map((g) => (
          <tbody key={g} className="divide-y divide-line-subtle border-t border-line">
            <tr>
              <th scope="colgroup" colSpan={columns.length + 1} className="bg-surface-muted p-2 text-left font-semibold">{g}</th>
            </tr>
            {rows.filter((r) => r.group === g).map((r) => (
              <tr key={r.key}>
                <th scope="row" className="p-2 text-left font-normal">{r.label}</th>
                {columns.map((c) => {
                  const v = r.value(c.access);
                  return <td key={c.id} className={cn('p-2', (v === 'No' || v === 'No access') && 'text-ink-500')}>{v}</td>;
                })}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

interface Effective extends AccessSet {
  person: { id: string; name: string; company_role: string; active: boolean };
  from_default: boolean;
  roles: { id: string; name: string }[];
}

/** One person's roles side by side with what they add up to, worked out by the server as that person. */
export function PersonAccess({ data, query }: { data: RolesData; query: string }) {
  const [id, setId] = useState('');
  const [got, setGot] = useState<Effective | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    if (!id) return;
    setGot(null);
    setError(null);
    api<Effective>(`/access/members/${id}/effective`).then(setGot).catch(setError);
  }, [id]);
  useEffect(() => {
    // Asking for the chosen person is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    // The roles may have been edited since: `data` is new after every save.
  }, [load, data]);
  const roles = (got?.roles ?? []).flatMap((r) => data.roles.find((x) => x.id === r.id) ?? []);
  return (
    <div className="flex flex-col gap-3">
      <label className="flex max-w-sm flex-col gap-1">
        <span className="text-sm font-medium text-ink-700">Employee</span>
        <select className={fieldClass} value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">Choose a person</option>
          {data.people.filter((p) => p.active).map((p) => (
            <option key={p.id} value={p.id}>{p.name === p.email ? p.email : `${p.name} (${p.email})`}</option>
          ))}
        </select>
      </label>
      {!id ? (
        <StateBox title="Choose a person">You will see the roles they have and what those roles add up to.</StateBox>
      ) : error ? (
        <ErrorState error={error} what="access" onRetry={load} />
      ) : !got || got.person.id !== id ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          <p role="status" className="text-base text-ink-700">
            {got.everything
              ? `${got.person.name} is ${got.person.company_role === 'owner' ? 'the owner' : 'an admin'} of the company and reaches everything, whatever roles they have.`
              : got.from_default
                ? `${got.person.name} has no role of their own, so the default role holds.`
                : `${got.person.name} has ${got.roles.length === 1 ? 'one role' : `${got.roles.length} roles`}. Where roles differ, the highest level holds.`}
          </p>
          <AccessTable
            data={data}
            query={query}
            label={`Access of ${got.person.name}`}
            columns={[{ id: 'effective', name: 'What they can do', note: roles.length > 1 ? 'All roles together' : undefined, access: got }, ...roles.map((r) => ({ id: r.id, name: r.name, note: r.is_default ? 'Default role' : 'Role', access: roleAccess(r) }))]}
          />
        </>
      )}
    </div>
  );
}

/** Which roles are on screen. A choice of this browser only; hiding a role does not change it. */
export function useHiddenRoles(): [Set<string>, (id: string, hide: boolean) => void, () => void] {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  useEffect(() => {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem('crm.roles.hidden') ?? '[]');
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (Array.isArray(raw)) setHidden(new Set(raw.filter((x) => typeof x === 'string')));
    } catch {
      // A browser that keeps nothing shows every role.
    }
  }, []);
  const keep = (next: Set<string>) => {
    setHidden(next);
    try {
      localStorage.setItem('crm.roles.hidden', JSON.stringify([...next]));
    } catch {
      // Works for this visit.
    }
  };
  const set = (id: string, hide: boolean) => {
    const next = new Set(hidden);
    if (hide) next.add(id);
    else next.delete(id);
    keep(next);
  };
  return [hidden, set, () => keep(new Set())];
}

export function RolesShown({ roles, hidden, onChange, onShowAll }: { roles: Role[]; hidden: Set<string>; onChange: (id: string, hide: boolean) => void; onShowAll: () => void }) {
  const n = roles.filter((r) => hidden.has(r.id)).length;
  return (
    <details className="relative" onKeyDown={(e) => {
      if (e.key !== 'Escape' || !e.currentTarget.open) return;
      e.currentTarget.open = false;
      e.currentTarget.querySelector('summary')?.focus();
    }}>
      <summary className="flex h-9 cursor-pointer list-none items-center rounded-md border border-line bg-surface px-3 text-base hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring">
        Show or hide roles{n ? ` (${n} hidden)` : ''}
      </summary>
      <div className="absolute right-0 z-20 mt-1 flex max-h-72 w-64 flex-col gap-2 overflow-y-auto rounded-md border border-line bg-surface p-3 shadow-md">
        {roles.map((r) => (
          <label key={r.id} className="flex items-center gap-2 text-base">
            <input type="checkbox" checked={!hidden.has(r.id)} onChange={(e) => onChange(r.id, !e.target.checked)} />
            {r.name}
          </label>
        ))}
        {n > 0 && <Button size="sm" onClick={onShowAll}>Show all</Button>}
      </div>
    </details>
  );
}

/** Asks for a role's name: a new name for it, or the name of its copy. */
export function RoleNameDialog({ title, start, action, onSave, onClose }: { title: string; start: string; action: string; onSave: (name: string) => Promise<string | null>; onClose: () => void }) {
  const [name, setName] = useState(start);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          const problem = await onSave(name.trim());
          setBusy(false);
          if (problem === null) onClose();
          else setError(problem);
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">Role name</span>
          <input className={fieldClass} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </label>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!name.trim() || name.trim() === start.trim() && action === 'Rename'}>{action}</Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Everything on, or everything off, in a role being edited: general levels, switches, the company's own record types and settings. Rules for
 * single pipelines and stages are taken off, because they would still say something else. Nothing is saved yet.
 */
export function withAll(role: Role, data: RolesData, on: boolean): Role {
  const level: Level = on ? 'all' : 'none';
  return {
    ...role,
    permissions: Object.fromEntries(data.entities.map((e) => [e, Object.fromEntries(data.actions.map((a) => [a, level]))])) as Role['permissions'],
    switches: Object.fromEntries(data.entities.map((e) => [e, Object.fromEntries(Object.keys(role.switches[e] ?? {}).map((k) => [k, k === 'move' ? null : level]))])) as Role['switches'],
    stage_permissions: {},
    pipeline_permissions: {},
    type_permissions: Object.fromEntries(data.record_types.map((t) => [t.id, on ? Object.fromEntries([...data.actions, 'automation'].map((a) => [a, level])) : { automation: level }])) as Role['type_permissions'],
    rights: Object.fromEntries(Object.keys(data.rights).map((k) => [k, on])),
  };
}
