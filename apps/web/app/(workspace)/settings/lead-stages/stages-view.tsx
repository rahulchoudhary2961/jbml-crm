'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, StatusChip } from '@/components/ui';
import { StageColorSelect } from '@/components/crm/StageColor';
import { LEAD_STAGE_NAMES, RestoreName } from '@/components/crm/RestoreName';
import { cn } from '@/components/ui/cn';
import { isAdmin, useMe } from '@/lib/session';
import { api } from '@/lib/api';
import { REQUIRABLE, type LeadStage } from '@/lib/lead-stages';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Row extends Omit<LeadStage, 'code'> {
  /** Existing stages keep their code; new ones have none until saved. */
  code: string | null;
  key: string;
  removed?: boolean;
}
interface Response {
  stages: LeadStage[];
  max_stages: number;
}

const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
const SEMANTIC_LABEL = { open: 'In work', won: 'Won', lost: 'Lost' } as const;

/**
 * Lead stages (CRM-24): name them, mark which mean "in work" or "lost", and choose the fields a lead
 * must have before it enters a stage. Like Bitrix24's lead stages (crm-modules.md §2.6).
 * "New" always comes first and "Converted" last. Only the owner and admins edit (finer roles: ADM-05).
 */
export function StagesView() {
  const me = useMe();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [max, setMax] = useState(20);
  const [error, setError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState(false);
  const [moveTo, setMoveTo] = useState<Record<string, string>>({});
  const [busy, once] = useOnce();
  const [dirty, setDirty] = useState(false);

  const load = useCallback(() => {
    api<Response>('/lead-stages')
      .then((d) => {
        setRows(d.stages.map((s) => ({ ...s, key: s.code })));
        setMax(d.max_stages);
        setError(null);
        setMoveTo({});
        setDirty(false);
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    // Loading the stages when the page opens is what this effect is for.
    load();
  }, [load]);

  const change = (key: string, patch: Partial<Row>) => {
    setRows((r) => r && r.map((x) => (x.key === key ? { ...x, ...patch } : x)));
    setDirty(true);
    setSaved(false);
  };
  const shift = (key: string, by: -1 | 1) => {
    setRows((r) => {
      if (!r) return r;
      const i = r.findIndex((x) => x.key === key);
      const j = i + by;
      // "New" stays first and "Converted" last.
      if (j < 1 || j > r.length - 2) return r;
      const next = [...r];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
    setDirty(true);
    setSaved(false);
  };
  const add = () => {
    setRows((r) => {
      if (!r) return r;
      const row: Row = { code: null, key: `new-${Date.now()}`, name: '', position: 0, semantic: 'open', required_fields: [], is_system: false, color: null, lead_count: 0 };
      return [...r.slice(0, -1), row, r[r.length - 1]];
    });
    setDirty(true);
    setSaved(false);
  };

  const live = (rows ?? []).filter((r) => !r.removed);
  const atLimit = live.length >= max;

  const save = async () => {
    setSaveError('');
    const stages = live.map((r) => ({ code: r.code ?? undefined, name: r.name, semantic: r.semantic, required_fields: r.required_fields, color: r.color ?? null }));
    const removedWithLeads = (rows ?? []).filter((r) => r.removed && r.code && (r.lead_count ?? 0) > 0);
    const move_to: Record<string, string> = {};
    for (const r of removedWithLeads) {
      const target = moveTo[r.key];
      if (!target) return setSaveError(`Choose where to move the ${r.lead_count} lead${r.lead_count === 1 ? '' : 's'} in “${r.name}”.`);
      move_to[r.code!] = target;
    }
    try {
      await api('/lead-stages', { method: 'PUT', body: { stages, move_to } });
      load();
      setSaved(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save the stages');
    }
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Lead stages</h1>
        <p className="text-base text-ink-500">
          The steps a lead goes through. Mark each as in work or lost, and choose what a lead must have before it enters a stage. “New” stays first and “Converted” last.
        </p>
      </div>

      {error ? (
        <ErrorState error={error} what="lead stages" onRetry={load} />
      ) : me && !isAdmin(me) ? (
        <StateBox title="You don't have access">Only the owner or an admin can change the lead stages. You can still move leads between them.</StateBox>
      ) : !rows ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading stages…
        </div>
      ) : (
        <>
          <ol className="flex flex-col gap-3">
            {rows.map((r, i) => {
              const fixedFirst = r.code === 'new';
              const fixedLast = r.code === 'converted';
              const idx = live.findIndex((x) => x.key === r.key);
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
                    {r.code && !r.removed && <RestoreName name={r.name} original={LEAD_STAGE_NAMES[r.code]} onRestore={(name) => change(r.key, { name })} />}
                    {r.is_system ? (
                      <StatusChip tone={fixedLast ? 'ai' : 'info'}>{SEMANTIC_LABEL[r.semantic]}</StatusChip>
                    ) : (
                      <select
                        aria-label={`Kind of ${r.name || 'stage'}`}
                        className={field}
                        value={r.semantic}
                        disabled={r.removed}
                        onChange={(e) => change(r.key, { semantic: e.target.value as 'open' | 'lost' })}
                      >
                        <option value="open">In work</option>
                        <option value="lost">Lost (asks for a reason)</option>
                      </select>
                    )}
                    <StageColorSelect label={`Colour of ${r.name || 'stage'}`} value={r.color} onChange={(c) => change(r.key, { color: c })} />
                    {r.code && <span className="text-sm text-ink-500">{r.lead_count ?? 0} lead{r.lead_count === 1 ? '' : 's'}</span>}
                    {!r.is_system && !r.removed && (
                      <>
                        <Button size="sm" aria-label={`Move ${r.name || 'stage'} up`} disabled={idx <= 1} onClick={() => shift(r.key, -1)}>
                          ↑
                        </Button>
                        <Button size="sm" aria-label={`Move ${r.name || 'stage'} down`} disabled={idx >= live.length - 2} onClick={() => shift(r.key, 1)}>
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
                          setDirty(true);
                        }}
                      >
                        {r.removed ? 'Keep' : 'Remove'}
                      </Button>
                    )}
                  </div>

                  {r.removed && (r.lead_count ?? 0) > 0 && (
                    <label className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                      Move its {r.lead_count} lead{r.lead_count === 1 ? '' : 's'} to
                      <select className={field} value={moveTo[r.key] ?? ''} onChange={(e) => setMoveTo({ ...moveTo, [r.key]: e.target.value })}>
                        <option value="">Choose a stage</option>
                        {live.filter((x) => x.code && x.code !== 'converted').map((x) => (
                          <option key={x.key} value={x.code!}>
                            {x.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {!r.removed && !fixedLast && (
                    <fieldset className="mt-2">
                      <legend className="text-sm text-ink-500">{fixedFirst ? 'New leads start here. Fields a lead must have to enter' : 'Fields a lead must have to enter'} this stage</legend>
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                        {Object.entries(REQUIRABLE).map(([f, label]) => (
                          <label key={f} className="flex items-center gap-1 text-sm">
                            <input
                              type="checkbox"
                              checked={r.required_fields.includes(f)}
                              onChange={(e) => change(r.key, { required_fields: e.target.checked ? [...r.required_fields, f] : r.required_fields.filter((x) => x !== f) })}
                            />
                            {label}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                  {fixedLast && <p className="mt-2 text-sm text-ink-500">Leads reach this stage only by converting them, so it cannot require fields.</p>}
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
