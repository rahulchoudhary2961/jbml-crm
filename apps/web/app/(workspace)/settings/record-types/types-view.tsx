'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Labeled, Modal, StatusChip, fieldClass, type ChipTone } from '@/components/ui';
import { StageColorSelect, StageDot } from '@/components/crm/StageColor';
import { cn } from '@/components/ui/cn';
import { api, ApiError } from '@/lib/api';
import { refreshAccess } from '@/lib/access';
import { ICON_LABEL, ICONS, refreshRecordTypes, SEMANTIC_LABEL, TYPE_COLORS, typeEntity, type Action, type IconKey, type Level, type RecordType, type Semantic } from '@/lib/record-types';
import { isAdmin, useMe } from '@/lib/session';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';
import { TypeBadge } from '@/components/crm/TypeBadge';

const MAX_TYPES = 20;
const MAX_STAGES = 30;

/**
 * Settings → Record types (CRM-47), Bitrix24's smart processes: a company's own kinds of record, such as contracts or service requests.
 * Each has stages, its own custom fields and form layout (on the existing screens), which links it allows, products, and each role's
 * levels. Changing types needs the CRM settings right; permissions are for the owner and admins.
 */
export function TypesView() {
  const me = useMe();
  const admin = isAdmin(me);
  const [types, setTypes] = useState<RecordType[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<RecordType | 'new' | null>(null);
  const [stages, setStages] = useState<RecordType | null>(null);
  const [perms, setPerms] = useState<RecordType | null>(null);
  const [deleting, setDeleting] = useState<RecordType | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(() => {
    api<{ types: RecordType[] }>('/record-types?manage=1')
      .then((r) => {
        setTypes(r.types);
        setError(null);
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    // Loading the types when the page opens is what this effect is for.
    load();
  }, [load]);

  const done = (msg: string) => {
    setEditing(null);
    setStages(null);
    setPerms(null);
    setDeleting(null);
    setNotice(msg);
    load();
    void refreshRecordTypes().catch(() => {});
  };
  const shown = useMemo(() => (types ?? []).filter((t) => t.name.toLowerCase().includes(q.trim().toLowerCase())), [types, q]);
  const atLimit = (types?.length ?? 0) >= MAX_TYPES;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Record types</h1>
        <p className="text-base text-ink-500">Your own kinds of record, like contracts or service requests. Each gets a list, a board, a form and a timeline, and can link to contacts, companies and deals.</p>
      </div>

      {notice && (
        <p role="status" className="rounded-md border border-success-line bg-success-faint p-2 text-sm text-success-strong">
          {notice}
        </p>
      )}

      {error ? (
        <ErrorState error={error} what="record types" onRetry={load} />
      ) : !types ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading the record types…
        </div>
      ) : types.length === 0 ? (
        <StateBox title="No record types yet" action={<Button variant="primary" onClick={() => setEditing('new')}>Create a record type</Button>}>
          Make one for anything your team tracks through stages: contracts, service requests, site visits. It shows in the sidebar for everyone whose role can see it.
        </StateBox>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input aria-label="Find a record type" className={cn(fieldClass, 'max-w-xs')} placeholder="Find a record type" value={q} onChange={(e) => setQ(e.target.value)} />
            <Button variant="primary" disabled={atLimit} onClick={() => setEditing('new')}>
              New record type
            </Button>
            {atLimit && (
              <p role="status" className="text-sm text-ink-500">
                You have reached the limit of {MAX_TYPES} record types. Delete one to add another.
              </p>
            )}
          </div>
          {shown.length === 0 ? (
            <StateBox title="No record type matches" action={<Button onClick={() => setQ('')}>Clear the search</Button>}>
              Nothing is called “{q.trim()}”.
            </StateBox>
          ) : (
            <ul className="flex flex-col gap-2">
              {shown.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface p-3">
                  <TypeBadge type={t} />
                  <div className="min-w-48 flex-1">
                    <p className="text-md font-semibold">
                      <Link href={`/records/${t.id}`} className="hover:underline">
                        {t.name}
                      </Link>
                    </p>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-500">
                      {t.stages.map((s) => (
                        <span key={s.id} className="inline-flex items-center gap-1">
                          <StageDot color={s.color} />
                          {s.name}
                        </span>
                      ))}
                    </p>
                    <p className="text-sm text-ink-500">
                      Links to {[t.link_contacts && 'contacts', t.link_companies && 'companies', t.link_deals && 'deals', t.linked_type_ids.length && `${t.linked_type_ids.length} other type${t.linked_type_ids.length === 1 ? '' : 's'}`].filter(Boolean).join(', ') || 'nothing'}
                      {t.has_products ? ' · has products' : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" onClick={() => setEditing(t)}>
                      Edit
                    </Button>
                    <Button size="sm" onClick={() => setStages(t)}>
                      Stages
                    </Button>
                    <Link className="inline-flex h-7 items-center rounded border border-line px-3 text-sm font-medium hover:bg-surface-subtle" href={`/settings/custom-fields?entity=${typeEntity(t.id)}`}>
                      Fields
                    </Link>
                    <Link className="inline-flex h-7 items-center rounded border border-line px-3 text-sm font-medium hover:bg-surface-subtle" href={`/settings/form-layouts?entity=${typeEntity(t.id)}`}>
                      Form layout
                    </Link>
                    {admin && (
                      <Button size="sm" onClick={() => setPerms(t)}>
                        Permissions
                      </Button>
                    )}
                    <Button size="sm" variant="danger" onClick={() => setDeleting(t)}>
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {editing && <TypeDialog type={editing === 'new' ? null : editing} all={types ?? []} onClose={() => setEditing(null)} onSaved={done} />}
      {stages && <StagesDialog type={stages} onClose={() => setStages(null)} onSaved={done} />}
      {perms && <PermissionsDialog type={perms} onClose={() => setPerms(null)} onSaved={done} />}
      {deleting && <DeleteDialog type={deleting} onClose={() => setDeleting(null)} onDeleted={done} />}
    </div>
  );
}

function TypeDialog({ type, all, onClose, onSaved }: { type: RecordType | null; all: RecordType[]; onClose: () => void; onSaved: (msg: string) => void }) {
  const [name, setName] = useState(type?.name ?? '');
  const [icon, setIcon] = useState<IconKey>(type?.icon ?? 'file');
  const [color, setColor] = useState<ChipTone>(type?.color ?? 'info');
  const [products, setProducts] = useState(type?.has_products ?? false);
  const [contacts, setContacts] = useState(type?.link_contacts ?? true);
  const [companies, setCompanies] = useState(type?.link_companies ?? true);
  const [deals, setDeals] = useState(type?.link_deals ?? true);
  const [linked, setLinked] = useState<string[]>(type?.linked_type_ids ?? []);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const others = all.filter((t) => t.id !== type?.id);

  const save = async () => {
    setError('');
    const body = { name, icon, color, has_products: products, link_contacts: contacts, link_companies: companies, link_deals: deals, linked_type_ids: linked };
    try {
      await api(type ? `/record-types/${type.id}` : '/record-types', { method: type ? 'PUT' : 'POST', body });
      onSaved(type ? `“${name.trim()}” saved.` : `“${name.trim()}” created. It has four starting stages; change them with Stages.`);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 402 ? `Limit reached: ${err.message}` : err instanceof Error ? err.message : 'Could not save the record type');
    }
  };

  return (
    <Modal title={type ? `Edit “${type.name}”` : 'New record type'} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void once(save); }} className="flex flex-col gap-3">
        <Labeled label="Name">
          <input autoFocus required maxLength={60} className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Contracts" />
        </Labeled>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-ink-700">Icon</legend>
          <div className="flex flex-wrap gap-1">
            {(Object.keys(ICONS) as IconKey[]).map((k) => {
              const Icon = ICONS[k];
              return (
                <button key={k} type="button" aria-label={ICON_LABEL[k]} aria-pressed={icon === k} onClick={() => setIcon(k)} className={cn('inline-flex h-9 w-9 items-center justify-center rounded-md border', icon === k ? 'border-2 border-ink' : 'border-line hover:bg-surface-subtle')}>
                  <Icon size={16} strokeWidth={1.75} />
                </button>
              );
            })}
          </div>
        </fieldset>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-ink-700">Colour</legend>
          <div className="flex flex-wrap gap-1">
            {TYPE_COLORS.map((c) => (
              <button key={c.key} type="button" aria-pressed={color === c.key} onClick={() => setColor(c.key)} className={cn('inline-flex h-8 items-center gap-1 rounded-md border px-2 text-sm', c.bg, c.fg, color === c.key ? 'border-2 border-ink' : 'border-line')}>
                {c.label}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-ink-700">Items can link to</legend>
          <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={contacts} onChange={(e) => setContacts(e.target.checked)} /> Contacts</label>
          <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={companies} onChange={(e) => setCompanies(e.target.checked)} /> Companies</label>
          <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={deals} onChange={(e) => setDeals(e.target.checked)} /> Deals (the deal page shows a tab of them)</label>
          {others.map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-base">
              <input type="checkbox" checked={linked.includes(o.id)} onChange={(e) => setLinked(e.target.checked ? [...linked, o.id] : linked.filter((x) => x !== o.id))} /> {o.name}
            </label>
          ))}
        </fieldset>
        <label className="flex items-center gap-2 text-base">
          <input type="checkbox" checked={products} onChange={(e) => setProducts(e.target.checked)} /> Items have products (lines with quantity, discount and GST, and an amount)
        </label>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>{type ? 'Save' : 'Create'}</Button>
        </div>
      </form>
    </Modal>
  );
}

interface StageRow {
  key: string;
  id?: string;
  name: string;
  color: ChipTone | null;
  semantic: Semantic;
}

function StagesDialog({ type, onClose, onSaved }: { type: RecordType; onClose: () => void; onSaved: (msg: string) => void }) {
  const [rows, setRows] = useState<StageRow[]>(type.stages.map((s) => ({ key: s.id, id: s.id, name: s.name, color: s.color, semantic: s.semantic })));
  const [moves, setMoves] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const removed = type.stages.filter((s) => !rows.some((r) => r.id === s.id));
  const kept = rows.filter((r) => r.id);

  const change = (key: string, patch: Partial<StageRow>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const shift = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= rows.length) return;
    const next = [...rows];
    [next[i], next[j]] = [next[j], next[i]];
    setRows(next);
  };
  const save = async () => {
    setError('');
    // A removed stage's items go where the person chose, else to the first kept stage.
    const m = Object.fromEntries(removed.map((s) => [s.id, moves[s.id] ?? kept[0]?.id ?? '']));
    try {
      await api(`/record-types/${type.id}/stages`, { method: 'PUT', body: { stages: rows.map(({ id, name, color, semantic }) => ({ id, name, color, semantic })), moves: m } });
      onSaved(`Stages of “${type.name}” saved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the stages');
    }
  };

  return (
    <Modal title={`Stages of “${type.name}”`} onClose={onClose} wide>
      <p className="text-sm text-ink-500">New items start in the first stage. Final stages mark an item as a success or a failure. Custom fields can be required at a stage in Fields.</p>
      <ol className="flex flex-col gap-2">
        {rows.map((r, i) => (
          <li key={r.key} className="flex flex-wrap items-center gap-2">
            <input aria-label={`Stage ${i + 1} name`} className={cn(fieldClass, 'min-w-40 flex-1')} maxLength={60} value={r.name} onChange={(e) => change(r.key, { name: e.target.value })} />
            <StageColorSelect label={`Stage ${i + 1} colour`} value={r.color} onChange={(c) => change(r.key, { color: c as ChipTone | null })} />
            <select aria-label={`Stage ${i + 1} kind`} className="h-9 rounded-md border border-line bg-surface px-2 text-base" value={r.semantic} onChange={(e) => change(r.key, { semantic: e.target.value as Semantic })}>
              {(Object.keys(SEMANTIC_LABEL) as Semantic[]).map((s) => (
                <option key={s} value={s}>
                  {SEMANTIC_LABEL[s]}
                </option>
              ))}
            </select>
            <Button size="sm" aria-label={`Move ${r.name || 'stage'} up`} disabled={i === 0} onClick={() => shift(i, -1)}>↑</Button>
            <Button size="sm" aria-label={`Move ${r.name || 'stage'} down`} disabled={i === rows.length - 1} onClick={() => shift(i, 1)}>↓</Button>
            <Button size="sm" variant="danger" aria-label={`Remove ${r.name || 'stage'}`} disabled={rows.length <= 1} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>Remove</Button>
          </li>
        ))}
      </ol>
      <div>
        <Button size="sm" disabled={rows.length >= MAX_STAGES} onClick={() => setRows([...rows, { key: `n${Date.now()}`, name: '', color: null, semantic: 'open' }])}>
          Add a stage
        </Button>
        {rows.length >= MAX_STAGES && <span className="ml-2 text-sm text-ink-500">A record type can have at most {MAX_STAGES} stages.</span>}
      </div>
      {removed.length > 0 && kept.length > 0 && (
        <fieldset className="flex flex-col gap-2 rounded-lg border border-warning-line bg-warning-faint p-3">
          <legend className="px-1 text-sm font-medium text-warning-strong">Items in removed stages move to</legend>
          {removed.map((s) => (
            <label key={s.id} className="flex flex-wrap items-center gap-2 text-sm">
              {s.name} →
              <select className="h-8 rounded-md border border-line bg-surface px-2" value={moves[s.id] ?? kept[0]?.id} onChange={(e) => setMoves({ ...moves, [s.id]: e.target.value })}>
                {kept.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </fieldset>
      )}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || kept.length === 0 && removed.length > 0} onClick={() => void once(save)}>
          Save stages
        </Button>
      </div>
    </Modal>
  );
}

interface PermRole {
  id: string;
  name: string;
  system_key: string | null;
  is_default: boolean;
  levels: Record<Action, Level>;
}
const ACTION_LABEL: Record<Action, string> = { read: 'View', add: 'Add', edit: 'Edit', delete: 'Delete', export: 'Export', import: 'Import' };
const LEVEL_LABEL: Record<Level, string> = { none: 'None', own: 'Own', shared: 'Own + shared', all: 'All' };
const YES_NO: Action[] = ['add', 'export', 'import'];

function PermissionsDialog({ type, onClose, onSaved }: { type: RecordType; onClose: () => void; onSaved: (msg: string) => void }) {
  const [roles, setRoles] = useState<PermRole[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState('');
  const [busy, once] = useOnce();
  useEffect(() => {
    api<{ roles: PermRole[] }>(`/record-types/${type.id}/permissions`)
      .then((r) => setRoles(r.roles))
      .catch(setError);
  }, [type.id]);
  const set = (roleId: string, action: Action, level: Level) => setRoles((rs) => rs && rs.map((r) => (r.id === roleId ? { ...r, levels: { ...r.levels, [action]: level } } : r)));
  const save = async () => {
    setSaveError('');
    try {
      await api(`/record-types/${type.id}/permissions`, { method: 'PUT', body: { roles: Object.fromEntries((roles ?? []).filter((r) => r.system_key !== 'administrator').map((r) => [r.id, r.levels])) } });
      void refreshAccess().catch(() => {});
      onSaved(`Permissions on “${type.name}” saved. They apply from the next request.`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save the permissions');
    }
  };
  return (
    <Modal title={`Who can use “${type.name}”`} onClose={onClose} wide>
      {error ? (
        <ErrorState error={error} what="permissions" onRetry={() => setError(null)} />
      ) : !roles ? (
        <p role="status" className="text-ink-500">Loading the roles…</p>
      ) : (
        <>
          <p className="text-sm text-ink-500">“Own items” are those a person is responsible for; “own and shared” adds items marked visible to everyone. Owners and admins always reach everything. People are given roles in Settings → Roles and permissions.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-ink-500">
                  <th className="py-1 pr-2 font-medium">Role</th>
                  {(Object.keys(ACTION_LABEL) as Action[]).map((a) => (
                    <th key={a} className="py-1 pr-2 font-medium">{ACTION_LABEL[a]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {roles.map((r) => (
                  <tr key={r.id} className="border-t border-line-subtle">
                    <td className="py-1 pr-2 font-medium">
                      {r.name}
                      {r.is_default && <StatusChip tone="neutral" className="ml-1">Default</StatusChip>}
                    </td>
                    {(Object.keys(ACTION_LABEL) as Action[]).map((a) => (
                      <td key={a} className="py-1 pr-2">
                        <select
                          aria-label={`${r.name}: ${ACTION_LABEL[a]}`}
                          className="h-8 rounded-md border border-line bg-surface px-1 text-sm disabled:bg-surface-subtle"
                          disabled={r.system_key === 'administrator'}
                          value={r.levels[a]}
                          onChange={(e) => set(r.id, a, e.target.value as Level)}
                        >
                          {(YES_NO.includes(a) ? (['none', 'all'] as Level[]) : (['none', 'own', 'shared', 'all'] as Level[])).map((l) => (
                            <option key={l} value={l}>
                              {YES_NO.includes(a) ? (l === 'all' ? 'Yes' : 'No') : LEVEL_LABEL[l]}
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
          {saveError && <p role="alert" className="text-sm text-danger-text">{saveError}</p>}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={busy} onClick={() => void once(save)}>Save permissions</Button>
          </div>
        </>
      )}
    </Modal>
  );
}

function DeleteDialog({ type, onClose, onDeleted }: { type: RecordType; onClose: () => void; onDeleted: (msg: string) => void }) {
  const [usage, setUsage] = useState<{ items: number; in_bin: number } | null>(null);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  useEffect(() => {
    api<{ items: number; in_bin: number }>(`/record-types/${type.id}/usage`)
      .then(setUsage)
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not check the record type'));
  }, [type.id]);
  const blocked = !!usage && usage.items + usage.in_bin > 0;
  return (
    <Modal title={`Delete “${type.name}”?`} onClose={onClose}>
      {!usage && !error && <p role="status" className="text-ink-500">Checking its items…</p>}
      {usage && blocked && (
        <p className="text-base">
          It still has {usage.items ? `${usage.items} item${usage.items === 1 ? '' : 's'}` : ''}
          {usage.items && usage.in_bin ? ' and ' : ''}
          {usage.in_bin ? `${usage.in_bin} in the recycle bin` : ''}. Delete them, and empty them from the recycle bin, before you delete the type.
        </p>
      )}
      {usage && !blocked && <p className="text-base">It has no items. Its stages, custom fields, form layout, saved views and permissions are deleted with it. This cannot be undone.</p>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Keep it</Button>
        <Button
          variant="danger"
          disabled={!usage || blocked || busy}
          onClick={() =>
            void once(async () => {
              try {
                await api(`/record-types/${type.id}`, { method: 'DELETE' });
                onDeleted(`“${type.name}” deleted.`);
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Could not delete the record type');
              }
            })
          }
        >
          Delete record type
        </Button>
      </div>
    </Modal>
  );
}
