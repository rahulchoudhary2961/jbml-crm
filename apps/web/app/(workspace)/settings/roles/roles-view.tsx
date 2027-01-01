'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { RowMenu } from '@/components/crm/RowMenu';
import { Button, Tabs, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { ENTITY_LABEL, LEVEL_LABEL, refreshAccess, type Action, type Entity, type Level, type StageAction, type Switch } from '@/lib/access';
import { isAdmin, useMe } from '@/lib/session';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';
import { AccessTable, PersonAccess, RoleNameDialog, RolesShown, matches, roleAccess, useHiddenRoles, withAll } from './access-table';
import { Check, Extra, KindCard, LevelGrid, LevelSelect, StageRulesEditor, YesNoSelect, roleField as field, type RoleStage, type StageRules } from './role-cards';

export interface Role {
  id: string;
  name: string;
  system_key: string | null;
  is_default: boolean;
  rights: Record<string, boolean>;
  permissions: Record<Entity, Record<Action, Level>>;
  /** Move is null while it follows Edit; automation and observer hold what applies now. */
  switches: Record<Entity, Partial<Record<Switch, Level | null>>>;
  /** Only the stages where the role differs. */
  stage_permissions: Partial<Record<Entity, StageRules>>;
  /** Deal permissions that differ for one pipeline (CRM-36): only the overrides; anything missing follows the general deal level. */
  pipeline_permissions: Record<string, Partial<Record<Action | 'move', Level>>>;
  /** Levels on a company's own record types (CRM-47): there's no general "item" row above these to fall back on, so a type with
   * nothing here is "none", not "as above". Only move (as edit) and automation (as the role's general right) follow something. */
  type_permissions: Record<string, Partial<Record<Action | Switch, Level>>>;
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
export interface RolesData {
  roles: Role[];
  pipelines: { id: string; name: string; is_default: boolean }[];
  record_types: { id: string; name: string }[];
  stages: Partial<Record<Entity, RoleStage[]>>;
  people: Person[];
  entities: Entity[];
  actions: Action[];
  levels: Level[];
  rights: Record<string, string>;
  /** Which of the rights are about the catalogue and prices; they have a group of their own. */
  catalog_rights?: string[];
  /** What the role may do with tasks (TSK-14); kept with the other rights. */
  task_rights?: Record<string, string>;
}

const YES_NO: [Action, string][] = [['add', 'Add new ones'], ['import', 'Import from a file'], ['export', 'Export to a file']];
const LEVEL_ACTIONS: [Action, string][] = [['read', 'View'], ['edit', 'Edit'], ['delete', 'Delete']];
const plain = (l: Level | undefined) => LEVEL_LABEL[l ?? 'none'].toLowerCase();
/** What a closed card says: enough to compare roles without opening everything. */
const summaryOf = (p: Partial<Record<Action, Level>>, move: Level | null | undefined) =>
  (p.read ?? 'none') === 'none' && (p.edit ?? 'none') === 'none' ? 'View: no access' : `View: ${plain(p.read)} · Edit: ${plain(p.edit)}${move ? ` · Move: ${plain(move)}` : ''} · Delete: ${plain(p.delete)}`;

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
  /** The role a new one starts from; '' starts with nothing allowed. */
  const [newFrom, setNewFrom] = useState('');
  const [tab, setTab] = useState<'edit' | 'compare' | 'person'>('edit');
  const [query, setQuery] = useState('');
  const [hidden, hide, showAll] = useHiddenRoles();
  const [naming, setNaming] = useState<'rename' | 'clone' | null>(null);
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
    setDraft(active ? { ...active, permissions: structuredClone(active.permissions), switches: structuredClone(active.switches), stage_permissions: structuredClone(active.stage_permissions ?? {}), pipeline_permissions: structuredClone(active.pipeline_permissions ?? {}), type_permissions: structuredClone(active.type_permissions ?? {}), rights: { ...active.rights } } : null);
    setDirty(false);
  }, [active]);

  const locked = draft?.system_key === 'administrator';
  const touched = () => {
    setDirty(true);
    setMessage('');
  };
  const setSwitch = (entity: Entity, key: Switch, level: Level | null) => {
    setDraft((d) => (d ? { ...d, switches: { ...d.switches, [entity]: { ...d.switches[entity], [key]: level } } } : d));
    touched();
  };
  /** One level at one stage; null puts the stage back on the levels above it. */
  const setStage = (entity: Entity, stage: string, action: StageAction, level: Level | null) => {
    setDraft((d) => {
      if (!d) return d;
      const mine = { ...d.stage_permissions[entity]?.[stage] };
      if (level === null) delete mine[action];
      else mine[action] = level;
      return { ...d, stage_permissions: { ...d.stage_permissions, [entity]: { ...d.stage_permissions[entity], [stage]: mine } } };
    });
    touched();
  };
  const set = (entity: Entity, action: Action, level: Level) => {
    setDraft((d) => (d ? { ...d, permissions: { ...d.permissions, [entity]: { ...d.permissions[entity], [action]: level } } } : d));
    setDirty(true);
    setMessage('');
  };
  /** One setting of one pipeline; null puts the pipeline back on the role's general deal level. */
  const setPipeline = (pipelineId: string, action: Action | 'move', level: Level | null) => {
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
  /** One setting of a record type; null means "none" (there's no general level to fall back on, unlike a pipeline), or "as edit" for move. */
  const setType = (typeId: string, action: Action | Switch, level: Level | null) => {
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

  /** Runs one change; the answer is null, or what went wrong. */
  const run = async (fn: () => Promise<RolesData>, done: string, keep?: string | null | ((d: RolesData) => string | undefined)): Promise<string | null> => {
    setProblem('');
    try {
      const d = await fn();
      apply(d, typeof keep === 'function' ? keep(d) : keep);
      setMessage(done);
      return null;
    } catch (err) {
      const text = err instanceof Error ? err.message : 'That did not work';
      setProblem(text);
      return text;
    }
  };

  const save = async () => {
    if (!draft || !active) return;
    // “Select all” and “Unselect all” also set the general automation right, which clears the separate answers: then all of them are sent.
    const general = (draft.rights.automation === true) !== (active.rights.automation === true);
    // Move is always sent (null: as edit). Automation and observer only when changed, so an untouched one keeps following the role's general right.
    const permissions = Object.fromEntries(
      (data?.entities ?? []).map((e) => {
        const now = draft.switches[e] ?? {};
        const was = active.switches[e] ?? {};
        return [e, { ...draft.permissions[e], ...Object.fromEntries(Object.entries(now).filter(([k, v]) => general || k === 'move' || v !== was[k as Switch])) }];
      }),
    );
    // Every stage that has or had a rule is sent whole; null takes a level off.
    const stageRules: Record<string, Record<string, Record<string, Level | null>>> = {};
    for (const e of data?.entities ?? []) {
      for (const key of new Set([...Object.keys(active.stage_permissions[e] ?? {}), ...Object.keys(draft.stage_permissions[e] ?? {})])) {
        const actions = new Set([...Object.keys(active.stage_permissions[e]?.[key] ?? {}), ...Object.keys(draft.stage_permissions[e]?.[key] ?? {})]) as Set<StageAction>;
        if (actions.size) (stageRules[e] ??= {})[key] = Object.fromEntries([...actions].map((a) => [a, draft.stage_permissions[e]?.[key]?.[a] ?? null]));
      }
    }
    // Which kinds of record it covers is set on each card; the general right is left out while it stays as it is.
    const { automation: _general, ...others } = draft.rights;
    const rights = general ? draft.rights : others;
    // Every pipeline and action is sent: a level sets the override, null takes it off.
    const overrides: Record<string, Record<string, Level | null>> = {};
    for (const p of data?.pipelines ?? []) overrides[p.id] = Object.fromEntries([...(data?.actions ?? []), 'move' as const].map((a) => [a, draft.pipeline_permissions[p.id]?.[a] ?? null]));
    // Every record type and action is sent too: a level sets it, null takes the row off (back to "none").
    const typeOverrides: Record<string, Record<string, Level | null>> = {};
    for (const t of data?.record_types ?? []) {
      typeOverrides[t.id] = Object.fromEntries([...(data?.actions ?? []), 'move' as const].map((a) => [a, draft.type_permissions[t.id]?.[a] ?? null]));
      const automation = draft.type_permissions[t.id]?.automation;
      if (general || automation !== active.type_permissions[t.id]?.automation) typeOverrides[t.id].automation = automation ?? null;
      const observer = draft.type_permissions[t.id]?.observer;
      if (observer !== active.type_permissions[t.id]?.observer) typeOverrides[t.id].observer = observer ?? null;
    }
    await run(
      () => api<RolesData>(`/access/roles/${draft.id}`, { method: 'PUT', body: { permissions, rights, stage_permissions: stageRules, pipeline_permissions: overrides, type_permissions: typeOverrides } }),
      'Saved. It applies to everyone in this role on their next click.',
    );
  };
  const create = (name: string, copy?: string) =>
    run(() => api<RolesData>('/access/roles', { method: 'POST', body: { name, copy_from: copy || undefined } }), 'Role added.', (d) => d.roles.find((r) => r.name === name.trim())?.id);
  const bulk = (on: boolean) => {
    setDraft((d) => (d && data ? withAll(d, data, on) : d));
    touched();
  };
  const people = data?.people ?? [];
  const holders = useMemo(() => (active ? people.filter((p) => p.role_ids.includes(active.id)) : []), [people, active]);

  const q = query.trim();
  /** Whether a card holds a setting that matches the search, by the names shown on it. */
  const kindMatches = (title: string, switches: string[], staged: boolean) =>
    !q ||
    ['View', 'Edit', 'Delete', 'Add new ones', 'Import from a file', 'Export to a file', 'Manage automation', ...(switches.includes('move') ? ['Move to another stage'] : []), ...(switches.includes('observer') ? ['Observe a lead'] : []), ...(staged ? ['Different at single stages'] : []), ...(title === 'Deals' ? ['Different in single pipelines'] : [])]
      .some((name) => matches(q, `${title} ${name}`));
  /** Whoever may change the exceptions or the sales plan may also see them, so "see" is ticked and fixed while "change" is on. */
  const editRightOn = (key: string) => key.endsWith('_view') && draft?.rights[key.slice(0, -5)] === true;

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
        <>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <Tabs idPrefix="roles" label="Roles and permissions" value={tab} onChange={(id) => setTab(id as typeof tab)} tabs={[{ id: 'edit', label: 'Edit roles' }, { id: 'compare', label: 'Compare roles' }, { id: 'person', label: 'Check a person' }]} />
          <div className="flex flex-wrap items-center gap-2">
            <input type="search" aria-label="Search permissions" placeholder="Search permissions" className={cn(field, 'w-56')} value={query} onChange={(e) => setQuery(e.target.value)} />
            {tab !== 'person' && <RolesShown roles={data.roles} hidden={hidden} onChange={hide} onShowAll={showAll} />}
          </div>
        </div>
        {tab === 'compare' && (
          <div role="tabpanel" aria-labelledby="roles-compare" className="flex flex-col gap-2">
            {dirty && <p className="text-sm text-ink-500">Your changes to {active.name} are not saved yet, so they are not shown here.</p>}
            <AccessTable data={data} query={query.trim()} label="Roles compared" columns={data.roles.filter((r) => !hidden.has(r.id)).map((r) => ({ id: r.id, name: r.name, note: r.is_default ? 'Default' : undefined, access: roleAccess(r) }))} />
          </div>
        )}
        {tab === 'person' && (
          <div role="tabpanel" aria-labelledby="roles-person">
            <PersonAccess data={data} query={query.trim()} />
          </div>
        )}
        <div role="tabpanel" aria-labelledby="roles-edit" className={cn('grid-cols-1 gap-4 md:grid-cols-[15rem_minmax(0,1fr)]', tab === 'edit' ? 'grid' : 'hidden')}>
          <nav aria-label="Roles" className="flex flex-col gap-2">
            <div className="flex flex-row flex-wrap gap-1 md:flex-col">
              {data.roles.filter((r) => r.id === activeId || !hidden.has(r.id)).map((r) => (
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
                void once(() => create(newName, newFrom)).then((problem) => problem === null && setNewName(''));
              }}
            >
              <label className="text-sm text-ink-500" htmlFor="new-role">
                New role
              </label>
              <input id="new-role" className={field} value={newName} maxLength={60} placeholder="Role name" onChange={(e) => setNewName(e.target.value)} />
              <select aria-label="Start from" className={field} value={newFrom} onChange={(e) => setNewFrom(e.target.value)}>
                <option value="">Start with nothing allowed</option>
                {data.roles.map((r) => (
                  <option key={r.id} value={r.id}>Copy of {r.name}</option>
                ))}
              </select>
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
              <RowMenu
                name={active.name}
                actions={[
                  ...(locked ? [] : [{ label: 'Select all permissions', onSelect: () => bulk(true) }, { label: 'Unselect all permissions', onSelect: () => bulk(false) }]),
                  ...(active.system_key ? [] : [{ label: 'Rename', onSelect: () => setNaming('rename') }]),
                  { label: 'Clone', onSelect: () => setNaming('clone') },
                ]}
              />
            </div>
            {naming && (
              <RoleNameDialog
                title={naming === 'clone' ? `Clone ${active.name}` : `Rename ${active.name}`}
                start={naming === 'clone' ? `Copy of ${active.name}`.slice(0, 60) : active.name}
                action={naming === 'clone' ? 'Clone' : 'Rename'}
                onClose={() => setNaming(null)}
                onSave={async (name) => {
                  if (dirty && !(await confirmAction('Discard the changes to this role?'))) return 'Save or discard the changes to this role first.';
                  return naming === 'clone' ? create(name, active.id) : run(() => api<RolesData>(`/access/roles/${active.id}`, { method: 'PUT', body: { name } }), 'Renamed.');
                }}
              />
            )}
            {locked && <p className="rounded-md border border-line bg-surface-subtle p-3 text-base text-ink-700">The Administrator role always allows everything and cannot be changed.</p>}

            <div className="flex flex-col gap-2">
              {data.entities.map((e, i) => {
                const label = ENTITY_LABEL[e].toLowerCase();
                const p = draft.permissions[e];
                const s = draft.switches[e] ?? {};
                const stages = data.stages[e] ?? [];
                const pipelineSet = (id: string) => Object.keys(draft.pipeline_permissions[id] ?? {}).length > 0;
                if (!kindMatches(ENTITY_LABEL[e], Object.keys(s), stages.length > 0)) return null;
                return (
                  <KindCard key={`${active.id}:${e}:${q !== ''}`} title={ENTITY_LABEL[e]} summary={summaryOf(p, s.move)} open={i === 0 || q !== ''}>
                    <LevelGrid>
                      {LEVEL_ACTIONS.slice(0, 2).map(([a, name]) => (
                        <LevelSelect key={a} label={name} about={label} disabled={locked} value={p[a]} onChange={(l) => set(e, a, l ?? 'none')} />
                      ))}
                      {'move' in s && <LevelSelect label="Move to another stage" about={label} follow="Same as Edit" disabled={locked} value={s.move ?? null} onChange={(l) => setSwitch(e, 'move', l)} />}
                      <LevelSelect label="Delete" about={label} disabled={locked} value={p.delete} onChange={(l) => set(e, 'delete', l ?? 'none')} />
                    </LevelGrid>
                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                      {YES_NO.map(([a, name]) => (
                        <Check key={a} label={name} about={label} disabled={locked} checked={p[a] === 'all'} onChange={(on) => set(e, a, on ? 'all' : 'none')} />
                      ))}
                      <Check label="Manage automation" about={label} disabled={locked} checked={locked || s.automation === 'all'} onChange={(on) => setSwitch(e, 'automation', on ? 'all' : 'none')} />
                    </div>
                    {'observer' in s && (
                      <Check label="People who observe one of these may also edit it, whatever is chosen above" disabled={locked} checked={locked || s.observer === 'all'} onChange={(on) => setSwitch(e, 'observer', on ? 'all' : 'none')} />
                    )}
                    {e === 'deal' && data.pipelines.length > 1 && (
                      <Extra title="Different in single pipelines" count={data.pipelines.filter((x) => pipelineSet(x.id)).length} help="The deal levels above apply to every pipeline. Here one can differ, for example view all deals in Sales but only their own in Renewals.">
                        {data.pipelines.map((x) => (
                          <fieldset key={x.id} disabled={locked} className="rounded-md border border-line p-3">
                            <legend className="px-1 text-base font-medium">{x.name}</legend>
                            <LevelGrid>
                              {([['read', 'View'], ['edit', 'Edit'], ['move', 'Move to another stage'], ['delete', 'Delete']] as const).map(([a, name]) => (
                                <LevelSelect key={a} label={name} about={`deals in ${x.name}`} follow="As above" disabled={locked} value={draft.pipeline_permissions[x.id]?.[a] ?? null} onChange={(l) => setPipeline(x.id, a, l)} />
                              ))}
                              {YES_NO.map(([a, name]) => (
                                <YesNoSelect key={a} label={name} about={`deals in ${x.name}`} follow="As above" disabled={locked} value={draft.pipeline_permissions[x.id]?.[a] ?? null} onChange={(l) => setPipeline(x.id, a, l)} />
                              ))}
                            </LevelGrid>
                          </fieldset>
                        ))}
                      </Extra>
                    )}
                    {stages.length > 0 && (
                      <StageRulesEditor
                        what={label}
                        stages={stages}
                        rules={draft.stage_permissions[e] ?? {}}
                        pipelineName={data.pipelines.length > 1 ? (id) => data.pipelines.find((x) => x.id === id)?.name ?? 'Pipeline' : undefined}
                        disabled={locked}
                        onChange={(stage, a, l) => setStage(e, stage, a, l)}
                      />
                    )}
                  </KindCard>
                );
              })}
              {(data.record_types ?? []).map((t) => {
                const p = draft.type_permissions[t.id] ?? {};
                const about = t.name.toLowerCase();
                if (!kindMatches(t.name, ['move', 'automation'], false)) return null;
                return (
                  <KindCard key={`${active.id}:${t.id}:${q !== ''}`} open={q !== ''} title={t.name} summary={`Your own record type · ${summaryOf(p, p.move)}`}>
                    <LevelGrid>
                      {LEVEL_ACTIONS.slice(0, 2).map(([a, name]) => (
                        <LevelSelect key={a} label={name} about={about} disabled={locked} value={p[a] ?? 'none'} onChange={(l) => setType(t.id, a, l === 'none' ? null : l)} />
                      ))}
                      <LevelSelect label="Move to another stage" about={about} follow="Same as Edit" disabled={locked} value={p.move ?? null} onChange={(l) => setType(t.id, 'move', l)} />
                      <LevelSelect label="Delete" about={about} disabled={locked} value={p.delete ?? 'none'} onChange={(l) => setType(t.id, 'delete', l === 'none' ? null : l)} />
                    </LevelGrid>
                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                      {YES_NO.map(([a, name]) => (
                        <Check key={a} label={name} about={about} disabled={locked} checked={p[a] === 'all'} onChange={(on) => setType(t.id, a, on ? 'all' : null)} />
                      ))}
                      <Check label="Manage automation" about={about} disabled={locked} checked={locked || (p.automation ?? (draft.rights.automation ? 'all' : 'none')) === 'all'} onChange={(on) => setType(t.id, 'automation', on ? 'all' : 'none')} />
                    </div>
                    <Check label="People who observe one of these may also edit it, whatever is chosen above" about={about} disabled={locked} checked={locked || p.observer === 'all'} onChange={(on) => setType(t.id, 'observer', on ? 'all' : null)} />
                  </KindCard>
                );
              })}
            </div>
            <p className="text-sm text-ink-500">
              “Own” means records the person is responsible for. “Own and shared” adds records marked visible to everyone. Moving a record to another stage needs the right to edit it as well. Someone with several roles gets the highest level of any of them.
            </p>

            <fieldset className="rounded-lg border border-line bg-surface p-3" disabled={locked}>
              <legend className="px-1 text-base font-medium">Settings this role may change</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {Object.entries(data.rights).filter(([key, label]) => key !== 'automation' && !data.catalog_rights?.includes(key) && (!q || matches(q, `settings ${label}`))).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-base">
                    <input type="checkbox" checked={locked || draft.rights[key] === true || editRightOn(key)} disabled={editRightOn(key)} onChange={(e) => setRight(key, e.target.checked)} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            {!!data.catalog_rights?.length && (
              <fieldset className="rounded-lg border border-line bg-surface p-3" disabled={locked}>
                <legend className="px-1 text-base font-medium">Products and prices</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {data.catalog_rights.map((key) => (
                    <label key={key} className="flex items-center gap-2 text-base">
                      <input type="checkbox" checked={locked || draft.rights[key] === true} onChange={(e) => setRight(key, e.target.checked)} />
                      {data.rights[key]}
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-sm text-ink-500">Without “Set prices on records” a line takes the price of the catalogue, and lines that are not in the catalogue cannot be added.</p>
              </fieldset>
            )}

            {data.task_rights && (
              <fieldset className="rounded-lg border border-line bg-surface p-3" disabled={locked}>
                <legend className="px-1 text-base font-medium">Company structure</legend>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {Object.entries(data.task_rights).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2 text-base">
                      <input type="checkbox" checked={locked || draft.rights[key] === true} onChange={(e) => setRight(key, e.target.checked)} />
                      {label}
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-sm text-ink-500">What people may do with tasks is set under <Link href="/tasks/access" className="text-primary hover:underline">Tasks, Access permissions</Link>.</p>
              </fieldset>
            )}

            <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-line bg-surface p-2">
              <span className="flex-1 text-sm text-ink-500">{dirty ? 'You have changes that are not saved.' : ''}</span>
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
        </>
      )}
    </div>
  );
}
