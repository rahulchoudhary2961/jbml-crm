'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { ACTION_LABEL, ENTITY_LABEL, LEVEL_LABEL, refreshAccess, type Action, type Entity, type Level } from '@/lib/access';
import { isAdmin, useMe } from '@/lib/session';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Role {
  id: string;
  name: string;
  system_key: string | null;
  is_default: boolean;
  rights: Record<string, boolean>;
  permissions: Record<Entity, Record<Action, Level>>;
  /** Deal permissions that differ for one pipeline (CRM-36): only the overrides; anything missing follows the general deal level. */
  pipeline_permissions: Record<string, Partial<Record<Action, Level>>>;
  /** Levels on a company's own record types (CRM-47): there's no general "item" row above these to fall back on, so a type with
   * nothing here is "none", not "as above". */
  type_permissions: Record<string, Partial<Record<Action, Level>>>;
  member_ids: string[];
}
interface Person {
  id: string;
  name: string;
  email: string;
  company_role: string;
  active: boolean;
  role_ids: string[];
}
interface RolesData {
  roles: Role[];
  pipelines: { id: string; name: string; is_default: boolean }[];
  record_types: { id: string; name: string }[];
  people: Person[];
  entities: Entity[];
  actions: Action[];
  levels: Level[];
  rights: Record<string, string>;
}

const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
const YES_NO: Action[] = ['add', 'import', 'export'];

/**
 * Roles and permissions for CRM (ADM-05), after Bitrix24's CRM access permissions: for each kind of record a role
 * sets what its people may view, add, edit, delete, import and export, and how far: their own records, those marked
 * visible to everyone, or all. Several roles add up (the highest level wins). Owners and admins always reach everything.
 * A change applies on the person's very next request.
 */
