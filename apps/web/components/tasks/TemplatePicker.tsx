'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { fieldClass, Modal } from '@/components/ui';
import { api, type TaskTemplate } from '@/lib/tasks';

/** Chooses a template to create a task from (TSK-07). */
export function TemplatePicker({ onClose, onPick }: { onClose: () => void; onPick: (id: string) => void }) {
  const [list, setList] = useState<TaskTemplate[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { api<{ templates: TaskTemplate[] }>('/task-templates').then((d) => setList(d.templates)).catch((e) => setError(e instanceof Error ? e.message : 'The templates could not be loaded')); }, []);
  const word = q.trim().toLowerCase();
  const found = (list ?? []).filter((t) => t.title.toLowerCase().includes(word));
  return (
    <Modal title="Task using template" onClose={onClose}>
      <input type="search" autoFocus aria-label="Find a template" placeholder="Find a template" className={fieldClass} value={q} onChange={(e) => setQ(e.target.value)} />
      {error ? <p role="alert" className="text-base text-danger-text">{error}</p> : !list ? <p role="status" className="text-base text-ink-500">Loading templates…</p> : !list.length ? (
        <p className="text-base text-ink-500">There are no templates you can use yet. <Link href="/tasks/templates" className="text-primary hover:underline">Open templates</Link></p>
      ) : !found.length ? <p className="text-base text-ink-500">No template has that name.</p> : (
        <ul className="max-h-96 divide-y divide-line overflow-y-auto">
          {found.map((t) => <li key={t.id}><button type="button" className="block w-full break-words px-2 py-2 text-left text-base hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring focus-visible:ring-inset" onClick={() => onPick(t.id)}>{t.title}{t.parent_id && <span className="text-ink-500"> · subtask of {list.find((x) => x.id === t.parent_id)?.title ?? 'another template'}</span>}</button></li>)}
        </ul>
      )}
    </Modal>
  );
}
