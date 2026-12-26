'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import type { CustomField } from '@/lib/custom-fields';
import { typeEntity, useRecordTypes } from '@/lib/record-types';
import { fieldLabels, FORM_ENTITY_LABEL, refreshFormLayouts, type FormEntity, type RecordKind, type Layout, type LayoutAnswer, type LayoutSection } from '@/lib/form-layouts';
import { isAdmin, useMe } from '@/lib/session';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';
import { BoxesEditor } from './boxes-editor';
import { NamedLayouts, type NamedLayout } from './named-layouts';

const control = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
const ENTITIES = Object.keys(FORM_ENTITY_LABEL) as RecordKind[];
const MAX_SECTIONS = 12;

/** What the editor changes: sections of fields, and the hidden ones. Same shape the server saves. */
type Working = Layout;

/**
 * Form layouts (ADM-13), like Bitrix24's "CRM item form": arrange a form's fields into sections, hide the ones a team does not
 * need, and put them in the order people work. An admin sets the company's layout (for deals, per pipeline); when the company
 * allows it, everyone can arrange their own. A record's name always shows.
 */
/** The editor opened on ?entity= (for example a record type from its settings, CRM-47). */
export function LayoutsViewFromUrl() {
  const params = useSearchParams();
  return <LayoutsView initialEntity={params.get('entity') ?? undefined} />;
}

