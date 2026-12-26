'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { activePeople, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

type Kind = 'lead' | 'deal' | 'contact' | 'company' | 'invoice' | 'item';
interface Observer {
  user_id: string;
  name: string;
}
const MAX = 50;

/** People to tick, with a search box once the team is bigger than a glance. */
function PeopleChecks({ legend, people, value, onChange }: { legend: string; people: { id: string; name: string }[]; value: string[]; onChange: (ids: string[]) => void }) {
  const [find, setFind] = useState('');
  const shown = people.filter((p) => p.name.toLowerCase().includes(find.trim().toLowerCase()));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm text-ink-500">{legend}</legend>
      {people.length > 8 && <input type="search" aria-label="Find a person" placeholder="Find a person" className={fieldClass} value={find} onChange={(e) => setFind(e.target.value)} />}
      <div className="flex max-h-60 flex-col gap-1 overflow-y-auto">
        {shown.map((p) => (
          <label key={p.id} className="flex items-center gap-2 text-base">
            <input type="checkbox" checked={value.includes(p.id)} onChange={(e) => onChange(e.target.checked ? [...value, p.id] : value.filter((x) => x !== p.id))} />
            {p.name}
          </label>
        ))}
        {shown.length === 0 && <p className="text-sm text-ink-500">{people.length ? 'Nobody matches.' : 'No one else is in the team yet.'}</p>}
      </div>
    </fieldset>
  );
}

/**
 * Who follows a record, and its chat (CRM-25, COL-03). Observers may open the record and join the chat; people whose role lets them change
 * the record choose them. Give it a key per record.
 */
export function Observers({ kind, id, people: given, canEdit, onChanged }: { kind: Kind; id: string; /** The team, when the page has it already. */ people?: Person[]; canEdit: boolean; onChanged?: () => void }) {
  const router = useRouter();
  const [observers, setObservers] = useState<Observer[] | null>(null);
  const [failed, setFailed] = useState('');
  const [team, setTeam] = useState<Person[]>([]);
  const people = given ?? team;
  const [picked, setPicked] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();

  const load = useCallback(() => {
    api<{ observers: Observer[] }>(`/record-observers/${kind}/${id}`)
      .then((d) => {
        setObservers(d.observers);
        setFailed('');
      })
      .catch((err) => setFailed(err instanceof Error ? err.message : 'Could not load the observers'));
  }, [kind, id]);
  useEffect(() => load(), [load]);

  const choose = () =>
    once(async () => {
      setError('');
      try {
        if (!given && !team.length) setTeam((await api<{ people: Person[] }>('/people')).people);
        setPicked((observers ?? []).map((o) => o.user_id));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load the team');
      }
    });
  const save = () =>
    once(async () => {
      setError('');
      try {
        setObservers((await api<{ observers: Observer[] }>(`/record-observers/${kind}/${id}`, { method: 'PUT', body: { user_ids: picked } })).observers);
        setPicked(null);
        onChanged?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save the observers');
      }
    });
  const discuss = () =>
    once(async () => {
      setError('');
      try {
        const chat = await api<{ id: string }>(`/record-observers/${kind}/${id}/chat`, { method: 'POST' });
        router.push(`/messenger?chat=${chat.id}`);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not open the chat');
      }
    });
  // Someone who has left the team but still observes stays in the list, so saving does not drop them unseen.
  const active = activePeople(people);
  const choices = [...active, ...(observers ?? []).filter((o) => !active.some((p) => p.id === o.user_id)).map((o) => ({ id: o.user_id, name: `${o.name} (left the team)` }))];

  return (
    <section aria-label="Observers" className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-ink-500">Observers:</span>
      {failed ? (
        <span role="alert" className="text-danger-text">
          {failed}{' '}
          <button type="button" className="underline" onClick={load}>
            Try again
          </button>
        </span>
      ) : observers === null ? (
        <span role="status" className="text-ink-500">Loading…</span>
      ) : observers.length === 0 ? (
        <span className="text-ink-500">none</span>
      ) : (
        observers.map((o) => (
          <span key={o.user_id} className="rounded-full bg-surface-subtle px-2 py-0.5">
            {o.name}
          </span>
        ))
      )}
      {canEdit && observers && !failed && (
        <button type="button" className="text-primary hover:underline" disabled={busy} onClick={() => void choose()}>
          {observers.length ? 'Change' : 'Add'}
        </button>
      )}
      <Button size="sm" disabled={busy} onClick={() => void discuss()}>
        Discuss in chat
      </Button>
      {error && !picked && <span role="alert" className="text-danger-text">{error}</span>}
      {picked && (
        <Modal title="Observers" onClose={() => setPicked(null)}>
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <PeopleChecks legend="They can open this record and take part in its chat. Changing it still depends on their role." people={choices} value={picked} onChange={setPicked} />
            {picked.length > MAX && <p role="alert" className="text-sm text-danger-text">A record can have at most {MAX} observers.</p>}
            {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setPicked(null)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy || picked.length > MAX}>Save observers</Button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}

/** Add, remove or replace the observers of many records at once (Bitrix24 group action "Add observers"). */
export function BulkObserversDialog({ path, target, count, nouns, people, onClose, onDone }: {
  /** The list's own bulk address, such as "/deals/bulk". */
  path: string;
  target: { ids?: string[]; filter?: Record<string, unknown> };
  count: number;
  nouns: [one: string, many: string];
  people: Person[];
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [mode, setMode] = useState<'add' | 'remove' | 'replace'>('add');
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const say = (n: number) => `${n.toLocaleString('en-IN')} ${nouns[n === 1 ? 0 : 1]}`;
  const submit = async () => {
    setError('');
    if (!picked.length && mode !== 'replace') return setError('Choose at least one person.');
    try {
      const r = await api<{ updated: number; skipped?: { reason: string }[] }>(path, { method: 'POST', body: { ...target, action: 'observers', mode, user_ids: picked } });
      const left = r.skipped?.length ? ` ${say(r.skipped.length)} left as they were: ${[...new Set(r.skipped.map((s) => s.reason))].join('; ')}.` : '';
      onDone(`Observers changed on ${say(r.updated)}.${left}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the observers');
    }
  };
  return (
    <Modal title={`Observers of ${say(count)}`} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(submit); }}>
        <Labeled label="What to do">
          <select className={fieldClass} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="add">Add these people</option>
            <option value="remove">Take these people off</option>
            <option value="replace">Have only these people</option>
          </select>
        </Labeled>
        <PeopleChecks legend="People" people={activePeople(people)} value={picked} onChange={setPicked} />
        <p className="text-sm text-ink-500">Observers can open the records and take part in their chats. They are told about the change.</p>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>Apply</Button>
        </div>
      </form>
    </Modal>
  );
}
