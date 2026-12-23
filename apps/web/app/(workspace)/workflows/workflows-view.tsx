'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, StatusChip, Tabs, fieldClass, confirmAction } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { ENTITIES, STEP_HINTS, STEP_LABELS, emptyStep, newKey, type Catalogue, type Step, type Workflow, type WorkflowEntity, type WorkflowRun } from '@/lib/workflows';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { StepEditor } from './step-editor';

const WORKFLOW_LIMIT = 50;
type View = 'workflows' | 'runs';

/**
 * Workflows (CRM-46): a sequential designer for leads, deals, contacts, companies, quotes and invoices. Built from the
 * same six states every screen needs: first use (no workflows at all), no results (none for this record type), loading,
 * error, no access, and limit reached.
 */
export function WorkflowsView() {
  const [view, setView] = useState<View>('workflows');
  const [entity, setEntity] = useState<WorkflowEntity | 'all'>('all');
  const [cat, setCat] = useState<Catalogue | null>(null);
  const [all, setAll] = useState<Workflow[] | null>(null);
  const [runs, setRuns] = useState<WorkflowRun[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<Workflow | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [c, list] = await Promise.all([api<Catalogue>('/workflows/catalogue'), api<Workflow[]>('/workflows')]);
      setCat(c);
      setAll(list);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const loadRuns = useCallback(async () => {
    try {
      setRuns(await api<WorkflowRun[]>('/workflows/runs'));
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    if (view === 'runs') void loadRuns();
  }, [view, loadRuns]);

  const filtered = useMemo(() => (entity === 'all' ? all : all?.filter((w) => w.entity === entity)) ?? null, [all, entity]);

  const remove = async (w: Workflow) => {
    if (!(await confirmAction(`Delete “${w.name}”? Its past runs stay, but it will never start again.`))) return;
    await api(`/workflows/${w.id}`, { method: 'DELETE' });
    setAll((prev) => prev?.filter((x) => x.id !== w.id) ?? null);
  };

  const exportFile = async (w: Workflow) => {
    const file = await api(`/workflows/${w.id}/export`);
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${w.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.workflow.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importFile = async (file: File) => {
    try {
      const body = JSON.parse(await file.text());
      const w = await api<Workflow>('/workflows/import', { method: 'POST', body });
      setAll((prev) => (prev ? [w, ...prev] : [w]));
      setNotice(`Imported “${w.name}”, disabled: choose its people again, then turn it on.`);
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'That file could not be imported.');
    }
  };

  if (error) return <ErrorState error={error} onRetry={load} what="workflows" />;
  if (!all || !cat) return <WorkflowsSkeleton />;

  const tabs = [{ id: 'all', label: 'All' }, ...ENTITIES.map((e) => ({ id: e.id, label: e.label, count: all.filter((w) => w.entity === e.id).length }))];

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Workflows</h1>
          <p className="text-base text-ink-500">Multi-step automation for leads, deals, contacts, companies, quotes and invoices.</p>
        </div>
        <div className="flex items-center gap-2">
          <Tabs tabs={[{ id: 'workflows', label: 'Workflows' }, { id: 'runs', label: 'Runs' }]} value={view} onChange={(v) => setView(v as View)} label="Workflows or runs" idPrefix="wf-view" />
        </div>
      </div>

      {view === 'workflows' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs className="max-w-full overflow-x-auto" tabs={tabs} value={entity} onChange={(v) => setEntity(v as WorkflowEntity | 'all')} label="Record type" idPrefix="wf-entity" />
            <div className="flex items-center gap-2">
              <input
                ref={fileInput}
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void importFile(f);
                  e.target.value = '';
                }}
              />
              <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()}>
                Import
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => setEditing('new')}
                disabled={all.length >= WORKFLOW_LIMIT}
                title={all.length >= WORKFLOW_LIMIT ? `Up to ${WORKFLOW_LIMIT} workflows` : undefined}
              >
                New workflow
              </Button>
            </div>
          </div>

          {all.length >= WORKFLOW_LIMIT && (
            <StateBox title="Limit reached">You have built {WORKFLOW_LIMIT} workflows, the most a company may have. Delete one to make room for another.</StateBox>
          )}
          {notice && <p className="rounded-md border border-line bg-surface-subtle px-3 py-2 text-sm text-ink-700">{notice}</p>}

          {all.length === 0 ? (
            <StateBox title="Build your first workflow">
              Start simple: when a deal is won, give the closer a task due in a few days, with the right people copied in.
              <div className="mt-3">
                <Button onClick={() => setEditing('new')}>New workflow</Button>
              </div>
            </StateBox>
          ) : filtered && filtered.length === 0 ? (
            <StateBox title={`No workflows for ${entity === 'all' ? 'any record type' : ENTITIES.find((e) => e.id === entity)?.label.toLowerCase()}`}>
              Build one for this record type, or switch tabs to see the others.
            </StateBox>
          ) : (
            <ul className="flex flex-col gap-2">
              {filtered?.map((w) => (
                <li key={w.id} className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3">
                  <div className="flex min-w-0 flex-col">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-ink">{w.name}</span>
                      <StatusChip tone={w.enabled ? 'success' : 'neutral'}>{w.enabled ? 'On' : 'Off'}</StatusChip>
                      <StatusChip tone="info">{ENTITIES.find((e) => e.id === w.entity)?.label ?? w.entity}</StatusChip>
                      <span className="text-sm text-ink-500">
                        {w.start_mode === 'create' ? 'Starts on create' : w.start_mode === 'change' ? 'Starts on change' : 'Starts by hand'}
                      </span>
                      {!!w.active_runs && <span className="text-sm text-ink-500">· {w.active_runs} running</span>}
                    </div>
                    {w.description && <span className="truncate text-sm text-ink-500">{w.description}</span>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setEditing(w)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => exportFile(w)}>
                      Export
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => remove(w)}>
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {view === 'runs' && <RunsPanel runs={runs} error={error} onRetry={loadRuns} />}

      {editing && (
        <WorkflowEditor
          catalogue={cat}
          workflow={editing === 'new' ? null : editing}
          defaultEntity={entity === 'all' ? 'deal' : entity}
          onClose={() => setEditing(null)}
          onSaved={(w) => {
            setAll((prev) => (!prev ? [w] : prev.some((x) => x.id === w.id) ? prev.map((x) => (x.id === w.id ? w : x)) : [w, ...prev]));
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function WorkflowsSkeleton() {
  return (
    <div role="status" aria-label="Loading workflows" className="mx-auto flex max-w-design flex-col gap-4">
      <Skeleton className="h-7 w-48" />
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}

function RunsPanel({ runs, error, onRetry }: { runs: WorkflowRun[] | null; error: unknown; onRetry: () => void }) {
  if (error) return <ErrorState error={error} onRetry={onRetry} what="runs" />;
  if (!runs) return <Skeleton className="h-64 w-full" />;
  if (runs.length === 0) return <StateBox title="No runs yet">Runs appear here once a workflow starts, on a record or by hand.</StateBox>;
  const tone = (s: string) => (s === 'done' ? 'success' : s === 'active' ? 'info' : s === 'failed' ? 'danger' : 'neutral');
  return (
    <table className="w-full border-collapse text-base">
      <thead>
        <tr className="border-b border-line text-left text-sm text-ink-500">
          <th className="py-2">Workflow</th>
          <th className="py-2">Record</th>
          <th className="py-2">Status</th>
          <th className="py-2">Started</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((r) => (
          <tr key={r.id} className="border-b border-line">
            <td className="py-2">{r.workflow_name}</td>
            <td className="py-2 text-sm text-ink-500">
              {r.entity} · {r.record_id?.slice(0, 8)}
            </td>
            <td className="py-2">
              <StatusChip tone={tone(r.status) as any}>{r.status}</StatusChip>
              {r.stop_reason && <span className="ml-2 text-sm text-ink-500">{r.stop_reason}</span>}
            </td>
            <td className="py-2 text-sm text-ink-500">{new Date(r.started_at).toLocaleString('en-IN')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Create or edit a workflow: its name, when it starts, its start conditions, and its ordered blocks. */
function WorkflowEditor({
  catalogue,
  workflow,
  defaultEntity,
  onClose,
  onSaved,
}: {
  catalogue: Catalogue;
  workflow: Workflow | null;
  defaultEntity: WorkflowEntity;
  onClose: () => void;
  onSaved: (w: Workflow) => void;
}) {
  const [entity, setEntity] = useState<WorkflowEntity>(workflow?.entity ?? defaultEntity);
  const [name, setName] = useState(workflow?.name ?? '');
  const [description, setDescription] = useState(workflow?.description ?? '');
  const [startMode, setStartMode] = useState<'create' | 'change' | 'manual'>(workflow?.start_mode ?? 'change');
  const [startFields, setStartFields] = useState<string[]>(workflow?.start_fields ?? []);
  const [condField, setCondField] = useState('');
  const [condOp, setCondOp] = useState('eq');
  const [condValue, setCondValue] = useState('');
  const [conditions, setConditions] = useState<Record<string, unknown>[]>((workflow?.start_conditions?.[0] as Record<string, unknown>[]) ?? []);
  const [steps, setSteps] = useState<Step[]>(workflow?.steps ?? []);
  const [enabled, setEnabled] = useState(workflow?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const fields = catalogue.fields[entity] ?? [];

  const addCondition = () => {
    if (!condField || !condValue) return;
    setConditions((c) => [...c, { field: condField, op: condOp, value: condValue }]);
    setCondField('');
    setCondValue('');
  };

  const save = async () => {
    setSaving(true);
    setErr(null);
    try {
      const body = {
        entity,
        name,
        description: description || null,
        start_mode: startMode,
        start_fields: startMode === 'change' ? startFields : [],
        start_conditions: conditions.length ? [conditions] : [],
        steps,
        variables: workflow?.variables ?? [],
        enabled,
      };
      const saved = workflow ? await api<Workflow>(`/workflows/${workflow.id}`, { method: 'PUT', body }) : await api<Workflow>('/workflows', { method: 'POST', body });
      onSaved(saved);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Could not save this workflow.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={workflow ? 'Edit workflow' : 'New workflow'} onClose={onClose} wide>
      <Labeled label="Name">
        <input className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Deal won" />
      </Labeled>
      <Labeled label="Description (optional)">
        <input className={fieldClass} value={description ?? ''} onChange={(e) => setDescription(e.target.value)} />
      </Labeled>
      <div className="grid grid-cols-2 gap-3">
        <Labeled label="Record type">
          <select className={fieldClass} value={entity} onChange={(e) => setEntity(e.target.value as WorkflowEntity)} disabled={!!workflow}>
            {ENTITIES.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        </Labeled>
        <Labeled label="Starts">
          <select className={fieldClass} value={startMode} onChange={(e) => setStartMode(e.target.value as typeof startMode)}>
            <option value="create">When created</option>
            <option value="change">When it changes</option>
            <option value="manual">By hand only</option>
          </select>
        </Labeled>
      </div>

      {startMode === 'change' && (
        <Labeled label="Only when one of these fields changes (empty: any field)">
          <div className="flex flex-wrap gap-2">
            {fields.map((f) => (
              <label key={f.key} className="flex items-center gap-1 text-sm">
                <input
                  type="checkbox"
                  checked={startFields.includes(f.key)}
                  onChange={(e) => setStartFields((cur) => (e.target.checked ? [...cur, f.key] : cur.filter((k) => k !== f.key)))}
                />
                {f.label}
              </label>
            ))}
          </div>
        </Labeled>
      )}

      {startMode !== 'manual' && (
        <Labeled label="And, start conditions (all must be met)">
          <div className="flex flex-col gap-2">
            {conditions.map((c, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="flex-1">
                  {fields.find((f) => f.key === c.field)?.label ?? String(c.field)} {catalogue.operators[String(c.op)] ?? String(c.op)} {String(c.value)}
                </span>
                <Button size="sm" variant="ghost" onClick={() => setConditions((cs) => cs.filter((_, j) => j !== i))}>
                  Remove
                </Button>
              </div>
            ))}
            <div className="flex items-center gap-2">
              <select className={fieldClass} value={condField} onChange={(e) => setCondField(e.target.value)}>
                <option value="">Field…</option>
                {fields.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </select>
              <select className={fieldClass} value={condOp} onChange={(e) => setCondOp(e.target.value)}>
                {Object.entries(catalogue.operators).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <input className={fieldClass} value={condValue} onChange={(e) => setCondValue(e.target.value)} placeholder="Value" />
              <Button size="sm" variant="secondary" onClick={addCondition}>
                Add
              </Button>
            </div>
          </div>
        </Labeled>
      )}

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-ink">Blocks</h3>
          <select
            className={fieldClass}
            style={{ width: 'auto' }}
            value=""
            onChange={(e) => {
              if (e.target.value) setSteps((s) => [...s, emptyStep(e.target.value as Step['type'])]);
            }}
          >
            <option value="">Add a block…</option>
            {catalogue.step_types.map((s) => (
              <option key={s.type} value={s.type}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        {steps.length === 0 ? (
          <p className="rounded-md border border-dashed border-line px-3 py-6 text-center text-sm text-ink-500">
            No blocks yet. Add one above — a task, a notification, a wait, and the rest.
          </p>
        ) : (
          <ol className="flex flex-col gap-2">
            {steps.map((s, i) => (
              <li key={s.id} className="rounded-lg border border-line bg-surface-subtle p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink text-sm text-white">{i + 1}</span>
                    <input
                      className={`${fieldClass} w-auto font-medium`}
                      value={s.name}
                      onChange={(e) => setSteps((cur) => cur.map((x) => (x.id === s.id ? { ...x, name: e.target.value } : x)))}
                    />
                    <span className="text-sm text-ink-500">{STEP_LABELS[s.type]}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => setSteps((cur) => move(cur, i, i - 1))} aria-label="Move up">
                      ↑
                    </Button>
                    <Button size="sm" variant="ghost" disabled={i === steps.length - 1} onClick={() => setSteps((cur) => move(cur, i, i + 1))} aria-label="Move down">
                      ↓
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setSteps((cur) => cur.filter((x) => x.id !== s.id))} aria-label="Remove block">
                      Remove
                    </Button>
                  </div>
                </div>
                <p className="mb-2 text-sm text-ink-500">{STEP_HINTS[s.type]}</p>
                <StepEditor
                  step={s}
                  fields={fields}
                  people={catalogue.people}
                  rules={catalogue.rules.filter((r) => r.entities.includes(entity))}
                  onChange={(settings) => setSteps((cur) => cur.map((x) => (x.id === s.id ? { ...x, settings } : x)))}
                />
              </li>
            ))}
          </ol>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Turned on
      </label>

      {err && <p className="text-sm text-danger-text">{err}</p>}
      <div className="flex justify-end gap-2 border-t border-line pt-3">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        {/* A greyed-out button must say what is missing. */}
        {(!name.trim() || steps.length === 0) && <span className="mr-auto self-center text-sm text-ink-500">{!name.trim() ? 'Give the workflow a name to save it.' : 'Add at least one block to save it.'}</span>}
        <Button variant="primary" onClick={save} loading={saving} disabled={!name.trim() || steps.length === 0}>
          Save workflow
        </Button>
      </div>
    </Modal>
  );
}

function move<T>(arr: T[], from: number, to: number): T[] {
  const copy = [...arr];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

export { newKey };