export function RolesView() {
  const me = useMe();
  const admin = isAdmin(me);
  const [data, setData] = useState<RolesData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Role | null>(null);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [newName, setNewName] = useState('');
  const [busy, once] = useOnce();

  const apply = useCallback((d: RolesData, keep?: string | null) => {
    setData(d);
    setActiveId((cur) => {
      const want = keep ?? cur;
      return d.roles.some((r) => r.id === want) ? want : (d.roles.find((r) => r.is_default) ?? d.roles[0])?.id ?? null;
    });
    // What people see elsewhere follows at once.
    void refreshAccess().catch(() => {});
  }, []);

  const load = useCallback(() => {
    api<RolesData>('/access/roles')
      .then((d) => {
        apply(d);
        setError(null);
      })
      .catch(setError);
  }, [apply]);
  useEffect(() => {
    // Only an owner or admin can open this; others get the no-access state below. Asking before we know who this is
    // means a server that cannot be reached shows as an error, not as loading for ever.
    if (!me || admin) load();
  }, [me, admin, load]);

  const active = data?.roles.find((r) => r.id === activeId) ?? null;
  useEffect(() => {
    setDraft(active ? { ...active, permissions: structuredClone(active.permissions), pipeline_permissions: structuredClone(active.pipeline_permissions ?? {}), type_permissions: structuredClone(active.type_permissions ?? {}), rights: { ...active.rights } } : null);
    setDirty(false);
  }, [active]);

  const locked = draft?.system_key === 'administrator';
  const set = (entity: Entity, action: Action, level: Level) => {
    setDraft((d) => (d ? { ...d, permissions: { ...d.permissions, [entity]: { ...d.permissions[entity], [action]: level } } } : d));
    setDirty(true);
    setMessage('');
  };
  /** One cell of the "Deals by pipeline" table; null puts the pipeline back on the role's general deal level. */
  const setPipeline = (pipelineId: string, action: Action, level: Level | null) => {
    setDraft((d) => {
      if (!d) return d;
      const mine = { ...d.pipeline_permissions[pipelineId] };
      if (level === null) delete mine[action];
      else mine[action] = level;
      return { ...d, pipeline_permissions: { ...d.pipeline_permissions, [pipelineId]: mine } };
    });
    setDirty(true);
    setMessage('');
  };
  /** One cell of a record type's table; null means "none" (there's no general level to fall back on, unlike a pipeline). */
  const setType = (typeId: string, action: Action, level: Level | null) => {
    setDraft((d) => {
      if (!d) return d;
      const mine = { ...d.type_permissions[typeId] };
      if (level === null) delete mine[action];
      else mine[action] = level;
      return { ...d, type_permissions: { ...d.type_permissions, [typeId]: mine } };
    });
    setDirty(true);
    setMessage('');
  };
  const setRight = (key: string, on: boolean) => {
    setDraft((d) => (d ? { ...d, rights: { ...d.rights, [key]: on } } : d));
    setDirty(true);
    setMessage('');
  };

  const run = async (fn: () => Promise<RolesData>, done: string, keep?: string | null) => {
    setProblem('');
    try {
      apply(await fn(), keep);
      setMessage(done);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'That did not work');
    }
  };

  const save = async () => {
    if (!draft) return;
    // Every pipeline and action is sent: a level sets the override, null takes it off.
    const overrides: Record<string, Record<string, Level | null>> = {};
    for (const p of data?.pipelines ?? []) overrides[p.id] = Object.fromEntries((data?.actions ?? []).map((a) => [a, draft.pipeline_permissions[p.id]?.[a] ?? null]));
    // Every record type and action is sent too: a level sets it, null takes the row off (back to "none").
    const typeOverrides: Record<string, Record<string, Level | null>> = {};
    for (const t of data?.record_types ?? []) typeOverrides[t.id] = Object.fromEntries((data?.actions ?? []).map((a) => [a, draft.type_permissions[t.id]?.[a] ?? null]));
    await run(
      () => api<RolesData>(`/access/roles/${draft.id}`, { method: 'PUT', body: { permissions: draft.permissions, rights: draft.rights, pipeline_permissions: overrides, type_permissions: typeOverrides } }),
      'Saved. It applies to everyone in this role on their next click.',
    );
  };
  const create = (copy?: string) =>
    run(() => api<RolesData>('/access/roles', { method: 'POST', body: { name: newName, copy_from: copy } }), 'Role added.').then(() => setNewName(''));
  const people = data?.people ?? [];
  const holders = useMemo(() => (active ? people.filter((p) => p.role_ids.includes(active.id)) : []), [people, active]);

  const toggleMember = (p: Person, roleId: string, on: boolean) =>
    run(() => api<RolesData>(`/access/members/${p.id}`, { method: 'PUT', body: { role_ids: on ? [...p.role_ids, roleId] : p.role_ids.filter((r) => r !== roleId) } }), 'Saved.', activeId);

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Roles and permissions</h1>
        <p className="text-base text-ink-500">Choose what each role may do with leads, deals, contacts, companies, quotes and invoices. Owners and admins always reach everything.</p>
      </div>

      {!me && !error ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading the roles…
        </div>
      ) : me && !admin ? (
        <StateBox title="You don't have access">Only the owner or an admin can change roles and permissions. Ask them if you need to do something you cannot.</StateBox>
      ) : error ? (
        <ErrorState error={error} what="roles" onRetry={load} />
      ) : !data || !draft || !active ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading the roles…
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[15rem_minmax(0,1fr)]">
          <nav aria-label="Roles" className="flex flex-col gap-2">
            <div className="flex flex-row flex-wrap gap-1 md:flex-col">
              {data.roles.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-current={r.id === activeId}
                  onClick={async () => {
                    if (dirty && !(await confirmAction('Discard the changes to this role?'))) return;
                    setActiveId(r.id);
                    setMessage('');
                    setProblem('');
                  }}
                  className={cn('flex items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-base hover:bg-surface-subtle', r.id === activeId && 'bg-surface-muted font-medium')}
                >
                  <span>
                    {r.name}
                    {r.is_default && <span className="ml-2 text-sm text-ink-500">Default</span>}
                  </span>
                  <span className="text-sm text-ink-500">{r.member_ids.length}</span>
                </button>
              ))}
            </div>
            <form
              className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-2"
              onSubmit={(e) => {
                e.preventDefault();
                void once(() => create(active.id));
              }}
            >
              <label className="text-sm text-ink-500" htmlFor="new-role">
                New role (a copy of {active.name})
              </label>
              <input id="new-role" className={field} value={newName} maxLength={60} placeholder="Role name" onChange={(e) => setNewName(e.target.value)} />
              <Button type="submit" disabled={!newName.trim() || busy}>
                Add role
              </Button>
            </form>
          </nav>

          <section aria-label={active.name} className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold">{active.name}</h2>
              {active.is_default && <span className="rounded-full bg-surface-muted px-2 py-0.5 text-sm text-ink-700">Default: new people and people with no role</span>}
              <span className="flex-1" />
              {!active.is_default && active.system_key !== 'administrator' && (
                <Button size="sm" disabled={busy} onClick={() => void once(() => run(() => api<RolesData>(`/access/roles/${active.id}/default`, { method: 'PUT' }), 'This is now the default role.'))}>
                  Make default
                </Button>
              )}
              {!active.system_key && !active.is_default && (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  onClick={async () => {
                    if (await confirmAction(`Delete the role “${active.name}”? Its people go back to the default role.`)) void once(() => run(() => api<RolesData>(`/access/roles/${active.id}`, { method: 'DELETE' }), 'Role deleted.', null));
                  }}
                >
                  Delete role
                </Button>
              )}
            </div>
            {locked && <p className="rounded-md border border-line bg-surface-subtle p-3 text-base text-ink-700">The Administrator role always allows everything and cannot be changed.</p>}

            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full min-w-[56rem] text-left text-base">
                <caption className="sr-only">What {active.name} may do with each kind of record</caption>
                <thead>
                  <tr className="border-b border-line text-sm text-ink-500">
                    <th scope="col" className="p-2 font-medium">
                      Records
                    </th>
                    {data.actions.map((a) => (
                      <th key={a} scope="col" className="p-2 font-medium">
                        {ACTION_LABEL[a]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.entities.map((e) => (
                    <tr key={e} className="border-b border-line last:border-0">
                      <th scope="row" className="p-2 font-medium">
                        {ENTITY_LABEL[e]}
                      </th>
                      {data.actions.map((a) => (
                        <td key={a} className="p-1">
                          <select
                            aria-label={`${ACTION_LABEL[a]} ${ENTITY_LABEL[e].toLowerCase()}`}
                            disabled={locked}
                            className={cn(field, 'w-full min-w-28 px-2')}
                            value={draft.permissions[e][a]}
                            onChange={(ev) => set(e, a, ev.target.value as Level)}
                          >
                            {(YES_NO.includes(a) ? (['none', 'all'] as Level[]) : data.levels).map((l) => (
                              <option key={l} value={l}>
                                {YES_NO.includes(a) ? (l === 'none' ? 'No' : 'Yes') : LEVEL_LABEL[l]}
                              </option>
                            ))}
                          </select>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.pipelines.length > 1 && (
              <section aria-label="Deals by pipeline" className="flex flex-col gap-2">
                <h3 className="text-md font-semibold">Deals by pipeline</h3>
                <p className="text-sm text-ink-500">
                  The deal row above applies to every pipeline. Here a pipeline can differ: for example read all deals in Sales, but only your own in Renewals, or none in Partners.
                </p>
                <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                  <table className="w-full min-w-[56rem] text-left text-base">
                    <caption className="sr-only">What {active.name} may do with deals in each pipeline</caption>
                    <thead>
                      <tr className="border-b border-line text-sm text-ink-500">
                        <th scope="col" className="p-2 font-medium">
                          Pipeline
                        </th>
                        {data.actions.map((a) => (
                          <th key={a} scope="col" className="p-2 font-medium">
                            {ACTION_LABEL[a]}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.pipelines.map((p) => (
                        <tr key={p.id} className="border-b border-line last:border-0">
                          <th scope="row" className="p-2 font-medium">
                            {p.name}
                            {p.is_default && <span className="ml-2 text-sm font-normal text-ink-500">Default</span>}
                          </th>
                          {data.actions.map((a) => (
                            <td key={a} className="p-1">
                              <select
                                aria-label={`${ACTION_LABEL[a]} deals in ${p.name}`}
                                disabled={locked}
                                className={cn(field, 'w-full min-w-28 px-2')}
                                value={draft.pipeline_permissions[p.id]?.[a] ?? ''}
                                onChange={(ev) => setPipeline(p.id, a, ev.target.value === '' ? null : (ev.target.value as Level))}
                              >
                                <option value="">As above</option>
                                {(YES_NO.includes(a) ? (['none', 'all'] as Level[]) : data.levels).map((l) => (
                                  <option key={l} value={l}>
                                    {YES_NO.includes(a) ? (l === 'none' ? 'No' : 'Yes') : LEVEL_LABEL[l]}
                                  </option>
                                ))}
                              </select>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {(data.record_types ?? []).length > 0 && (
              <section aria-label="Record types" className="flex flex-col gap-2">
                <h3 className="text-md font-semibold">Record types</h3>
                <p className="text-sm text-ink-500">Each of the company’s own record types has its own levels: there’s no general row above these, so a type left blank here is “none” for this role.</p>
                <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                  <table className="w-full min-w-[56rem] text-left text-base">
                    <caption className="sr-only">What {active.name} may do with each record type</caption>
                    <thead>
                      <tr className="border-b border-line text-sm text-ink-500">
                        <th scope="col" className="p-2 font-medium">
                          Record type
                        </th>
                        {data.actions.map((a) => (
                          <th key={a} scope="col" className="p-2 font-medium">
                            {ACTION_LABEL[a]}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.record_types.map((t) => (
                        <tr key={t.id} className="border-b border-line last:border-0">
                          <th scope="row" className="p-2 font-medium">
                            {t.name}
                          </th>
                          {data.actions.map((a) => (
                            <td key={a} className="p-1">
                              <select
                                aria-label={`${ACTION_LABEL[a]} ${t.name.toLowerCase()}`}
                                disabled={locked}
                                className={cn(field, 'w-full min-w-28 px-2')}
                                value={draft.type_permissions[t.id]?.[a] ?? 'none'}
                                onChange={(ev) => setType(t.id, a, ev.target.value === 'none' ? null : (ev.target.value as Level))}
                              >
                                {(YES_NO.includes(a) ? (['none', 'all'] as Level[]) : data.levels).map((l) => (
                                  <option key={l} value={l}>
                                    {YES_NO.includes(a) ? (l === 'none' ? 'No' : 'Yes') : LEVEL_LABEL[l]}
                                  </option>
                                ))}
                              </select>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            <p className="text-sm text-ink-500">
              “Own” means records the person is responsible for. “Own and shared” adds records marked visible to everyone. Exporting hides the Export button; the list a person can export is already limited by what they may view.
            </p>

            <fieldset className="rounded-lg border border-line bg-surface p-3" disabled={locked}>
              <legend className="px-1 text-base font-medium">Settings this role may change</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {Object.entries(data.rights).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-base">
                    <input type="checkbox" checked={locked || draft.rights[key] === true} onChange={(e) => setRight(key, e.target.checked)} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="flex flex-wrap items-center gap-2">
              <span className="flex-1" />
              {message && !dirty && (
                <p role="status" className="text-sm text-success-strong">
                  {message}
                </p>
              )}
              <Button variant="primary" disabled={!dirty || busy || locked} onClick={() => void once(save)}>
                Save {active.name}
              </Button>
            </div>
            {problem && (
              <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">
                {problem}
              </p>
            )}

            <section aria-label="People" className="flex flex-col gap-2">
              <h3 className="text-md font-semibold">People in this role ({holders.length})</h3>
              {active.is_default && <p className="text-sm text-ink-500">People with no role of their own are in this role too.</p>}
              {people.length === 0 ? (
                <StateBox title="No people yet">Invite people from Team settings, then give them a role here.</StateBox>
              ) : (
                <ul className="flex flex-col gap-1">
                  {people
                    .filter((p) => p.active)
                    .map((p) => {
                      const everything = p.company_role === 'owner' || p.company_role === 'admin';
                      return (
                        <li key={p.id} className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface px-3 py-2">
                          <label className="flex flex-1 items-center gap-2 text-base">
                            <input
                              type="checkbox"
                              checked={p.role_ids.includes(active.id)}
                              disabled={busy || everything}
                              onChange={(e) => void once(() => toggleMember(p, active.id, e.target.checked))}
                            />
                            <span>{p.name}</span>
                            <span className="text-sm text-ink-500">{p.email}</span>
                          </label>
                          {everything && <span className="text-sm text-ink-500">{p.company_role === 'owner' ? 'Owner' : 'Admin'}: reaches everything</span>}
                        </li>
                      );
                    })}
                </ul>
              )}
            </section>
          </section>
        </div>
      )}
    </div>
  );
}
