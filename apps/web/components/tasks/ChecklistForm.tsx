'use client';

import { useRef, useState } from 'react';
import { ChevronDown, ChevronUp, IndentDecrease, IndentIncrease, Paperclip, Star, Users, X } from 'lucide-react';
import { Button, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { MAX_FILE_BYTES, newRow, nextKey, numbersOf, type DraftList, type DraftRow } from '@/lib/task-form';
import type { Person } from '@/lib/tasks';
import { PeoplePicker } from './PeoplePicker';
import { FormatBar } from './RichLine';

const ICON = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-ink-500 hover:bg-surface-muted hover:text-ink disabled:opacity-40';

/** The checklists of a new task or a template (TSK-15): one row per item, with its level, people, files and marks. */
export function ChecklistForm({ lists, onChange, people, withFiles }: { lists: DraftList[]; onChange: (l: DraftList[]) => void; people: Person[]; withFiles: boolean }) {
  const patch = (key: number, p: Partial<DraftList>) => onChange(lists.map((l) => (l.key === key ? { ...l, ...p } : l)));
  return (
    <div className="flex flex-col gap-2">
      {lists.map((l, i) => <OneForm key={l.key} list={l} index={i} people={people} withFiles={withFiles} patch={(p) => patch(l.key, p)} onRemove={() => onChange(lists.filter((x) => x.key !== l.key))} />)}
      <Button size="sm" className="self-start" onClick={() => onChange([...lists, { key: nextKey(), name: lists.length ? `Checklist ${lists.length + 1}` : 'Checklist', numbered: false, helper_ids: [], watcher_ids: [], rows: [newRow()] }])}>+ Checklist</Button>
    </div>
  );
}

function OneForm({ list: l, index, people, withFiles, patch, onRemove }: { list: DraftList; index: number; people: Person[]; withFiles: boolean; patch: (p: Partial<DraftList>) => void; onRemove: () => void }) {
  const [who, setWho] = useState<number | 'list' | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const numbers = numbersOf(l.rows);
  const row = (key: number, p: Partial<DraftRow>) => patch({ rows: l.rows.map((r) => (r.key === key ? { ...r, ...p } : r)) });
  const focus = (key: number) => requestAnimationFrame(() => box.current?.querySelector<HTMLInputElement>(`[data-row="${key}"]`)?.focus());
  /** An item goes with everything under it. */
  const block = (at: number) => { let end = at + 1; while (end < l.rows.length && l.rows[end].level > l.rows[at].level) end++; return end; };
  const indent = (at: number, by: 1 | -1) => {
    const end = block(at);
    if (by > 0 ? at === 0 || l.rows[at].level > l.rows[at - 1].level : l.rows[at].level === 0) return;
    patch({ rows: l.rows.map((r, i) => (i >= at && i < end ? { ...r, level: r.level + by } : r)) });
  };
  const move = (at: number, by: 1 | -1) => {
    const end = block(at);
    const part = l.rows.slice(at, end);
    const rest = [...l.rows.slice(0, at), ...l.rows.slice(end)];
    let to = by > 0 ? at + 1 : at - 1;
    // Past the neighbour of the same level, with all that is under it.
    if (by > 0) while (to < rest.length && rest[to].level > part[0].level) to++;
    else while (to > 0 && rest[to].level > part[0].level) to--;
    if (to < 0 || to > rest.length) return;
    rest.splice(to, 0, ...part);
    rest[0] = { ...rest[0], level: 0 };
    patch({ rows: rest.map((r, i) => (i && r.level > rest[i - 1].level + 1 ? { ...r, level: rest[i - 1].level + 1 } : r)) });
  };
  const add = (at: number) => {
    const r = newRow(l.rows[at]?.level ?? 0);
    patch({ rows: [...l.rows.slice(0, at + 1), r, ...l.rows.slice(at + 1)] });
    focus(r.key);
  };
  const on = who === 'list' ? l : l.rows.find((r) => r.key === who);
  return (
    <div ref={box} className="flex flex-col gap-2 rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label={`Name of checklist ${index + 1}`} className={cn(fieldBase, 'min-w-32 flex-1')} value={l.name} maxLength={200} onChange={(e) => patch({ name: e.target.value })} />
        <label className="inline-flex items-center gap-1 text-sm"><input type="checkbox" className="h-4 w-4" checked={l.numbered} onChange={(e) => patch({ numbered: e.target.checked })} /> Numbered</label>
        <button type="button" aria-label={`People of the whole checklist ${l.name}`} title="Participants and observers of the whole list" className={ICON} onClick={() => setWho(who === 'list' ? null : 'list')}><Users size={14} aria-hidden /></button>
        <button type="button" aria-label={`Remove the checklist ${l.name}`} className={ICON} onClick={onRemove}><X size={14} aria-hidden /></button>
      </div>
      {l.rows.map((r, i) => (
        <div key={r.key} className="flex flex-wrap items-center gap-1" style={{ paddingLeft: `${Math.min(r.level, 8) * 20}px` }} onFocus={() => setActive(r.key)}>
          {l.numbered && <span className="text-sm text-ink-500">{numbers[i]}</span>}
          <input
            ref={active === r.key ? field : undefined} data-row={r.key} aria-label={`Item ${numbers[i]} of ${l.name}`} className={cn(fieldBase, 'min-w-40 flex-1', r.is_important && 'font-semibold')} maxLength={1000} value={r.text} placeholder="What to do"
            onChange={(e) => row(r.key, { text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (r.text.trim()) add(i); }
              else if (e.key === 'Backspace' && !r.text && l.rows.length > 1) { e.preventDefault(); patch({ rows: l.rows.filter((x) => x.key !== r.key) }); focus(l.rows[Math.max(0, i - 1)].key === r.key ? l.rows[1].key : l.rows[i - 1].key); }
            }}
          />
          {active === r.key && <FormatBar field={field} onChange={(text) => row(r.key, { text })} />}
          <button type="button" aria-label="Important" aria-pressed={r.is_important} className={cn(ICON, r.is_important && 'text-warning')} onClick={() => row(r.key, { is_important: !r.is_important })}><Star size={14} aria-hidden className={r.is_important ? 'fill-current' : undefined} /></button>
          {active === r.key && (
            <>
              <button type="button" aria-label="One level deeper" title="Under the item above" disabled={i === 0 || r.level > l.rows[i - 1].level} className={ICON} onClick={() => indent(i, 1)}><IndentIncrease size={14} aria-hidden /></button>
              <button type="button" aria-label="One level up" disabled={r.level === 0} className={ICON} onClick={() => indent(i, -1)}><IndentDecrease size={14} aria-hidden /></button>
              <button type="button" aria-label="Move up" disabled={i === 0} className={ICON} onClick={() => move(i, -1)}><ChevronUp size={14} aria-hidden /></button>
              <button type="button" aria-label="Move down" disabled={block(i) >= l.rows.length} className={ICON} onClick={() => move(i, 1)}><ChevronDown size={14} aria-hidden /></button>
            </>
          )}
          <button type="button" aria-label={`People of item ${numbers[i]}`} title="Participants and observers" className={cn(ICON, (r.helper_ids.length + r.watcher_ids.length) > 0 && 'text-primary')} onClick={() => setWho(who === r.key ? null : r.key)}><Users size={14} aria-hidden /></button>
          {withFiles && (
            <label className={cn(ICON, 'cursor-pointer focus-within:ring')} title="Attach a file, 5 MB at most">
              <Paperclip size={14} aria-hidden /><span className="sr-only">Attach a file to item {numbers[i]}</span>
              <input type="file" multiple className="sr-only" onChange={(e) => { row(r.key, { files: [...r.files, ...[...(e.target.files ?? [])].filter((f) => f.size > 0 && f.size <= MAX_FILE_BYTES)] }); e.target.value = ''; }} />
            </label>
          )}
          <button type="button" aria-label={`Remove item ${numbers[i]}`} className={ICON} onClick={() => patch({ rows: l.rows.filter((x) => x.key !== r.key) })}><X size={14} aria-hidden /></button>
          {r.files.map((f, n) => <span key={`${f.name}${n}`} className="inline-flex w-full items-center gap-1 text-sm text-ink-500">{f.name}<button type="button" aria-label={`Remove ${f.name}`} className={ICON} onClick={() => row(r.key, { files: r.files.filter((x) => x !== f) })}><X size={12} aria-hidden /></button></span>)}
        </div>
      ))}
      {on && who !== null && (
        <div className="flex flex-col gap-2 rounded-md bg-surface-subtle p-3">
          <p className="text-sm font-medium">{who === 'list' ? `The whole list “${l.name}”` : `Item ${numbers[l.rows.findIndex((r) => r.key === who)]}`}</p>
          <PeoplePicker label="Participants" people={people} value={on.helper_ids} onChange={(helper_ids) => (who === 'list' ? patch({ helper_ids }) : row(who, { helper_ids }))} />
          <PeoplePicker label="Observers" people={people} value={on.watcher_ids} onChange={(watcher_ids) => (who === 'list' ? patch({ watcher_ids }) : row(who, { watcher_ids }))} />
          <Button size="sm" className="self-start" onClick={() => setWho(null)}>Done</Button>
        </div>
      )}
      <Button size="sm" variant="ghost" className="self-start" onClick={() => add(l.rows.length - 1)}>+ Item</Button>
    </div>
  );
}
