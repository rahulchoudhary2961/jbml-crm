'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Labeled, Modal, Tabs, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { formatDay, parseRupees, REQUIRABLE, rupees, type Deal, type Pipeline, type Stage } from '@/lib/deals';
import { activePeople, personById, type Person } from '@/lib/tasks';
import { ErrorState, PersonAvatar, StateBox } from '../tasks/task-ui';
import type { Contact } from '../contacts/contacts-view';

type View = 'open' | 'won' | 'lost';

/** Deal pipeline board (CRM-03, CRM-06). */
export function DealsView() {
  const router = useRouter();
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [pipelineId, setPipelineId] = useState('');
  const [pipeline, setPipeline] = useState<(Pipeline & { stages: Stage[] }) | null>(null);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [view, setView] = useState<View>('open');
  const [query, setQuery] = useState('');
  const [owner, setOwner] = useState('any');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [editStages, setEditStages] = useState(false);
  const [over, setOver] = useState<string | null>(null);

  const loadPipelines = useCallback(async () => {
    try {
      const list = await api<Pipeline[]>('/deals/pipelines');
      setPipelines(list);
      setPipelineId((cur) => (cur && list.some((p) => p.id === cur) ? cur : (list.find((p) => p.is_default) ?? list[0])?.id ?? ''));
      if (list.length === 0) setLoading(false);
    } catch (err) {
      setError(err);
      setLoading(false);
    }
  }, []);

  const loadBoard = useCallback(async () => {
    if (!pipelineId) return;
    try {
      const [p, d] = await Promise.all([
        api<Pipeline & { stages: Stage[] }>(`/deals/pipelines/${pipelineId}`),
        api<Deal[]>(`/deals/pipeline/${pipelineId}?status=${view}`),
      ]);
      setPipeline(p);
      setDeals(d);
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [pipelineId, view]);

  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPipelines();
    api<{ people: Person[] }>('/people').then((d) => setPeople(d.people)).catch(() => {});
  }, [loadPipelines]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadBoard();
  }, [loadBoard]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return deals.filter(
      (d) =>
        (owner === 'any' || d.owner_id === owner) &&
        (!q || `${d.name} ${d.contact_name ?? ''} ${d.company_name ?? ''}`.toLowerCase().includes(q)),
    );
  }, [deals, query, owner]);

  const move = async (deal: Deal, stageId: string) => {
    if (deal.stage_id === stageId) return;
    setDeals((ds) => ds.map((d) => (d.id === deal.id ? { ...d, stage_id: stageId } : d)));
    try {
      await api(`/deals/${deal.id}`, { method: 'PUT', body: { stage_id: stageId } });
      setNotice(null);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not move the deal' });
    }
    await loadBoard();
  };

  const total = shown.reduce((s, d) => s + (d.value ?? 0), 0);
  const weighted = shown.reduce((s, d) => s + Math.round(((d.value ?? 0) * (d.win_probability ?? 0)) / 100), 0);

  if (loading) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading deals…</div>;
  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="deals" onRetry={() => void loadPipelines()} /></div>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-3xl font-semibold">Deals</h1>
            <select aria-label="Pipeline" className={cn(fieldBase, 'w-auto')} value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <p className="text-base text-ink-500">
            {shown.length} {view} deal{shown.length === 1 ? '' : 's'} · {rupees(total)}
            {view === 'open' && ` · ${rupees(weighted)} weighted by win probability`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setEditStages(true)}>Edit pipeline</Button>
          <Button variant="primary" onClick={() => setNewOpen(true)} disabled={!pipeline}>
            New deal
          </Button>
        </div>
      </div>

      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={cn('flex justify-between rounded-lg border p-3 text-base', notice.ok ? 'border-success-line bg-success-subtle' : 'border-danger-line bg-danger-faint text-danger-strong')}>
          {notice.text}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="px-2">×</button>
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          tabs={[
            { id: 'open', label: 'Open' },
            { id: 'won', label: 'Won' },
            { id: 'lost', label: 'Lost' },
          ]}
          value={view}
          onChange={(v) => setView(v as View)}
          label="Deal status"
          idPrefix="deals"
        />
        <div className="flex gap-2">
          <input type="search" aria-label="Search deals" placeholder="Search deal, contact, company" value={query} onChange={(e) => setQuery(e.target.value)} className={cn(fieldBase, 'w-64')} />
          <select aria-label="Owner" className={cn(fieldBase, 'w-48')} value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="any">Owner: anyone</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {!pipeline ? (
        <StateBox title="No pipeline yet" action={<Button onClick={() => setEditStages(true)}>Create a pipeline</Button>} />
      ) : deals.length === 0 && view === 'open' ? (
        <StateBox title="No open deals" action={<Button variant="primary" onClick={() => setNewOpen(true)}>New deal</Button>}>
          Create a deal here, from a contact, or by converting a lead.
        </StateBox>
      ) : view !== 'open' ? (
        shown.length === 0 ? (
          <StateBox title={`No ${view} deals`} />
        ) : (
          <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
            {shown.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <span>
                  <Link href={`/deals/${d.id}`} className="font-medium text-ink hover:underline">{d.name}</Link>
                  <span className="text-sm text-ink-500"> · {d.company_name ?? d.contact_name ?? 'No contact'}{d.lost_reason ? ` · Reason: ${d.lost_reason}` : ''}</span>
                </span>
                <span className="font-semibold">{rupees(d.value)}</span>
              </li>
            ))}
          </ul>
        )
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2">
          {pipeline.stages.map((stage) => {
            const col = shown.filter((d) => (d.stage_id ?? pipeline.stages[0]?.id) === stage.id);
            return (
              <section
                key={stage.id}
                aria-label={`${stage.name} stage`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(stage.id);
                }}
                onDragLeave={() => setOver(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const deal = deals.find((d) => d.id === e.dataTransfer.getData('text/plain'));
                  if (deal) void move(deal, stage.id);
                }}
                className={cn('flex min-w-56 flex-1 flex-col gap-2 self-start rounded-lg bg-surface-subtle p-2', over === stage.id && 'ring')}
              >
                <div className="px-1">
                  <h2 className="text-md font-semibold">{stage.name}</h2>
                  <p className="text-xs text-ink-500">
                    {col.length} · {rupees(col.reduce((s, d) => s + (d.value ?? 0), 0))}
                    {stage.win_probability !== null ? ` · ${stage.win_probability}%` : ''}
                  </p>
                  {stage.required_fields?.length > 0 && <p className="text-xs text-ink-500">Needs: {stage.required_fields.map((f) => REQUIRABLE[f] ?? f).join(', ')}</p>}
                </div>
                {col.map((d) => (
                  <article
                    key={d.id}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', d.id)}
                    className="group flex cursor-grab flex-col gap-1 rounded-lg border border-line bg-surface p-3"
                  >
                    <Link href={`/deals/${d.id}`} className="text-md font-semibold text-ink hover:underline">
                      {d.name}
                    </Link>
                    <p className="text-sm text-ink-500">{d.company_name ?? d.contact_name ?? 'No contact yet'}</p>
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-semibold">{rupees(d.value)}</span>
                      <span className="flex items-center gap-1 text-ink-500">
                        {d.expected_close_date && formatDay(d.expected_close_date)}
                        <PersonAvatar person={personById(people, d.owner_id)} />
                      </span>
                    </div>
                    <label className="hidden items-center gap-2 text-xs text-ink-500 group-focus-within:flex group-hover:flex">
                      Move to
                      <select className="h-7 flex-1 rounded-md border border-line bg-surface px-1 text-xs" value={d.stage_id ?? ''} onChange={(e) => void move(d, e.target.value)}>
                        {pipeline.stages.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </article>
                ))}
              </section>
            );
          })}
        </div>
      )}

      {newOpen && pipeline && (
        <NewDealDialog
          pipeline={pipeline}
          people={people}
          onClose={() => setNewOpen(false)}
          onCreated={(d) => router.push(`/deals/${d.id}`)}
        />
      )}
      {editStages && (
        <PipelineEditor
          pipeline={pipeline}
          onClose={() => setEditStages(false)}
          onSaved={(id, msg) => {
            setEditStages(false);
            setNotice({ ok: true, text: msg });
            if (id) setPipelineId(id);
            void loadPipelines().then(loadBoard);
          }}
        />
      )}
    </div>
  );
}

