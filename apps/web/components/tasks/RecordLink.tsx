'use client';

import { useEffect, useState } from 'react';
import { ACTIVE_OPTION, usePicker } from '@/components/crm/use-picker';
import { fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { RELATED_LABEL } from '@/lib/tasks';

const KINDS = ['deal', 'lead', 'contact', 'company'] as const;
export interface LinkedRecord { type: string; id: string; name: string }

/** The lead, deal, contact or company a task is about (TSK-01). */
export function RecordLink({ value, onChange, disabled }: { value: LinkedRecord | null; onChange: (v: LinkedRecord | null) => void; disabled?: boolean }) {
  const [kind, setKind] = useState<string>('deal');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<{ id: string; name: string; detail: string | null }[] | null>(null);
  const [foundFor, setFoundFor] = useState<string | null>(null);
  const picker = usePicker({ open, setOpen, ready: foundFor === `${kind} ${q.trim()}` });
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      api<{ results: { id: string; name: string; detail: string | null }[] }>(`/custom-fields/record-search?target=${kind}&q=${encodeURIComponent(q.trim())}`)
        .then((r) => setFound(r.results))
        .catch(() => setFound([]))
        .finally(() => setFoundFor(`${kind} ${q.trim()}`));
    }, 250);
    return () => clearTimeout(t);
  }, [q, open, kind]);
  if (value) {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded-full border border-line bg-surface-subtle px-3 py-1 text-sm">
        {RELATED_LABEL[value.type] ?? 'Record'}: {value.name || 'you cannot open it'}
        {!disabled && <button type="button" aria-label="Remove the linked record" className="px-1 text-ink-500 hover:text-ink" onClick={() => onChange(null)}>×</button>}
      </span>
    );
  }
  if (disabled) return <span className="text-ink-500">—</span>;
  return (
    <div className="flex flex-wrap gap-2">
      <select aria-label="Kind of record" className={cn(fieldBase, 'w-28 shrink-0 px-2')} value={kind} onChange={(e) => { setKind(e.target.value); setFound(null); }}>
        {KINDS.map((k) => <option key={k} value={k}>{RELATED_LABEL[k]}</option>)}
      </select>
      <div className="relative min-w-32 flex-1">
        <input {...picker.input} aria-label={`Find a ${kind}`} placeholder={`Find a ${kind}`} className={cn(fieldBase, 'w-full')} value={q} onChange={(e) => { setQ(e.target.value); picker.typed(); }} />
        {open && (
          <div {...picker.list} className="absolute left-0 right-0 top-full z-20 mt-1 max-h-64 overflow-auto rounded-md border border-line bg-surface p-1 shadow-sm">
            {!found ? <p className="p-2 text-sm text-ink-500">Searching…</p> : found.length === 0 && <p className="p-2 text-sm text-ink-500">Nothing found.</p>}
            {found?.map((r, i) => (
              <button key={r.id} type="button" {...picker.option(i, false)} className={cn('block w-full rounded px-2 py-2 text-left hover:bg-surface-subtle', ACTIVE_OPTION)} onClick={() => { onChange({ type: kind, id: r.id, name: r.name }); setQ(''); setOpen(false); }}>
                <span className="text-base">{r.name}</span>
                {r.detail && <span className="text-sm text-ink-500"> · {r.detail}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
