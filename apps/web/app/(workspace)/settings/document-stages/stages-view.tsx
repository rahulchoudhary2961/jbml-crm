'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, StatusChip, Tabs, confirmAction } from '@/components/ui';
import { StageColorSelect } from '@/components/crm/StageColor';
import { DOCUMENT_STAGE_NAMES, RestoreName } from '@/components/crm/RestoreName';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import type { DocumentStage } from '@/lib/invoices';
import { isAdmin, useMe } from '@/lib/session';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

type Kind = 'quote' | 'invoice';
interface Row extends Omit<DocumentStage, 'code' | 'id'> {
  /** Existing stages keep their code; new ones have none until saved. */
  code: string | null;
  key: string;
  removed?: boolean;
}
interface Response {
  stages: DocumentStage[];
  max_stages: number;
}

const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
/** What each kind of stage is called for a quote and for an invoice. */
const SEMANTIC_LABEL: Record<Kind, Record<'open' | 'won' | 'lost', string>> = {
  quote: { open: 'In work', won: 'Won (accepted)', lost: 'Lost (rejected)' },
  invoice: { open: 'In work', won: 'Paid', lost: 'Cancelled' },
};
const NOUN: Record<Kind, string> = { quote: 'quote', invoice: 'invoice' };

/**
 * Quote stages and invoice stages (CRM-39), like the lead stages: name them, order them, colour them and say whether each means in work, won or lost.
 * "Draft" always comes first. The stages the app moves documents to (Accepted and Rejected, or Paid and Cancelled) can be renamed and recoloured but
 * not removed. Only people with the right to change stages edit them (the owner and admins).
 */
