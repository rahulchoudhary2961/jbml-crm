'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button, Labeled, Modal, Skeleton, confirmAction, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { recordTokens } from '@/components/crm/RuleSettings';
import { Captioned, TextWithTokens } from '@/components/crm/ValueInput';
import { api, ApiError } from '@/lib/api';
import type { Catalogue, StageRow } from '@/lib/automation';
import { ErrorState, StateBox } from '../tasks/task-ui';

interface Tunnel {
  id: string;
  name: string;
  enabled: boolean;
  /** It has conditions, set on the rules board. */
  conditional: boolean;
  from_pipeline_id: string;
  from_stage: string;
  to_pipeline_id: string | null;
  to_stage: string | null;
  mode: 'copy' | 'move';
  deal_name: string;
  owner: string | null;
  problem: string | null;
}
interface Pipeline { id: string; name: string; is_default: boolean; stages: StageRow[] }
interface Data { pipelines: Pipeline[]; tunnels: Tunnel[]; can_edit: boolean; stage_limit: number }
type Draft = Omit<Tunnel, 'id' | 'problem' | 'conditional'> & { id?: string };

/**
 * Pipelines and the tunnels between them (CRM-36): every pipeline with its stages, and what leads from one to another. A tunnel is a rule
 * on its first stage, so the rules board shows the same ones.
 */
