'use client';

import { useEffect, useState } from 'react';
import { ACTIVE_OPTION, usePicker } from '@/components/crm/use-picker';
import { fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, STATUS_LABEL, type TaskCard } from '@/lib/tasks';

/** Finds a task by its title or number. `exclude` leaves out tasks that make no sense here, like the task itself. */
export function TaskPicker({ label, onPick, exclude = [], projectId, disabled }: { label: string; onPick: (t: TaskCard) => void; exclude?: string[]; projectId?: string | null; disabled?: boolean }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<TaskCard[] | null>(null);
  const [foundFor, setFoundFor] = useState<string | null>(null);
  const [failed, setFailed] = useState('');
  const picker = usePicker({ open, setOpen, ready: foundFor === q.trim() });
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      const p = new URLSearchParams({ view: 'all', filter: 'any', search: q.trim(), take: '20', sort: 'updated', dir: 'desc' });
      if (projectId) p.set('project_id', projectId);
      api<{ tasks: TaskCard[] }>(`/tasks?${p}`)
        .then((r) => {
          setFound(r.tasks);
          setFoundFor(q.trim());
          setFailed('');
        })
        .catch((e) => setFailed(e instanceof Error ? e.message : 'Could not search'));
    }, 250);
    return () => clearTimeout(t);
  }, [q, open, projectId]);
  const shown = (found ?? []).filter((t) => !exclude.includes(t.id));
  return (
    <div className="relative">
      <input
        {...picker.input}
        aria-label={label}
        disabled={disabled}
        className={fieldClass}
        placeholder="Find a task by title or number"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          picker.typed();
        }}
      />
      {open && (
        <div {...picker.list} className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-auto rounded-md border border-line bg-surface p-1 shadow-sm">
          {failed ? <p role="alert" className="p-2 text-sm text-danger-text">{failed}</p> : !found ? <p className="p-2 text-sm text-ink-500">Searching…</p> : shown.length === 0 && <p className="p-2 text-sm text-ink-500">No task matches.</p>}
          {!failed && shown.map((t, i) => (
            <button
              key={t.id}
              type="button"
              {...picker.option(i, false)}
              className={cn('block w-full rounded px-2 py-2 text-left hover:bg-surface-subtle', ACTIVE_OPTION)}
              onClick={() => {
                onPick(t);
                setQ('');
                setOpen(false);
              }}
            >
              <span className="text-base">{t.title}</span>
              <span className="text-sm text-ink-500"> · #{t.number} · {STATUS_LABEL[t.status]}{t.project_name ? ` · ${t.project_name}` : ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