export function LayoutsView({ initialEntity }: { initialEntity?: string } = {}) {
  const me = useMe();
  const admin = isAdmin(me);
  // The company's own record types (CRM-47) have forms too.
  const recordTypes = useRecordTypes();
  const kinds: RecordKind[] = [...ENTITIES, ...(recordTypes ?? []).map((t) => typeEntity(t.id))];
  const kindLabel = (e: RecordKind) => FORM_ENTITY_LABEL[e as keyof typeof FORM_ENTITY_LABEL] ?? recordTypes?.find((t) => typeEntity(t.id) === e)?.name ?? 'Record type';
  const [entity, setEntity] = useState<RecordKind>((initialEntity as RecordKind | undefined) ?? 'lead');
  const [boxesDirty, setBoxesDirty] = useState(false);
  const [pipelines, setPipelines] = useState<{ id: string; name: string }[]>([]);
  const [pipelineId, setPipelineId] = useState('');
  const [scope, setScope] = useState<'standard' | 'me'>('standard');
  /** The layout for chosen people that is open in the editor, instead of the company's. */
  const [named, setNamed] = useState<NamedLayout | null>(null);
  const [answer, setAnswer] = useState<LayoutAnswer | null>(null);
  const [custom, setCustom] = useState<CustomField[]>([]);
  const [work, setWork] = useState<Working | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, once] = useOnce();

  // Non-admins can only arrange their own.
  const effectiveScope = admin ? scope : 'me';

  useEffect(() => {
    api<{ id: string; name: string }[]>('/deals/pipelines').then(setPipelines).catch(() => {});
  }, []);

  const defaults = useCallback(
    (fields: CustomField[], keys: string[]): Working => ({
      sections: [
        { id: 'main', title: 'Details', fields: keys },
        ...(fields.length ? [{ id: 'custom', title: 'Custom fields', fields: fields.map((f) => f.code) }] : []),
      ],
      hidden: [],
    }),
    []
  );
  /** The saved layout, with any field it does not mention (a custom field added since) placed at the end. */
  const toWorking = useCallback(
    (a: LayoutAnswer, fields: CustomField[]): Working => {
      const all = [...a.fields.keys, ...fields.map((f) => f.code)];
      if (!a.layout) return defaults(fields, a.fields.keys);
      const known = new Set(all);
      const sections = a.layout.sections.map((s) => ({ ...s, fields: s.fields.filter((k) => known.has(k)) }));
      const hidden = a.layout.hidden.filter((k) => known.has(k));
      const seen = new Set([...sections.flatMap((s) => s.fields), ...hidden]);
      const loose = all.filter((k) => !seen.has(k));
      if (loose.length && sections.length) sections[sections.length - 1].fields.push(...loose);
      return { sections, hidden };
    },
    [defaults]
  );

  const load = useCallback(() => {
    const path = named ? `/form-layouts/named/${named.id}` : `/form-layouts?entity=${entity}${entity === 'deal' && pipelineId ? `&pipeline_id=${pipelineId}` : ''}&scope=${effectiveScope}`;
    Promise.all([api<LayoutAnswer>(path), api<{ fields: CustomField[] }>(`/custom-fields?entity=${entity}${admin ? '&manage=1' : ''}`)])
      .then(([a, c]) => {
        setAnswer(a);
        setCustom(c.fields);
        setWork(toWorking(a, c.fields));
        setDirty(false);
        setError(null);
      })
      .catch(setError);
  }, [entity, pipelineId, effectiveScope, admin, toWorking, named]);
  useEffect(() => {
    // Loading the layout when the choices change is what this effect is for.
    if (me) load();
  }, [load, me]);

  const label = useCallback((k: string) => fieldLabels(entity)[k] ?? custom.find((f) => f.code === k)?.label ?? k, [entity, custom]);
  const locked = useMemo(() => new Set(answer?.fields.locked ?? []), [answer]);
  const alwaysShown = useMemo(() => new Set([...locked, ...custom.filter((f) => f.required_stages.includes('*')).map((f) => f.code)]), [locked, custom]);

  const change = (next: Working) => {
    setWork(next);
    setDirty(true);
    setNotice('');
  };
  const sections = work?.sections ?? [];
  const setSection = (i: number, patch: Partial<LayoutSection>) => change({ ...work!, sections: sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const moveField = (si: number, fi: number, by: -1 | 1) => {
    const fields = [...sections[si].fields];
    const j = fi + by;
    if (j < 0 || j >= fields.length) return;
    [fields[fi], fields[j]] = [fields[j], fields[fi]];
    setSection(si, { fields });
  };
  /** Takes a field out of wherever it is and puts it into a section (or the hidden list). */
  const place = (key: string, target: number | 'hidden') => {
    const without = sections.map((s) => ({ ...s, fields: s.fields.filter((k) => k !== key) }));
    const hidden = work!.hidden.filter((k) => k !== key);
    if (target === 'hidden') return change({ sections: without, hidden: [...hidden, key] });
    without[target] = { ...without[target], fields: [...without[target].fields, key] };
    change({ sections: without, hidden });
  };
  const moveSection = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= sections.length) return;
    const next = [...sections];
    [next[i], next[j]] = [next[j], next[i]];
    change({ ...work!, sections: next });
  };
  const removeSection = (i: number) => {
    if (sections.length <= 1) return;
    // Its fields are hidden, except the ones that must show, which go to the first section left.
    const gone = sections[i];
    const rest = sections.filter((_, j) => j !== i);
    const keep = gone.fields.filter((k) => alwaysShown.has(k));
    rest[0] = { ...rest[0], fields: [...rest[0].fields, ...keep] };
    change({ sections: rest, hidden: [...work!.hidden, ...gone.fields.filter((k) => !alwaysShown.has(k))] });
  };
  const addSection = () => change({ ...work!, sections: [...sections, { id: `s${Date.now().toString(36)}`, title: 'New section', fields: [] }] });

  const save = async () => {
    setProblem('');
    try {
      if (named) {
        await api(`/form-layouts/named/${named.id}`, { method: 'PUT', body: { layout: work } });
        setDirty(false);
        setNotice(`The layout “${named.name}” is saved.`);
        refreshFormLayouts();
        return;
      }
      const body = { entity, pipeline_id: entity === 'deal' && pipelineId ? pipelineId : undefined, layout: work };
      const a = await api<LayoutAnswer>(effectiveScope === 'me' ? '/form-layouts/me' : '/form-layouts/standard', { method: 'PUT', body });
      setAnswer(a);
      setDirty(false);
      setNotice(effectiveScope === 'me' ? 'Your layout is saved.' : 'The company layout is saved.');
      refreshFormLayouts();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not save the layout');
    }
  };
  const reset = async () => {
    if (!(await confirmAction(effectiveScope === 'me' ? 'Go back to the company’s layout?' : 'Go back to the built-in layout for everyone?', { confirmLabel: 'Reset layout' }))) return;
    try {
      await api(`/form-layouts?entity=${entity}&scope=${effectiveScope}${entity === 'deal' && pipelineId ? `&pipeline_id=${pipelineId}` : ''}`, { method: 'DELETE' });
      refreshFormLayouts();
      setNotice('Back to the default layout.');
      load();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not reset the layout');
    }
  };
  const allow = async (v: boolean) => {
    try {
      await api('/form-layouts/settings', { method: 'PUT', body: { entity, allow_personal: v } });
      refreshFormLayouts();
      load();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not change the setting');
    }
  };

  const hidden = work?.hidden ?? [];
  const noPersonal = !admin && answer && !answer.allow_personal;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Form layouts</h1>
        <p className="text-base text-ink-500">Arrange the fields of each form into sections, hide what a team does not need, and set the order. A record’s name always shows.</p>
      </div>

      {error ? (
        <ErrorState error={error} what="form layouts" onRetry={load} />
      ) : !me || !answer || !work ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading the layout…
        </div>
      ) : noPersonal ? (
        <StateBox title="You don't have access">Your company has switched off personal form layouts. An admin sets the layout everyone uses.</StateBox>
      ) : (
        <>
          <nav aria-label="Form" className="flex flex-wrap gap-1 border-b border-line">
            {kinds.map((e) => (
              <button
                key={e}
                type="button"
                aria-current={e === entity}
                onClick={async () => {
                  if ((dirty || boxesDirty) && !(await confirmAction('Discard the changes to this layout?'))) return;
                  setEntity(e);
                  setNamed(null);
                  setPipelineId('');
                }}
                className={cn('-mb-px border-b-2 px-3 py-2 text-base', e === entity ? 'border-ink font-medium' : 'border-transparent text-ink-500 hover:text-ink')}
              >
                {kindLabel(e)}
              </button>
            ))}
          </nav>

          <div className="flex flex-wrap items-center gap-3">
            {admin && (
              <div role="group" aria-label="Whose layout" className="flex">
                {(['standard', 'me'] as const).map((s, i) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={scope === s}
                    onClick={async () => {
                      if ((dirty || boxesDirty) && !(await confirmAction('Discard the changes to this layout?'))) return;
                      setScope(s);
                      setNamed(null);
                    }}
                    className={cn('h-8 border border-line px-3 text-sm font-medium', i === 0 ? 'rounded-l' : '-ml-px rounded-r', scope === s ? 'bg-ink text-white' : 'bg-surface hover:bg-surface-subtle')}
                  >
                    {s === 'standard' ? 'Company layout' : 'My layout'}
                  </button>
                ))}
              </div>
            )}
            {entity === 'deal' && pipelines.length > 1 && (
              <label className="flex items-center gap-2 text-sm">
                Pipeline
                <select
                  className={control}
                  value={pipelineId}
                  onChange={async (e) => {
                    const next = e.target.value;
                    if ((dirty || boxesDirty) && !(await confirmAction('Discard the changes to this layout?'))) return;
                    setPipelineId(next);
                    setNamed(null);
                  }}
                >
                  <option value="">Every pipeline</option>
                  {pipelines.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {admin && scope === 'standard' && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={answer.allow_personal} onChange={(e) => void allow(e.target.checked)} />
                People can arrange their own {kindLabel(entity).toLowerCase()} form
              </label>
            )}
          </div>

          {admin && scope === 'standard' && (
            <NamedLayouts
              key={entity}
              entity={entity}
              pipelines={pipelines}
              pipelineId={pipelineId}
              openId={named?.id ?? null}
              onOpen={async (l) => {
                if ((dirty || boxesDirty) && !(await confirmAction('Discard the changes to this layout?'))) return;
                setNamed(l);
                setNotice('');
              }}
            />
          )}
          {named && <h2 className="text-lg font-semibold">Fields of “{named.name}”</h2>}

          {notice && (
            <p role="status" className="rounded-md border border-success-line bg-success-faint p-2 text-sm text-success-strong">
              {notice}
            </p>
          )}
          {problem && (
            <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-2 text-sm text-danger-strong">
              {problem}
            </p>
          )}

          {(entity === 'quote' || entity === 'invoice') && (
            <p className="text-sm text-ink-500">The customer and the date always show. The items and the totals are not part of the layout: they stay below these fields.</p>
          )}

          <ol className="flex flex-col gap-3">
            {sections.map((s, si) => (
              <li key={s.id} className="rounded-lg border border-line bg-surface p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input aria-label={`Name of section ${si + 1}`} className={cn(control, 'min-w-48 flex-1')} value={s.title} maxLength={60} onChange={(e) => setSection(si, { title: e.target.value })} />
                  <Button size="sm" aria-label={`Move section ${s.title} up`} disabled={si === 0} onClick={() => moveSection(si, -1)}>
                    ↑
                  </Button>
                  <Button size="sm" aria-label={`Move section ${s.title} down`} disabled={si === sections.length - 1} onClick={() => moveSection(si, 1)}>
                    ↓
                  </Button>
                  <Button size="sm" variant="danger" disabled={sections.length <= 1} title="Its fields are hidden" onClick={() => removeSection(si)}>
                    Remove section
                  </Button>
                </div>
                {s.fields.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-500">No fields here. Move one in from another section.</p>
                ) : (
                  <ul className="mt-2 flex flex-col gap-1">
                    {s.fields.map((k, fi) => (
                      <li key={k} className="flex flex-wrap items-center gap-2 rounded-md border border-line px-2 py-1">
                        <span className="min-w-40 flex-1 text-base">
                          {label(k)}
                          {custom.some((f) => f.code === k) && <span className="ml-2 text-xs text-ink-500">custom</span>}
                          {alwaysShown.has(k) && <span className="ml-2 text-xs text-ink-500">always shown</span>}
                        </span>
                        <Button size="sm" aria-label={`Move ${label(k)} up`} disabled={fi === 0} onClick={() => moveField(si, fi, -1)}>
                          ↑
                        </Button>
                        <Button size="sm" aria-label={`Move ${label(k)} down`} disabled={fi === s.fields.length - 1} onClick={() => moveField(si, fi, 1)}>
                          ↓
                        </Button>
                        <select aria-label={`Move ${label(k)} to`} className={cn(control, 'h-7 text-sm')} value="" onChange={(e) => e.target.value && place(k, Number(e.target.value))}>
                          <option value="">Move to…</option>
                          {sections.map((t, ti) => ti !== si && (
                            <option key={t.id} value={ti}>
                              {t.title}
                            </option>
                          ))}
                        </select>
                        <Button size="sm" aria-label={`Hide ${label(k)}`} disabled={alwaysShown.has(k)} onClick={() => place(k, 'hidden')}>
                          Hide
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>

          <div>
            <Button disabled={sections.length >= MAX_SECTIONS} onClick={addSection}>
              Add a section
            </Button>
            {sections.length >= MAX_SECTIONS && <span className="ml-2 text-sm text-ink-500">You have reached the limit of {MAX_SECTIONS} sections.</span>}
          </div>

          <section aria-label="Hidden fields" className="rounded-lg border border-dashed border-line p-3">
            <h2 className="text-md font-semibold">Hidden fields</h2>
            {hidden.length === 0 ? (
              <p className="text-sm text-ink-500">Every field is on the form.</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1">
                {hidden.map((k) => (
                  <li key={k} className="flex flex-wrap items-center gap-2 text-base">
                    <span className="min-w-40 flex-1">{label(k)}</span>
                    <select aria-label={`Show ${label(k)} in`} className={cn(control, 'h-7 text-sm')} value="" onChange={(e) => e.target.value && place(k, Number(e.target.value))}>
                      <option value="">Show in…</option>
                      {sections.map((t, ti) => (
                        <option key={t.id} value={ti}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="flex flex-wrap items-center gap-2">
            {!named && <Button onClick={() => void reset()}>{effectiveScope === 'me' ? 'Use the company layout' : 'Reset to the built-in layout'}</Button>}
            <span className="flex-1" />
            {answer.source === 'default' && !dirty && <span className="text-sm text-ink-500">Using the built-in layout.</span>}
            <Button variant="primary" disabled={!dirty || busy} onClick={() => void once(save)}>
              Save layout
            </Button>
          </div>

          {!named && entity !== 'product' && <BoxesEditor key={`${entity}:${pipelineId}:${effectiveScope}`} entity={entity} pipelineId={entity === 'deal' ? pipelineId : ''} scope={effectiveScope} onDirty={setBoxesDirty} />}
        </>
      )}
    </div>
  );
}
