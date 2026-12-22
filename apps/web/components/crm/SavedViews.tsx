'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Labeled, Modal, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';

export type ViewEntity = 'leads' | 'deals' | 'contacts' | 'companies' | 'quotes' | 'invoices' | `type:${string}`;
export type ViewLayout = 'list' | 'board' | 'activities' | 'calendar';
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

/**
 * Saved views for the lead and deal lists (CRM-03): each person keeps their own named
 * filters, columns and layout, and can pick one to open by default.
 */
export function SavedViewsBar({
  entity,
  current,
  columns,
  onApply,
  onColumns,
  noColumns,
}: {
  entity: ViewEntity;
  current: ViewState;
  columns: ColumnSpec[];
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
            {v.is_default ? ' (default)' : ''}
          </option>
        ))}
      </select>
      {active && changed && (
        <Button size="sm" variant="primary" loading={saving} onClick={() => void update({ filters: current.filters, columns: current.columns, layout: current.layout })}>
          Update “{active.name}”
        </Button>
      )}
      <Button size="sm" onClick={() => setDialog('save')} disabled={!views}>
        Save as new view
      </Button>
      {active && (
        <>
          <Button size="sm" onClick={() => void update({ is_default: !active.is_default })} disabled={saving}>
            {active.is_default ? 'Stop opening by default' : 'Open by default'}
          </Button>
          <Button size="sm" onClick={() => setDialog('rename')}>
            Rename
          </Button>
          <Button size="sm" variant="danger" onClick={() => setDialog('delete')}>
            Delete view
          </Button>
        </>
      )}
      {current.layout === 'list' && !noColumns && <ColumnPicker columns={columns} chosen={current.columns} onChange={onColumns} />}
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
          <p className="text-base text-ink-700">The view goes away for you. No leads or deals are changed.</p>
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
        <p className="text-sm text-ink-500">Only you see your views. They keep the filters, columns and layout you have now.</p>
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

/** Which optional columns the list shows. The record name column is always there. */
function ColumnPicker({ columns, chosen, onChange }: { columns: ColumnSpec[]; chosen: string[]; onChange: (c: string[]) => void }) {
  return (
    <details className="relative">
      <summary className="flex h-7 cursor-pointer list-none items-center rounded border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-subtle">
        Columns ({chosen.length})
      </summary>
      <fieldset className="absolute right-0 z-10 mt-1 flex w-56 flex-col gap-1 rounded-md border border-line bg-surface p-3 shadow-sm">
        <legend className="sr-only">Columns to show</legend>
        {columns.map((c) => (
          <label key={c.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={chosen.includes(c.id)}
              // Keep the order of the column list, whatever order they are ticked in.
              onChange={(e) => onChange(columns.map((x) => x.id).filter((id) => (id === c.id ? e.target.checked : chosen.includes(id))))}
            />
            {c.label}
          </label>
        ))}
      </fieldset>
    </details>
  );
}
