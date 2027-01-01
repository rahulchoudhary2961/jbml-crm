'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Labeled, Modal, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { useAccess } from '@/lib/access';
import { api } from '@/lib/api';
import { plural } from '@/lib/format';

export type ViewEntity = 'leads' | 'deals' | 'contacts' | 'companies' | 'quotes' | 'invoices' | 'tasks' | `type:${string}`;
export type ViewLayout = 'list' | 'board' | 'activities' | 'planner' | 'calendar';
export interface ViewState {
  filters: Record<string, string>;
  columns: string[];
  layout: ViewLayout;
}
export interface SavedView extends ViewState {
  id: string;
  entity: ViewEntity;
  name: string;
  is_default: boolean;
  /** Given to everyone by an admin; only admins change it. */
  is_public?: boolean;
  is_mine?: boolean;
}
export interface ColumnSpec {
  id: string;
  label: string;
}

/** Drops empty filters and sorts keys, so two states compare equal when they show the same list. */
function normal(s: ViewState) {
  const filters = Object.fromEntries(
    Object.entries(s.filters)
      .filter(([, v]) => v !== '' && v !== 'any' && v !== 'all')
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return JSON.stringify({ filters, columns: s.columns, layout: s.layout });
}

/** The chosen columns a list can show now, in the person's own order (CRM-34). A column that is gone (a deleted custom field) is skipped. */
export const shownColumns = (chosen: string[], columns: ColumnSpec[]): ColumnSpec[] =>
  chosen.flatMap((id) => columns.find((c) => c.id === id) ?? []);

/**
 * Saved views for every list (CRM-03, CRM-34): each person keeps their own named
 * filters, columns with their order, and layout, and can pick one to open by default.
 */
export function SavedViewsBar({
  entity,
  current,
  columns,
  defaultColumns,
  onApply,
  onColumns,
  noColumns,
}: {
  entity: ViewEntity;
  current: ViewState;
  columns: ColumnSpec[];
  /** The columns, in order, the list starts with; the picker offers the way back to them. */
  defaultColumns?: string[];
  /** Called with a view to show, or null for the plain list. */
  onApply: (view: SavedView | null) => void;
  onColumns: (columns: string[]) => void;
  /** A list with fixed columns has no column picker. */
  noColumns?: boolean;
}) {
  const [views, setViews] = useState<SavedView[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [activeId, setActiveId] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState<'save' | 'rename' | 'delete' | null>(null);
  const access = useAccess();
  const admin = !!access && access.role !== 'member';
  const applied = useRef(false);
  const onApplyRef = useRef(onApply);
  useEffect(() => {
    onApplyRef.current = onApply;
  });

  const load = useCallback(async () => {
    try {
      const list = await api<SavedView[]>(`/views?entity=${entity}`);
      setViews(list);
      setLoadError('');
      // Open the person's default view the first time the list loads.
      if (!applied.current) {
        applied.current = true;
        const def = list.find((v) => v.is_default);
        if (def) {
          setActiveId(def.id);
          onApplyRef.current(def);
        }
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load your views');
    }
  }, [entity]);

  useEffect(() => {
    // Loading the person's views when the list opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const active = views?.find((v) => v.id === activeId) ?? null;
  const mayChange = !!active && (active.is_public ? admin : active.is_mine !== false);
  const changed = !!active && normal(active) !== normal(current);

  const run = async (fn: () => Promise<void>) => {
    setSaving(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the view');
    } finally {
      setSaving(false);
    }
  };

  const choose = (id: string) => {
    setActiveId(id);
    setError('');
    onApply(views?.find((v) => v.id === id) ?? null);
  };

  const update = (patch: Partial<SavedView>) =>
    run(async () => {
      if (!active) return;
      const v = await api<SavedView>(`/views/${active.id}`, { method: 'PUT', body: patch });
      setViews((list) => (list ?? []).map((x) => (x.id === v.id ? v : v.is_default ? { ...x, is_default: false } : x)));
    });

  if (loadError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-text">
        Your saved views did not load: {loadError}
        <Button size="sm" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label="Saved view"
        className={cn(fieldBase, 'min-w-48')}
        value={activeId}
        disabled={!views}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">{views ? 'No saved view' : 'Loading views…'}</option>
        {views?.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
            {v.is_public ? ' (everyone)' : ''}
            {v.is_default ? ' (default)' : ''}
          </option>
        ))}
      </select>
      {active && changed && mayChange && (
        <Button size="sm" variant="primary" loading={saving} onClick={() => void update({ filters: current.filters, columns: current.columns, layout: current.layout })}>
          Update “{active.name}”
        </Button>
      )}
      <Button size="sm" onClick={() => setDialog('save')} disabled={!views}>
        Save as new view
      </Button>
      {active && (
        <>
          {active.is_mine !== false && (
            <Button size="sm" onClick={() => void update({ is_default: !active.is_default })} disabled={saving || !mayChange}>
              {active.is_default ? 'Stop opening by default' : 'Open by default'}
            </Button>
          )}
          {admin && (active.is_public || active.is_mine !== false) && (
            <Button size="sm" title="Everyone can use it; only admins can change or delete it" onClick={() => void update({ is_public: !active.is_public })} disabled={saving}>
              {active.is_public ? 'Keep only for its author' : 'Give to everyone'}
            </Button>
          )}
          {mayChange && (
            <>
              <Button size="sm" onClick={() => setDialog('rename')}>
                Rename
              </Button>
              <Button size="sm" variant="danger" onClick={() => setDialog('delete')}>
                Delete view
              </Button>
            </>
          )}
        </>
      )}
      {current.layout === 'list' && !noColumns && <ColumnPicker columns={columns} chosen={current.columns} defaults={defaultColumns} onChange={onColumns} />}
      {error && !dialog && (
        <span role="alert" className="text-sm text-danger-text">
          {error}
        </span>
      )}

      {dialog === 'save' && (
        <NameDialog
          title="Save as a new view"
          initial=""
          withDefault
          error={error}
          saving={saving}
          onClose={() => {
            setDialog(null);
            setError('');
          }}
          onSave={(name, isDefault) =>
            run(async () => {
              const v = await api<SavedView>('/views', { method: 'POST', body: { entity, name, is_default: isDefault, ...current } });
              setViews((list) => [...(list ?? []).map((x) => (isDefault ? { ...x, is_default: false } : x)), v].sort((a, b) => a.name.localeCompare(b.name)));
              setActiveId(v.id);
              setDialog(null);
            })
          }
        />
      )}
      {dialog === 'rename' && active && (
        <NameDialog
          title={`Rename “${active.name}”`}
          initial={active.name}
          error={error}
          saving={saving}
          onClose={() => {
            setDialog(null);
            setError('');
          }}
          onSave={(name) =>
            run(async () => {
              const v = await api<SavedView>(`/views/${active.id}`, { method: 'PUT', body: { name } });
              setViews((list) => (list ?? []).map((x) => (x.id === v.id ? v : x)));
              setDialog(null);
            })
          }
        />
      )}
      {dialog === 'delete' && active && (
        <Modal title={`Delete “${active.name}”?`} onClose={() => setDialog(null)}>
          <p className="text-base text-ink-700">The view goes away for {active.is_public ? 'everyone' : 'you'}. No records are changed.</p>
          {error && (
            <p role="alert" className="text-sm text-danger-text">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              variant="danger"
              loading={saving}
              onClick={() =>
                void run(async () => {
                  await api(`/views/${active.id}`, { method: 'DELETE' });
                  setViews((list) => (list ?? []).filter((x) => x.id !== active.id));
                  setActiveId('');
                  setDialog(null);
                  onApply(null);
                })
              }
            >
              Delete view
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function NameDialog({
  title,
  initial,
  withDefault,
  error,
  saving,
  onClose,
  onSave,
}: {
  title: string;
  initial: string;
  withDefault?: boolean;
  error: string;
  saving: boolean;
  onClose: () => void;
  onSave: (name: string, isDefault: boolean) => void | Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [isDefault, setIsDefault] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void onSave(name.trim(), isDefault);
        }}
      >
        <Labeled label="View name">
          <input className={fieldClass} value={name} maxLength={60} required autoFocus onChange={(e) => setName(e.target.value)} placeholder="For example: Hot leads in Pune" />
        </Labeled>
        {withDefault && (
          <label className="flex items-center gap-2 text-base">
            <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
            Open this view by default
          </label>
        )}
        <p className="text-sm text-ink-500">Only you see your views, until an admin gives one to everyone. They keep the filters, columns and layout you have now.</p>
        {error && (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving} disabled={!name.trim()}>
            Save view
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Adds a column after its nearest neighbour in the usual order, so a list nobody rearranged keeps that order. */
function withColumn(chosen: string[], id: string, columns: ColumnSpec[]) {
  const usual = columns.map((c) => c.id);
  for (let i = usual.indexOf(id) - 1; i >= 0; i--) {
    const at = chosen.indexOf(usual[i]);
    if (at >= 0) return [...chosen.slice(0, at + 1), id, ...chosen.slice(at + 1)];
  }
  return [id, ...chosen];
}

/**
 * Which optional columns the list shows, and in what order. The record name is always the first column. Every move is a button, so it
 * works from the keyboard; the focus stays with the column that moved. On a phone the box opens at the bottom of the screen.
 */
function ColumnPicker({ columns, chosen, defaults, onChange }: { columns: ColumnSpec[]; chosen: string[]; defaults?: string[]; onChange: (c: string[]) => void }) {
  const box = useRef<HTMLDetailsElement>(null);
  const moved = useRef<{ id: string; dir: 'up' | 'down' } | null>(null);
  const [said, setSaid] = useState('');
  useEffect(() => {
    const h = (e: MouseEvent) => {
      // A ticked row moves to the other group, so its old place is already gone from the page when this runs.
      if (box.current?.open && document.contains(e.target as Node) && !box.current.contains(e.target as Node)) box.current.open = false;
    };
    document.addEventListener('click', h);
    return () => document.removeEventListener('click', h);
  }, []);
  useEffect(() => {
    const m = moved.current;
    if (!m) return;
    moved.current = null;
    const at = (dir: string) => box.current?.querySelector<HTMLButtonElement>(`button[data-move="${m.id} ${dir}"]:not(:disabled)`);
    (at(m.dir) ?? at(m.dir === 'up' ? 'down' : 'up'))?.focus();
  });
  const shown = shownColumns(chosen, columns);
  const hidden = columns.filter((c) => !chosen.includes(c.id));
  const move = (c: ColumnSpec, dir: 'up' | 'down') => {
    const i = shown.indexOf(c);
    const other = shown[dir === 'up' ? i - 1 : i + 1];
    if (!other) return;
    moved.current = { id: c.id, dir };
    onChange(chosen.map((id) => (id === c.id ? other.id : id === other.id ? c.id : id)));
    setSaid(`${c.label} is now column ${dir === 'up' ? i : i + 2} of ${shown.length}`);
  };
  const arrow = 'flex h-7 w-7 items-center justify-center rounded text-ink-500 hover:bg-surface-active disabled:cursor-default disabled:text-ink-400 disabled:hover:bg-transparent';
  return (
    <details
      ref={box}
      className="relative"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !box.current?.open) return;
        box.current.open = false;
        box.current.querySelector('summary')?.focus();
      }}
    >
      <summary className="flex h-7 cursor-pointer list-none items-center rounded border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-subtle">Columns ({shown.length})</summary>
      <div className="fixed inset-x-4 bottom-4 z-30 flex max-h-[70vh] flex-col gap-3 overflow-y-auto rounded-md border border-line bg-surface p-3 shadow-md md:absolute md:inset-x-auto md:bottom-auto md:right-0 md:z-10 md:mt-1 md:w-72">
        <fieldset className="flex flex-col">
          <legend className="pb-1 text-sm text-ink-500">{shown.length ? 'Shown, in this order' : 'Only the name is shown'}</legend>
          {shown.map((c, i) => (
            <div key={c.id} className="flex items-center gap-1 rounded pl-1 hover:bg-surface-subtle">
              <label className="flex min-w-0 flex-1 items-center gap-2 py-1 text-sm">
                <input type="checkbox" checked onChange={() => onChange(chosen.filter((id) => id !== c.id))} />
                <span className="truncate">{c.label}</span>
              </label>
              <button type="button" className={arrow} data-move={`${c.id} up`} aria-label={`Move ${c.label} earlier`} title="Move earlier" disabled={i === 0} onClick={() => move(c, 'up')}>
                <span aria-hidden>↑</span>
              </button>
              <button type="button" className={arrow} data-move={`${c.id} down`} aria-label={`Move ${c.label} later`} title="Move later" disabled={i === shown.length - 1} onClick={() => move(c, 'down')}>
                <span aria-hidden>↓</span>
              </button>
            </div>
          ))}
        </fieldset>
        {hidden.length > 0 && (
          <fieldset className="flex flex-col border-t border-line pt-2">
            <legend className="sr-only">Not shown</legend>
            <span aria-hidden className="pb-1 text-sm text-ink-500">
              Not shown
            </span>
            {hidden.map((c) => (
              <label key={c.id} className="flex items-center gap-2 rounded py-1 pl-1 text-sm hover:bg-surface-subtle">
                <input type="checkbox" checked={false} onChange={() => onChange(withColumn(chosen, c.id, columns))} />
                <span className="truncate">{c.label}</span>
              </label>
            ))}
          </fieldset>
        )}
        {defaults && defaults.join() !== chosen.join() && (
          <Button size="sm" onClick={() => onChange(defaults)}>
            Back to the usual {plural(defaults.length, 'column')}
          </Button>
        )}
        <span role="status" className="sr-only">
          {said}
        </span>
      </div>
    </details>
  );
}
