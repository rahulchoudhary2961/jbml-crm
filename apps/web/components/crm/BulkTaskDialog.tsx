'use client';

import { useState } from 'react';
import { Button, Labeled, Modal, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { activePeople, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

/**
 * "Create a task" for the selected deals, contacts or companies (Bitrix24 group action, crm-modules.md §2.3): each record gets its own
 * task, so it shows on that record. The lead list has its own, with the lead's other group actions.
 */
export function BulkTaskDialog({ kind, target, count, people, onClose, onDone }: {
  kind: 'deals' | 'contacts' | 'companies';
  target: { ids?: string[]; filter?: Record<string, unknown> };
  count: number;
  people: Person[];
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [responsible, setResponsible] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const one = kind === 'companies' ? 'company' : kind.slice(0, -1);

  const submit = async () => {
    setError('');
    if (!title.trim()) return setError('Give the task a title.');
    try {
      const r = await api<{ created: number }>(`/${kind}/bulk-task`, {
        method: 'POST',
        body: { ...target, title: title.trim(), deadline: date ? `${date}T18:00:00+05:30` : null, responsible_id: responsible || undefined },
      });
      onDone(`${r.created.toLocaleString('en-IN')} task${r.created === 1 ? '' : 's'} created. Find them in My tasks.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the tasks');
    }
  };

  return (
    <Modal title={`Create a task for ${count.toLocaleString('en-IN')} ${count === 1 ? one : kind}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void once(submit); }} className="flex flex-col gap-3">
        <Labeled label="Task title">
          <input autoFocus className={fieldClass} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Send brochure" />
        </Labeled>
        <Labeled label="Deadline (optional)">
          <input type="date" className={fieldClass} value={date} onChange={(e) => setDate(e.target.value)} />
        </Labeled>
        <Labeled label="Responsible">
          <select className={fieldClass} value={responsible} onChange={(e) => setResponsible(e.target.value)}>
            <option value="">Each {one}’s owner (or me)</option>
            {activePeople(people).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Labeled>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            Create tasks
          </Button>
        </div>
      </form>
    </Modal>
  );
}