export function TunnelsView({ cat }: { cat: Catalogue | null }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<Data>('/automation/tunnels'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    // Loading the pipelines from the API when the tab opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (error) return <ErrorState error={error} onRetry={() => void load()} what="pipelines and tunnels" />;
  if (!data) {
    return (
      <div role="status" aria-label="Loading pipelines and tunnels" className="flex flex-col gap-3">
        {Array.from({ length: 2 }, (_, i) => <Skeleton key={i} className="h-40 w-full" />)}
      </div>
    );
  }
  if (!data.pipelines.length) return <StateBox title="No pipelines yet" action={<Link className="text-primary hover:underline" href="/deals">Go to deals</Link>}>Create a deal pipeline first. Tunnels then lead from one pipeline to another.</StateBox>;

  const nameOf = (id: string | null) => data.pipelines.find((p) => p.id === id)?.name ?? 'A deleted pipeline';
  const stageName = (pipeline: string | null, key: string | null) => (key ? data.pipelines.find((p) => p.id === pipeline)?.stages.find((s) => s.key === key)?.name ?? 'a deleted stage' : 'the first stage');
  const several = data.pipelines.length > 1;
  const add = (from: Pipeline, stage: string) => {
    const to = data.pipelines.find((p) => p.id !== from.id);
    setEditing({ name: '', enabled: true, from_pipeline_id: from.id, from_stage: stage, to_pipeline_id: to?.id ?? null, to_stage: null, mode: 'copy', deal_name: '', owner: null });
  };
  const remove = async (t: Tunnel) => {
    if (!(await confirmAction(`Delete the tunnel “${t.name}”? Deals no longer go from “${stageName(t.from_pipeline_id, t.from_stage)}” to “${nameOf(t.to_pipeline_id)}”.`))) return;
    try {
      setData(await api<Data>(`/automation/tunnels/${t.id}`, { method: 'DELETE' }));
      setNotice({ text: `Deleted “${t.name}”.` });
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : 'Could not delete', bad: true });
    }
  };

  return (
    <section aria-label="Pipelines and tunnels" className="flex flex-col gap-4">
      <p className="text-base text-ink-500">A tunnel takes a deal that reaches a stage on to another pipeline: as a copy, or the deal itself. It is also a rule on that stage, so you can give it a delay or conditions under Deal rules.</p>
      {!data.can_edit && <p role="status" className="rounded-lg border border-line bg-surface-subtle p-3 text-base">You can look at the tunnels. Changing them needs the “Manage automation rules” permission.</p>}
      {notice && <p role={notice.bad ? 'alert' : 'status'} className={cn('rounded-lg border p-3 text-base', notice.bad ? 'border-danger-line bg-danger-faint text-danger-strong' : 'border-line bg-surface-subtle')}>{notice.text}</p>}
      {!several ? (
        <StateBox title="Only one pipeline so far">A tunnel leads from one pipeline to another. Add a second pipeline on the Deals page, then come back.</StateBox>
      ) : !data.tunnels.length && (
        <StateBox title="No tunnels yet">{data.can_edit ? 'Choose “Add a tunnel” under the stage a deal should leave from.' : 'Nobody has set up a tunnel yet.'}</StateBox>
      )}
      {data.pipelines.map((p) => (
        <section key={p.id} aria-label={p.name} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-md font-semibold">{p.name}</h2>
            <Link href={`/automation?entity=deal&pipeline_id=${p.id}`} className="text-sm text-primary hover:underline">Rules of {p.name}</Link>
          </div>
          {p.stages.length <= 2 ? (
            <p className="text-base text-ink-500">This pipeline has no stages yet.</p>
          ) : (
            <ul className="flex gap-2 overflow-x-auto pb-1" aria-label={`Stages of ${p.name}`}>
              {p.stages.map((s) => {
                const out = data.tunnels.filter((t) => t.from_pipeline_id === p.id && t.from_stage === s.key);
                const first = p.stages[0].key === s.key;
                const into = data.tunnels.filter((t) => t.to_pipeline_id === p.id && (t.to_stage === s.key || (!t.to_stage && first)));
                return (
                  <li key={s.key} className="flex w-56 shrink-0 flex-col gap-2 rounded-md bg-surface-subtle p-2">
                    <span className="truncate text-base font-medium">{s.name}</span>
                    {into.map((t) => <span key={t.id} className="text-xs text-ink-500">Arrives from {nameOf(t.from_pipeline_id)}: {stageName(t.from_pipeline_id, t.from_stage)}{t.enabled ? '' : ' (off)'}</span>)}
                    {out.map((t) => (
                      <article key={t.id} className={cn('flex flex-col gap-1 rounded-md border bg-surface p-2', t.problem ? 'border-danger-line' : 'border-line', !t.enabled && 'opacity-60')}>
                        <span className="flex items-start gap-1 text-base"><ArrowRight size={16} aria-hidden className="mt-0.5 shrink-0" /><span>{nameOf(t.to_pipeline_id)}: {stageName(t.to_pipeline_id, t.to_stage)}</span></span>
                        <span className="text-xs text-ink-500">{t.mode === 'move' ? 'The deal moves' : 'The deal is copied'}{t.conditional ? ', under conditions' : ''}{t.enabled ? '' : ' · Off'}</span>
                        {t.problem && <span className="text-xs text-danger-text">{t.problem}. Edit it to choose another.</span>}
                        {data.can_edit && (
                          <span className="flex gap-2 border-t border-line-subtle pt-1">
                            <button type="button" className="text-xs text-primary hover:underline" aria-label={`Edit the tunnel ${t.name}`} onClick={() => setEditing({ ...t })}>Edit</button>
                            <button type="button" className="text-xs text-ink-600 hover:underline" aria-label={`Delete the tunnel ${t.name}`} onClick={() => void remove(t)}>Delete</button>
                          </span>
                        )}
                      </article>
                    ))}
                    {data.can_edit && several && <Button size="sm" variant="ghost" aria-label={`Add a tunnel from ${p.name}: ${s.name}`} onClick={() => add(p, s.key)}>+ Add a tunnel</Button>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
      {editing && (
        <TunnelDialog
          draft={editing}
          pipelines={data.pipelines}
          cat={cat}
          onClose={() => setEditing(null)}
          onSaved={(d) => {
            setData(d);
            setEditing(null);
            setNotice({ text: 'Tunnel saved.' });
          }}
        />
      )}
    </section>
  );
}

function TunnelDialog({ draft, pipelines, cat, onClose, onSaved }: { draft: Draft; pipelines: Pipeline[]; cat: Catalogue | null; onClose: () => void; onSaved: (d: Data) => void }) {
  const [t, setT] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const from = pipelines.find((p) => p.id === t.from_pipeline_id);
  const others = pipelines.filter((p) => p.id !== t.from_pipeline_id);
  const to = others.find((p) => p.id === t.to_pipeline_id);
  const open = (p?: Pipeline) => (p?.stages ?? []).filter((s) => s.key !== 'won' && s.key !== 'lost');
  const lostStage = t.to_stage && !open(to).some((s) => s.key === t.to_stage);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const { id, conditional: _c, problem: _p, ...body } = t as Tunnel;
      onSaved(await api<Data>(id ? `/automation/tunnels/${id}` : '/automation/tunnels', { method: id ? 'PUT' : 'POST', body: { ...body, name: body.name.trim() || `Tunnel to ${to?.name ?? 'another pipeline'}` } }));
    } catch (e) {
      setError(`${e instanceof ApiError && e.status === 402 ? 'Limit reached. ' : ''}${e instanceof Error ? e.message : 'Could not save'}`);
      setBusy(false);
    }
  };
  return (
    <Modal title={t.id ? `Edit “${draft.name}”` : 'Add a tunnel'} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <fieldset className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <legend className="mb-1 text-sm font-medium text-ink-700">When a deal reaches</legend>
          <Labeled label="Pipeline">
            <select className={fieldClass} value={t.from_pipeline_id} onChange={(e) => {
              const next = pipelines.find((p) => p.id === e.target.value);
              setT({ ...t, from_pipeline_id: e.target.value, from_stage: next?.stages[0]?.key ?? '', ...(t.to_pipeline_id === e.target.value ? { to_pipeline_id: null, to_stage: null } : {}) });
            }}>
              {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Labeled>
          <Labeled label="Stage">
            <select className={fieldClass} value={t.from_stage} onChange={(e) => setT({ ...t, from_stage: e.target.value })}>
              {!from?.stages.some((s) => s.key === t.from_stage) && <option value={t.from_stage}>A deleted stage</option>}
              {from?.stages.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select>
          </Labeled>
        </fieldset>
        <fieldset className="flex gap-4">
          <legend className="mb-1 text-sm font-medium text-ink-700">The deal</legend>
          {([['copy', 'is copied to'], ['move', 'moves to']] as const).map(([k, l]) => (
            <label key={k} className="flex items-center gap-2 text-base"><input type="radio" name="tunnel-mode" checked={t.mode === k} onChange={() => setT({ ...t, mode: k })} /> {l}</label>
          ))}
        </fieldset>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Labeled label="Pipeline it leads to *">
            <select className={fieldClass} value={t.to_pipeline_id ?? ''} onChange={(e) => setT({ ...t, to_pipeline_id: e.target.value || null, to_stage: null })}>
              <option value="">Choose a pipeline</option>
              {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Labeled>
          <Labeled label="Stage it leads to">
            <select className={fieldClass} value={t.to_stage ?? ''} disabled={!to} onChange={(e) => setT({ ...t, to_stage: e.target.value || null })}>
              <option value="">The first stage</option>
              {lostStage && <option value={t.to_stage!}>A deleted stage</option>}
              {open(to).map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select>
          </Labeled>
        </div>
        {t.mode === 'copy' && (
          <>
            <Captioned label="Name of the copy">
              <TextWithTokens label="Name of the copy" value={t.deal_name} placeholder="The deal’s own name" tokens={recordTokens(cat?.fields.deal ?? [])} onChange={(deal_name) => setT({ ...t, deal_name })} />
            </Captioned>
            <Labeled label="Responsible for the copy">
              <select className={fieldClass} value={t.owner ?? ''} onChange={(e) => setT({ ...t, owner: e.target.value || null })}>
                <option value="">The deal’s owner</option>
                {t.owner && !cat?.people.some((p) => p.id === t.owner) && <option value={t.owner}>{t.owner.startsWith('{{') ? 'From a variable or constant' : 'Someone who left'}</option>}
                {cat?.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Labeled>
          </>
        )}
        <Labeled label="Tunnel name"><input className={fieldClass} maxLength={200} value={t.name} placeholder={`Tunnel to ${to?.name ?? 'another pipeline'}`} onChange={(e) => setT({ ...t, name: e.target.value })} /></Labeled>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={t.enabled} onChange={(e) => setT({ ...t, enabled: e.target.checked })} /> On</label>
        {error && <p role="alert" className="text-base text-danger-text">{error}</p>}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={busy || !t.to_pipeline_id}>{busy ? 'Saving…' : 'Save'}</Button>
          <Button type="button" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Modal>
  );
}