export function NewDealDialog({
  pipeline,
  people,
  contactId,
  onClose,
  onCreated,
}: {
  pipeline: Pipeline & { stages: Stage[] };
  people: Person[];
  contactId?: string;
  onClose: () => void;
  onCreated: (d: Deal) => void;
}) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [f, setF] = useState({ name: '', value: '', contact_id: contactId ?? '', expected_close_date: '', owner_id: '', stage_id: pipeline.stages[0]?.id ?? '' });
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ contacts: Contact[] }>('/contacts').then((d) => setContacts(d.contacts)).catch(() => {});
  }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = parseRupees(f.value);
    if (f.value && value === null) return setError('Enter the value in rupees, e.g. 1,50,000');
    try {
      onCreated(
        await api<Deal>('/deals', {
          method: 'POST',
          body: { name: f.name, value, pipeline_id: pipeline.id, stage_id: f.stage_id, contact_id: f.contact_id || undefined, expected_close_date: f.expected_close_date || undefined, owner_id: f.owner_id || undefined },
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the deal');
    }
  };
  return (
    <Modal title="New deal" onClose={onClose}>
      <form onSubmit={save} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Labeled label="Deal name" className="md:col-span-2">
          <input autoFocus required className={fieldClass} value={f.name} onChange={set('name')} placeholder="200 m silk for Bangalore Silks" />
        </Labeled>
        <Labeled label="Value (₹)">
          <input inputMode="decimal" className={fieldClass} value={f.value} onChange={set('value')} placeholder="1,50,000" />
        </Labeled>
        <Labeled label="Expected close date">
          <input type="date" className={fieldClass} value={f.expected_close_date} onChange={set('expected_close_date')} />
        </Labeled>
        <Labeled label="Contact">
          <select className={fieldClass} value={f.contact_id} onChange={set('contact_id')}>
            <option value="">None yet</option>
            {contacts.map((c) => (
              <option key={c.id} value={c.id}>
                {[c.first_name, c.last_name].filter(Boolean).join(' ')}{c.company_name ? ` · ${c.company_name}` : ''}
              </option>
            ))}
          </select>
        </Labeled>
        <Labeled label="Stage">
          <select className={fieldClass} value={f.stage_id} onChange={set('stage_id')}>
            {pipeline.stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Labeled>
        <Labeled label="Owner">
          <select className={fieldClass} value={f.owner_id} onChange={set('owner_id')}>
            <option value="">Me</option>
            {activePeople(people).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Labeled>
        {error && <p role="alert" className="text-sm text-danger-text md:col-span-2">{error}</p>}
        <div className="flex justify-end md:col-span-2">
          <Button type="submit" variant="primary">Create deal</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Rename, add, reorder and remove stages; set win probability and required fields (CRM-06). */
function PipelineEditor({ pipeline, onClose, onSaved }: { pipeline: (Pipeline & { stages: Stage[] }) | null; onClose: () => void; onSaved: (newId: string | null, msg: string) => void }) {
  const [name, setName] = useState(pipeline?.name ?? '');
  const [stages, setStages] = useState<Partial<Stage>[]>(pipeline?.stages ?? []);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const update = (i: number, patch: Partial<Stage>) => setStages(stages.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const moveStage = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= stages.length) return;
    const next = [...stages];
    [next[i], next[j]] = [next[j], next[i]];
    setStages(next);
  };
  const save = async () => {
    setError('');
    try {
      if (!pipeline) return;
      if (name.trim() && name !== pipeline.name) await api(`/deals/pipelines/${pipeline.id}`, { method: 'PUT', body: { name } });
      await api(`/deals/pipelines/${pipeline.id}/stages`, {
        method: 'PUT',
        body: { stages: stages.map((s) => ({ id: s.id, name: s.name, win_probability: s.win_probability ?? undefined, required_fields: s.required_fields ?? [] })) },
      });
      onSaved(null, 'Pipeline saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };
  return (
    <Modal title="Edit pipeline" onClose={onClose} wide>
      {pipeline && (
        <>
          <Labeled label="Pipeline name">
            <input className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} />
          </Labeled>
          <p className="text-sm text-ink-500">Deals in a removed stage move to the first stage. Required fields must be filled before a deal can enter that stage.</p>
          <ol className="flex flex-col gap-2">
            {stages.map((s, i) => (
              <li key={s.id ?? `new-${i}`} className="flex flex-col gap-2 rounded-md border border-line p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input aria-label="Stage name" className={cn(fieldBase, 'w-48')} value={s.name ?? ''} onChange={(e) => update(i, { name: e.target.value })} />
                  <label className="flex items-center gap-1 text-sm">
                    Win %
                    <input aria-label="Win probability" type="number" min={0} max={100} className={cn(fieldBase, 'w-20')} value={s.win_probability ?? ''} onChange={(e) => update(i, { win_probability: e.target.value === '' ? null : Number(e.target.value) })} />
                  </label>
                  <Button size="sm" onClick={() => moveStage(i, -1)} aria-label="Move up">↑</Button>
                  <Button size="sm" onClick={() => moveStage(i, 1)} aria-label="Move down">↓</Button>
                  <Button size="sm" onClick={() => setStages(stages.filter((_, j) => j !== i))} disabled={stages.length <= 1}>Remove</Button>
                </div>
                <div className="flex flex-wrap gap-3 text-sm">
                  <span className="text-ink-500">Needs:</span>
                  {Object.entries(REQUIRABLE).map(([k, label]) => (
                    <label key={k} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={(s.required_fields ?? []).includes(k)}
                        onChange={(e) => update(i, { required_fields: e.target.checked ? [...(s.required_fields ?? []), k] : (s.required_fields ?? []).filter((x) => x !== k) })}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </li>
            ))}
          </ol>
          <div className="flex gap-2">
            <input aria-label="New stage name" placeholder="New stage" className={cn(fieldBase, 'w-48')} value={newName} onChange={(e) => setNewName(e.target.value)} />
            <Button size="sm" onClick={() => { if (newName.trim()) { setStages([...stages, { name: newName.trim(), required_fields: [] }]); setNewName(''); } }}>
              Add stage
            </Button>
          </div>
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-3">
            <span className="flex gap-2">
              <Button
                onClick={async () => {
                  const n = prompt('Name of the new pipeline', 'Exports');
                  if (!n) return;
                  try {
                    const p = await api<Pipeline>('/deals/pipelines', { method: 'POST', body: { name: n } });
                    onSaved(p.id, `Pipeline “${n}” created.`);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not create');
                  }
                }}
              >
                New pipeline
              </Button>
              {!pipeline.is_default && (
                <Button onClick={async () => { await api(`/deals/pipelines/${pipeline.id}`, { method: 'PUT', body: { is_default: true } }); onSaved(null, `${pipeline.name} is now the default pipeline.`); }}>
                  Make default
                </Button>
              )}
              <Button
                variant="danger"
                onClick={async () => {
                  if (!confirm(`Delete the pipeline “${pipeline.name}”?`)) return;
                  try {
                    await api(`/deals/pipelines/${pipeline.id}`, { method: 'DELETE' });
                    onSaved('', 'Pipeline deleted.');
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not delete');
                  }
                }}
              >
                Delete pipeline
              </Button>
            </span>
            <Button variant="primary" onClick={() => void save()}>Save</Button>
          </div>
        </>
      )}
    </Modal>
  );
}
