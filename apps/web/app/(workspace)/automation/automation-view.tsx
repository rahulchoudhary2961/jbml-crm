'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Labeled, Modal, Skeleton, StatusChip, Tabs, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { ConditionsInput } from '@/components/crm/ConditionsInput';
import { SettingInput, changeSetting, recordTokens, withChoices, type RuleTarget } from '@/components/crm/RuleSettings';
import { valueTokens, type Token } from '@/components/crm/ValueInput';
import { api, ApiError } from '@/lib/api';
import {
  ENTITY_LABEL,
  newKey,
  tagOf,
  timingText,
  usableValues,
  type AutoEntity,
  type Board,
  type Catalogue,
  type Def,
  type Item,
  type StageRow,
  type Timing,
} from '@/lib/automation';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { TestLogsView } from './test-logs-view';
import { TestMode } from './test-mode';
import { TunnelsView } from './tunnels-view';
import { ValuesView } from './values-view';
import { WorkHours } from './work-hours';

type Tab = AutoEntity | 'tunnels' | 'logs' | 'variables' | 'constants' | 'hours';
const BOARDS: Tab[] = ['lead', 'deal', 'quote', 'invoice', 'item'];
const TABS: { id: Tab; label: string }[] = [
  { id: 'lead', label: 'Lead rules' },
  { id: 'deal', label: 'Deal rules' },
  { id: 'quote', label: 'Quote rules' },
  { id: 'invoice', label: 'Invoice rules' },
  { id: 'item', label: 'Record type rules' },
  { id: 'tunnels', label: 'Pipelines and tunnels' },
  { id: 'variables', label: 'Variables' },
  { id: 'constants', label: 'Constants' },
  { id: 'logs', label: 'Test logs' },
  { id: 'hours', label: 'Working hours' },
];

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const withKeys = (items: Item[]) => items.map((i) => ({ ...i, key: i.id ?? newKey() }));

/**
 * The Automation screen (CRM-44, CRM-45, CRM-36): a column per stage with its triggers and rules as cards, as Bitrix24's robots view.
 * Rules are added from the catalogue and set up in a side panel; the whole board is edited here and saved together. Moving or copying
 * rules to another stage or pipeline works on the saved board, with undo.
 */
