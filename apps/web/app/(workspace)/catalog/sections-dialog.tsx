'use client';

import { useState } from 'react';
import { Button, Modal, confirmAction, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { plural } from '@/lib/format';
import type { SectionRow } from '@/lib/products';
import { useOnce } from '@/lib/use-once';

/** Adds, renames, moves and removes the sections of the catalogue (CRM-09). Removing one never deletes a product. */
export function SectionsDialog({ tree, max, onClose, onChanged }: { tree: SectionRow[]; max: number; onClose: () => void; onChanged: () => void }) {
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string; parent: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const atLimit = tree.length >= max;
  const run = (fn: () => Promise<unknown>) =>
    once(async () => {
      setError('');
      try {
        await fn();
        onChanged();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'The sections could not be changed. Please try again.');
        return false;
      }
    });
  /** Where a section can go: not into itself or a section inside it. */
  const places = (moving?: string) => {
    const from = tree.findIndex((s) => s.id === moving);
    if (from < 0) return tree;
    let end = from + 1;
    while (end < tree.length && tree[end].depth > tree[from].depth) end++;
    return [...tree.slice(0, from), ...tree.slice(end)];
  };
  const remove = async (s: SectionRow) => {
    const up = s.parent_id ? `“${tree.find((x) => x.id === s.parent_id)?.name}”` : 'the top level';
    if (!(await confirmAction(`Remove the section “${s.name}”? Its products and the sections in it move to ${up}. No product is deleted.`))) return;
    await run(() => api(`/products/sections/${s.id}`, { method: 'DELETE' }));
  };

  return (
    <Modal title="Sections of the catalogue" onClose={onClose} wide>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api('/products/sections', { method: 'POST', body: { name, parent_id: parent || null } })).then((ok) => ok && setName(''));
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          New section
          <input required maxLength={80} className={cn(fieldBase, 'w-56')} value={name} onChange={(e) => setName(e.target.value)} placeholder="Sarees" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Inside
          <select className={cn(fieldBase, 'max-w-full')} value={tree.some((s) => s.id === parent) ? parent : ''} onChange={(e) => setParent(e.target.value)}>
            <option value="">Top level</option>
            {tree.map((s) => <option key={s.id} value={s.id}>{s.path}</option>)}
          </select>
        </label>
        <Button type="submit" variant="primary" disabled={busy || atLimit || !name.trim()}>Add</Button>
      </form>
      {atLimit && <p role="status" className="rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong">Limit reached. A catalogue can have up to {max} sections.</p>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {tree.length === 0 ? (
        <p className="rounded-md border border-dashed border-line p-3 text-base text-ink-500">No sections yet. Sections are folders for your products, so that people find them faster on a quote or a deal.</p>
      ) : (
        <ul aria-label="Sections" className="divide-y divide-line-subtle rounded-md border border-line">
          {tree.map((s) => (
            <li key={s.id} className="px-3 py-2">
              {editing?.id === s.id ? (
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(() => api(`/products/sections/${s.id}`, { method: 'PUT', body: { name: editing.name, parent_id: editing.parent || null } })).then((ok) => ok && setEditing(null));
                  }}
                >
                  <label className="flex flex-col gap-1 text-sm">
                    Name
                    <input autoFocus required maxLength={80} className={cn(fieldBase, 'w-56')} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    Inside
                    <select className={cn(fieldBase, 'max-w-full')} value={editing.parent} onChange={(e) => setEditing({ ...editing, parent: e.target.value })}>
                      <option value="">Top level</option>
                      {places(s.id).map((x) => <option key={x.id} value={x.id}>{x.path}</option>)}
                    </select>
                  </label>
                  <Button type="submit" size="sm" variant="primary" disabled={busy}>Save</Button>
                  <Button size="sm" onClick={() => setEditing(null)}>Cancel</Button>
                </form>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 text-base">
                    {s.depth > 0 && <span className="text-ink-500">{s.path.slice(0, -s.name.length)}</span>}
                    <span className="font-medium">{s.name}</span>
                    <span className="text-sm text-ink-500"> · {plural(s.products, 'product')}</span>
                  </span>
                  <Button size="sm" aria-label={`Edit ${s.name}`} disabled={busy} onClick={() => { setError(''); setEditing({ id: s.id, name: s.name, parent: s.parent_id ?? '' }); }}>Edit</Button>
                  <Button size="sm" aria-label={`Remove ${s.name}`} disabled={busy} onClick={() => void remove(s)}>Remove</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