export function DocumentStagesView() {
  const me = useMe();
  const [kind, setKind] = useState<Kind>('quote');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [max, setMax] = useState(20);
  const [error, setError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState(false);
  const [moveTo, setMoveTo] = useState<Record<string, string>>({});
  const [busy, once] = useOnce();
  const [dirty, setDirty] = useState(false);

  const load = useCallback(
    (k: Kind) => {
      api<Response>(`/document-stages?kind=${k}`)
        .then((d) => {
          setRows(d.stages.map((s) => ({ ...s, key: s.code })));
          setMax(d.max_stages);
          setError(null);
          setMoveTo({});
          setDirty(false);
        })
        .catch(setError);
    },
    [],
  );
  useEffect(() => {
    // Loading the stages when the page opens or the kind changes is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRows(null);
    load(kind);
  }, [load, kind]);

  const touch = () => {
    setDirty(true);
    setSaved(false);
  };
  const change = (key: string, patch: Partial<Row>) => {
    setRows((r) => r && r.map((x) => (x.key === key ? { ...x, ...patch } : x)));
    touch();
  };
  const shift = (key: string, by: -1 | 1) => {
    setRows((r) => {
      if (!r) return r;
      const i = r.findIndex((x) => x.key === key);
      const j = i + by;
      // "Draft" stays first.
      if (j < 1 || j > r.length - 1) return r;
      const next = [...r];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
    touch();
  };
  const add = () => {
    setRows((r) => (r ? [...r, { code: null, key: `new-${Date.now()}`, name: '', position: 0, semantic: 'open', status: 'sent', color: null, is_system: false, document_count: 0 }] : r));
    touch();
  };

  const live = (rows ?? []).filter((r) => !r.removed);
  const atLimit = live.length >= max;

  const save = async () => {
    setSaveError('');
    const stages = live.map((r) => ({ code: r.code ?? undefined, name: r.name, semantic: r.semantic, color: r.color ?? null }));
    const move_to: Record<string, string> = {};
    for (const r of (rows ?? []).filter((x) => x.removed && x.code && (x.document_count ?? 0) > 0)) {
      const target = moveTo[r.key];
      if (!target) return setSaveError(`Choose where to move the ${r.document_count} ${NOUN[kind]}${r.document_count === 1 ? '' : 's'} in “${r.name}”.`);
      move_to[r.code!] = target;
    }
    try {
      await api('/document-stages', { method: 'PUT', body: { kind, stages, move_to } });
      load(kind);
      setSaved(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save the stages');
    }
  };

  const labels = SEMANTIC_LABEL[kind];
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Quote and invoice stages</h1>
        <p className="text-base text-ink-500">
          The steps a quote or an invoice goes through. They are the columns of the board. “Draft” stays first. A quote ends as accepted or rejected; an invoice ends as paid or cancelled.
        </p>
      </div>
      <Tabs
        tabs={[{ id: 'quote', label: 'Quote stages' }, { id: 'invoice', label: 'Invoice stages' }]}
        value={kind}
        onChange={async (k) => {
          if (dirty && !(await confirmAction('Leave without saving your changes?'))) return;
          setKind(k as Kind);
        }}
        label="Kind of document"
        idPrefix="dst"
      />

      {error ? (
        <ErrorState error={error} what="stages" onRetry={() => load(kind)} />
      ) : me && !isAdmin(me) ? (
        <StateBox title="You don't have access">Only the owner or an admin can change these stages. You can still move quotes and invoices between them.</StateBox>
      ) : !rows ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading stages…
        </div>
      ) : (
        <>
          <ol className="flex flex-col gap-3">
            {rows.map((r, i) => {
              const idx = live.findIndex((x) => x.key === r.key);
              const sameKind = live.filter((x) => x.code && x.key !== r.key && x.semantic === r.semantic);
              return (
                <li key={r.key} className={cn('rounded-lg border border-line bg-surface p-3', r.removed && 'opacity-60')}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="w-6 text-sm text-ink-500">{i + 1}</span>
                    <input
                      aria-label={`Name of stage ${i + 1}`}
                      className={cn(field, 'min-w-48 flex-1', r.removed && 'line-through')}
                      value={r.name}
                      maxLength={40}
                      disabled={r.removed}
                      onChange={(e) => change(r.key, { name: e.target.value })}
                      placeholder="Stage name"
                    />
                    {r.code && !r.removed && <RestoreName name={r.name} original={DOCUMENT_STAGE_NAMES[kind][r.code]} onRestore={(name) => change(r.key, { name })} />}
                    {r.code ? (
                      <StatusChip tone={r.semantic === 'won' ? 'success' : r.semantic === 'lost' ? 'danger' : 'info'}>{labels[r.semantic]}</StatusChip>
                    ) : (
                      <select aria-label={`Kind of ${r.name || 'stage'}`} className={field} value={r.semantic} onChange={(e) => change(r.key, { semantic: e.target.value as Row['semantic'] })}>
                        <option value="open">{labels.open}</option>
                        {kind === 'quote' && <option value="won">{labels.won}</option>}
                        <option value="lost">{labels.lost}</option>
                      </select>
                    )}
                    <StageColorSelect label={`Colour of ${r.name || 'stage'}`} value={r.color} onChange={(c) => change(r.key, { color: c })} />
                    {r.code && (
                      <span className="text-sm text-ink-500">
                        {r.document_count ?? 0} {NOUN[kind]}
                        {r.document_count === 1 ? '' : 's'}
                      </span>
                    )}
                    {!r.removed && r.code !== 'draft' && (
                      <>
                        <Button size="sm" aria-label={`Move ${r.name || 'stage'} up`} disabled={idx <= 1} onClick={() => shift(r.key, -1)}>
                          ↑
                        </Button>
                        <Button size="sm" aria-label={`Move ${r.name || 'stage'} down`} disabled={idx >= live.length - 1} onClick={() => shift(r.key, 1)}>
                          ↓
                        </Button>
                      </>
                    )}
                    {!r.is_system && (
                      <Button
                        size="sm"
                        variant={r.removed ? 'secondary' : 'danger'}
                        onClick={() => {
                          if (r.code === null) setRows((x) => x && x.filter((y) => y.key !== r.key));
                          else change(r.key, { removed: !r.removed });
                          touch();
                        }}
                      >
                        {r.removed ? 'Keep' : 'Remove'}
                      </Button>
                    )}
                  </div>
                  {r.is_system && r.code === 'draft' && <p className="mt-2 text-sm text-ink-500">New {NOUN[kind]}s start here.</p>}
                  {r.is_system && r.code !== 'draft' && <p className="mt-2 text-sm text-ink-500">The app moves {NOUN[kind]}s here by itself, so this stage can be renamed but not removed.</p>}
                  {r.removed && (r.document_count ?? 0) > 0 && (
                    <label className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                      Move its {r.document_count} {NOUN[kind]}
                      {r.document_count === 1 ? '' : 's'} to
                      <select className={field} value={moveTo[r.key] ?? ''} onChange={(e) => setMoveTo({ ...moveTo, [r.key]: e.target.value })}>
                        <option value="">Choose a stage</option>
                        {sameKind.map((x) => (
                          <option key={x.key} value={x.code!}>
                            {x.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </li>
              );
            })}
          </ol>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={add} disabled={atLimit}>
              Add a stage
            </Button>
            {atLimit && (
              <p role="status" className="text-sm text-ink-500">
                You have reached the limit of {max} stages. Remove one to add another.
              </p>
            )}
            <span className="flex-1" />
            {saved && !dirty && (
              <p role="status" className="text-sm text-success-strong">
                Saved.
              </p>
            )}
            <Button variant="primary" disabled={!dirty || busy} onClick={() => void once(save)}>
              Save stages
            </Button>
          </div>
          {saveError && (
            <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">
              {saveError}
            </p>
          )}
        </>
      )}
    </div>
  );
}
