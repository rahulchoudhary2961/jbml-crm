'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Labeled, Modal, Skeleton, StatusChip, Tabs, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, ApiError } from '@/lib/api';
import {
  newKey,
  tagOf,
  timingText,
  type AutoEntity,
  type Board,
  type Catalogue,
  type Condition,
  type Def,
  type Item,
  type Setting,
  type StageRow,
  type Timing,
} from '@/lib/automation';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { TestMode } from './test-mode';
import { WorkHours } from './work-hours';

type Tab = AutoEntity | 'hours';
const TABS: { id: Tab; label: string }[] = [
  { id: 'lead', label: 'Lead rules' },
  { id: 'deal', label: 'Deal rules' },
  { id: 'quote', label: 'Quote rules' },
  { id: 'invoice', label: 'Invoice rules' },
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
  const [pipeline, setPipeline] = useState<string | null>(params.get('pipeline_id'));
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

  const entity: AutoEntity | null = tab === 'hours' ? null : tab;
  const dirty = useMemo(() => !!board && JSON.stringify(strip(draft)) !== JSON.stringify(strip(withKeys(board.items))), [board, draft]);

  const load = useCallback(async () => {
    if (!entity) return;
    try {
      const b = await api<Board>(`/automation/board?entity=${entity}${entity === 'deal' && pipeline ? `&pipeline_id=${pipeline}` : ''}`);
      setBoard(b);
      setDraft(withKeys(clone(b.items)));
      if (entity === 'deal' && b.pipeline_id !== pipeline) setPipeline(b.pipeline_id);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [entity, pipeline]);

  useEffect(() => {
    api<Catalogue>('/automation/catalogue').then(setCat).catch(setError);
  }, []);
  useEffect(() => {
    // Loading the board from the API when the tab or pipeline changes is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBoard(null);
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
      const b = await api<Board>('/automation/board', { method: 'PUT', body: { entity, pipeline_id: board.pipeline_id, items: draft.map(({ key: _k, timing_text: _t, conditions_text: _c, run_as_name: _r, ...i }) => i) } });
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

  const fieldLabel = (f: string) => (entity && cat ? cat.fields[entity]?.find((x) => x.key === f)?.label ?? f : f);

  if (!cat && !error) return <LoadingBoard />;
  if (error && !board) return <Shell tab={tab} onTab={chooseTab}>{error instanceof ApiError && error.status === 403 ? <StateBox title="You don't have access">Ask an admin to give you access to these records.</StateBox> : <ErrorState error={error} onRetry={() => { setError(null); void load(); }} what="automation rules" />}</Shell>;
  if (tab === 'hours') return <Shell tab={tab} onTab={chooseTab}><WorkHours /></Shell>;
  if (!board || !cat || !entity) return <Shell tab={tab} onTab={chooseTab}><LoadingBoard inner /></Shell>;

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
        {entity === 'deal' && (
          <label className="flex items-center gap-2 text-base">
            <span className="text-ink-500">Pipeline</span>
            <select className={cn(fieldBase, 'w-56')} value={board.pipeline_id ?? ''} onChange={(e) => {
              // Read the choice now: by the time the person answers the question the select shows the old one again.
              const next = e.target.value;
              void leave(() => setPipeline(next));
            }}>
              {cat.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        <p className="text-sm text-ink-500">Triggers move a {entity === 'quote' ? 'quote' : entity} into a stage. Rules run when it arrives.</p>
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
          <Button onClick={() => setDraft(withKeys(clone(board.items)))}>Cancel changes</Button>
          <span className="text-sm text-ink-500">You have unsaved changes.</span>
        </div>
      )}

      {adding && (
        <AddDialog
          cat={cat}
          entity={entity}
          kind={adding.kind}
          onClose={() => setAdding(null)}
          onPick={(def) => {
            const settings = Object.fromEntries(def.settings.filter((s) => s.default !== undefined).map((s) => [s.key, clone(s.default)]));
            const item: Item = { key: newKey(), stage: adding.stage, kind: def.kind, type: def.type, name: def.label, with_previous: false, settings, timing: { kind: def.type === 'pause' ? 'delay' : 'now', ...(def.type === 'pause' ? { amount: 1, unit: 'hours' as const } : {}) }, conditions: [], run_as: null, enabled: true };
            setAdding(null);
            setEditing(item);
          }}
        />
      )}
      {editing && (
        <Editor
          cat={cat}
          entity={entity}
          board={board}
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
          onDone={async (pipelineId, stage) => {
            try {
              const r = await api<{ moved?: number; copied?: number; undo: unknown }>('/automation/transfer', { method: 'POST', body: { entity, ids: [...selected], mode: moving, to_pipeline_id: pipelineId, to_stage: stage } });
              setNotice({ text: moving === 'move' ? `Moved ${r.moved} rule${r.moved === 1 ? '' : 's'}.` : `Copied ${r.copied} rule${r.copied === 1 ? '' : 's'}.`, undo: r.undo });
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
          <p className="text-base text-ink-500">Rules that run by themselves when a lead, deal, quote or invoice reaches a stage.</p>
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
    <article className={cn('flex flex-col gap-1 rounded-md border bg-surface p-2', i.enabled ? 'border-line' : 'border-line-subtle opacity-60', p.checked && 'border-2 border-primary')}>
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

function AddDialog({ cat, entity, kind, onClose, onPick }: { cat: Catalogue; entity: AutoEntity; kind: 'rule' | 'trigger'; onClose: () => void; onPick: (d: Def) => void }) {
  const [find, setFind] = useState('');
  const list = (kind === 'rule' ? cat.rules : cat.triggers).filter((d) => d.entities.includes(entity) && d.label.toLowerCase().includes(find.trim().toLowerCase()));
  const groups = [...new Set(list.map((d) => d.group))];
  return (
    <Modal title={kind === 'rule' ? 'Add a rule' : 'Add a trigger'} onClose={onClose} wide>
      <input className={fieldClass} placeholder="Find" aria-label="Find" value={find} onChange={(e) => setFind(e.target.value)} autoFocus />
      {!list.length && <p className="text-base text-ink-500">Nothing matches “{find}”.</p>}
      {groups.map((g) => (
        <section key={g} className="flex flex-col gap-1">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-500">{g}</h3>
          <div className="grid grid-cols-1 gap-1 md:grid-cols-2">
            {list.filter((d) => d.group === g).map((d) => (
              <button
                key={d.type}
                type="button"
                disabled={d.status !== 'ready'}
                onClick={() => onPick(d)}
                className="flex flex-col items-start rounded-md border border-line p-2 text-left hover:bg-surface-subtle disabled:cursor-not-allowed disabled:bg-surface-subtle"
              >
                <span className={cn('text-base font-medium', d.status !== 'ready' && 'text-ink-500')}>{d.label}</span>
                {d.status !== 'ready' ? <span className="text-xs text-ink-500">{d.note ?? STATUS_NOTE[d.status]}</span> : d.note ? <span className="text-xs text-ink-500">{d.note}</span> : null}
              </button>
            ))}
          </div>
        </section>
      ))}
    </Modal>
  );
}

function MoveDialog({ cat, entity, board, mode, count, onClose, onDone }: { cat: Catalogue; entity: AutoEntity; board: Board; mode: 'move' | 'copy'; count: number; onClose: () => void; onDone: (pipelineId: string | null, stage: string) => Promise<void> }) {
  const [pipelineId, setPipelineId] = useState(board.pipeline_id);
  const stages: StageRow[] = entity === 'deal' ? cat.pipelines.find((p) => p.id === pipelineId)?.stages ?? [] : board.stages;
  const [stage, setStage] = useState(stages[0]?.key ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={`${mode === 'move' ? 'Move' : 'Copy'} ${count} rule${count === 1 ? '' : 's'}`} onClose={onClose}>
      {entity === 'deal' && (
        <Labeled label="Pipeline">
          <select className={fieldClass} value={pipelineId ?? ''} onChange={(e) => { setPipelineId(e.target.value); setStage(cat.pipelines.find((p) => p.id === e.target.value)?.stages[0]?.key ?? ''); }}>
            {cat.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Labeled>
      )}
      <Labeled label="Stage">
        <select className={fieldClass} value={stage} onChange={(e) => setStage(e.target.value)}>
          {stages.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
        </select>
      </Labeled>
      <div className="flex gap-2">
        <Button variant="primary" disabled={!stage || busy} onClick={() => { setBusy(true); void onDone(entity === 'deal' ? pipelineId : null, stage).finally(() => setBusy(false)); }}>
          {mode === 'move' ? 'Move' : 'Copy'}
        </Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Modal>
  );
}

/** Values a text setting can take from the record, its people and earlier rules. */
function tokens(cat: Catalogue, entity: AutoEntity, earlier: Item[]) {
  const out: { value: string; label: string }[] = [
    ...cat.fields[entity].map((f) => ({ value: `{{record.${f.key}}}`, label: `Record: ${f.label}` })),
    { value: '{{owner.name}}', label: 'Owner: name' },
    { value: '{{contact.first_name}}', label: 'Contact: first name' },
    { value: '{{contact.phone}}', label: 'Contact: phone' },
    { value: '{{company.name}}', label: 'Company: name' },
    { value: '{{stage.name}}', label: 'Stage name' },
    { value: '{{today}}', label: 'Today' },
  ];
  for (const r of earlier) for (const k of cat.rules.find((d) => d.type === r.type)?.returns ?? []) out.push({ value: `{{result.${r.id}.${k}}}`, label: `${r.name}: ${k.replace(/_/g, ' ')}` });
  return out;
}

function Editor({ cat, entity, board, item, earlier, onClose, onApply }: { cat: Catalogue; entity: AutoEntity; board: Board; item: Item; earlier: Item[]; onClose: () => void; onApply: (i: Item) => void }) {
  const [it, setIt] = useState<Item>(item);
  const def = (it.kind === 'rule' ? cat.rules : cat.triggers).find((d) => d.type === it.type);
  const set = (k: string, v: unknown) => setIt((x) => ({ ...x, settings: { ...x.settings, [k]: v } }));
  const setTiming = (t: Partial<Timing>) => setIt((x) => ({ ...x, timing: { ...x.timing, ...t } }));
  const fields = cat.fields[entity];
  const dateFields = fields.filter((f) => f.type === 'date' || f.type === 'datetime');
  const toks = tokens(cat, entity, earlier);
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
            <SettingInput key={s.key} s={s} value={it.settings[s.key]} onChange={(v) => set(s.key, v)} cat={cat} entity={entity} board={board} item={it} toks={toks} />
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

          <ConditionsInput fields={fields} operators={cat.operators} people={cat.people} stages={board.stages} value={it.conditions} onChange={(c) => setIt({ ...it, conditions: c })} />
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

function SettingInput({ s, value, onChange, cat, entity, board, item, toks }: { s: Setting; value: any; onChange: (v: unknown) => void; cat: Catalogue; entity: AutoEntity; board: Board; item: Item; toks: { value: string; label: string }[] }) {
  const label = `${s.label}${s.required ? ' *' : ''}`;
  const hint = s.hint ? <span className="text-xs text-ink-500">{s.hint}</span> : null;
  const stagesFor = (): StageRow[] => {
    if (entity === 'deal' && item.settings.pipeline_id && ['change_pipeline', 'tunnel'].includes(item.type)) return cat.pipelines.find((p) => p.id === item.settings.pipeline_id)?.stages.filter((x) => x.key !== 'won' && x.key !== 'lost') ?? [];
    return board.stages;
  };
  const insert = (
    <select className={cn(fieldBase, 'w-40')} aria-label={`Insert a value into ${s.label}`} value="" onChange={(e) => e.target.value && onChange(`${value ?? ''}${e.target.value}`)}>
      <option value="">Insert value…</option>
      {toks.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
    </select>
  );
  switch (s.type) {
    case 'text':
      return <Labeled label={label}><div className="flex gap-2"><input className={cn(fieldBase, 'min-w-0 flex-1')} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />{insert}</div>{hint}</Labeled>;
    case 'textarea':
      return <Labeled label={label}><textarea className="min-h-20 w-full rounded-md border border-line bg-surface px-3 py-2 text-base" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />{insert}{hint}</Labeled>;
    case 'number':
      return <Labeled label={label}><input type="number" className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />{hint}</Labeled>;
    case 'money':
      return <Labeled label={`${label} (₹)`}><input type="number" min={0} step="0.01" className={fieldClass} value={value == null || value === '' ? '' : Number(value) / 100} onChange={(e) => onChange(e.target.value === '' ? null : Math.round(Number(e.target.value) * 100))} />{hint}</Labeled>;
    case 'bool':
      return <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} /> {s.label}</label>;
    case 'select':
      return <Labeled label={label}><select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>{!s.required && <option value="">—</option>}{s.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>{hint}</Labeled>;
    case 'person':
      return (
        <Labeled label={label}>
          <select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
            <option value="">{s.required ? 'Choose a person' : 'The record’s owner'}</option>
            {cat.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Labeled>
      );
    case 'people': {
      const list: string[] = Array.isArray(value) ? value : [];
      const toggle = (id: string) => onChange(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
      return (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-ink-700">{label}</legend>
          <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border border-line p-2">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={list.includes('owner')} onChange={() => toggle('owner')} /> The record&apos;s owner</label>
            {cat.people.map((p) => <label key={p.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={list.includes(p.id)} onChange={() => toggle(p.id)} /> {p.name}</label>)}
          </div>
        </fieldset>
      );
    }
    case 'pipeline':
      return <Labeled label={label}><select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}><option value="">{s.required ? 'Choose a pipeline' : 'The same pipeline'}</option>{cat.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>{hint}</Labeled>;
    case 'record_type':
      return <Labeled label={label}><select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}><option value="">{cat.record_types.length ? 'Choose a record type' : 'Create a record type in Settings first'}</option>{cat.record_types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>{hint}</Labeled>;
    case 'stage':
      return <Labeled label={label}><select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}><option value="">{s.required ? 'Choose a stage' : 'The first stage'}</option>{stagesFor().map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</select>{hint}</Labeled>;
    case 'stages': {
      const list: string[] = Array.isArray(value) ? value : [];
      return (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-ink-700">{label}</legend>
          {board.stages.map((x) => <label key={x.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={list.includes(x.key)} onChange={() => onChange(list.includes(x.key) ? list.filter((k) => k !== x.key) : [...list, x.key])} /> {x.name}</label>)}
        </fieldset>
      );
    }
    case 'product':
      return <Labeled label={label}><select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}><option value="">{s.required ? 'Choose a product' : 'Any product'}</option>{cat.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Labeled>;
    case 'template':
      return <Labeled label={label}><select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}><option value="">{s.required ? 'Choose a template' : 'Any template'}</option>{cat.templates.filter((t) => t.record_type === entity).map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}</select></Labeled>;
    case 'form':
      return <Labeled label={label}><select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}><option value="">Any CRM form</option>{cat.forms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></Labeled>;
    case 'field': {
      const list: string[] = Array.isArray(value) ? value : [];
      return (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-ink-700">{label}</legend>
          <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border border-line p-2">
            {cat.fields[entity].map((f) => <label key={f.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={list.includes(f.key)} onChange={() => onChange(list.includes(f.key) ? list.filter((k) => k !== f.key) : [...list, f.key])} /> {f.label}</label>)}
          </div>
          {hint}
        </fieldset>
      );
    }
    case 'date_offset': {
      const v = (value ?? { amount: 1, unit: 'days' }) as { amount: number; unit: string };
      return (
        <Labeled label={label}>
          <div className="flex gap-2">
            <input type="number" min={0} className={cn(fieldBase, 'w-24')} value={v.amount} onChange={(e) => onChange({ ...v, amount: Number(e.target.value) })} />
            <select className={cn(fieldBase, 'w-32')} value={v.unit} onChange={(e) => onChange({ ...v, unit: e.target.value })}>
              <option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option>
            </select>
          </div>
          {hint}
        </Labeled>
      );
    }
    case 'fields': {
      const group = item.type === 'modify_contact' ? 'contact' : item.type === 'modify_company' ? 'company' : item.type === 'modify_details' ? 'details' : entity;
      const options = cat.fields[group].filter((f) => f.editable);
      const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
      const rows = Object.entries(v);
      return (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium text-ink-700">{label}</legend>
          {rows.map(([k, x]) => {
            const f = options.find((o) => o.key === k);
            return (
              <div key={k} className="flex items-center gap-2">
                <span className="w-32 truncate text-sm">{f?.label ?? k}</span>
                <input className={cn(fieldBase, 'min-w-0 flex-1')} aria-label={f?.label ?? k} value={f?.type === 'money' && typeof x === 'number' ? x / 100 : String(x ?? '')} type={f?.type === 'money' ? 'number' : 'text'} onChange={(e) => onChange({ ...v, [k]: e.target.value === '' ? '' : f?.type === 'money' ? Math.round(Number(e.target.value) * 100) : f?.type === 'number' ? Number(e.target.value) : e.target.value })} />
                <IconBtn label={`Remove ${f?.label ?? k}`} onClick={() => { const n = { ...v }; delete n[k]; onChange(n); }}>×</IconBtn>
              </div>
            );
          })}
          <select className={fieldClass} aria-label="Add a field" value="" onChange={(e) => e.target.value && onChange({ ...v, [e.target.value]: '' })}>
            <option value="">Add a field…</option>
            {options.filter((o) => !(o.key in v)).map((o) => <option key={o.key} value={o.key}>{o.label}{o.type === 'money' ? ' (₹)' : ''}</option>)}
          </select>
        </fieldset>
      );
    }
  }
}

/** What a newly chosen kind of timing starts with: the same values the inputs show. */
const startTiming = (kind: Timing['kind']): Partial<Timing> =>
  kind === 'delay' ? { kind, amount: 1, unit: 'hours' } : kind === 'date' ? { kind, amount: 1, unit: 'days', direction: 'before' } : { kind };

/** One side of a condition. Amounts are typed in rupees and kept in paise; people and stages are picked by name. */
const isList = (op: string) => op === 'in' || op === 'not_in';

function ConditionValue({ label, type, time, list, value, options, onChange }: { label: string; type?: string; time: boolean; list: boolean; value: unknown; options?: { id: string; name: string }[]; onChange: (v: unknown) => void }) {
  if (options && list) {
    return (
      <select multiple size={Math.min(options.length, 5) || 1} className="w-32 rounded-md border border-line bg-surface p-1 text-base focus-visible:outline-none focus-visible:ring" aria-label={label} value={Array.isArray(value) ? (value as string[]) : []} onChange={(e) => onChange(Array.from(e.target.selectedOptions, (o) => o.value))}>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    );
  }
  if (options) {
    return (
      <select className={cn(fieldBase, 'w-32')} aria-label={label} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    );
  }
  if (type === 'money') {
    return <input type="number" min={0} step="0.01" className={cn(fieldBase, 'w-28')} aria-label={`${label} (₹)`} placeholder="₹" value={value == null || value === '' ? '' : Number(value) / 100} onChange={(e) => onChange(e.target.value === '' ? '' : Math.round(Number(e.target.value) * 100))} />;
  }
  return <input className={cn(fieldBase, 'w-28')} aria-label={label} placeholder={time ? '09:00' : list ? 'a, b, c' : ''} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
}

function ConditionsInput({ fields, operators, people, stages, value, onChange }: { fields: Catalogue['fields'][string]; operators: Record<string, string>; people: Catalogue['people']; stages: StageRow[]; value: Condition[][]; onChange: (c: Condition[][]) => void }) {
  const optionsFor = (key: string) => {
    const type = fields.find((f) => f.key === key)?.type;
    return type === 'person' ? people : type === 'stage' ? stages.map((s) => ({ id: s.key, name: s.name })) : undefined;
  };
  const all = [...fields, { key: '$time', label: 'Time of day (IST)', type: 'time' }];
  const setCond = (g: number, c: number, next: Condition | null) =>
    onChange(value.map((grp, gi) => (gi !== g ? grp : grp.flatMap((x, ci) => (ci !== c ? [x] : next ? [next] : [])))).filter((grp) => grp.length));
  const blank = (): Condition => ({ field: fields[0]?.key ?? 'name', op: 'eq', value: '' });
  return (
    <fieldset className="flex flex-col gap-2 rounded-md border border-line p-3">
      <legend className="px-1 text-sm font-medium text-ink-700">Conditions</legend>
      {!value.length && <p className="text-xs text-ink-500">None: it always runs.</p>}
      {value.map((grp, g) => (
        <div key={g} className="flex flex-col gap-1">
          {g > 0 && <span className="text-xs font-semibold text-ink-500">OR</span>}
          <div className="flex flex-col gap-1 rounded-md bg-surface-subtle p-2">
            {grp.map((c, ci) => (
              <div key={ci} className="flex flex-wrap items-center gap-1">
                {ci > 0 && <span className="text-xs font-semibold text-ink-500">AND</span>}
                <select className={cn(fieldBase, 'w-32')} aria-label="Field" value={c.field} onChange={(e) => setCond(g, ci, { field: e.target.value, op: e.target.value === '$time' ? 'between' : c.op, value: '' })}>
                  {all.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
                <select className={cn(fieldBase, 'w-32')} aria-label="Compare" value={c.op} onChange={(e) => setCond(g, ci, { ...c, op: e.target.value, value: isList(c.op) !== isList(e.target.value) && optionsFor(c.field) ? '' : c.value })}>
                  {Object.entries(operators).filter(([k]) => !(isList(k) && fields.find((f) => f.key === c.field)?.type === 'money')).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                {c.op !== 'empty' && c.op !== 'not_empty' && (
                  <ConditionValue label="Value" type={fields.find((f) => f.key === c.field)?.type} time={c.field === '$time'} list={isList(c.op)} value={c.value} options={optionsFor(c.field)} onChange={(x) => setCond(g, ci, { ...c, value: x })} />
                )}
                {c.op === 'between' && <ConditionValue label="And" type={fields.find((f) => f.key === c.field)?.type} time={c.field === '$time'} list={false} value={c.value2} onChange={(x) => setCond(g, ci, { ...c, value2: x })} />}
                <IconBtn label="Remove condition" onClick={() => setCond(g, ci, null)}>×</IconBtn>
              </div>
            ))}
            <button type="button" className="self-start text-xs text-primary hover:underline" onClick={() => onChange(value.map((grp2, gi) => (gi === g ? [...grp2, blank()] : grp2)))}>+ AND</button>
          </div>
        </div>
      ))}
      <button type="button" className="self-start text-sm text-primary hover:underline" onClick={() => onChange([...value, [blank()]])}>{value.length ? '+ OR group' : '+ Add a condition'}</button>
      <p className="text-xs text-ink-500">AND is checked before OR. A time range sits within one day: to cross midnight, add two OR groups.</p>
    </fieldset>
  );
}
