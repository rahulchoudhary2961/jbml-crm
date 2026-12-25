'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import { BOX_LABELS, refreshFormLayouts, type LayoutAnswer, type RecordKind } from '@/lib/form-layouts';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '../../tasks/task-ui';

type Row = { key: string; shown: boolean };

/** The boxes and tabs of the record's page: their order, and which show (ADM-13). Saved apart from the fields above. */
export function BoxesEditor({ entity, pipelineId, scope, onDirty }: { entity: RecordKind; pipelineId: string; scope: 'standard' | 'me'; onDirty: (dirty: boolean) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [own, setOwn] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();
  const query = `entity=boxes:${entity}${pipelineId ? `&pipeline_id=${pipelineId}` : ''}&scope=${scope}`;

  const show = useCallback((a: LayoutAnswer) => {
    const hidden = new Set(a.layout?.hidden ?? []);
    const saved = (a.layout?.sections.flatMap((s) => s.fields) ?? []).filter((k) => a.fields.keys.includes(k));
    const rest = a.fields.keys.filter((k) => !saved.includes(k));
    setRows([...saved, ...rest].map((key) => ({ key, shown: !hidden.has(key) })));
    setOwn(a.layout !== null);
    setDirty(false);
    setError(null);
  }, []);
  const load = useCallback(() => {
    setRows(null);
    setNotice('');
    setProblem('');
    api<LayoutAnswer>(`/form-layouts?${query}`).then(show).catch(setError);
  }, [query, show]);
  useEffect(() => {
    // Loading the arrangement when the choices change is what this effect is for.
    load();
  }, [load]);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const change = (next: Row[]) => {
    setRows(next);
    setDirty(true);
    setNotice('');
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...rows!];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    change(next);
  };
  const save = async () => {
    setProblem('');
    try {
      const layout = {
        sections: [{ id: 'boxes', title: 'Boxes', fields: rows!.filter((r) => r.shown).map((r) => r.key) }],
        hidden: rows!.filter((r) => !r.shown).map((r) => r.key),
      };
      show(await api<LayoutAnswer>(scope === 'me' ? '/form-layouts/me' : '/form-layouts/standard', { method: 'PUT', body: { entity: `boxes:${entity}`, pipeline_id: pipelineId || undefined, layout } }));
      refreshFormLayouts();
      setNotice('The order of the boxes is saved.');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not save');
    }
  };
  const reset = async () => {
    setProblem('');
    try {
      await api(`/form-layouts?${query}`, { method: 'DELETE' });
      refreshFormLayouts();
      load();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not reset');
    }
  };

  return (
    <section aria-labelledby="boxes-h" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
      <div>
        <h2 id="boxes-h" className="text-md font-semibold">Tabs and boxes on the record page</h2>
        <p className="text-sm text-ink-500">Untick a box to hide it, and set the order. The record’s details always show. On a page with two columns, a box moves within its column.</p>
      </div>
      {error ? (
        <ErrorState error={error} what="the boxes" onRetry={load} />
      ) : !rows ? (
        <p role="status" className="text-sm text-ink-500">Loading…</p>
      ) : (
        <>
          <ul className="flex flex-col gap-1">
            {rows.map((r, i) => (
              <li key={r.key} className="flex flex-wrap items-center gap-2 rounded-md border border-line px-2 py-1">
                <label className="flex min-w-40 flex-1 items-center gap-2 text-base">
                  <input type="checkbox" checked={r.shown} onChange={(e) => change(rows.map((x) => (x.key === r.key ? { ...x, shown: e.target.checked } : x)))} />
                  {BOX_LABELS[r.key] ?? r.key}
                </label>
                <Button size="sm" aria-label={`Move ${BOX_LABELS[r.key] ?? r.key} box up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</Button>
                <Button size="sm" aria-label={`Move ${BOX_LABELS[r.key] ?? r.key} box down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>↓</Button>
              </li>
            ))}
          </ul>
          {notice && <p role="status" className="text-sm text-success-strong">{notice}</p>}
          {problem && <p role="alert" className="text-sm text-danger-strong">{problem}</p>}
          <div className="flex flex-wrap justify-between gap-2">
            <Button disabled={!own || busy} onClick={() => void once(reset)}>{scope === 'me' ? 'Use the company’s order' : 'Reset to the built-in order'}</Button>
            <Button variant="primary" disabled={!dirty || busy} onClick={() => void once(save)}>Save boxes</Button>
          </div>
        </>
      )}
    </section>
  );
}