export function AutomationView() {
  const params = useSearchParams();
  const router = useRouter();
  const initial = (params.get('entity') as Tab | null) ?? 'deal';
  const [tab, setTab] = useState<Tab>(TABS.some((t) => t.id === initial) ? initial : 'deal');
  const [pipeline, setPipeline] = useState<string | null>(initial === 'item' ? null : params.get('pipeline_id'));
  /** Which of the company's own record types is open (CRM-47): the first one, until another is chosen. */
  const [recordType, setRecordType] = useState<string | null>(initial === 'item' ? params.get('pipeline_id') : null);
  const [cat, setCat] = useState<Catalogue | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [draft, setDraft] = useState<Item[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone?: 'danger' | 'limit'; undo?: unknown } | null>(null);
  const [editing, setEditing] = useState<Item | null>(null);
  const [adding, setAdding] = useState<{ stage: string; kind: 'rule' | 'trigger' } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState<'move' | 'copy' | null>(null);
  const [testing, setTesting] = useState(false);

  const entity = BOARDS.includes(tab) ? (tab as AutoEntity) : null;
  const dirty = useMemo(() => !!board && JSON.stringify(strip(draft)) !== JSON.stringify(strip(withKeys(board.items))), [board, draft]);

  const typeId = recordType ?? cat?.record_types[0]?.id ?? null;
  const group = entity === 'deal' ? pipeline : entity === 'item' ? typeId : null;
  const asked = useRef(0);

  const load = useCallback(async () => {
    if (!entity || (entity === 'item' && !group)) return;
    // Only the last board asked for is shown, however the answers arrive.
    const turn = ++asked.current;
    try {
      const b = await api<Board>(`/automation/board?entity=${entity}${group ? `&pipeline_id=${group}` : ''}`);
      if (turn !== asked.current) return;
      setBoard(b);
      setDraft(withKeys(clone(b.items)));
      if (entity === 'deal' && b.pipeline_id !== group) setPipeline(b.pipeline_id);
      setError(null);
    } catch (err) {
      if (turn === asked.current) setError(err);
    }
  }, [entity, group]);

  const loadCatalogue = useCallback(() => void api<Catalogue>('/automation/catalogue').then(setCat).catch(setError), []);
  useEffect(loadCatalogue, [loadCatalogue]);
  useEffect(() => {
    // Loading the board from the API when the tab or pipeline changes is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBoard(null);
    setError(null);
    void load();
  }, [load]);

  // Unsaved changes are not lost by closing the page, or by following a link elsewhere in the app, by accident.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    const link = async (e: MouseEvent) => {
      const a = (e.target as Element).closest?.('a[href]');
      if (!a || e.ctrlKey || e.metaKey || e.shiftKey || a.getAttribute('target') === '_blank') return;
      // The click has to be stopped before asking: by the time there is an answer the browser has moved on.
      e.preventDefault();
      e.stopPropagation();
      const href = a.getAttribute('href') ?? '/';
      if (await confirmAction('Leave without saving? You have unsaved changes to these rules.', { confirmLabel: 'Leave' })) router.push(href);
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', link, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', link, true);
    };
  }, [dirty, router]);

  const leave = async (go: () => void) => {
    if (dirty && !(await confirmAction('Leave without saving? You have unsaved changes to these rules.', { confirmLabel: 'Leave' }))) return;
    setSelected(new Set());
    setSelecting(false);
    setNotice(null);
    go();
  };
  const chooseTab = (t: Tab) =>
    leave(() => {
      setTab(t);
      router.replace(`/automation?entity=${t}`);
    });

  const save = async () => {
    if (!board || !entity) return;
    setSaving(true);
    try {
      const b = await api<Board>('/automation/board', { method: 'PUT', body: { entity, pipeline_id: board.pipeline_id, loaded: board.items.map((i) => i.id), items: draft.map(({ key: _k, timing_text: _t, conditions_text: _c, run_as_name: _r, ...i }) => i) } });
      setBoard(b);
      setDraft(withKeys(clone(b.items)));
      setNotice({ text: 'Rules saved.' });
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setNotice({ text: err instanceof Error ? err.message : 'Could not save', tone: status === 402 ? 'limit' : 'danger' });
    } finally {
      setSaving(false);
    }
  };

  const update = (key: string, fn: (i: Item) => Item | null) =>
    setDraft((list) => list.flatMap((i) => (i.key === key ? (fn(i) ? [fn(i) as Item] : []) : [i])));
  const move = (item: Item, dir: -1 | 1) =>
    setDraft((list) => {
      const same = list.filter((i) => i.stage === item.stage && i.kind === item.kind);
      const at = same.findIndex((i) => i.key === item.key);
      const other = same[at + dir];
      if (!other) return list;
      const a = list.findIndex((i) => i.key === item.key);
      const b = list.findIndex((i) => i.key === other.key);
      const next = [...list];
      [next[a], next[b]] = [next[b], next[a]];
      return next;
    });

  if (tab === 'hours') return <Shell tab={tab} onTab={chooseTab}><WorkHours /></Shell>;
  if (tab === 'tunnels') return <Shell tab={tab} onTab={chooseTab}><TunnelsView cat={cat} /></Shell>;
  if (tab === 'logs') return <Shell tab={tab} onTab={chooseTab}><TestLogsView /></Shell>;
  if (tab === 'variables' || tab === 'constants') return <Shell tab={tab} onTab={chooseTab}><ValuesView key={tab} kind={tab === 'constants' ? 'constant' : 'variable'} cat={cat} onChanged={loadCatalogue} /></Shell>;
  if (!cat || !entity) return error ? <Shell tab={tab} onTab={chooseTab}><ErrorState error={error} onRetry={() => { setError(null); loadCatalogue(); }} what="automation rules" /></Shell> : <LoadingBoard />;
  if (entity === 'item' && !cat.record_types.length) {
    return (
      <Shell tab={tab} onTab={chooseTab}>
        <StateBox title="No record types yet" action={<Link className="text-primary hover:underline" href="/settings/record-types">Create a record type</Link>}>
          Record types are your own kinds of record, such as Projects or Repairs. Once you have one, you can add rules to its stages here.
        </StateBox>
      </Shell>
    );
  }
  const picker = (entity === 'deal' || entity === 'item') && (
    <label className="flex items-center gap-2 text-base">
      <span className="text-ink-500">{entity === 'deal' ? 'Pipeline' : 'Record type'}</span>
      <select className={cn(fieldBase, 'w-56')} value={(board?.pipeline_id ?? group) ?? ''} onChange={(e) => {
        // Read the choice now: by the time the person answers the question the select shows the old one again.
        const next = e.target.value;
        void leave(() => (entity === 'deal' ? setPipeline(next) : setRecordType(next)));
      }}>
        {(entity === 'deal' ? cat.pipelines : cat.record_types).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
  );
  if (error && !board) return <Shell tab={tab} onTab={chooseTab}>{picker}{error instanceof ApiError && error.status === 403 ? <StateBox title="You don't have access">Ask an admin to give you access to these records.</StateBox> : <ErrorState error={error} onRetry={() => { setError(null); void load(); }} what="automation rules" />}</Shell>;
  if (!board || board.entity !== entity) return <Shell tab={tab} onTab={chooseTab}><LoadingBoard inner /></Shell>;

  const fields = withChoices(cat.fields[entity === 'item' ? `type:${board.pipeline_id}` : entity] ?? [], cat.people, board.stages);
  const target: RuleTarget = { entity, fields, stages: board.stages, values: usableValues(cat.values, entity, entity === 'item' ? board.pipeline_id : null) };
  const fieldLabel = (f: string) => fields.find((x) => x.key === f)?.label ?? 'a removed or private field';

  const canEdit = board.can_edit;
  const limit = cat.stage_limit;
  const empty = draft.length === 0;
  const selectAll = (stage: string) => {
    const ids = draft.filter((i) => i.stage === stage && i.id).map((i) => i.id as string);
    setSelected((s) => {
      const next = new Set(s);
      const all = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (all) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  return (
    <Shell
      tab={tab}
      onTab={chooseTab}
      actions={
        <>
          {board.can_test && <Button onClick={() => setTesting(true)} disabled={dirty} title={dirty ? 'Save your changes first' : undefined}>Test mode</Button>}
          {canEdit && (
            <Button onClick={() => { setSelecting((v) => !v); setSelected(new Set()); }} disabled={dirty || empty} title={dirty ? 'Save or cancel your changes first' : undefined}>
              {selecting ? 'Done selecting' : 'Select'}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        {picker}
        <p className="text-sm text-ink-500">Triggers move {entity === 'invoice' || entity === 'item' ? 'an' : 'a'} {entity} into a stage. Rules run when it arrives.</p>
      </div>

      {!canEdit && <p role="status" className="rounded-lg border border-line bg-surface-subtle p-3 text-base">You can look at these rules. Changing them needs the “Manage automation rules” permission.</p>}
      {notice && (
        <div role={notice.tone ? 'alert' : 'status'} className={cn('flex flex-wrap items-center gap-3 rounded-lg border p-3 text-base', notice.tone === 'danger' ? 'border-danger-line bg-danger-faint text-danger-strong' : notice.tone === 'limit' ? 'border-warning-line bg-warning-faint text-warning-strong' : 'border-line bg-surface-subtle')}>
          <span>{notice.tone === 'limit' ? `Limit reached. ${notice.text}` : notice.text}</span>
          {notice.undo !== undefined && (
            <Button size="sm" onClick={() => void api('/automation/transfer/undo', { method: 'POST', body: { undo: notice.undo } }).then(() => { setNotice({ text: 'Undone.' }); void load(); }).catch((e) => setNotice({ text: e instanceof Error ? e.message : 'Could not undo', tone: 'danger' }))}>
              Undo
            </Button>
          )}
        </div>
      )}
      {empty && (
        <StateBox title="No rules yet">
          {canEdit ? 'Add a rule to a stage below: it runs on every record that arrives there. Add a trigger to move records into a stage when something happens.' : 'Nobody has set up rules for these stages yet.'}
        </StateBox>
      )}
      {selecting && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-subtle p-3">
          <span className="text-base">{selected.size} selected</span>
          <Button size="sm" disabled={!selected.size} onClick={() => setMoving('move')}>Move to…</Button>
          <Button size="sm" disabled={!selected.size} onClick={() => setMoving('copy')}>Copy to…</Button>
          <Button size="sm" variant="danger" disabled={!selected.size} onClick={() => {
            // Off the board only: gone when the rules are saved, back with “Cancel changes”.
            setDraft((list) => list.filter((i) => !i.id || !selected.has(i.id)));
            setNotice({ text: `Took ${selected.size} ${selected.size === 1 ? 'rule' : 'rules'} off the board. Save the rules to delete ${selected.size === 1 ? 'it' : 'them'}, or choose “Cancel changes” to get ${selected.size === 1 ? 'it' : 'them'} back.` });
            setSelected(new Set());
            setSelecting(false);
          }}>Delete</Button>
        </div>
      )}

      {board.stages.length === 0 ? (
        <StateBox title="No stages">This pipeline has no stages yet. Add stages in Settings first.</StateBox>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2" role="list" aria-label="Stages">
          {board.stages.map((st) => {
            const items = draft.filter((i) => i.stage === st.key);
            const full = items.length >= limit;
            return (
              <section key={st.key} role="listitem" aria-label={st.name} className="flex w-56 shrink-0 flex-col gap-2 rounded-lg border-t-2 border-info bg-surface-subtle p-2">
                <div className="flex items-center justify-between gap-1 px-1 pt-1">
                  <h2 className="truncate text-md font-semibold">{st.name}</h2>
                  {selecting && items.some((i) => i.id) && (
                    <button type="button" className="text-xs text-primary hover:underline" onClick={() => selectAll(st.key)}>Select all</button>
                  )}
                </div>
                {['trigger', 'rule'].map((kind) =>
                  items.filter((i) => i.kind === kind).map((i, n, same) => (
                    <Card
                      key={i.key}
                      item={i}
                      fieldLabel={fieldLabel}
                      lacks={lacking(cat, i)}
                      people={cat.people}
                      canEdit={canEdit && !selecting}
                      selecting={selecting}
                      checked={!!i.id && selected.has(i.id)}
                      first={n === 0}
                      last={n === same.length - 1}
                      onCheck={() => i.id && setSelected((s) => { const x = new Set(s); if (x.has(i.id!)) x.delete(i.id!); else x.add(i.id!); return x; })}
                      onEdit={() => setEditing(clone(i))}
                      onMove={(d) => move(i, d)}
                      onToggle={() => update(i.key, (x) => ({ ...x, enabled: !x.enabled }))}
                      onCopy={() => setDraft((list) => { const at = list.findIndex((x) => x.key === i.key); const c = { ...clone(i), id: undefined, key: newKey(), name: `${i.name} (copy)` }; return [...list.slice(0, at + 1), c, ...list.slice(at + 1)]; })}
                      onDelete={async () => (await confirmAction(`Delete “${i.name}”?`)) && update(i.key, () => null)}
                    />
                  ))
                )}
                {canEdit && !selecting && (
                  full ? (
                    <p className="rounded-md border border-warning-line bg-warning-faint p-2 text-xs text-warning-strong">Limit reached: a stage holds up to {limit} rules and triggers.</p>
                  ) : (
                    <div className="flex flex-col gap-1">
                      <Button size="sm" onClick={() => setAdding({ stage: st.key, kind: 'rule' })}>+ Add rule</Button>
                      <Button size="sm" variant="ghost" onClick={() => setAdding({ stage: st.key, kind: 'trigger' })}>+ Add trigger</Button>
                    </div>
                  )
                )}
              </section>
            );
          })}
        </div>
      )}

      {canEdit && dirty && (
        <div className="sticky bottom-0 flex items-center gap-2 border-t border-line bg-surface py-3">
          <Button variant="primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save rules'}</Button>
          <Button onClick={() => { setDraft(withKeys(clone(board.items))); setNotice(null); }}>Cancel changes</Button>
          <span className="text-sm text-ink-500">You have unsaved changes.</span>
        </div>
      )}

      {adding && (
        <AddDialog
          cat={cat}
          entity={entity}
          kind={adding.kind}
          room={limit - draft.filter((i) => i.stage === adding.stage).length}
          onClose={() => setAdding(null)}
          onAdd={(defs) => {
            const items = defs.map((def): Item => {
              const settings = Object.fromEntries(def.settings.filter((s) => s.default !== undefined).map((s) => [s.key, clone(s.default)]));
              return { key: newKey(), stage: adding.stage, kind: def.kind, type: def.type, name: def.label, with_previous: false, settings, timing: { kind: def.type === 'pause' ? 'delay' : 'now', ...(def.type === 'pause' ? { amount: 1, unit: 'hours' as const } : {}) }, conditions: [], run_as: null, enabled: true };
            });
            setAdding(null);
            // One is set up at once. Several go on the board, where those that still need something say so.
            if (items.length === 1) setEditing(items[0]);
            else setDraft((list) => [...list, ...items]);
          }}
        />
      )}
      {editing && (
        <Editor
          cat={cat}
          target={target}
          item={editing}
          earlier={draft.filter((i) => i.stage === editing.stage && i.kind === 'rule' && i.key !== editing.key && i.id && (cat.rules.find((d) => d.type === i.type)?.returns?.length ?? 0) > 0)}
          onClose={() => setEditing(null)}
          onApply={(next) => {
            setDraft((list) => (list.some((i) => i.key === next.key) ? list.map((i) => (i.key === next.key ? next : i)) : [...list, next]));
            setEditing(null);
          }}
        />
      )}
      {moving && (
        <MoveDialog
          cat={cat}
          entity={entity}
          board={board}
          mode={moving}
          count={selected.size}
          onClose={() => setMoving(null)}
          onDone={async (toEntity, pipelineId, stage) => {
            try {
              const r = await api<{ moved?: number; copied?: number; skipped: { name: string; reason: string }[]; undo: unknown }>('/automation/transfer', { method: 'POST', body: { entity, to_entity: toEntity, ids: [...selected], mode: moving, to_pipeline_id: pipelineId, to_stage: stage } });
              const left = r.skipped.length ? ` Left where they are: ${r.skipped.map((s) => `“${s.name}” (${s.reason})`).join('; ')}.` : '';
              setNotice({ text: (moving === 'move' ? `Moved ${r.moved} rule${r.moved === 1 ? '' : 's'}.` : `Copied ${r.copied} rule${r.copied === 1 ? '' : 's'}.`) + left, undo: r.undo });
              setSelected(new Set());
              setSelecting(false);
              setMoving(null);
              await load();
            } catch (err) {
              const status = err instanceof ApiError ? err.status : 0;
              setNotice({ text: err instanceof Error ? err.message : 'Could not move', tone: status === 402 ? 'limit' : 'danger' });
              setMoving(null);
            }
          }}
        />
      )}
      {testing && board.pipeline_id && <TestMode pipelineId={board.pipeline_id} stages={board.stages} onClose={() => setTesting(false)} />}
    </Shell>
  );
}

/** The settings a rule still needs before it can be saved. */
const lacking = (cat: Catalogue, i: Item): string[] =>
  ((i.kind === 'rule' ? cat.rules : cat.triggers).find((d) => d.type === i.type)?.settings ?? [])
    .filter((s) => {
      const v = i.settings[s.key] as unknown;
      return s.required && (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (s.type === 'fields' && !Object.keys(v as object).length));
    })
    .map((s) => s.label);

/** Only what is saved: the screen's own keys and texts are left out when comparing. */
function strip(items: Item[]) {
  return items.map(({ key: _k, timing_text: _t, conditions_text: _c, run_as_name: _r, ...i }) => i);
}

function Shell({ tab, onTab, actions, children }: { tab: Tab; onTab: (t: Tab) => void; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Automation</h1>
          <p className="text-base text-ink-500">Rules that run by themselves when a lead, deal, quote, invoice or one of your own records reaches a stage.</p>
        </div>
        <div className="flex gap-2">{actions}</div>
      </div>
      <div className="overflow-x-auto"><Tabs tabs={TABS} value={tab} onChange={(t) => onTab(t as Tab)} label="Automation sections" idPrefix="auto" /></div>
      {children}
    </div>
  );
}

function LoadingBoard({ inner }: { inner?: boolean }) {
  const cols = (
    <div className="flex gap-3" role="status" aria-label="Loading rules">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex w-56 flex-col gap-2">
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ))}
    </div>
  );
  if (inner) return cols;
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-96" />
      {cols}
    </div>
  );
}

function Card(p: {
  item: Item;
  fieldLabel: (f: string) => string;
  lacks: string[];
  people: Catalogue['people'];
  canEdit: boolean;
  selecting: boolean;
  checked: boolean;
  first: boolean;
  last: boolean;
  onCheck: () => void;
  onEdit: () => void;
  onMove: (d: -1 | 1) => void;
  onToggle: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const i = p.item;
  const t = tagOf(i.type, i.kind);
  const who = i.run_as ? p.people.find((x) => x.id === i.run_as)?.name : null;
  return (
    <article className={cn('flex flex-col gap-1 rounded-md border bg-surface p-2', p.lacks.length ? 'border-warning-line bg-warning-faint' : i.enabled ? 'border-line' : 'border-line-subtle opacity-60', p.checked && 'border-2 border-primary')}>
      <div className="flex items-start gap-2">
        {p.selecting && i.id && <input type="checkbox" aria-label={`Select ${i.name}`} checked={p.checked} onChange={p.onCheck} className="mt-1" />}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="self-start"><StatusChip tone={t.tone}>{t.tag}</StatusChip></span>
          <button type="button" className="text-left text-base font-medium hover:underline disabled:no-underline" disabled={!p.canEdit} onClick={p.onEdit}>{i.name}</button>
          {i.kind === 'rule' && (
            <span className="text-xs text-ink-500">
              {i.with_previous ? 'With the previous rule · ' : ''}
              {timingText(i.timing, p.fieldLabel)}
            </span>
          )}
          {i.conditions.length > 0 && <span className="text-xs text-ink-500">If {i.conditions_text || 'conditions are met'}</span>}
          {who && <span className="text-xs text-ink-500">As {who}</span>}
          {p.lacks.length > 0 && <span className="text-xs font-medium text-warning-strong">Not set up yet: {p.lacks.join(', ')}</span>}
          {!i.id && <span className="text-xs text-warning-strong">Not saved yet</span>}
          {!i.enabled && <span className="text-xs text-ink-500">Off</span>}
        </div>
      </div>
      {p.canEdit && (
        <div className="flex flex-wrap gap-1 border-t border-line-subtle pt-1">
          <IconBtn label="Up" onClick={() => p.onMove(-1)} disabled={p.first}>↑</IconBtn>
          <IconBtn label="Down" onClick={() => p.onMove(1)} disabled={p.last}>↓</IconBtn>
          <IconBtn label={i.enabled ? 'Turn off' : 'Turn on'} onClick={p.onToggle}>{i.enabled ? 'Off' : 'On'}</IconBtn>
          <IconBtn label="Copy" onClick={p.onCopy}>Copy</IconBtn>
          <IconBtn label="Delete" onClick={p.onDelete}>Delete</IconBtn>
        </div>
      )}
    </article>
  );
}

function IconBtn({ label, children, onClick, disabled }: { label: string; children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded px-1 text-xs text-ink-600 hover:bg-surface-muted disabled:text-ink-400">
      {children}
    </button>
  );
}

const STATUS_NOTE: Record<Def['status'], string> = { ready: '', provider: 'Needs a provider', coming: 'Coming with custom record types', unavailable: 'Not available yet' };

/** The catalogue: found by name, note or group, or by the word "helper". Several can be ticked and added at once. */
function AddDialog({ cat, entity, kind, room, onClose, onAdd }: { cat: Catalogue; entity: AutoEntity; kind: 'rule' | 'trigger'; /** How many more the stage holds. */ room: number; onClose: () => void; onAdd: (d: Def[]) => void }) {
  const [find, setFind] = useState('');
  const [group, setGroup] = useState('');
  const [ready, setReady] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const all = (kind === 'rule' ? cat.rules : cat.triggers).filter((d) => d.entities.includes(entity));
  const word = find.trim().toLowerCase();
  const list = all.filter((d) => (!group || d.group === group) && (!ready || d.status === 'ready') && (!word || `${d.label} ${d.note ?? ''} ${d.group}${d.helper ? ' helper' : ''}`.toLowerCase().includes(word)));
  const groups = [...new Set(list.map((d) => d.group))];
  const toggle = (t: string) => setPicked((p) => (p.includes(t) ? p.filter((x) => x !== t) : [...p, t]));
  const full = picked.length >= room;
  return (
    <Modal title={kind === 'rule' ? 'Add rules' : 'Add triggers'} onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-2">
        <input type="search" className={cn(fieldBase, 'min-w-0 flex-1')} placeholder="Find" aria-label="Find" value={find} onChange={(e) => setFind(e.target.value)} autoFocus />
        <select className={cn(fieldBase, 'w-48')} aria-label="Group" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="">All groups</option>
          {[...new Set(all.map((d) => d.group))].map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ready} onChange={(e) => setReady(e.target.checked)} /> Only what works now</label>
      </div>
      {!list.length && <div className="flex items-center gap-3 text-base text-ink-500"><p>Nothing matches{find ? ` “${find}”` : ''}.</p><Button size="sm" onClick={() => { setFind(''); setGroup(''); setReady(false); }}>Clear</Button></div>}
      {groups.map((g) => (
        <section key={g} className="flex flex-col gap-1">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-500">{g}</h3>
          <div className="grid grid-cols-1 gap-1 md:grid-cols-2">
            {list.filter((d) => d.group === g).map((d) => (
              <button
                key={d.type}
                type="button"
                aria-pressed={picked.includes(d.type)}
                disabled={d.status !== 'ready' || (full && !picked.includes(d.type))}
                onClick={() => toggle(d.type)}
                className={cn('flex flex-col items-start rounded-md border p-2 text-left hover:bg-surface-subtle disabled:cursor-not-allowed disabled:bg-surface-subtle', picked.includes(d.type) ? 'border-primary bg-info-faint' : 'border-line')}
              >
                <span className={cn('text-base font-medium', d.status !== 'ready' && 'text-ink-500')}>{picked.includes(d.type) ? '✓ ' : ''}{d.label}</span>
                {d.helper && <span className="text-xs text-ink-500">Helper: reads something for the rules after it</span>}
                {d.status !== 'ready' ? <span className="text-xs text-ink-500">{d.note ?? STATUS_NOTE[d.status]}</span> : d.note ? <span className="text-xs text-ink-500">{d.note}</span> : null}
              </button>
            ))}
          </div>
        </section>
      ))}
      <div className="sticky -bottom-4 -mb-4 flex flex-wrap items-center gap-2 border-t border-line bg-surface py-3">
        <Button variant="primary" disabled={!picked.length} onClick={() => onAdd(picked.map((t) => all.find((d) => d.type === t)!))}>{picked.length > 1 ? `Add ${picked.length} ${kind}s` : 'Add'}</Button>
        <Button onClick={onClose}>Cancel</Button>
        <span role="status" className="text-sm text-ink-500">{full ? `Limit reached: this stage has room for ${room} more.` : picked.length ? `${picked.length} chosen` : 'Choose one or more.'}</span>
      </div>
    </Modal>
  );
}

function MoveDialog({ cat, entity, board, mode, count, onClose, onDone }: { cat: Catalogue; entity: AutoEntity; board: Board; mode: 'move' | 'copy'; count: number; onClose: () => void; onDone: (entity: AutoEntity, pipelineId: string | null, stage: string) => Promise<void> }) {
  const [to, setTo] = useState<AutoEntity>(entity);
  const [pipelineId, setPipelineId] = useState(board.pipeline_id);
  const groupsOf = (e: AutoEntity) => (e === 'deal' ? cat.pipelines : e === 'item' ? cat.record_types : []);
  const stagesFor = (e: AutoEntity, group: string | null): StageRow[] => (e === 'deal' || e === 'item' ? groupsOf(e).find((p) => p.id === group)?.stages ?? [] : cat.stages[e]);
  const stages = stagesFor(to, pipelineId);
  const [stage, setStage] = useState(stages[0]?.key ?? '');
  const [busy, setBusy] = useState(false);
  const go = (e: AutoEntity, group: string | null) => {
    setTo(e);
    setPipelineId(group);
    setStage(stagesFor(e, group)[0]?.key ?? '');
  };
  return (
    <Modal title={`${mode === 'move' ? 'Move' : 'Copy'} ${count} rule${count === 1 ? '' : 's'}`} onClose={onClose}>
      <Labeled label="To the rules of">
        <select className={fieldClass} value={to} onChange={(e) => { const next = e.target.value as AutoEntity; go(next, next === entity ? board.pipeline_id : groupsOf(next)[0]?.id ?? null); }}>
          {(['lead', 'deal', 'quote', 'invoice'] as const).map((e) => <option key={e} value={e}>{ENTITY_LABEL[e]}</option>)}
          {cat.record_types.length > 0 && <option value="item">Your record types</option>}
        </select>
      </Labeled>
      {to !== entity && <p className="text-sm text-ink-500">Stages and fields differ between kinds of record. Rules that would not work there stay where they are, and you are told why.</p>}
      {(to === 'deal' || to === 'item') && (
        <Labeled label={to === 'deal' ? 'Pipeline' : 'Record type'}>
          <select className={fieldClass} value={pipelineId ?? ''} onChange={(e) => go(to, e.target.value)}>
            {groupsOf(to).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Labeled>
      )}
      <Labeled label="Stage">
        <select className={fieldClass} value={stage} onChange={(e) => setStage(e.target.value)}>
          {stages.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
        </select>
      </Labeled>
      <div className="flex gap-2">
        <Button variant="primary" disabled={!stage || busy} onClick={() => { setBusy(true); void onDone(to, pipelineId, stage).finally(() => setBusy(false)); }}>
          {mode === 'move' ? 'Move' : 'Copy'}
        </Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Modal>
  );
}

/** Values a text setting can take from the record, its people and earlier rules. */
function tokens(cat: Catalogue, target: RuleTarget, earlier: Item[]): Token[] {
  const out: Token[] = [...valueTokens(target.values), ...recordTokens(target.fields, target.entity !== 'item'), { value: '{{stage.name}}', label: 'Stage name' }];
  for (const r of earlier) for (const k of cat.rules.find((d) => d.type === r.type)?.returns ?? []) out.push({ value: `{{result.${r.id}.${k}}}`, label: `${r.name}: ${k.replace(/_/g, ' ')}` });
  return out;
}

function Editor({ cat, target, item, earlier, onClose, onApply }: { cat: Catalogue; target: RuleTarget; item: Item; earlier: Item[]; onClose: () => void; onApply: (i: Item) => void }) {
  const [it, setIt] = useState<Item>(item);
  const def = (it.kind === 'rule' ? cat.rules : cat.triggers).find((d) => d.type === it.type);
  const setTiming = (t: Partial<Timing>) => setIt((x) => ({ ...x, timing: { ...x.timing, ...t } }));
  const fields = target.fields;
  const dateFields = fields.filter((f) => f.type === 'date' || f.type === 'datetime');
  // A trigger's settings say what to look out for: they are compared as typed, before there is a record to read from.
  const toks = it.kind === 'rule' ? tokens(cat, target, earlier) : [];
  const settings = [...(def?.settings ?? []), ...(it.kind === 'trigger' ? cat.trigger_common : [])];

  return (
    <div className="fixed inset-0 z-20 flex justify-end bg-ink/40" role="presentation" onClick={onClose}>
      <aside role="dialog" aria-label={`Set up ${it.name}`} className="flex h-full w-full max-w-lg flex-col overflow-y-auto bg-surface p-5 shadow" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{def?.label ?? it.type}</h2>
          <Button size="sm" onClick={onClose}>Close</Button>
        </div>
        <div className="flex flex-col gap-3">
          <Labeled label="Name"><input className={fieldClass} value={it.name} onChange={(e) => setIt({ ...it, name: e.target.value })} /></Labeled>
          {settings.map((s) => (
            <SettingInput key={s.key} s={s} value={it.settings[s.key]} onChange={(v) => setIt((x) => ({ ...x, settings: changeSetting(x.settings, def, s.key, v) }))} cat={cat} target={target} type={it.type} settings={it.settings} tokens={toks} />
          ))}

          {it.kind === 'rule' && (
            <fieldset className="flex flex-col gap-2 rounded-md border border-line p-3">
              <legend className="px-1 text-sm font-medium text-ink-700">When</legend>
              <select className={fieldClass} aria-label="When" value={it.timing.kind} onChange={(e) => setTiming(startTiming(e.target.value as Timing['kind']))}>
                <option value="now">Immediately</option>
                <option value="delay">After a delay</option>
                <option value="date">Before or after a date</option>
                <option value="exact">At an exact time</option>
              </select>
              {(it.timing.kind === 'delay' || it.timing.kind === 'date') && (
                <div className="flex gap-2">
                  <input type="number" min={0} aria-label="How long" className={cn(fieldBase, 'w-24')} value={it.timing.amount ?? 0} onChange={(e) => setTiming({ amount: Number(e.target.value) })} />
                  <select className={cn(fieldBase, 'w-32')} aria-label="Unit" value={it.timing.unit ?? (it.timing.kind === 'date' ? 'days' : 'minutes')} onChange={(e) => setTiming({ unit: e.target.value as Timing['unit'] })}>
                    <option value="minutes">minutes</option>
                    <option value="hours">hours</option>
                    <option value="days">days</option>
                  </select>
                </div>
              )}
              {it.timing.kind === 'delay' && <p className="text-xs text-ink-500">At least 10 minutes. Counts from when the record arrives, or from the rule before it finishing.</p>}
              {it.timing.kind === 'date' && (
                <div className="flex flex-wrap gap-2">
                  <select className={cn(fieldBase, 'w-28')} aria-label="Before or after" value={it.timing.direction ?? 'before'} onChange={(e) => setTiming({ direction: e.target.value as 'before' | 'after' })}>
                    <option value="before">before</option>
                    <option value="after">after</option>
                  </select>
                  <select className={cn(fieldBase, 'min-w-0 flex-1')} aria-label="Date field" value={it.timing.field ?? ''} onChange={(e) => setTiming({ field: e.target.value })}>
                    <option value="">Choose a date</option>
                    {dateFields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                  </select>
                  <label className="flex items-center gap-1 text-sm">at <input type="time" aria-label="At (IST)" className={cn(fieldBase, 'w-28')} value={it.timing.at ?? ''} onChange={(e) => setTiming({ at: e.target.value || null })} /> IST</label>
                </div>
              )}
              {it.timing.kind === 'exact' && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="datetime-local" aria-label="Exact time (IST)" className={cn(fieldBase, 'w-56')} value={it.timing.exact ?? ''} onChange={(e) => setTiming({ exact: e.target.value })} /> IST
                </label>
              )}
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!it.timing.work_hours} onChange={(e) => setTiming({ work_hours: e.target.checked })} /> Keep to working hours (a day off moves to the next working day)</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!it.timing.owner_day} onChange={(e) => setTiming({ owner_day: e.target.checked })} /> Wait for the owner&apos;s working day</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={it.with_previous} onChange={(e) => setIt({ ...it, with_previous: e.target.checked })} /> Run alongside the rule above (not after it)</label>
            </fieldset>
          )}

          <Labeled label={it.kind === 'trigger' ? 'Move the record as' : 'Change on behalf of'}>
            <select className={fieldClass} value={it.run_as ?? ''} onChange={(e) => setIt({ ...it, run_as: e.target.value || null })}>
              <option value="">The record&apos;s owner</option>
              {cat.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Labeled>

          <ConditionsInput fields={fields} tokens={valueTokens(target.values)} operators={cat.operators} value={it.conditions} onChange={(c) => setIt({ ...it, conditions: c })} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={it.enabled} onChange={(e) => setIt({ ...it, enabled: e.target.checked })} /> On</label>
        </div>
        <div className="mt-4 flex gap-2 border-t border-line pt-3">
          <Button variant="primary" disabled={!it.name.trim()} onClick={() => onApply(it)}>Apply</Button>
          <Button onClick={onClose}>Cancel</Button>
          <span className="self-center text-xs text-ink-500">Then save the rules.</span>
        </div>
      </aside>
    </div>
  );
}

/** What a newly chosen kind of timing starts with: the same values the inputs show. */
const startTiming = (kind: Timing['kind']): Partial<Timing> =>
  kind === 'delay' ? { kind, amount: 1, unit: 'hours' } : kind === 'date' ? { kind, amount: 1, unit: 'days', direction: 'before' } : { kind };
